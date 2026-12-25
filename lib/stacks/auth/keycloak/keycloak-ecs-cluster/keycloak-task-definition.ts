import * as cdk from 'aws-cdk-lib';
import type * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import { BaselineLogGroup } from '../../../../constructs/logs/baseline-log-group.js';
import type { KeycloakEcrRepositories } from '../../../artifacts/keycloak-ecr-repositories/keycloak-ecr-repositories.js';
import type { KeycloakCluster } from '../../../database/keycloak-cluster/keycloak-cluster.js';

interface KeycloakTaskDefinitionProps {
  readonly certificatesBucket: s3.IBucket;
  readonly databaseCluster: KeycloakCluster;
  readonly hostname: string;
  readonly keycloakEcrRepositories: KeycloakEcrRepositories;
}

export class KeycloakTaskDefinition extends Construct {
  private static readonly AWS_CLI_WITH_VOLUME_IMAGE_DIGEST =
    'sha256:0b8c2c243c2f2a61bacc67734f4e7224b96b9ef3188c30386bbc8e1f854b81b8';
  private static readonly KEYCLOAK_IMAGE_DIGEST =
    'sha256:4b25ddb96577e88c146980a9801d5a63419021d1d37cbd99348b479c40c15fc4';

  private static readonly CERTS_VOLUME_NAME = 'certs';
  private static readonly INIT_CERTS_MOUNT_PATH = '/certs';
  private static readonly KEYCLOAK_CERTS_MOUNT_PATH =
    '/opt/keycloak/conf/certs';
  private static readonly NON_ROOT_USER = '65532';

  readonly taskDefinition: ecs.FargateTaskDefinition;

  constructor(
    scope: Construct,
    id: string,
    props: KeycloakTaskDefinitionProps
  ) {
    super(scope, id);

    const { certificatesBucket, databaseCluster, hostname } = props;
    const { awsCliWithVolumeEcrRepository, keycloakEcrRepository } =
      props.keycloakEcrRepositories;

    const taskRole = new iam.Role(this, 'TaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    certificatesBucket.grantRead(taskRole);

    this.taskDefinition = new ecs.FargateTaskDefinition(
      this,
      'TaskDefinition',
      {
        cpu: 512,
        memoryLimitMiB: cdk.Size.gibibytes(1).toMebibytes(),
        taskRole,
      }
    );

    this.taskDefinition.addVolume({
      name: KeycloakTaskDefinition.CERTS_VOLUME_NAME,
    });

    const logGroup = new BaselineLogGroup(this, 'LogGroup', {
      keyAlias: 'alias/keycloak/logs/keycloak-task',
    });

    const initContainer = this.addInitContainer(
      awsCliWithVolumeEcrRepository,
      certificatesBucket,
      logGroup
    );
    this.addKeycloakContainer(
      keycloakEcrRepository,
      databaseCluster,
      hostname,
      initContainer,
      logGroup
    );

    NagSuppressions.addResourceSuppressions(
      taskRole,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'The task role requires read access to all objects in the dedicated certificates bucket to retrieve TLS certificate files.',
        },
      ],
      true
    );

    NagSuppressions.addResourceSuppressions(
      this.taskDefinition.obtainExecutionRole(),
      [
        {
          appliesTo: ['Resource::*'],
          id: 'AwsSolutions-IAM5',
          reason:
            'ecr:GetAuthorizationToken is account-scoped and cannot target a resource; it is required for the execution role to pull the Keycloak and aws-cli images from ECR.',
        },
      ],
      true
    );

