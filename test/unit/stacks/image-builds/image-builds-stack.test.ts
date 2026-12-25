import { Match, Template } from 'aws-cdk-lib/assertions';
import * as cdk from 'aws-cdk-lib/core';
import { describe, expect, test } from 'vitest';
import { ArtifactsStack } from '../../../../lib/stacks/artifacts/artifacts-stack.js';
import { ImageBuildsStack } from '../../../../lib/stacks/image-builds/image-builds-stack.js';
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

describe('ImageBuildsStack', () => {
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
  const { keycloakEcrRepositories } = new ArtifactsStack(
    app,
    'Keycloak-ArtifactsStack',
    { env, serverAccessLogsBucket }
  );
  const imageBuildsStack = new ImageBuildsStack(
    app,
    'Keycloak-ImageBuildsStack',
    { env, keycloakEcrRepositories, keycloakVpc }
  );
  const template = Template.fromStack(imageBuildsStack);

  test('composition matches snapshot', () => {
    expect(normalize(imageBuildsStack)).toMatchSnapshot();
  });

  test('runs the build in the application subnets', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      VpcConfig: {
        SecurityGroupIds: [Match.anyValue()],
        Subnets: keycloakVpc.applicationSubnets.map(({ subnetId }) =>
          imageBuildsStack.resolve(subnetId)
        ),
        VpcId: Match.anyValue(),
      },
    });
  });

  test('can only push to the derived image repository', () => {
    const { awsCliWithVolumeEcrRepository } = keycloakEcrRepositories;
    const statements = Object.values(
      template.findResources('AWS::IAM::Policy')
    ).flatMap(({ Properties }) => Properties.PolicyDocument.Statement);
    const pushStatements = statements.filter(({ Action }) =>
      [Action].flat().includes('ecr:PutImage')
    );

    expect(pushStatements).toHaveLength(1);
    expect(pushStatements[0].Resource).toEqual(
      imageBuildsStack.resolve(awsCliWithVolumeEcrRepository.repositoryArn)
    );
  });

  test('only allows HTTPS egress to S3 and the VPC endpoints', () => {
    const https = { FromPort: 443, IpProtocol: 'tcp', ToPort: 443 };

    template.resourceCountIs('AWS::EC2::SecurityGroupEgress', 2);
    template.hasResourceProperties('AWS::EC2::SecurityGroupEgress', {
      ...https,
      DestinationPrefixListId: Match.anyValue(),
    });
    template.hasResourceProperties('AWS::EC2::SecurityGroupEgress', {
      ...https,
      DestinationSecurityGroupId: Match.anyValue(),
    });
  });
});
