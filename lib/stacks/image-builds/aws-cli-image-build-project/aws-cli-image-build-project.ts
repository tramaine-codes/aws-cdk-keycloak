import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Construct } from 'constructs';
import { BaselineProject } from '../../../constructs/codebuild/baseline-project.js';
import type { KeycloakVpc } from '../../network/keycloak-vpc/keycloak-vpc.js';

interface AwsCliImageBuildProjectProps {
  readonly keycloakVpc: KeycloakVpc;
}

export class AwsCliImageBuildProject extends Construct {
  readonly project: codebuild.IProject;

  constructor(
    scope: Construct,
    id: string,
    {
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

    this.project = new BaselineProject(this, 'Project', {
      buildSpec: codebuild.BuildSpec.fromObject({
        phases: {
          install: {
            commands: ['dnf install -y buildah-1.43.1-1.amzn2023.0.5'],
          },
          build: {
            commands: ['buildah version', 'buildah info'],
          },
        },
        version: '0.2',
      }),
      keyAlias: 'alias/keycloak/codebuild/aws-cli-image-build',
      logGroupKeyAlias: 'alias/keycloak/logs/aws-cli-image-build',
      securityGroups: [securityGroup],
      subnetSelection: { subnets: [...applicationSubnets] },
      vpc,
    });
  }
}
