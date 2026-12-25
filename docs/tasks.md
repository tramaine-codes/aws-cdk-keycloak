# Tasks — Deferred Follow-ups

Work intentionally parked during the ECR / internet-free image-pull effort. Each
item is self-contained; none blocks the others.

---

## 1. Guard the pinned image digests with a test

**Context.** The Keycloak and derived aws-cli images are pulled from ECR **by
digest** (`KeycloakTaskDefinition.KEYCLOAK_IMAGE_DIGEST` and
`AWS_CLI_WITH_VOLUME_IMAGE_DIGEST`). The `AuthenticationStack` composition
snapshot does **not** lock these: `normalize()` in the snapshot tests scrubs
every 64-hex string, and an image digest is a 64-hex string, so both digests
appear in the snapshot as `@sha256:HASH`. A wrong/changed digest would not fail
any test. The same applies to `AwsCliImageBuildProject.BASE_IMAGE_DIGEST` in the
`ImageBuildsStack` snapshot.

**Do.** Add a targeted assertion (a `KeycloakTaskDefinition` construct test, or
an assertion in the auth-stack test before `normalize`) that the two container
image references contain the exact pinned digests. Note the digest is embedded
in an `Fn::Join` alongside the cross-stack-imported repository URI, so match on
the joined fragment rather than a bare string.

---

## 2. Centralize the image manifest (single source of truth)

**Context.** The digests of the mirrored images are duplicated:

- **Keycloak** — the `images` manifest in `scripts/upload-images.ts` and
  `KeycloakTaskDefinition.KEYCLOAK_IMAGE_DIGEST`.
- **aws-cli** — the same manifest and
  `AwsCliImageBuildProject.BASE_IMAGE_DIGEST`.

The derived aws-cli image is different: its digest is only known after a build,
and is pinned once, in `AWS_CLI_WITH_VOLUME_IMAGE_DIGEST`.

The `keycloak:name` tag values (`Keycloak`, `AwsCli`) are likewise a contract
shared between `keycloak-ecr-repositories.ts` (which tags the repos) and
`upload-images.ts` (which discovers them by that tag).

**Do.** Extract one module (e.g. a `keycloak-images` const) exporting
`{ repositoryTag, source, version, digest }` per mirrored image, imported by the
task definition and the image build project (digests), the repositories
construct (tag values), and the upload script (everything). Upgrading an image
then touches exactly one place. Deferred pending a decision on where it should
live (`lib/` is importable by both `scripts/` and the stacks).

---

## 3. Rotate the database and admin secrets (un-suppress `SMG4`)

**Context.** Automatic secret rotation is currently suppressed with the reason
"not a production workload" in:

- `keycloak-cluster.ts` — the Aurora cluster and its `databaseSecret`.
- `keycloak-task-definition.ts` — the Keycloak `AdminSecret`.

For the air-gapped/ADC target this is a real gap — NIST 800-53 expects
credential rotation, and unrotated long-lived secrets are exactly what `SMG4`
flags.

**Why it isn't a one-liner.** Keycloak reads `KC_DB_PASSWORD` **once at
container start** (ECS injects the Secrets Manager value at task launch) and
caches it in its connection pool; it does not re-read the secret at runtime.
Naive **single-user** rotation changes the password on the database out from
under the running tasks, so new connections fail and Keycloak degrades until
restarted.

**Do.**

- Use **`addRotationMultiUser`** (alternating-users strategy) so the active
  credential stays valid across a full rotation window instead of being
  invalidated immediately.
- Add a **redeploy-on-rotation** hook — an EventBridge rule on rotation success
  that forces a new ECS service deployment so the tasks restart and re-read the
  rotated secret (rolling, no outage).
- Read `KC_DB_USERNAME` from the secret as well. It is hardcoded to `keycloak`,
  but this strategy alternates between two usernames.
- Provide a separate superuser secret, which the rotation function needs to
  clone the user. Today `keycloak` is the cluster's only (master) user.
- The rotation Lambda runs in the VPC; it needs the Secrets Manager interface
  endpoint (already present) and reachability to the cluster.
- Treat the `AdminSecret` differently. Keycloak only uses it to create the
  bootstrap admin on first start, so rotating the secret would not change that
  user's password. That account is meant to be temporary: replace it with a
  permanent admin and delete it.

