import * as cdk from 'aws-cdk-lib';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { BaselineLogBucket } from '../../../constructs/s3/baseline-log-bucket.js';

export class ServerAccessLogs extends Construct {
  readonly bucket: s3.IBucket;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.bucket = new BaselineLogBucket(this, 'Bucket', {
      lifecycleRules: [{ expiration: cdk.Duration.days(7) }],
    });
    cdk.Tags.of(this.bucket).add('keycloak:name', 'ServerAccessLogs');
  }
}