    NagSuppressions.addResourceSuppressions(
      this.taskDefinition,
      [
        {
          id: 'AwsSolutions-ECS2',
          reason:
            'Non-sensitive Keycloak configuration values (database URL, port, name, username, and TLS paths) are provided as plaintext environment variables. Sensitive values (passwords) are already managed via Secrets Manager.',
        },
      ],
      true
    );
  }

  private addInitContainer(
    awsCliWithVolumeRepository: ecr.IRepository,
    { bucketName }: s3.IBucket,
    logGroup: logs.ILogGroup
  ): ecs.ContainerDefinition {
    const initContainer = this.taskDefinition.addContainer('init-certs', {
      command: [
        'aws',
        's3',
        'sync',
        `s3://${bucketName}`,
        KeycloakTaskDefinition.INIT_CERTS_MOUNT_PATH,
      ],
      essential: false,
      image: ecs.ContainerImage.fromEcrRepository(
        awsCliWithVolumeRepository,
        KeycloakTaskDefinition.AWS_CLI_WITH_VOLUME_IMAGE_DIGEST
      ),
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'init-certs',
      }),
      user: KeycloakTaskDefinition.NON_ROOT_USER,
    });

    initContainer.addMountPoints({
      containerPath: KeycloakTaskDefinition.INIT_CERTS_MOUNT_PATH,
      readOnly: false,
      sourceVolume: KeycloakTaskDefinition.CERTS_VOLUME_NAME,
    });

    return initContainer;
  }

  private addKeycloakContainer = (
    keycloakRepository: ecr.IRepository,
    databaseCluster: KeycloakCluster,
    hostname: string,
    initContainer: ecs.ContainerDefinition,
    logGroup: logs.ILogGroup
  ) => {
    const adminSecret = new secretsmanager.Secret(this, 'AdminSecret', {
      description: 'Keycloak bootstrap admin username and password.',
      generateSecretString: {
        excludePunctuation: true,
        passwordLength: 32,
      },
    });

    const { hostname: databaseHostname, port: databasePort } =
      databaseCluster.clusterEndpoint();
    const databaseSecret = databaseCluster.secret();

    const keycloakContainer = this.taskDefinition.addContainer('keycloak', {
      command: ['start'],
      environment: {
        KC_BOOTSTRAP_ADMIN_USERNAME: 'admin',
        KC_CACHE: 'local',
        KC_DB: 'postgres',
        KC_DB_URL_DATABASE: 'keycloak',
        KC_DB_URL_HOST: databaseHostname,
        KC_DB_URL_PORT: databasePort.toString(),
        KC_DB_USERNAME: 'keycloak',
        KC_HEALTH_ENABLED: 'true',
        KC_HOSTNAME: hostname,
        KC_HTTP_ENABLED: 'true',
        KC_HTTPS_CERTIFICATE_FILE: `${KeycloakTaskDefinition.KEYCLOAK_CERTS_MOUNT_PATH}/upstream.cert.pem`,
        KC_HTTPS_CERTIFICATE_KEY_FILE: `${KeycloakTaskDefinition.KEYCLOAK_CERTS_MOUNT_PATH}/upstream.key.pem`,
      },
      image: ecs.ContainerImage.fromEcrRepository(
        keycloakRepository,
        KeycloakTaskDefinition.KEYCLOAK_IMAGE_DIGEST
      ),
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'keycloak',
      }),
      portMappings: [{ containerPort: 8443 }, { containerPort: 9000 }],
      secrets: {
        KC_BOOTSTRAP_ADMIN_PASSWORD: ecs.Secret.fromSecretsManager(adminSecret),
        KC_DB_PASSWORD: ecs.Secret.fromSecretsManager(
          databaseSecret,
          'password'
        ),
      },
      user: KeycloakTaskDefinition.NON_ROOT_USER,
    });

    keycloakContainer.addMountPoints({
      containerPath: KeycloakTaskDefinition.KEYCLOAK_CERTS_MOUNT_PATH,
      readOnly: true,
      sourceVolume: KeycloakTaskDefinition.CERTS_VOLUME_NAME,
    });

    keycloakContainer.addContainerDependencies({
      condition: ecs.ContainerDependencyCondition.SUCCESS,
      container: initContainer,
    });

    NagSuppressions.addResourceSuppressions(adminSecret, [
      {
        id: 'AwsSolutions-SMG4',
        reason:
          'Automatic secret rotation is disabled because this is not a production workload.',
      },
    ]);
  };
}
