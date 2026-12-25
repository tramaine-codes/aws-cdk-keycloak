import { Capture, Match, Template } from 'aws-cdk-lib/assertions';
import * as cdk from 'aws-cdk-lib/core';
import { describe, expect, test } from 'vitest';
import { ArtifactsStack } from '../../../../lib/stacks/artifacts/artifacts-stack.js';
import { AuthenticationStack } from '../../../../lib/stacks/auth/authentication-stack.js';
import { DatabaseStack } from '../../../../lib/stacks/database/database-stack.js';
import { LoggingStack } from '../../../../lib/stacks/logging/logging-stack.js';
import { NetworkStack } from '../../../../lib/stacks/network/network-stack.js';

// Placeholder env keeps the stack environment-specific so lookups resolve to
// deterministic dummy values without AWS credentials.
const env = { account: '000000000000', region: 'us-east-1' };

// Replace content/asset SHA-256 hashes so bundling changes don't churn the
// snapshot; composition is what this guards.
const normalize = (stack: cdk.Stack): unknown =>
  JSON.parse(
    JSON.stringify(Template.fromStack(stack).toJSON()).replace(
      /[a-f0-9]{64}/g,
      'HASH'
    )
  );

describe('AuthenticationStack', () => {
  const app = new cdk.App();
  const { flowLogsBucket, serverAccessLogsBucket } = new LoggingStack(
    app,
    'Keycloak-LoggingStack',
    { env }
  );
  const { keycloakVpc } = new NetworkStack(app, 'Keycloak-NetworkStack', {
    env,
    flowLogsBucket,
  });
  const { keycloakDatabaseCluster } = new DatabaseStack(
    app,
    'Keycloak-DatabaseStack',
    { env, keycloakVpc }
  );
  const { keycloakCertificatesBucket, keycloakEcrRepositories } =
    new ArtifactsStack(app, 'Keycloak-ArtifactsStack', {
      env,
      serverAccessLogsBucket,
    });
  const authenticationStack = new AuthenticationStack(
    app,
    'Keycloak-AuthenticationStack',
    {
      env,
      keycloakCertificatesBucket,
      keycloakDatabaseCluster,
      keycloakEcrRepositories,
      keycloakVpc,
      serverAccessLogsBucket,
    }
  );

  test('composition matches snapshot', () => {
    expect(normalize(authenticationStack)).toMatchSnapshot();
  });

  test('keeps a clustered Keycloak task running in each of two AZs', () => {
    const template = Template.fromStack(authenticationStack);

    expect(keycloakVpc.applicationSubnets).toHaveLength(2);
    template.hasResourceProperties('AWS::ECS::Service', {
      AvailabilityZoneRebalancing: 'ENABLED',
      DeploymentConfiguration: Match.objectLike({ MinimumHealthyPercent: 100 }),
      DesiredCount: 2,
      NetworkConfiguration: {
        AwsvpcConfiguration: Match.objectLike({
          Subnets: keycloakVpc.applicationSubnets.map(({ subnetId }) =>
            authenticationStack.resolve(subnetId)
          ),
        }),
      },
    });
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: Match.arrayWith([
        Match.objectLike({
          Environment: Match.arrayWith([{ Name: 'KC_CACHE', Value: 'ispn' }]),
          Name: 'keycloak',
        }),
      ]),
    });
  });

  test.each([7800, 57800])(
    'lets Keycloak tasks reach each other on %i',
    (port) => {
      const template = Template.fromStack(authenticationStack);
      const self = new Capture();
      template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
        FromPort: port,
        GroupId: self,
        SourceSecurityGroupId: Match.anyValue(),
        ToPort: port,
      });

      template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
        FromPort: port,
        GroupId: self.asObject(),
        SourceSecurityGroupId: self.asObject(),
        ToPort: port,
      });
      template.hasResourceProperties('AWS::EC2::SecurityGroupEgress', {
        DestinationSecurityGroupId: self.asObject(),
        FromPort: port,
        GroupId: self.asObject(),
        ToPort: port,
      });
    }
  );

  test('balances traffic across AZs', () => {
    Template.fromStack(authenticationStack).hasResourceProperties(
      'AWS::ElasticLoadBalancingV2::LoadBalancer',
      {
        LoadBalancerAttributes: Match.arrayWith([
          { Key: 'load_balancing.cross_zone.enabled', Value: 'true' },
        ]),
      }
    );
  });

  test('hands certificates from init-certs to keycloak without root', () => {
    Template.fromStack(authenticationStack).hasResourceProperties(
      'AWS::ECS::TaskDefinition',
      {
        ContainerDefinitions: [
          Match.objectLike({
            MountPoints: [
              {
                ContainerPath: '/certs',
                ReadOnly: false,
                SourceVolume: 'certs',
              },
            ],
            Name: 'init-certs',
            User: '65532',
          }),
          Match.objectLike({
            MountPoints: [
              {
                ContainerPath: '/opt/keycloak/conf/certs',
                ReadOnly: true,
                SourceVolume: 'certs',
              },
            ],
            Name: 'keycloak',
            User: '65532',
          }),
        ],
      }
    );
  });
});