---

## 4. Make the ECR lifecycle policy multi-arch-aware

**Context.** `BaselineEcrRepository` sets
`lifecycleRules: [{ maxImageCount: 10 }]`, which counts every manifest rather
than every version:

- **Mirrored repositories** — each version is **3** ECR images (the index plus
  amd64 and arm64), so 10 holds about three versions. ECR will not expire a
  platform image while its index exists, so an index is not left half-pruned.
- **Derived aws-cli repository** — each build is 1 image, so the 11th build
  expires the oldest one even if `KeycloakTaskDefinition` still pins it. New
  tasks would then fail to pull it.

**Do.** Size the count per repository (manifests-per-version x
versions-to-keep), and protect the pinned derived image, e.g. by tagging
released builds and excluding that tag from expiry. Acceptable as-is while the
pin is kept current.

---

## 5. CMK-encrypt the Secrets Manager secrets (via a `BaselineSecret` construct)

**Context.** The Keycloak `AdminSecret` (`keycloak-task-definition.ts`) and the
Aurora database secret (`keycloak-cluster.ts`) are encrypted with the default
`aws/secretsmanager` AWS-managed key, not customer-managed CMKs. For the ADC
posture we want customer-controlled, revocable, auditable key material.

**Why it isn't a drop-in.** Passing a `BaselineKey` as the secret's
`encryptionKey` triggers a cross-stack dependency cycle. The database secret's
CMK lives in `DatabaseStack`, but its consumer — the ECS execution role — lives
in `AuthenticationStack`, which already depends on `DatabaseStack`. Because
`BaselineKey`'s policy does not trust account IAM identities, CDK writes the
consumer's decrypt grant into the key's resource policy, so `DatabaseStack` then
references the auth role and the two stacks form a cycle.

**Do.** Build a `BaselineSecret` construct that owns the key wiring:

- Create a `BaselineKey` internally with an `AccountSecretsManagerAccess`
  statement (account-root data-plane scoped via
  `kms:ViaService: secretsmanager.<region>.amazonaws.com`), so any account
  principal may decrypt through Secrets Manager.
- Override `grantRead` to grant the consumer `secretsmanager:GetSecretValue` and
  `kms:Decrypt` on the consumer's IAM policy only (`iam.Grant.addToPrincipal`),
  and NOT call `key.grantDecrypt` — that auto-grant is what mutates the key
  resource policy cross-stack and creates the cycle.
- Apply to the `AdminSecret` and the database secret (`rds.DatabaseSecret`
  accepts an `encryptionKey`).

---

## 6. Serve a publicly trusted certificate

**Context.** Keycloak serves the self-signed `upstream` certificate, which
browsers cannot verify and which does not match the load balancer's address.
Users have to click through a warning, so they could not tell if the connection
were being intercepted.

**Constraint.** TLS must run unbroken from the client to Keycloak and terminate
only there. That rules out a TLS listener on the NLB, and a proxied Cloudflare
record: Cloudflare hosts DNS for `tramaine.dev`, and proxying decrypts traffic.

**Do.**

- Request an **exportable** public ACM certificate (`allowExport` on the CDK
  `Certificate`) for a name such as `keycloak.tramaine.dev`, and add its DNS
  validation record in Cloudflare. An existing certificate that was not
  requested as exportable cannot be used.
- Write a script that exports the certificate, chain, and private key, decrypts
  the key (ACM exports it encrypted), and uploads them to the certificates
  bucket. `init-certs` then delivers them as it does today.
- Set `KC_HOSTNAME` to the new name instead of the NLB address.
- Point the name at the NLB with a "DNS only" CNAME in Cloudflare. The NLB
  address changes whenever `Keycloak-AuthenticationStack` is recreated.
- Plan for renewal. Certificates last 198 days; ACM renews them, but the new one
  must be exported again and the tasks replaced, because `init-certs` only runs
  at task start. A rolling deployment does this without downtime.

**Decisions to make.** The hostname, and ACM vs. Let's Encrypt (free, but
shorter-lived, so renewed more often). AWS's documentation and pricing pages
disagree on whether exportable certificates cost extra; check before requesting
one.
