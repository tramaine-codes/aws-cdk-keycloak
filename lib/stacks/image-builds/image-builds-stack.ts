import * as cdk from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { KeycloakVpc } from '../network/keycloak-vpc/keycloak-vpc.js';
import { AwsCliImageBuildProject } from './aws-cli-image-build-project/aws-cli-image-build-project.js';

interface ImageBuildsStackProps extends cdk.StackProps {
  readonly keycloakVpc: KeycloakVpc;
}

export class ImageBuildsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ImageBuildsStackProps) {
    super(scope, id, props);

    new AwsCliImageBuildProject(this, 'AwsCliImageBuildProject', {
      keycloakVpc: props.keycloakVpc,
    });
  }
}
