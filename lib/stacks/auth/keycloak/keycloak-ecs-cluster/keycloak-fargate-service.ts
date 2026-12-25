import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import { Construct } from 'constructs';
import type { KeycloakCluster } from '../../../database/keycloak-cluster/keycloak-cluster.js';
import type { KeycloakVpc } from '../../../network/keycloak-vpc/keycloak-vpc.js';

interface KeycloakFargateServiceProps {
  readonly cluster: ecs.ICluster;
  readonly databaseCluster: KeycloakCluster;
  readonly networkVpc: KeycloakVpc;
  readonly taskDefinition: ecs.FargateTaskDefinition;
}

export class KeycloakFargateService extends Construct {
  readonly loadBalancerTarget: ecs.IEcsLoadBalancerTarget;
  readonly serviceSecurityGroup: ec2.SecurityGroup;

  constructor(
    scope: Construct,
    id: string,
    props: KeycloakFargateServiceProps
  ) {
    super(scope, id);

    const {
      cluster,
      databaseCluster,
      networkVpc: {
        applicationSubnets,
        s3PrefixListId,
        vpc,
        vpcEndpointSecurityGroup,
      },
      taskDefinition,
    } = props;

    this.serviceSecurityGroup = new ec2.SecurityGroup(this, 'SecurityGroup', {
      allowAllOutbound: false,
      vpc,
    });
    this.serviceSecurityGroup.addEgressRule(
      ec2.Peer.prefixList(s3PrefixListId),
      ec2.Port.HTTPS
    );
    this.serviceSecurityGroup.addEgressRule(
      vpcEndpointSecurityGroup,
      ec2.Port.HTTPS
    );

    [7800, 57800].forEach((port) => {
      this.serviceSecurityGroup.addIngressRule(
        this.serviceSecurityGroup,
        ec2.Port.tcp(port)
      );
      this.serviceSecurityGroup.addEgressRule(
        this.serviceSecurityGroup,
        ec2.Port.tcp(port)
      );
    });

    const service = new ecs.FargateService(this, 'FargateService', {
      availabilityZoneRebalancing: ecs.AvailabilityZoneRebalancing.ENABLED,
      circuitBreaker: { rollback: true },
      cluster,
      desiredCount: 2,
      healthCheckGracePeriod: cdk.Duration.minutes(10),
      minHealthyPercent: 100,
      securityGroups: [this.serviceSecurityGroup],
      taskDefinition,
      vpcSubnets: { subnets: [...applicationSubnets] },
    });

    this.loadBalancerTarget = service.loadBalancerTarget({
      containerName: 'keycloak',
      containerPort: 8443,
    });

    databaseCluster.allowIngressFromKeycloak(this);
  }
}
