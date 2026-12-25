import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import type * as ecr from 'aws-cdk-lib/aws-ecr';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import { BaselineProject } from '../../../constructs/codebuild/baseline-project.js';
import type { KeycloakVpc } from '../../network/keycloak-vpc/keycloak-vpc.js';

interface AwsCliImageBuildProjectProps {
  readonly awsCliEcrRepository: ecr.IRepository;
  readonly awsCliWithVolumeEcrRepository: ecr.IRepository;
  readonly keycloakVpc: KeycloakVpc;
}

export class AwsCliImageBuildProject extends Construct {
  private static readonly DOCKERFILE = `
ARG BASE_IMAGE
FROM $BASE_IMAGE
COPY --chown=65532:65532 --chmod=0700 certs /certs
VOLUME ["/certs"]
USER 65532`;

  private static readonly BASE_IMAGE_DIGEST =
    'sha256:f3f11883515ce1a633b6e2fa3bc78e62965ae63c3096c220c73aeb05c3b67411';

  readonly project: codebuild.IProject;

  constructor(
    scope: Construct,
    id: string,
    {
      awsCliEcrRepository,
      awsCliWithVolumeEcrRepository,
      keycloakVpc: {
        applicationSubnets,
        s3PrefixListId,
        vpc,
        vpcEndpointSecurityGroup,
      },
    }: AwsCliImageBuildProjectProps
  ) {
    super(scope, id);

    const securityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      allowAllOutbound: false,
      vpc,
    });
    securityGroup.addEgressRule(
      ec2.Peer.prefixList(s3PrefixListId),
      ec2.Port.HTTPS
    );
    securityGroup.addEgressRule(vpcEndpointSecurityGroup, ec2.Port.HTTPS);

    const project = new BaselineProject(this, 'Project', {
      buildSpec: codebuild.BuildSpec.fromObject({
        phases: {
          pre_build: {
            commands: [
              'docker version',
              'aws ecr get-login-password | docker login --username AWS --password-stdin "$BASE_IMAGE_REGISTRY"',
            ],
          },
          build: {
            commands: [
              'mkdir certs',
              `cat > Dockerfile <<'EOF'\n${AwsCliImageBuildProject.DOCKERFILE}\nEOF`,
              'export IMAGE="$IMAGE_REPOSITORY:$CODEBUILD_BUILD_NUMBER"',
              'docker build --build-arg BASE_IMAGE --tag "$IMAGE" .',
              `docker image inspect "$IMAGE" --format '{{json .Config}}'`,
              'docker push "$IMAGE"',
            ],
          },
        },
        version: '0.2',
      }),
      environmentVariables: {
        BASE_IMAGE: {
          value: `${awsCliEcrRepository.repositoryUri}@${AwsCliImageBuildProject.BASE_IMAGE_DIGEST}`,
        },
        BASE_IMAGE_REGISTRY: { value: awsCliEcrRepository.registryUri },
        IMAGE_REPOSITORY: {
          value: awsCliWithVolumeEcrRepository.repositoryUri,
        },
      },
      environment: { privileged: true },
      keyAlias: 'alias/keycloak/codebuild/aws-cli-image-build',
      logGroupKeyAlias: 'alias/keycloak/logs/aws-cli-image-build',
      securityGroups: [securityGroup],
      subnetSelection: { subnets: [...applicationSubnets] },
      vpc,
    });
    awsCliEcrRepository.grantPull(project);
    awsCliWithVolumeEcrRepository.grantPush(project);

    NagSuppressions.addResourceSuppressions(
      project,
      [
        {
          appliesTo: ['Resource::*'],
          id: 'AwsSolutions-IAM5',
          reason:
            'ecr:GetAuthorizationToken is account-scoped and cannot target a resource; it is required to pull the base image from, and push the built image to, ECR.',
        },
      ],
      true
    );

    this.project = project;
  }
}
