import * as cdk from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { KeycloakEcrRepositories } from '../artifacts/keycloak-ecr-repositories/keycloak-ecr-repositories.js';
import type { KeycloakVpc } from '../network/keycloak-vpc/keycloak-vpc.js';
import { AwsCliImageBuildProject } from './aws-cli-image-build-project/aws-cli-image-build-project.js';

interface ImageBuildsStackProps extends cdk.StackProps {
  readonly keycloakEcrRepositories: KeycloakEcrRepositories;
  readonly keycloakVpc: KeycloakVpc;
}

export class ImageBuildsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ImageBuildsStackProps) {
    super(scope, id, props);

    const { awsCliEcrRepository, awsCliWithVolumeEcrRepository } =
      props.keycloakEcrRepositories;

    new AwsCliImageBuildProject(this, 'AwsCliImageBuildProject', {
      awsCliEcrRepository,
      awsCliWithVolumeEcrRepository,
      keycloakVpc: props.keycloakVpc,
    });
  }
}
