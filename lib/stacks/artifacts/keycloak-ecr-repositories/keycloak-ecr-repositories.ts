import * as cdk from 'aws-cdk-lib';
import type * as ecr from 'aws-cdk-lib/aws-ecr';
import { Construct } from 'constructs';
import { BaselineEcrRepository } from '../../../constructs/ecr/baseline-ecr-repository.js';

export class KeycloakEcrRepositories extends Construct {
  readonly awsCliEcrRepository: ecr.IRepository;
  readonly awsCliWithVolumeEcrRepository: ecr.IRepository;
  readonly keycloakEcrRepository: ecr.IRepository;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.awsCliEcrRepository = new BaselineEcrRepository(this, 'AwsCli', {
      keyAlias: 'alias/keycloak/ecr/aws-cli',
    });
    cdk.Tags.of(this.awsCliEcrRepository).add('keycloak:name', 'AwsCli');

    this.awsCliWithVolumeEcrRepository = new BaselineEcrRepository(
      this,
      'AwsCliWithVolume',
      { keyAlias: 'alias/keycloak/ecr/aws-cli-with-volume' }
    );
    cdk.Tags.of(this.awsCliWithVolumeEcrRepository).add(
      'keycloak:name',
      'AwsCliWithVolume'
    );

    this.keycloakEcrRepository = new BaselineEcrRepository(this, 'Keycloak', {
      keyAlias: 'alias/keycloak/ecr/keycloak',
    });
    cdk.Tags.of(this.keycloakEcrRepository).add('keycloak:name', 'Keycloak');
  }
}
