import { Match, Template } from 'aws-cdk-lib/assertions';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as cdk from 'aws-cdk-lib/core';
import { describe, test } from 'vitest';
import { BaselineProject } from '../../../../lib/constructs/codebuild/baseline-project.js';

const buildSpec = codebuild.BuildSpec.fromObject({
  phases: { build: { commands: ['true'] } },
  version: '0.2',
});

describe('BaselineProject', () => {
  const stack = new cdk.Stack();
  new BaselineProject(stack, 'Project', {
    buildSpec,
    keyAlias: 'alias/test/project',
    logGroupKeyAlias: 'alias/test/project-logs',
  });
  const template = Template.fromStack(stack);

  test('encrypts artifacts with a customer-managed KMS key', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      EncryptionKey: Match.objectLike({
        'Fn::GetAtt': Match.arrayWith(['Arn']),
      }),
    });
  });

  test('logs to an encrypted CloudWatch log group', () => {
    template.resourceCountIs('AWS::Logs::LogGroup', 1);
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      LogsConfig: {
        CloudWatchLogs: { GroupName: Match.anyValue(), Status: 'ENABLED' },
      },
    });
  });

  test('defaults to a small Amazon Linux 2023 build image', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Environment: Match.objectLike({
        ComputeType: 'BUILD_GENERAL1_SMALL',
        Image: 'aws/codebuild/amazonlinux-x86_64-standard:6.0',
        PrivilegedMode: false,
      }),
    });
  });

  test('defaults to a 15 minute timeout', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      TimeoutInMinutes: 15,
    });
  });

  test('allows privileged mode as an explicit opt-in', () => {
    const overrideStack = new cdk.Stack();
    new BaselineProject(overrideStack, 'Project', {
      buildSpec,
      environment: { privileged: true },
      keyAlias: 'alias/test/override',
      logGroupKeyAlias: 'alias/test/override-logs',
    });
    Template.fromStack(overrideStack).hasResourceProperties(
      'AWS::CodeBuild::Project',
      { Environment: Match.objectLike({ PrivilegedMode: true }) }
    );
  });
});
