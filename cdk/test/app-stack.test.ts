import { Annotations, Match, Template } from "aws-cdk-lib/assertions";
import { AppStack } from "../lib/app-stack";
import { resolveEnvConfig, type SpsEnvConfig } from "../lib/config";
import { NetworkStack } from "../lib/network-stack";
import { makeFixture, TEST_ACCOUNT } from "./test-utils";

function buildAppStack(
  envName: "staging" | "prod",
  envConfigOverride: Partial<SpsEnvConfig> = {},
): {
  template: Template;
  stack: AppStack;
} {
  const fixture = makeFixture(envName);
  const envConfig = { ...fixture.envConfig, ...envConfigOverride };
  const network = new NetworkStack(fixture.app, `Sps-Network-${envName}`, {
    env: fixture.env,
    envConfig,
  });
  const stack = new AppStack(fixture.app, `Sps-App-${envName}`, {
    env: fixture.env,
    envConfig,
    vpc: network.vpc,
  });
  return { template: Template.fromStack(stack), stack };
}

// The EC2 description allow-set (matches the regex documented in
// data-stack.test.ts "EC2 property character-set safety"). Re-asserted in
// this stack because Footgun #6 (PRs #401/#402) only catches at deploy
// time; the synth-time guard generalizes to every stack with SGs.
const EC2_DESCRIPTION_ALLOWED = /^[a-zA-Z0-9. _\-:/()#,@[\]+=&;{}!$*]+$/;

describe("AppStack", () => {
  // Cutover de-coupling (§8.4): OPENSEARCH_NODE moves off the Data→App
  // cross-stack export onto the opensearch secret's `node` key, so the
  // OpenSearch-domain replace at cutover isn't blocked by the export-lock.
  describe("OPENSEARCH_NODE de-coupling (openSearchNodeFromSecret)", () => {
    it("off (explicit): node is a plaintext env baked from the DataStack export, not a secret", () => {
      const json = JSON.stringify(
        buildAppStack("staging", { openSearchNodeFromSecret: false }).template.toJSON(),
      );
      expect(json).toContain("Sps-Data-staging-OpenSearchDomainEndpoint");
      expect(json).not.toContain(":node::");
    });

    it("on: node is injected from the opensearch secret `node` key and the export is no longer imported", () => {
      const json = JSON.stringify(
        buildAppStack("staging", { openSearchNodeFromSecret: true }).template.toJSON(),
      );
      expect(json).not.toContain("Sps-Data-staging-OpenSearchDomainEndpoint");
      expect(json).toContain(":node::");
    });
  });

  // #1507 -- HTTPS origin leg. Now seeded for both envs (staging + prod on
  // NetScaler), so the default builds carry the :443 origin guard. This block
  // asserts that flag-on shape in isolation via an explicit cert override: a
  // :443 listener + ingress + forward rule, and NO public plaintext :80.
  describe("#1507 -- HTTPS origin leg (edgeOriginCertArn seeded)", () => {
    const CERT =
      "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const { template } = buildAppStack("prod", {
      edgeOriginCertArn: CERT,
      edgeOriginHostname: "scholars-origin.weill.cornell.edu",
    });

    it("adds an HTTPS :443 listener (ALB cert) and retires the public :80 listener", () => {
      const ports = Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::Listener"),
      ).map((l) => l.Properties?.Port as number);
      expect(ports).toContain(443);
      // Only the INTERNAL ALB keeps :80 (SG-to-SG from the ETL SG, never
      // internet-facing). The public plaintext listener is gone.
      expect(ports.filter((p) => p === 80)).toHaveLength(1);
      expect(
        Object.keys(template.findResources("AWS::ElasticLoadBalancingV2::Listener")).some((id) =>
          id.startsWith("PublicAlbPublicHttpListener"),
        ),
      ).toBe(false);
      template.hasResourceProperties(
        "AWS::ElasticLoadBalancingV2::Listener",
        {
          Port: 443,
          Protocol: "HTTPS",
          Certificates: [{ CertificateArn: CERT }],
          // Pinned, not CDK's default. The live prod listener uses the
          // AEAD-only restricted policy; the default (TLS13_12_PQ) would add
          // four CBC-mode ciphers. Asserted explicitly so a `jest -u` cannot
          // silently un-pin it via the snapshot alone.
          SslPolicy: "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09",
        },
      );
    });

    it("the :443 listener forwards X-Origin-Verify-matching requests to the app TG (a second origin-verify rule)", () => {
      const originVerifyForwards = Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::ListenerRule"),
      ).filter((r) => {
        const conds =
          (r.Properties?.Conditions as Array<Record<string, unknown>>) ?? [];
        return conds.some(
          (c) =>
            (c.HttpHeaderConfig as { HttpHeaderName?: string } | undefined)
              ?.HttpHeaderName === "X-Origin-Verify",
        );
      });
      // Only the :443 one: the :80 rule (which matched the secret in
      // cleartext) is retired with its listener.
      expect(originVerifyForwards).toHaveLength(1);
    });

    it("opens a :443 internet ingress on the public ALB SG and NO :80 ingress", () => {
      template.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
        FromPort: 443,
        ToPort: 443,
        CidrIp: "0.0.0.0/0",
      });
      const port80 = Object.values(template.findResources("AWS::EC2::SecurityGroupIngress")).filter(
        (r) => r.Properties?.FromPort === 80 || r.Properties?.ToPort === 80,
      );
      expect(port80).toHaveLength(0);
    });

    it("points the search-eval canary at the origin hostname over HTTPS, never the ALB DNS name over HTTP", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const canary = Object.entries(taskDefs).find(([id]) =>
        id.startsWith("SearchEvalCanaryTaskDefinition"),
      )?.[1];
      const env = (
        canary?.Properties?.ContainerDefinitions as Array<{
          Environment?: Array<{ Name: string; Value: unknown }>;
        }>
      )[0]?.Environment;
      const host = env?.find((e) => e.Name === "CANARY_HOST")?.Value;
      expect(host).toBe("https://scholars-origin.weill.cornell.edu");
    });
  });

  // An env that has NOT seeded the HTTPS origin leg (cert, or the hostname
  // CloudFront dials over TLS, still empty) keeps CloudFront on HTTP_ONLY to the
  // ALB DNS name (edge-stack.ts), so the public :80 listener + ingress must stay
  // until both are set. Same two-part gate as edge-stack.ts.
  describe("public :80 kept while the HTTPS origin leg is not seeded", () => {
    for (const [label, override] of [
      ["no cert", { edgeOriginCertArn: "", edgeOriginHostname: "" }],
      [
        "cert but no origin hostname",
        {
          edgeOriginCertArn:
            "arn:aws:acm:us-east-1:123456789012:certificate/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          edgeOriginHostname: "",
        },
      ],
    ] as const) {
      it(`${label}: public :80 listener + 0.0.0.0/0 :80 ingress + HTTP canary host`, () => {
        const { template } = buildAppStack("staging", override);
        expect(
          Object.keys(template.findResources("AWS::ElasticLoadBalancingV2::Listener")).some((id) =>
            id.startsWith("PublicAlbPublicHttpListener"),
          ),
        ).toBe(true);
        template.hasResourceProperties("AWS::EC2::SecurityGroupIngress", {
          FromPort: 80,
          ToPort: 80,
          CidrIp: "0.0.0.0/0",
        });
        const canary = Object.entries(template.findResources("AWS::ECS::TaskDefinition")).find(
          ([id]) => id.startsWith("SearchEvalCanaryTaskDefinition"),
        )?.[1];
        const env = (
          canary?.Properties?.ContainerDefinitions as Array<{
            Environment?: Array<{ Name: string; Value: unknown }>;
          }>
        )[0]?.Environment;
        expect(JSON.stringify(env?.find((e) => e.Name === "CANARY_HOST")?.Value)).toContain(
          "http://",
        );
      });
    }
  });

  // Estate consolidation (plan §4.4/§5.5): with useSharedVpc on, compute lands
  // in app2, the public ALB in dmz, and SPS owns no VPC interface/gateway
  // endpoints (it rides its-reciter's; a privateDNS SM endpoint would hijack
  // co-tenant DNS).
  describe("shared VPC placement (useSharedVpc on)", () => {
    // Out-of-band shared SG ids (item-3 G8) — resolveSharedSg reads these config
    // literals when shared, so the template must carry them, not an SSM ref.
    const SHARED_SG = {
      appSgId: "sg-0app0000000000",
      etlSgId: "sg-0etl0000000000",
      albSgId: "sg-0alb0000000000",
    };
    const staging = resolveEnvConfig("staging");
    const { template } = buildAppStack("staging", {
      useSharedVpc: true,
      sharedVpc: { ...staging.sharedVpc, ...SHARED_SG },
    });
    const APP2 = ["subnet-0c6593fb9c9a165c3", "subnet-070cbc242efbddc3c"];
    const DMZ = ["subnet-09a6fab648280ca19", "subnet-0485fefe267b06736"];

    it("places the internal ALB in the app2 subnets", () => {
      const albs = Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer"),
      );
      const internal = albs.find((a) => a.Properties?.Scheme === "internal");
      expect(internal?.Properties?.Subnets).toEqual(
        expect.arrayContaining(APP2),
      );
    });

    it("places the public ALB in the dmz subnets", () => {
      const albs = Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer"),
      );
      const pub = albs.find((a) => a.Properties?.Scheme === "internet-facing");
      expect(pub?.Properties?.Subnets).toEqual(expect.arrayContaining(DMZ));
    });

    it("runs the ECS service in the app2 subnets", () => {
      template.hasResourceProperties("AWS::ECS::Service", {
        NetworkConfiguration: {
          AwsvpcConfiguration: { Subnets: Match.arrayWith(APP2) },
        },
      });
    });

    it("creates no VPC interface/gateway endpoints (rides its-reciter's)", () => {
      template.resourceCountIs("AWS::EC2::VPCEndpoint", 0);
    });

    // The flag-on SG id must come from the cfg.sharedVpc.<tier>SgId literal, not
    // Network's /sps/<env>/net/<tier>-sg-id SSM echo (item-3 §4): a consumer that
    // read the param would depend on Network deploying first, forcing
    // producer-first ordering and re-locking the consumers-first flip.
    it("imports SGs from the sharedVpc config literal, not Network's SSM param", () => {
      const sv = resolveEnvConfig("staging").sharedVpc;
      const json = JSON.stringify(
        buildAppStack("staging", {
          useSharedVpc: true,
          sharedVpc: {
            ...sv,
            appSgId: "sg-0app",
            etlSgId: "sg-0etl",
            albSgId: "sg-0alb",
          },
        }).template.toJSON(),
      );
      expect(json).toContain("sg-0app");
      expect(json).not.toContain("/sps/staging/net/app-sg-id");
      expect(json).not.toContain("/sps/staging/net/etl-sg-id");
      expect(json).not.toContain("/sps/staging/net/alb-sg-id");
    });

    // G15-a: the ALBs + TGs are VPC-coupled, so the flip REPLACES them; a fixed
    // physical name blocks CFN create-before-delete. Under shared they auto-name.
    it("auto-generates ALB + target-group names under shared VPC (G15-a)", () => {
      for (const alb of Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer"),
      )) {
        expect(alb.Properties?.Name).toBeUndefined();
      }
      for (const tg of Object.values(
        template.findResources("AWS::ElasticLoadBalancingV2::TargetGroup"),
      )) {
        expect(tg.Properties?.Name).toBeUndefined();
      }
    });
  });

  describe("prod", () => {
    // Pin flag-off so this block keeps covering the STANDALONE-VPC app topology
    // (env-prefixed ALB names, own VPC endpoints). Prod's cutover shared-VPC
    // synth (auto-named ALBs, no endpoints) is covered by the staging (flag-on)
    // block + the regenerated snapshot + the pre-deploy cdk diff.
    const { template } = buildAppStack("prod", { useSharedVpc: false });

    /** Inline IAM policies attached to the app TASK role (not the exec role). */
    function findTaskRolePolicies() {
      return Object.values(template.findResources("AWS::IAM::Policy")).filter((p) => {
        const roles = p.Properties?.Roles as Array<{ Ref?: string }> | undefined;
        return roles?.some(
          (r) =>
            typeof r.Ref === "string" &&
            r.Ref.includes("TaskRole") &&
            !r.Ref.includes("TaskExecutionRole"),
        );
      });
    }

    /** The `app` container's environment as a name -> value map. */
    function appContainerEnv(): Map<string, string | undefined> {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-prod",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      return new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
    }

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    describe("Resource counts (the plan's § Acceptance criteria)", () => {
      it("creates exactly three ECR repositories (app + ETL + bulk-data-rule), one ECS cluster, five task definitions, one ECS service", () => {
        // App image repo + the dedicated ETL batch-image repo (#454) + the
        // bulk-data-rule pipeline image repo (containerization design, 2026-08-14).
        template.resourceCountIs("AWS::ECR::Repository", 3);
        template.resourceCountIs("AWS::ECS::Cluster", 1);
        // app + migrate + db-bootstrap (#493) + verify-grants (ADR-009) +
        // search-eval canary (#1444).
        template.resourceCountIs("AWS::ECS::TaskDefinition", 5);
        template.resourceCountIs("AWS::ECS::Service", 1);
      });

      it("creates two ALBs (one internet-facing, one internal), two target groups (one per ALB, #431 blocker #6), two listeners (internal :80 + public :443 origin guard, #1507; public :80 retired)", () => {
        template.resourceCountIs(
          "AWS::ElasticLoadBalancingV2::LoadBalancer",
          2,
        );
        template.resourceCountIs(
          "AWS::ElasticLoadBalancingV2::TargetGroup",
          2,
        );
        template.resourceCountIs("AWS::ElasticLoadBalancingV2::Listener", 2);

        const lbs = template.findResources(
          "AWS::ElasticLoadBalancingV2::LoadBalancer",
        );
        const schemes = Object.values(lbs)
          .map((r) => r.Properties?.Scheme as string | undefined)
          .sort();
        expect(schemes).toEqual(["internal", "internet-facing"]);
      });

      it("creates the four task-side IAM roles plus the GitHub Actions OIDC deploy role", () => {
        // Match by role name rather than raw count: in the owner env the OIDC
        // provider custom resource adds its own Lambda execution role, and any
        // env may carry other framework-generated roles. prod imports the
        // provider (issue #491) so has no such custom-resource role, but the
        // name-based assertion holds either way. The deploy execution role
        // (sps-deploy-exec, ADR-009) is the third task-side role; the
        // search-eval canary execution role (#1444) -- deliberately separate
        // from sps-deploy-exec so it never gains DB DSN access -- is the fourth.
        const roles = template.findResources("AWS::IAM::Role");
        const roleNames = Object.values(roles)
          .map((r) => r.Properties?.RoleName as string | undefined)
          .filter((n): n is string => typeof n === "string")
          .sort();
        expect(roleNames).toEqual(
          [
            "sps-deploy-prod",
            "sps-deploy-exec-prod",
            "sps-search-eval-canary-exec-prod",
            "sps-task-exec-prod",
            "sps-task-prod",
          ].sort(),
        );
      });

      it("imports the account-scoped OIDC provider rather than creating it (#491)", () => {
        // prod is not the provider owner (staging is), so it must NOT create a
        // second account-scoped provider -- that fails deploy with
        // EntityAlreadyExistsException. It imports the deterministic ARN, so no
        // Custom::AWSCDKOpenIdConnectProvider resource is synthesized and the
        // deploy role federates directly to the well-known provider ARN.
        template.resourceCountIs("Custom::AWSCDKOpenIdConnectProvider", 0);
        const roles = template.findResources("AWS::IAM::Role");
        const deployRole = Object.values(roles).find(
          (r) => r.Properties?.RoleName === "sps-deploy-prod",
        );
        const federated = (
          deployRole?.Properties?.AssumeRolePolicyDocument as {
            Statement?: Array<{ Principal?: { Federated?: unknown } }>;
          }
        )?.Statement?.[0]?.Principal?.Federated;
        expect(federated).toBe(
          `arn:aws:iam::${TEST_ACCOUNT}:oidc-provider/token.actions.githubusercontent.com`,
        );
      });

      it("creates one VPC interface endpoint (secretsmanager) and one S3 gateway endpoint", () => {
        const endpoints = template.findResources("AWS::EC2::VPCEndpoint");
        const types = Object.values(endpoints)
          .map((r) => r.Properties?.VpcEndpointType as string | undefined)
          .sort();
        // One Interface + one Gateway.
        expect(types.filter((t) => t === "Interface")).toHaveLength(1);
        expect(types.filter((t) => t === "Gateway")).toHaveLength(1);
      });

      it("the interface-endpoint SG admits :443 from the app + ETL SGs (load-bearing for the #493 seeder)", () => {
        // Private DNS routes every in-VPC Secrets Manager call to this endpoint,
        // so a Lambda can only reach SM if its SG is admitted here on 443. The
        // #493 db-bootstrap seeder (DataStack) reuses the ETL SG precisely
        // because of this ingress -- and it cannot be given a dedicated SG, as
        // this endpoint SG lives downstream of DataStack and could not bless it.
        // If either rule is dropped, the seeder silently hangs on master read.
        const descriptions: string[] = [];
        for (const sg of Object.values(
          template.findResources("AWS::EC2::SecurityGroup"),
        )) {
          for (const r of (sg.Properties?.SecurityGroupIngress ?? []) as Array<
            Record<string, unknown>
          >) {
            if (r.FromPort === 443 && r.ToPort === 443)
              descriptions.push(String(r.Description));
          }
        }
        for (const r of Object.values(
          template.findResources("AWS::EC2::SecurityGroupIngress"),
        )) {
          const p = r.Properties ?? {};
          if (p.FromPort === 443 && p.ToPort === 443)
            descriptions.push(String(p.Description));
        }
        expect(
          descriptions.some((d) => d.includes("App SG to interface endpoints")),
        ).toBe(true);
        expect(
          descriptions.some((d) => d.includes("ETL SG to interface endpoints")),
        ).toBe(true);
      });

      it("emits no VPC endpoint with a `.es` service name (deploy-only-validation guard, #429)", () => {
        // CFN only validates VPC endpoint ServiceName strings against the
        // regional service catalog at deploy time. `com.amazonaws.<region>.es`
        // does not exist (the managed OpenSearch control-plane service is
        // `aos`), so an `es` endpoint synths cleanly and then fails the
        // stack create. Asserted at synth time so the pattern can't recur.
        //
        // Interface endpoints emit ServiceName as a literal string
        // (`com.amazonaws.us-east-1.<svc>`) because the L2 helper resolves
        // it at synth time; the L1 gateway endpoint constructs ServiceName
        // via Fn::Join against `AWS::Region`, so its match has to walk the
        // serialized intrinsic instead of a bare regex.
        template.resourcePropertiesCountIs(
          "AWS::EC2::VPCEndpoint",
          { ServiceName: Match.stringLikeRegexp("\\.es$") },
          0,
        );
        template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
          ServiceName: Match.stringLikeRegexp("\\.secretsmanager$"),
        });
        const endpoints = template.findResources("AWS::EC2::VPCEndpoint");
        const gatewayEndpoints = Object.values(endpoints).filter(
          (r) => r.Properties?.VpcEndpointType === "Gateway",
        );
        expect(gatewayEndpoints).toHaveLength(1);
        expect(JSON.stringify(gatewayEndpoints[0]?.Properties?.ServiceName))
          .toMatch(/\.s3"\s*\]/);
      });

      it("creates exactly six CloudWatch log groups (app + migrate + db-bootstrap + verify-grants + search-eval canary + otel-collector sidecar)", () => {
        template.resourceCountIs("AWS::Logs::LogGroup", 6);
        const groups = template.findResources("AWS::Logs::LogGroup");
        const names = Object.values(groups)
          .map((r) => r.Properties?.LogGroupName as string | undefined)
          .sort();
        expect(names).toEqual([
          "/aws/ecs/sps-app-prod",
          "/aws/ecs/sps-db-bootstrap-prod",
          "/aws/ecs/sps-migrate-prod",
          "/aws/ecs/sps-otel-prod",
          "/aws/ecs/sps-search-eval-canary-prod",
          "/aws/ecs/sps-verify-grants-prod",
        ]);
      });
    });

    describe("ECR repository", () => {
      it("uses an env-prefixed name with image-scan-on-push", () => {
        template.hasResourceProperties("AWS::ECR::Repository", {
          RepositoryName: "scholars-app-prod",
          ImageScanningConfiguration: { ScanOnPush: true },
        });
      });

      it("provisions a separate ETL batch-image repo (scholars-etl-<env>) with image-scan-on-push (#454)", () => {
        template.hasResourceProperties("AWS::ECR::Repository", {
          RepositoryName: "scholars-etl-prod",
          ImageScanningConfiguration: { ScanOnPush: true },
        });
      });

      it("attaches a lifecycle policy that keeps the last 30 tagged images and expires untagged after 7 days", () => {
        const repos = template.findResources("AWS::ECR::Repository");
        const policyText = Object.values(repos)[0]?.Properties
          ?.LifecyclePolicy?.LifecyclePolicyText as string | undefined;
        expect(typeof policyText).toBe("string");
        const policy = JSON.parse(policyText ?? "{}") as {
          rules?: Array<Record<string, unknown>>;
        };
        const tagged = policy.rules?.find(
          (r) =>
            (r.selection as { tagStatus?: string } | undefined)?.tagStatus ===
            "tagged",
        );
        const untagged = policy.rules?.find(
          (r) =>
            (r.selection as { tagStatus?: string } | undefined)?.tagStatus ===
            "untagged",
        );
        expect(tagged).toBeDefined();
        expect(untagged).toBeDefined();
        expect(
          (tagged?.selection as { countNumber?: number })?.countNumber,
        ).toBe(30);
        expect(
          (untagged?.selection as { countNumber?: number })?.countNumber,
        ).toBe(7);
      });
    });

    describe("ECS service + cluster", () => {
      it("enables Container Insights on the cluster", () => {
        template.hasResourceProperties("AWS::ECS::Cluster", {
          ClusterName: "sps-cluster-prod",
          ClusterSettings: Match.arrayWith([
            Match.objectLike({
              Name: "containerInsights",
              // CDK serializes ContainerInsightsV2.ENABLED as the string
              // "enhanced" -- the new v2 form covers the legacy
              // ContainerInsights=enabled metric set plus the v2 perf
              // signals. Asserted via stringLikeRegexp so the test
              // survives a CDK rename without churn.
              Value: Match.stringLikeRegexp("enabled|enhanced"),
            }),
          ]),
        });
      });

      it("runs Fargate with desiredCount=4 (prod) and circuit-breaker rollback enabled (ADR-004)", () => {
        template.hasResourceProperties("AWS::ECS::Service", {
          ServiceName: "sps-app-prod",
          LaunchType: "FARGATE",
          DesiredCount: 4,
          DeploymentConfiguration: Match.objectLike({
            MinimumHealthyPercent: 100,
            MaximumPercent: 200,
            DeploymentCircuitBreaker: { Enable: true, Rollback: true },
          }),
        });
      });

      it("attaches one application-autoscaling target on the ECS DesiredCount dimension, min=appDesiredCount(4) / max=appMaxCount(8) (#596)", () => {
        template.resourceCountIs(
          "AWS::ApplicationAutoScaling::ScalableTarget",
          1,
        );
        template.hasResourceProperties(
          "AWS::ApplicationAutoScaling::ScalableTarget",
          {
            ServiceNamespace: "ecs",
            ScalableDimension: "ecs:service:DesiredCount",
            MinCapacity: 4,
            MaxCapacity: 8,
          },
        );
      });

      it("scales on CPU (60%) and ALB request-count (1000/target) — both target-tracking, scale-out 60s / scale-in 300s (#596)", () => {
        // Two policies, both target-tracking, on the single scalable target.
        template.resourceCountIs(
          "AWS::ApplicationAutoScaling::ScalingPolicy",
          2,
        );
        template.hasResourceProperties(
          "AWS::ApplicationAutoScaling::ScalingPolicy",
          {
            PolicyType: "TargetTrackingScaling",
            TargetTrackingScalingPolicyConfiguration: Match.objectLike({
              PredefinedMetricSpecification: {
                PredefinedMetricType: "ECSServiceAverageCPUUtilization",
              },
              TargetValue: 60,
              ScaleOutCooldown: 60,
              ScaleInCooldown: 300,
            }),
          },
        );
        template.hasResourceProperties(
          "AWS::ApplicationAutoScaling::ScalingPolicy",
          {
            PolicyType: "TargetTrackingScaling",
            TargetTrackingScalingPolicyConfiguration: Match.objectLike({
              // ResourceLabel binds to the PUBLIC target group (origin-
              // forwarded traffic). Its value is a synth-time Fn::Join over
              // the LB + TG full names, so assert only the metric type +
              // target here, not the label internals.
              PredefinedMetricSpecification: Match.objectLike({
                PredefinedMetricType: "ALBRequestCountPerTarget",
              }),
              TargetValue: 1000,
              ScaleOutCooldown: 60,
              ScaleInCooldown: 300,
            }),
          },
        );
      });

      it("uses an env-config-valid Fargate (cpu, memory) pair on both task definitions", () => {
        // L2 helper accepts invalid (cpu, memory) combinations; AWS rejects
        // them only at run time. Lock the allowlist at synth time.
        const valid: ReadonlySet<string> = new Set([
          "256:512",
          "256:1024",
          "256:2048",
          "512:1024",
          "512:2048",
          "512:3072",
          "512:4096",
          "1024:2048",
          "1024:3072",
          "1024:4096",
          "1024:5120",
          "1024:6144",
          "1024:7168",
          "1024:8192",
          "2048:4096",
          "2048:5120",
          "2048:6144",
          "2048:7168",
          "2048:8192",
          "2048:16384",
          "4096:8192",
          "4096:16384",
          "4096:30720",
        ]);
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        for (const [id, resource] of Object.entries(taskDefs)) {
          const cpu = resource.Properties?.Cpu as string | undefined;
          const memory = resource.Properties?.Memory as string | undefined;
          const pair = `${cpu}:${memory}`;
          expect({ id, pair, ok: valid.has(pair) }).toEqual({
            id,
            pair,
            ok: true,
          });
        }
      });

      it("the ECS service DependsOn list includes both ALB listeners and the public origin-verify rule (#431 blocker #4)", () => {
        // CFN dependency-class fix: because the service is L1-attached to
        // the target group via `cfnService.loadBalancers`, CDK does NOT
        // auto-infer that the service must wait for the listeners that
        // bind the TG to a load balancer. Without an explicit DependsOn,
        // CFN parallel-creates the service with the listeners and AWS
        // rejects RegisterTargets with "target group does not have an
        // associated load balancer." Every resource that establishes a
        // TG <-> LB association must be a service dependency.
        const services = template.findResources("AWS::ECS::Service");
        const ids = Object.keys(services);
        expect(ids).toHaveLength(1);
        const dependsOn = (services[ids[0]!]?.DependsOn ?? []) as string[];
        // Internal listener (associates TG via DefaultActions).
        expect(dependsOn.some((d) => d.startsWith("InternalAlbInternalHttpListener"))).toBe(true);
        // The retired public :80 listener + its rule are gone from DependsOn
        // (both envs seed the HTTPS origin leg). Exact-prefix regex: a bare
        // startsWith("OriginVerifiedForward") would also match the :443 rule.
        expect(dependsOn.some((d) => /^PublicAlbPublicHttpListener[0-9A-F]{8}$/.test(d))).toBe(
          false,
        );
        expect(dependsOn.some((d) => /^OriginVerifiedForward[0-9A-F]{8}$/.test(d))).toBe(false);
        // #1938: the :443 listener + its forward rule are now the ONLY public
        // TG association, so the service must wait on them.
        expect(dependsOn.some((d) => /^PublicAlbPublicHttpsListener[0-9A-F]{8}$/.test(d))).toBe(
          true,
        );
        expect(dependsOn.some((d) => /^OriginVerifiedForwardHttps[0-9A-F]{8}$/.test(d))).toBe(true);
      });

      it("wires the ECS service to BOTH target groups via the loadBalancers mapping (manual L1 attach)", () => {
        // The L2 attachToApplicationTargetGroup helper auto-establishes SG
        // ingress rules from each ALB SG -- with the internal ALB's SG in
        // AppStack and the app SG in NetworkStack that closes a cycle.
        // The manual L1 attach skips the auto-wire and registers the
        // running app container with both TGs (one per ALB after the
        // #431 blocker #6 split).
        const services = template.findResources("AWS::ECS::Service");
        const ids = Object.keys(services);
        expect(ids).toHaveLength(1);
        const lbs = services[ids[0]!]?.Properties?.LoadBalancers as
          | Array<Record<string, unknown>>
          | undefined;
        expect(lbs).toHaveLength(2);
        for (const lb of lbs ?? []) {
          expect(lb.ContainerName).toBe("app");
          expect(lb.ContainerPort).toBe(3000);
          expect(lb.TargetGroupArn).toBeDefined();
        }
      });
    });

    describe("Task definitions", () => {
      it("the app task definition exposes container port 3000 and wires all six secrets", () => {
        template.hasResourceProperties("AWS::ECS::TaskDefinition", {
          Family: "sps-app-prod",
          NetworkMode: "awsvpc",
          RequiresCompatibilities: ["FARGATE"],
          ContainerDefinitions: Match.arrayWith([
            Match.objectLike({
              Name: "app",
              PortMappings: Match.arrayWith([
                Match.objectLike({ ContainerPort: 3000, Protocol: "tcp" }),
              ]),
              Environment: Match.arrayWith([
                Match.objectLike({ Name: "NODE_ENV", Value: "production" }),
                Match.objectLike({ Name: "PORT", Value: "3000" }),
              ]),
              Secrets: Match.arrayWith([
                Match.objectLike({ Name: "DATABASE_URL" }),
                Match.objectLike({ Name: "DATABASE_URL_RO" }),
                Match.objectLike({ Name: "OPENSEARCH_USER" }),
                Match.objectLike({ Name: "OPENSEARCH_PASS" }),
                // #447 -- renamed from REVALIDATE_TOKEN; the readers expect
                // SCHOLARS_REVALIDATE_TOKEN.
                Match.objectLike({ Name: "SCHOLARS_REVALIDATE_TOKEN" }),
                // #100 -- iron-session key; the /edit gate + SAML callback
                // 500 without it.
                Match.objectLike({ Name: "SESSION_COOKIE_SECRET" }),
                Match.objectLike({ Name: "SAML_SP_PRIVATE_KEY" }),
                // #466 -- the IdP signing cert is a secret (rotatable trust
                // anchor), not an env var.
                Match.objectLike({ Name: "SAML_IDP_CERT" }),
                // #466 -- the SP public cert, required for metadata generation
                // once the SP private key is configured.
                Match.objectLike({ Name: "SAML_SP_CERT" }),
              ]),
            }),
          ]),
        });
      });

      // #466 -- the four required SAML_* config vars (plus the optional
      // IdP-issuer + CWID-attribute) must be injected as ENV on the app
      // container. Missing any required one makes getSamlEnv()'s requireEnv
      // throw and every SAML route 503 ("SAML SP is not configured"), killing
      // SP-initiated sign-in. SAML_IDP_CERT is asserted in the secrets test
      // above, not here -- it is the one SAML value injected as a secret.
      it("injects the required SAML_* config env on the app container (#466)", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        expect(appTaskDef).toBeDefined();
        const appContainer = (
          appTaskDef?.Properties?.ContainerDefinitions as
            | Array<{
                Name?: string;
                Environment?: Array<{ Name?: string; Value?: string }>;
              }>
            | undefined
        )?.find((c) => c.Name === "app");
        const envByName = new Map(
          (appContainer?.Environment ?? []).map((e) => [
            e.Name as string,
            e.Value,
          ]),
        );
        // The four requireEnv vars are all present.
        for (const name of [
          "SAML_IDP_SSO_URL",
          "SAML_SP_ENTITY_ID",
          "SAML_SP_ACS_URL",
        ]) {
          expect(envByName.has(name)).toBe(true);
        }
        // IdP coordinates are the WCM prod IdP (shared across envs).
        expect(envByName.get("SAML_IDP_ENTITY_ID")).toBe(
          "https://login-proxy.weill.cornell.edu/idp",
        );
        expect(envByName.get("SAML_IDP_SSO_URL")).toBe(
          "https://login-proxy.weill.cornell.edu/idp/profile/SAML2/Redirect/SSO",
        );
        // SP entityID + ACS are the prod host; ACS route is /callback.
        expect(envByName.get("SAML_SP_ENTITY_ID")).toBe(
          "https://scholars.weill.cornell.edu/api/auth/saml/metadata",
        );
        expect(envByName.get("SAML_SP_ACS_URL")).toBe(
          "https://scholars.weill.cornell.edu/api/auth/saml/callback",
        );
        // CWID arrives in a `CWID` attribute, not the NameID.
        expect(envByName.get("SAML_CWID_ATTRIBUTE")).toBe("CWID");
        // Federated (NYP / WCM-Q) logins arrive without `CWID`; the eppn
        // local-part is taken as CWID only for these trusted scopes. nyp.org
        // confirmed from a live assertion; qatar-med.cornell.edu anticipated
        // from WCM-Q's email domain (verify on first WCM-Q login).
        expect(envByName.get("SAML_EPPN_TRUSTED_SCOPES")).toBe(
          "nyp.org,qatar-med.cornell.edu",
        );
      });

      it("the migration task runs prisma migrate deploy under the migrate DSN, never app-rw (ADR-009 Phase 2 / req 1)", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const migrate = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-migrate-prod",
        );
        expect(migrate).toBeDefined();
        const container = (migrate?.Properties?.ContainerDefinitions as
          | Array<Record<string, unknown>>
          | undefined)?.[0];
        expect(container?.EntryPoint).toEqual([
          "node",
          "node_modules/prisma/build/index.js",
          "migrate",
          "deploy",
        ]);
        const secrets = container?.Secrets as
          | Array<{ Name?: string; ValueFrom?: unknown }>
          | undefined;
        const secretNames = secrets?.map((s) => s.Name);
        expect(secretNames).toEqual(["DATABASE_URL"]);
        // req 1 (synth guard): DATABASE_URL MUST resolve to the migrate DSN
        // (scholars/<env>/db/migrate), never app-rw. The cutover is the whole
        // point of Phase 2 -- migrations run as sps_migrate, not app_rw.
        const valueFrom = JSON.stringify(
          secrets?.find((s) => s.Name === "DATABASE_URL")?.ValueFrom,
        );
        expect(valueFrom).toContain("db/migrate");
        expect(valueFrom).not.toContain("db/app-rw");
      });

      it("the db-bootstrap task runs the tsx runner on the ETL image with both DSNs (#493)", () => {
        // Synth-time guard (deploy-only-validation pattern): the audit-bootstrap
        // task must run scripts/db-bootstrap.ts (the ETL image is the only one
        // with tsx + the source tree + the mariadb client), and inject exactly
        // its least-priv login plus the app-rw DSN it reads to resolve the
        // grantee -- nothing more.
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const bootstrap = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-db-bootstrap-prod",
        );
        expect(bootstrap).toBeDefined();
        const container = (bootstrap?.Properties?.ContainerDefinitions as
          | Array<Record<string, unknown>>
          | undefined)?.[0];
        expect(container?.Name).toBe("db-bootstrap");
        expect(container?.EntryPoint).toEqual(["npx", "tsx", "scripts/db-bootstrap.ts"]);
        // Image comes from the ETL repo, not the app repo. The Image is a
        // Join over the ETL repo URI; assert the ETL repo logical id appears.
        expect(JSON.stringify(container?.Image)).toMatch(/EtlEcrRepository/);
        const secretNames = (
          container?.Secrets as Array<{ Name?: string }> | undefined
        )
          ?.map((s) => s.Name)
          .sort();
        expect(secretNames).toEqual(["APP_RW_DSN", "BOOTSTRAP_DSN"]);
        // Grants the audit INSERT to `'app_rw'@'%'` on prod -- prod's app user
        // is host-pattern `%` (the per-env appRwGranteeHost; #493 staging fix).
        const envByName = new Map(
          (
            (container?.Environment as
              | Array<{ Name?: string; Value?: string }>
              | undefined) ?? []
          ).map((e) => [e.Name, e.Value]),
        );
        expect(envByName.get("GRANTEE_HOST")).toBe("%");
      });

      it("the verify-grants task runs the tsx verify on the ETL image with all four role DSNs (ADR-009 Phase 2)", () => {
        // Synth-time guard (deploy-only-validation pattern): the grant-equality
        // verify runs scripts/verify-db-grants.ts on the ETL image (the only one
        // with tsx + source + the mariadb client), connects AS each role, and so
        // must inject each role's own DSN. Phase 2 adds sps_migrate; the injected
        // DSNs must cover exactly the roles in VERIFY_ROLES (no silent skip).
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const verify = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-verify-grants-prod",
        );
        expect(verify).toBeDefined();
        const container = (verify?.Properties?.ContainerDefinitions as
          | Array<Record<string, unknown>>
          | undefined)?.[0];
        expect(container?.Name).toBe("verify-grants");
        expect(container?.EntryPoint).toEqual(["npx", "tsx", "scripts/verify-db-grants.ts"]);
        // ETL image, not the app image (same Join-over-ETL-repo-URI shape as
        // db-bootstrap).
        expect(JSON.stringify(container?.Image)).toMatch(/EtlEcrRepository/);
        // A DSN per role named in VERIFY_ROLES -- app-ro, app-rw, sps_migrate,
        // sps_bootstrap (Phase 2 adds the migrate DSN).
        const secretNames = (
          container?.Secrets as Array<{ Name?: string }> | undefined
        )
          ?.map((s) => s.Name)
          .sort();
        expect(secretNames).toEqual([
          "APP_RO_DSN",
          "APP_RW_DSN",
          "BOOTSTRAP_DSN",
          "MIGRATE_DSN",
        ]);
        const envByName = new Map(
          (
            (container?.Environment as
              | Array<{ Name?: string; Value?: string }>
              | undefined) ?? []
          ).map((e) => [e.Name, e.Value]),
        );
        expect(envByName.get("VERIFY_ROLES")).toBe(
          "app-ro,app-rw,sps_migrate,sps_bootstrap",
        );
        // No silent skip: one injected DSN per role named in VERIFY_ROLES.
        const verifyRoles = envByName.get("VERIFY_ROLES") ?? "";
        expect(secretNames).toHaveLength(verifyRoles.split(",").length);
      });
    });

    describe("IAM role split (B06)", () => {
      it("the app task-execution role policy lists exactly the thirteen app consumer secret ARNs (ADR-009: no migrate, no bootstrap)", () => {
        // No `*` resource on secretsmanager:* (Phase 1 hard rule).
        // The thirteen ARNs are scholars/prod/db/app-rw, db/app-ro, opensearch/app,
        // revalidate-token, session-cookie-key, the SAML SP private key,
        // etl/reciter (ReciterDB connection for funding/mentoring surfaces),
        // saml/idp-cert (the IdP signing-cert trust anchor, #466),
        // saml-sp/prod/cert (the SP public cert for metadata, #466),
        // newrelic-license-key (the New Relic ingest key for the ADOT
        // collector's otlphttp/newrelic exporter, B24), etl/ed (the
        // read-only WCM Enterprise Directory bind the app injects as
        // SCHOLARS_LDAP_* for the SSO-gated /api/directory/people route,
        // #1592/#1595), and directory/cornell-ithaca-ldap (the read-only
        // Cornell (Ithaca) LDAP bind the app injects as SCHOLARS_CORNELL_LDAP_*
        // for the dark Cornell directory surfaces, #2519 PR 3), and orcid-api
        // (the ORCID Connect client, #3115). ADR-009 moved
        // db/bootstrap to the deploy execution role and keeps db/migrate off
        // this role entirely (req 4).
        const policies = template.findResources("AWS::IAM::Policy");
        const execPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("TaskExecutionRole"),
          );
        });
        expect(execPolicy).toBeDefined();
        const statements = execPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const secretsStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("secretsmanager:GetSecretValue")
            : action === "secretsmanager:GetSecretValue";
        });
        expect(secretsStmt).toBeDefined();
        const resourceList = Array.isArray(secretsStmt?.Resource)
          ? (secretsStmt?.Resource as unknown[])
          : [secretsStmt?.Resource];
        expect(resourceList).toHaveLength(13);
        // No `*` ever appears in the resource list.
        for (const r of resourceList) {
          expect(JSON.stringify(r)).not.toMatch(/^"\*"$/);
        }
      });

      it("the deploy execution role can read exactly the four deploy DSNs -- app-ro, app-rw, bootstrap, migrate (ADR-009)", () => {
        // The parallel deploy-time execution role (migrate / verify-grants /
        // db-bootstrap). Its GetSecretValue resource list is exactly these four;
        // the migrate DSN lives here and -- per the req-4 test below -- nowhere
        // else.
        const policies = template.findResources("AWS::IAM::Policy");
        const deployExecPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" && r.Ref.includes("DeployExecutionRole"),
          );
        });
        expect(deployExecPolicy).toBeDefined();
        const statements = deployExecPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const secretsStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("secretsmanager:GetSecretValue")
            : action === "secretsmanager:GetSecretValue";
        });
        expect(secretsStmt).toBeDefined();
        const resourceList = Array.isArray(secretsStmt?.Resource)
          ? (secretsStmt?.Resource as unknown[])
          : [secretsStmt?.Resource];
        expect(resourceList).toHaveLength(4);
        const serialized = JSON.stringify(resourceList);
        expect(serialized).toContain("db/migrate");
        expect(serialized).toContain("db/bootstrap");
        expect(serialized).toContain("db/app-rw");
        expect(serialized).toContain("db/app-ro");
      });

      it("the migrate DSN is readable ONLY by the deploy execution role, never the app role (ADR-009 req 4)", () => {
        // The DDL-capable migrate credential must be unreachable from the 24/7,
        // internet-adjacent app task -- not even GetSecretValue on it. A runtime
        // compromise of the app process cannot read it. (Positive half -- it IS
        // on the deploy role -- is asserted above; this is the negative half.)
        const policies = template.findResources("AWS::IAM::Policy");
        const appExecPolicies = Object.values(policies).filter((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("TaskExecutionRole"),
          );
        });
        expect(appExecPolicies.length).toBeGreaterThan(0);
        for (const policy of appExecPolicies) {
          const serialized = JSON.stringify(policy.Properties?.PolicyDocument);
          expect(serialized).not.toContain("db/migrate");
        }
        // Belt-and-suspenders on the task def itself: the app TASK never injects
        // the migrate DSN as a container secret, on any container.
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const app = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        const containers = (app?.Properties?.ContainerDefinitions ??
          []) as Array<{ Secrets?: Array<{ ValueFrom?: unknown }> }>;
        for (const c of containers) {
          for (const s of c.Secrets ?? []) {
            expect(JSON.stringify(s.ValueFrom)).not.toContain("db/migrate");
          }
        }
      });

      it("the deploy execution role policy uses `*` only on ecr:GetAuthorizationToken (ADR-009)", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployExecPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" && r.Ref.includes("DeployExecutionRole"),
          );
        });
        expect(deployExecPolicy).toBeDefined();
        const statements = deployExecPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        for (const stmt of statements ?? []) {
          const action = stmt.Action as string | string[];
          const resource = stmt.Resource as unknown;
          const isAuthOnly = Array.isArray(action)
            ? action.length === 1 && action[0] === "ecr:GetAuthorizationToken"
            : action === "ecr:GetAuthorizationToken";
          if (isAuthOnly) {
            continue;
          }
          const list = Array.isArray(resource) ? resource : [resource];
          for (const r of list) {
            expect(r).not.toBe("*");
          }
        }
      });

      it("the task role policy contains zero secretsmanager:* actions (runtime identity must not read secrets)", () => {
        // Application secrets are injected by ECS at task-start via the
        // EXECUTION role. The task role -- the role the running app
        // assumes -- must never be in a position to pull a fresh secret
        // value at runtime.
        const policies = template.findResources("AWS::IAM::Policy");
        const taskRolePolicies = Object.values(policies).filter((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" &&
              r.Ref.includes("TaskRole") &&
              !r.Ref.includes("TaskExecutionRole"),
          );
        });
        // Whatever policies are attached to the task role (X-Ray, SES, ...),
        // NONE may carry a secretsmanager action -- the running app must never
        // be able to pull a fresh secret value. Catches a secrets:* smuggle
        // before the PR lands.
        for (const policy of taskRolePolicies) {
          const serialized = JSON.stringify(policy.Properties?.PolicyDocument);
          expect(serialized).not.toMatch(/secretsmanager:/);
        }
      });

      it("the OIDC deploy role admits only the SPS repo via sub-claim StringLike", () => {
        const roles = template.findResources("AWS::IAM::Role");
        const deployRole = Object.values(roles).find(
          (r) => r.Properties?.RoleName === "sps-deploy-prod",
        );
        expect(deployRole).toBeDefined();
        const statements = deployRole?.Properties?.AssumeRolePolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const subClaim = statements?.[0]?.Condition as
          | { StringLike?: Record<string, string> }
          | undefined;
        const sub =
          subClaim?.StringLike?.["token.actions.githubusercontent.com:sub"];
        // Prod admits the `prod` GitHub Environment subject (deploy.yml's prod
        // job runs with `environment: prod`, so GitHub mints an environment-
        // scoped sub, not a ref-scoped one). The master pin lives in the prod
        // Environment's branch policy + deploy.yml's non-master guard.
        expect(sub).toBe(
          "repo:wcmc-its/Scholars-Profile-System:environment:prod",
        );
      });

      it("the OIDC deploy role policy contains no `*` Resource (every action is scoped)", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("DeployRole"),
          );
        });
        expect(deployPolicy).toBeDefined();
        const statements = deployPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        // Three statements are allowed to use Resource=*, all AWS-mandated
        // (none of these actions support resource-level ARN scoping):
        // - ecr:GetAuthorizationToken, account-scoped at the API level.
        // - ecs:DescribeTaskDefinition / ecs:RegisterTaskDefinition (#2121)
        //   -- confirmed empirically: an ARN-scoped grant AccessDenied'd in
        //   a live staging dry run of the pinned-revision deploy flow.
        // - states:ListStateMachines (#1987), which has no resource type.
        // Everything else must be a concrete ARN (or Fn::Join/Ref pointing
        // at one).
        const wildcardExemptActionSets = [
          ["ecr:GetAuthorizationToken"],
          ["ecs:DescribeTaskDefinition", "ecs:RegisterTaskDefinition"],
          ["states:ListStateMachines"],
        ];
        for (const stmt of statements ?? []) {
          const action = stmt.Action as string | string[];
          const resource = stmt.Resource as unknown;
          const actionList = Array.isArray(action) ? action : [action];
          const isWildcardExempt = wildcardExemptActionSets.some(
            (set) =>
              actionList.length === set.length &&
              set.every((a) => actionList.includes(a)),
          );
          if (isWildcardExempt) {
            continue;
          }
          // Walk the resource value; assert no bare `"*"` literal.
          const serialized = JSON.stringify(resource);
          expect(serialized).not.toMatch(/^"\*"$/);
        }
      });

      // The deploy workflow (deploy.yml) reads AppStack outputs via
      // `cloudformation:DescribeStacks` and pushes to both image repos.
      // Both grants were missing before #460, so the workflow could not
      // run end-to-end.
      const findDeployStatements = () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("DeployRole"),
          );
        });
        expect(deployPolicy).toBeDefined();
        return (deployPolicy?.Properties?.PolicyDocument?.Statement ??
          []) as Array<Record<string, unknown>>;
      };

      it("the OIDC deploy role can DescribeStacks on the AppStack + EdgeStack only (#460 / #700)", () => {
        const statements = findDeployStatements();
        const cfn = statements.find((stmt) => {
          const action = stmt.Action as string | string[];
          return Array.isArray(action)
            ? action.includes("cloudformation:DescribeStacks")
            : action === "cloudformation:DescribeStacks";
        });
        expect(cfn).toBeDefined();
        const serialized = JSON.stringify(cfn?.Resource);
        // Scoped to the two stacks the workflow reads outputs from, not `*`:
        // Sps-App-<env> (ECR/cluster/service/task families) and Sps-Edge-<env>
        // (StaticAssetsBucketName for the #700 static-asset sync).
        expect(serialized).not.toMatch(/^"\*"$/);
        expect(serialized).toContain("stack/Sps-App-prod/*");
        expect(serialized).toContain("stack/Sps-Edge-prod/*");
      });

      it("the OIDC deploy role can describe only this env's scholars-* state machines (#1987 ETL drift report)", () => {
        const statements = findDeployStatements();
        const describe = statements.find((stmt) => stmt.Action === "states:DescribeStateMachine");
        expect(describe).toBeDefined();
        const serialized = JSON.stringify(describe?.Resource);
        expect(serialized).not.toMatch(/^"\*"$/);
        expect(serialized).toContain(":stateMachine:scholars-*-prod");
        // read-only: no states action that starts, stops or edits a machine
        const statesActions = statements.flatMap((stmt) => {
          const action = stmt.Action as string | string[];
          return (Array.isArray(action) ? action : [action]).filter((a) => a.startsWith("states:"));
        });
        expect(statesActions.sort()).toEqual(["states:DescribeStateMachine", "states:ListStateMachines"]);
      });

      it("the OIDC deploy role can push to both the app and ETL ECR repos (#460/#454)", () => {
        const statements = findDeployStatements();
        const push = statements.find((stmt) => {
          const action = stmt.Action as string | string[];
          return Array.isArray(action) && action.includes("ecr:PutImage");
        });
        expect(push).toBeDefined();
        const serialized = JSON.stringify(push?.Resource);
        expect(serialized).toContain("EcrRepository");
        expect(serialized).toContain("EtlEcrRepository");
      });

      it("the OIDC deploy role can RunTask on the migrate, db-bootstrap, verify-grants and search-eval-canary families (#493 / ADR-009 / #1444)", () => {
        // The workflow runs db-bootstrap -> verify-grants -> migrate -> (roll)
        // -> search-eval canary; the deploy role must be scoped to all four
        // task-definition families and no broader `*`.
        const statements = findDeployStatements();
        const runTask = statements.find((stmt) => {
          const action = stmt.Action as string | string[];
          return Array.isArray(action)
            ? action.includes("ecs:RunTask")
            : action === "ecs:RunTask";
        });
        expect(runTask).toBeDefined();
        const serialized = JSON.stringify(runTask?.Resource);
        expect(serialized).not.toMatch(/^"\*"$/);
        expect(serialized).toContain("sps-migrate-prod:*");
        expect(serialized).toContain("sps-db-bootstrap-prod:*");
        expect(serialized).toContain("sps-verify-grants-prod:*");
        expect(serialized).toContain("sps-search-eval-canary-prod:*");
      });

      it("the search-eval canary execution role can read exactly ONE secret -- the origin-verify shared secret, never a DB DSN (#1444)", () => {
        // Deliberately NOT on deployTaskExecutionRole (asserted elsewhere to
        // read exactly the four DB DSNs) -- its own dedicated role, scoped to
        // exactly the one secret it needs.
        const policies = template.findResources("AWS::IAM::Policy");
        const canaryExecPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" &&
              r.Ref.includes("SearchEvalCanaryExecutionRole"),
          );
        });
        expect(canaryExecPolicy).toBeDefined();
        const statements = canaryExecPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const secretsStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("secretsmanager:GetSecretValue")
            : action === "secretsmanager:GetSecretValue";
        });
        expect(secretsStmt).toBeDefined();
        const resourceList = Array.isArray(secretsStmt?.Resource)
          ? (secretsStmt?.Resource as unknown[])
          : [secretsStmt?.Resource];
        expect(resourceList).toHaveLength(1);
        const serialized = JSON.stringify(resourceList);
        expect(serialized).toContain("edge/origin-shared-secret");
        expect(serialized).not.toContain("db/migrate");
        expect(serialized).not.toContain("db/bootstrap");
        expect(serialized).not.toContain("db/app-rw");
        expect(serialized).not.toContain("db/app-ro");
      });

      it("the canary reads the origin secret by NAME via the SSM reference path, never a partial Secrets Manager ARN (#3021)", () => {
        // A partial ARN of a secret named "...-secret" is parsed as a complete
        // ARN with suffix "secret", so the canary could never start.
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const canary = Object.entries(taskDefs).find(([id]) =>
          id.startsWith("SearchEvalCanaryTaskDefinition"),
        )?.[1];
        const secrets = (canary?.Properties?.ContainerDefinitions as Array<{
          Secrets?: Array<{ Name: string; ValueFrom: unknown }>;
        }>)[0].Secrets;
        const ref = JSON.stringify(
          secrets?.find((x) => x.Name === "CANARY_ORIGIN_VERIFY")?.ValueFrom,
        );
        expect(ref).toContain(
          ":parameter/aws/reference/secretsmanager/scholars/prod/edge/origin-shared-secret",
        );
        expect(ref).not.toContain(":secretsmanager:");

        const policies = template.findResources("AWS::IAM::Policy");
        const execPolicy = JSON.stringify(
          Object.values(policies).find((p) =>
            (p.Properties?.Roles as Array<{ Ref?: string }> | undefined)?.some(
              (r) => r.Ref?.includes("SearchEvalCanaryExecutionRole"),
            ),
          ),
        );
        expect(execPolicy).toContain("ssm:GetParameters");
        expect(execPolicy).toContain(
          "parameter/aws/reference/secretsmanager/scholars/prod/edge/origin-shared-secret",
        );
        expect(execPolicy).toContain("edge/origin-shared-secret-??????");
      });

      it("the deploy role's iam:PassRole covers the search-eval canary execution role (#1444)", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("DeployRole"),
          );
        });
        const statements = deployPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const passRoleStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("iam:PassRole")
            : action === "iam:PassRole";
        });
        expect(passRoleStmt).toBeDefined();
        expect(JSON.stringify(passRoleStmt?.Resource)).toContain(
          "SearchEvalCanaryExecutionRole",
        );
      });

      it("the deploy role's iam:PassRole covers the canary task role and every pinned ETL family's roles (#2144)", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("DeployRole"),
          );
        });
        const statements = deployPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const passRoleStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("iam:PassRole")
            : action === "iam:PassRole";
        });
        const resources = JSON.stringify(passRoleStmt?.Resource);
        expect(resources).toContain("SearchEvalCanaryTaskDefinitionTaskRole");
        for (const roleName of [
          "sps-etl-task-prod",
          "sps-etl-task-exec-prod",
          "sps-etl-sources-task-exec-prod",
          "sps-etl-ldap-task-exec-prod",
          "sps-etl-reciter-api-task-exec-prod",
          "sps-etl-ctsc-task-exec-prod",
          "sps-reconcile-task-prod",
          "sps-reconcile-task-exec-prod",
          "sps-cdn-reconcile-task-prod",
          "sps-cdn-reconcile-task-exec-prod",
        ]) {
          expect(resources).toContain(`:role/${roleName}"`);
        }
      });
    });

    describe("Load balancers + target group", () => {
      it("the public ALB is internet-facing with an env-prefixed name", () => {
        const lbs = template.findResources(
          "AWS::ElasticLoadBalancingV2::LoadBalancer",
        );
        const publicLb = Object.values(lbs).find(
          (r) => r.Properties?.Scheme === "internet-facing",
        );
        expect(publicLb).toBeDefined();
        expect(publicLb?.Properties?.Name).toBe("sps-public-prod");
      });

      it("the internal ALB is scheme=internal with an env-prefixed name", () => {
        const lbs = template.findResources(
          "AWS::ElasticLoadBalancingV2::LoadBalancer",
        );
        const internalLb = Object.values(lbs).find(
          (r) => r.Properties?.Scheme === "internal",
        );
        expect(internalLb).toBeDefined();
        expect(internalLb?.Properties?.Name).toBe("sps-internal-prod");
      });

      it("both target groups use the literal /api/health (PR #407) and a 30-second deregistration delay", () => {
        for (const name of ["sps-tg-pub-prod", "sps-tg-int-prod"]) {
          template.hasResourceProperties(
            "AWS::ElasticLoadBalancingV2::TargetGroup",
            {
              Name: name,
              Port: 3000,
              Protocol: "HTTP",
              TargetType: "ip",
              HealthCheckPath: "/api/health",
              HealthyThresholdCount: 2,
              TargetGroupAttributes: Match.arrayWith([
                Match.objectLike({
                  Key: "deregistration_delay.timeout_seconds",
                  Value: "30",
                }),
              ]),
            },
          );
        }
      });

      it("the public ALB has HTTPS :443 only (the #1507 NetScaler origin guard; :80 retired); internal ALB stays HTTP :80", () => {
        const listeners = template.findResources(
          "AWS::ElasticLoadBalancingV2::Listener",
        );
        const protocols = Object.values(listeners)
          .map((r) => r.Properties?.Protocol as string)
          .sort();
        expect(protocols).toEqual(["HTTP", "HTTPS"]);
        const ports = Object.values(listeners)
          .map((r) => r.Properties?.Port as number)
          .sort((a, b) => a - b);
        expect(ports).toEqual([80, 443]);
      });

      it("the public ALB listener default action is a bare 403 (B07 origin-verify deny-by-default)", () => {
        // The public :443 listener default action is a fixed-response 403:
        // requests that arrive without the CloudFront-injected
        // X-Origin-Verify header are rejected at the ALB. The internal
        // listener still default-forwards to the target group (only the
        // ETL Lambda SG can reach it -- the perimeter is the SG, not the
        // header).
        const listeners = template.findResources(
          "AWS::ElasticLoadBalancingV2::Listener",
        );
        // Find the listener whose default action is fixed-response.
        const publicListener = Object.values(listeners).find((r) => {
          const actions = r.Properties?.DefaultActions as
            | Array<{ Type?: string }>
            | undefined;
          return actions?.some((a) => a.Type === "fixed-response");
        });
        expect(publicListener).toBeDefined();
        const publicActions = publicListener?.Properties?.DefaultActions as
          | Array<Record<string, unknown>>
          | undefined;
        expect(publicActions).toHaveLength(1);
        const fr = publicActions?.[0]?.FixedResponseConfig as
          | Record<string, unknown>
          | undefined;
        expect(fr?.StatusCode).toBe("403");
      });

      it("the public ALB has a priority-1 listener rule forwarding only when X-Origin-Verify matches", () => {
        const rules = template.findResources(
          "AWS::ElasticLoadBalancingV2::ListenerRule",
        );
        const verified = Object.values(rules).find((r) => {
          const conditions = r.Properties?.Conditions as
            | Array<{ Field?: string }>
            | undefined;
          return conditions?.some((c) => c.Field === "http-header");
        });
        expect(verified).toBeDefined();
        expect(verified?.Properties?.Priority).toBe(1);
        const conditions = verified?.Properties?.Conditions as
          | Array<Record<string, unknown>>
          | undefined;
        const headerCondition = conditions?.find(
          (c) => c.Field === "http-header",
        );
        const headerConfig = headerCondition?.HttpHeaderConfig as
          | { HttpHeaderName?: string; Values?: unknown[] }
          | undefined;
        expect(headerConfig?.HttpHeaderName).toBe("X-Origin-Verify");
        // The header value is a CFN dynamic reference using the FRIENDLY
        // NAME form. The secret value itself never sits in the template.
        //
        // #431 blocker #5: the previous `Secret.fromSecretNameV2(...).
        // secretValue` form emitted a *partial-ARN* dynamic reference
        // (`{{resolve:secretsmanager:arn:aws:secretsmanager:<region>:
        // <acct>:secret:<name>:SecretString:::}}`). CDK synth accepted
        // it; AWS Secrets Manager rejects partial-ARN references at
        // deploy time with `ResourceNotFoundException`. The fix is
        // `SecretValue.secretsManager(name)`, which emits the
        // friendly-name form (`{{resolve:secretsmanager:<name>:
        // SecretString:::}}`). This assertion blocks a regression to
        // the partial-ARN form by failing if the serialized value
        // contains `arn:aws:secretsmanager` -- which only appears in
        // the broken form.
        const values = headerConfig?.Values as unknown[] | undefined;
        expect(values).toHaveLength(1);
        const serialized = JSON.stringify(values?.[0]);
        expect(serialized).toMatch(/\{\{resolve:secretsmanager:/);
        expect(serialized).toContain(
          "scholars/prod/edge/origin-shared-secret",
        );
        expect(serialized).not.toContain("arn:aws:secretsmanager");
        // Action: forward to the app target group.
        const actions = verified?.Properties?.Actions as
          | Array<{ Type?: string }>
          | undefined;
        expect(actions?.[0]?.Type).toBe("forward");
      });
    });

    describe("VPC endpoints (B17, deviation from ADR-008 Table 4)", () => {
      it("the interface endpoint SG admits only :443 from the app + ETL SGs (no 0.0.0.0/0)", () => {
        const sgs = template.findResources("AWS::EC2::SecurityGroup");
        const endpointSg = Object.values(sgs).find((r) => {
          const desc = r.Properties?.GroupDescription as string | undefined;
          return typeof desc === "string" && desc.includes("VPC interface endpoints");
        });
        expect(endpointSg).toBeDefined();
        const ingressRules = (endpointSg?.Properties?.SecurityGroupIngress ??
          []) as Array<Record<string, unknown>>;
        expect(ingressRules).toHaveLength(2);
        for (const rule of ingressRules) {
          expect(rule.FromPort).toBe(443);
          expect(rule.ToPort).toBe(443);
          expect(rule.IpProtocol).toBe("tcp");
          expect(rule.CidrIp).toBeUndefined();
          expect(rule.SourceSecurityGroupId).toBeDefined();
        }
      });
    });

    describe("Footgun #4 -- env-prefix guard", () => {
      // Account 665083158573 hosts both staging and prod. Every named
      // resource must carry the env literal so the two stacks coexist.
      // PR #404 burned a deploy on this; the guard generalizes here so
      // future AppStack changes can't introduce a non-env-prefixed name.
      const ENV = "prod";
      const NAME_KEYS: ReadonlyArray<{ type: string; prop: string }> = [
        { type: "AWS::ECR::Repository", prop: "RepositoryName" },
        { type: "AWS::ECS::Cluster", prop: "ClusterName" },
        { type: "AWS::ECS::Service", prop: "ServiceName" },
        { type: "AWS::ECS::TaskDefinition", prop: "Family" },
        { type: "AWS::ElasticLoadBalancingV2::LoadBalancer", prop: "Name" },
        { type: "AWS::ElasticLoadBalancingV2::TargetGroup", prop: "Name" },
        { type: "AWS::Logs::LogGroup", prop: "LogGroupName" },
        { type: "AWS::IAM::Role", prop: "RoleName" },
      ];

      it.each(NAME_KEYS)("every $type carries the env literal in $prop", ({ type, prop }) => {
        const resources = template.findResources(type);
        const violations: string[] = [];
        for (const [id, resource] of Object.entries(resources)) {
          const name = resource.Properties?.[prop] as string | undefined;
          if (typeof name !== "string") {
            continue;
          }
          if (!name.includes(ENV)) {
            violations.push(`${id}: ${type}.${prop}=${JSON.stringify(name)}`);
          }
        }
        expect(violations).toEqual([]);
      });
    });

    describe("Footgun #6 -- EC2 property character-set safety", () => {
      // Re-applied here. Carried forward from data-stack.test.ts; the
      // guard generalizes to every stack that creates SGs.
      it("every AWS::EC2::SecurityGroupIngress Description is ASCII-safe", () => {
        const ingress = template.findResources(
          "AWS::EC2::SecurityGroupIngress",
        );
        const violations: string[] = [];
        for (const [id, resource] of Object.entries(ingress)) {
          const desc = resource.Properties?.Description as string | undefined;
          if (typeof desc === "string" && !EC2_DESCRIPTION_ALLOWED.test(desc)) {
            const bad = [...desc].filter(
              (c) => !EC2_DESCRIPTION_ALLOWED.test(c),
            );
            violations.push(
              `${id}: ${JSON.stringify(desc)} -- banned chars: ${JSON.stringify(bad.join(""))}`,
            );
          }
        }
        expect(violations).toEqual([]);
      });

      it("every AWS::EC2::SecurityGroup GroupDescription is ASCII-safe", () => {
        const sgs = template.findResources("AWS::EC2::SecurityGroup");
        const violations: string[] = [];
        for (const [id, resource] of Object.entries(sgs)) {
          const desc = resource.Properties?.GroupDescription as
            | string
            | undefined;
          if (typeof desc === "string" && !EC2_DESCRIPTION_ALLOWED.test(desc)) {
            const bad = [...desc].filter(
              (c) => !EC2_DESCRIPTION_ALLOWED.test(c),
            );
            violations.push(
              `${id}: ${JSON.stringify(desc)} -- banned chars: ${JSON.stringify(bad.join(""))}`,
            );
          }
        }
        expect(violations).toEqual([]);
      });

      it("inline ingress descriptions on AWS::EC2::SecurityGroup are ASCII-safe", () => {
        // VPC endpoint SG ingress lives inline as SecurityGroupIngress
        // property entries rather than standalone resources because the
        // peers are constructed via Peer.securityGroupId(...). Walk those
        // descriptions too.
        const sgs = template.findResources("AWS::EC2::SecurityGroup");
        const violations: string[] = [];
        for (const [id, resource] of Object.entries(sgs)) {
          const inline = (resource.Properties?.SecurityGroupIngress ??
            []) as Array<{ Description?: string }>;
          for (const rule of inline) {
            const desc = rule.Description;
            if (
              typeof desc === "string" &&
              !EC2_DESCRIPTION_ALLOWED.test(desc)
            ) {
              const bad = [...desc].filter(
                (c) => !EC2_DESCRIPTION_ALLOWED.test(c),
              );
              violations.push(
                `${id}: ${JSON.stringify(desc)} -- banned chars: ${JSON.stringify(bad.join(""))}`,
              );
            }
          }
        }
        expect(violations).toEqual([]);
      });
    });

    describe("Secrets hygiene", () => {
      it("no plaintext secret value appears in the synthesized template", () => {
        const json = JSON.stringify(template.toJSON());
        expect(json).not.toMatch(/PasswordValue/);
        expect(json).not.toMatch(/GenerateSecretString/);
      });

      it("the task definitions reference each secret only by ARN (Fn::Join/Ref) -- never as a literal value", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        for (const resource of Object.values(taskDefs)) {
          const containers = (resource.Properties?.ContainerDefinitions ??
            []) as Array<{ Secrets?: Array<{ Name?: string; ValueFrom?: unknown }> }>;
          for (const container of containers) {
            for (const secret of container.Secrets ?? []) {
              // ValueFrom must always be a CFN intrinsic (object) referring
              // to an ARN -- never a bare string.
              expect(typeof secret.ValueFrom).toBe("object");
            }
          }
        }
      });
    });

    describe("Distributed tracing sidecar (B24)", () => {
      it("the app task definition includes the otel-collector sidecar container", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        expect(appTaskDef).toBeDefined();
        const containerNames = (
          appTaskDef?.Properties?.ContainerDefinitions as
            | Array<{ Name?: string }>
            | undefined
        )?.map((c) => c.Name);
        expect(containerNames).toEqual(
          expect.arrayContaining(["app", "otel-collector"]),
        );
      });

      it("the otel-collector image is pinned by digest (no :latest, no tag-only)", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        const collector = (
          appTaskDef?.Properties?.ContainerDefinitions as
            | Array<{ Name?: string; Image?: string }>
            | undefined
        )?.find((c) => c.Name === "otel-collector");
        expect(collector).toBeDefined();
        // A pinned image always has `@sha256:<64-hex>` in the reference and
        // never carries `:latest` or any other tag.
        expect(collector?.Image).toMatch(
          /public\.ecr\.aws\/aws-observability\/aws-otel-collector@sha256:[a-f0-9]{64}$/,
        );
        expect(collector?.Image).not.toMatch(/:latest/);
      });

      it("the otel-collector container is non-essential (sidecar lifecycle) and loads its config from env", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        const collector = (
          appTaskDef?.Properties?.ContainerDefinitions as
            | Array<{
                Name?: string;
                Essential?: boolean;
                Command?: string[];
                Environment?: Array<{ Name?: string; Value?: string }>;
              }>
            | undefined
        )?.find((c) => c.Name === "otel-collector");
        expect(collector?.Essential).toBe(false);
        expect(collector?.Command).toEqual([
          "--config=env:AOT_CONFIG_CONTENT",
        ]);
        const envEntry = collector?.Environment?.find(
          (e) => e.Name === "AOT_CONFIG_CONTENT",
        );
        expect(envEntry?.Value).toMatch(/tail_sampling:/);
        expect(envEntry?.Value).toMatch(/awsxray:/);
        expect(envEntry?.Value).toMatch(/sampling_percentage:\s*5/);
        expect(envEntry?.Value).toMatch(/threshold_ms:\s*1500/);
        // Dual-export to New Relic (B24): the otlphttp/newrelic exporter, the
        // US OTLP endpoint, the env-substituted ingest key, and both exporters
        // on the traces pipeline.
        expect(envEntry?.Value).toMatch(/otlphttp\/newrelic:/);
        expect(envEntry?.Value).toMatch(/https:\/\/otlp\.nr-data\.net/);
        expect(envEntry?.Value).toMatch(/api-key:\s*\$\{env:NEW_RELIC_LICENSE_KEY\}/);
        expect(envEntry?.Value).toMatch(/exporters:\s*\[awsxray,\s*otlphttp\/newrelic\]/);
      });

      it("the otel-collector container receives the New Relic ingest key as a secret (collector-only, not the app container)", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        const containers = appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Secrets?: Array<{ Name?: string }> }>
          | undefined;
        const collector = containers?.find((c) => c.Name === "otel-collector");
        const collectorSecretNames = (collector?.Secrets ?? []).map(
          (s) => s.Name,
        );
        expect(collectorSecretNames).toContain("NEW_RELIC_LICENSE_KEY");
        // The app container owns no part of the trace exporter, so it must not
        // carry the ingest key -- only the collector that holds the exporter.
        const app = containers?.find((c) => c.Name === "app");
        const appSecretNames = (app?.Secrets ?? []).map((s) => s.Name);
        expect(appSecretNames).not.toContain("NEW_RELIC_LICENSE_KEY");
      });

      it("the app container has exactly the four OTEL_* env vars (no sampler env vars)", () => {
        const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
        const appTaskDef = Object.values(taskDefs).find(
          (r) => r.Properties?.Family === "sps-app-prod",
        );
        const appContainer = (
          appTaskDef?.Properties?.ContainerDefinitions as
            | Array<{
                Name?: string;
                Environment?: Array<{ Name?: string; Value?: string }>;
              }>
            | undefined
        )?.find((c) => c.Name === "app");
        const envByName = new Map(
          (appContainer?.Environment ?? []).map((e) => [
            e.Name as string,
            e.Value,
          ]),
        );
        expect(envByName.get("OTEL_SERVICE_NAME")).toBe("Scholars-prod");
        expect(envByName.get("OTEL_EXPORTER_OTLP_ENDPOINT")).toBe(
          "http://localhost:4318",
        );
        expect(envByName.get("OTEL_PROPAGATORS")).toBe("tracecontext,xray");
        expect(envByName.get("SPS_ENV")).toBe("prod");
        // Sampling lives at the collector. SDK head sampler env vars must
        // not appear on the app container or the SDK will drop traces
        // before the tail sampler can evaluate them.
        expect(envByName.has("OTEL_TRACES_SAMPLER")).toBe(false);
        expect(envByName.has("OTEL_TRACES_SAMPLER_ARG")).toBe(false);
      });

      it("the otel-collector log group is env-prefixed and shares the app retention", () => {
        const groups = template.findResources("AWS::Logs::LogGroup");
        const otelGroup = Object.values(groups).find(
          (r) =>
            (r.Properties?.LogGroupName as string | undefined) ===
            "/aws/ecs/sps-otel-prod",
        );
        expect(otelGroup).toBeDefined();
        // Prod = 90-day retention (THREE_MONTHS).
        expect(otelGroup?.Properties?.RetentionInDays).toBe(90);
      });

      it("the task role has exactly two X-Ray action statements (custom inline, not the managed policy)", () => {
        // The plan calls for a custom inline grant of exactly
        // xray:PutTraceSegments + xray:PutTelemetryRecords on Resource:*.
        // Inline (not AWSXRayDaemonWriteAccess) so the action surface stays
        // pinned + immune to AWS quietly extending the managed document.
        // The task role now carries four inline policies (X-Ray + SES +
        // Bedrock + CloudFront); select the X-Ray one by its actions, not by
        // position.
        const taskRolePolicies = findTaskRolePolicies();
        const xrayPolicy = taskRolePolicies.find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes("xray:"),
        );
        expect(xrayPolicy).toBeDefined();
        const statements = xrayPolicy?.Properties?.PolicyDocument?.Statement as
          | Array<Record<string, unknown>>
          | undefined;
        expect(statements).toHaveLength(2);
        const actions = statements
          ?.flatMap((s) =>
            Array.isArray(s.Action) ? (s.Action as string[]) : [s.Action as string],
          )
          .sort();
        expect(actions).toEqual([
          "xray:PutTelemetryRecords",
          "xray:PutTraceSegments",
        ]);
        // Both X-Ray Put* actions are account-level on the AWS side and
        // only accept Resource:*. This is the documented exception.
        for (const stmt of statements ?? []) {
          expect(stmt.Resource).toBe("*");
        }
      });

      it("the SES send grant is the single ses:SendEmail action, From-conditioned + identity-scoped (#160 Phase 2)", () => {
        // Synth-time guard (deploy-only-validation pattern): the "Request a
        // change" mailer grant must be least-privilege -- one action, scoped to
        // SES identities (never a bare `*` resource), and conditioned to the one
        // verified no-reply From so the task can't send as any other address.
        const sesPolicy = findTaskRolePolicies().find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes("ses:SendEmail"),
        );
        expect(sesPolicy).toBeDefined();
        const statements = sesPolicy?.Properties?.PolicyDocument?.Statement as
          | Array<Record<string, unknown>>
          | undefined;
        expect(statements).toHaveLength(1);
        const stmt = statements![0];
        expect(stmt.Action).toBe("ses:SendEmail");
        // Resource is SES-identity-scoped, NOT a blanket "*" -- plus the
        // sender domain's default configuration set, which SESv2 also
        // authorizes against (without it every send is AccessDenied).
        const resources = JSON.stringify([stmt.Resource].flat());
        expect(resources).not.toContain('"*"');
        expect(resources).toContain(":identity/");
        expect(resources).toContain(":configuration-set/scholars-mail-default");
        // The From-address condition pins the sender.
        expect(stmt.Condition).toMatchObject({
          StringEquals: { "ses:FromAddress": "no-reply@scholars-mail.weill.cornell.edu" },
        });
      });

      it("the Bedrock grant is the single bedrock:InvokeModel action, scoped to the Claude Sonnet 4.x model + us inference profile (#742)", () => {
        // Synth-time guard: the overview-statement generator authenticates to
        // Amazon Bedrock with THIS task role (no API key, institutional AWS
        // billing). Least-privilege -- one action (generateText, not streaming),
        // scoped to the Sonnet 4.x foundation models + the us. cross-region
        // inference profile, never a bare `*`.
        const bedrockPolicy = findTaskRolePolicies().find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes("bedrock:"),
        );
        expect(bedrockPolicy).toBeDefined();
        const statements = bedrockPolicy?.Properties?.PolicyDocument?.Statement as
          | Array<Record<string, unknown>>
          | undefined;
        expect(statements).toHaveLength(1);
        const stmt = statements![0];
        expect(stmt.Action).toBe("bedrock:InvokeModel");
        // Non-streaming only: no InvokeModelWithResponseStream.
        expect(JSON.stringify(stmt.Action)).not.toContain("ResponseStream");
        // Resource is an array of the inference-profile ARN (account is a CFN
        // token -> an Fn::Join) and the AWS-owned foundation-model ARN (plain
        // string). Neither is a blanket "*".
        const resources = Array.isArray(stmt.Resource)
          ? (stmt.Resource as unknown[])
          : [stmt.Resource];
        for (const r of resources) expect(r).not.toBe("*");
        const serialized = JSON.stringify(stmt.Resource);
        expect(serialized).toContain("inference-profile/us.anthropic.claude-sonnet-4-");
        expect(serialized).toContain("foundation-model/anthropic.claude-sonnet-4-");
        // The 5.5 defaults (lib/llm/models.ts) — without these every Bedrock call on
        // the default model AccessDenies.
        expect(serialized).toContain("inference-profile/us.anthropic.claude-opus-5-5*");
        expect(serialized).toContain("foundation-model/anthropic.claude-opus-5-5*");
        expect(serialized).toContain("inference-profile/us.anthropic.claude-sonnet-5-5*");
        expect(serialized).toContain("foundation-model/anthropic.claude-sonnet-5-5*");
        // Haiku is excluded on purpose.
        expect(serialized).not.toContain("haiku");
      });

      it("the CloudFront invalidation grant is the single cloudfront:CreateInvalidation action, scoped to a distribution ARN, not * (#353)", () => {
        // Synth-time guard (deploy-only-validation pattern): the synchronous
        // edge-purge path (lib/edit/revalidation.ts sendCloudFrontInvalidation)
        // runs under THIS task role and would AccessDenied once
        // SCHOLARS_CLOUDFRONT_DISTRIBUTION_ID is set without an explicit grant.
        // Least-privilege: one action, scoped to a distribution ARN (CloudFront
        // is global, so no region segment), never a bare `*`.
        const cloudFrontPolicy = findTaskRolePolicies().find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes(
            "cloudfront:CreateInvalidation",
          ),
        );
        expect(cloudFrontPolicy).toBeDefined();
        const statements = cloudFrontPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        expect(statements).toHaveLength(1);
        const stmt = statements![0];
        expect(stmt.Action).toBe("cloudfront:CreateInvalidation");
        // Resource is distribution-scoped, NOT a blanket "*".
        const resource = stmt.Resource as string;
        expect(JSON.stringify(resource)).not.toMatch(/^"\*"$/);
        expect(JSON.stringify(resource)).toContain(":distribution/");
      });

      it("the ReCiter read grant is dynamodb:GetItem on Analysis/GoldStandard + s3:GetObject on AnalysisOutput/* + kms:Decrypt on the bucket CMK only, never * (#746)", () => {
        // Synth-time guard: the live "suggested articles" nudge
        // (lib/reciter/client.ts fetchSuggestedArticles) reads ReCiter's own
        // DynamoDB GoldStandard + Analysis tables and the offloaded
        // AnalysisOutput/<uid> S3 object under THIS task role -- read-only,
        // no api-key. Least-privilege: a keyed GetItem (never Scan/Query) on
        // exactly the two tables, s3:GetObject scoped to the AnalysisOutput/*
        // prefix, and kms:Decrypt scoped to the single CMK that SSE-KMS-encrypts
        // the offloaded objects -- never a bare `*`. Without the kms:Decrypt the
        // S3 read of a prolific (offloaded) scholar's analysis 403s and the
        // nudge silently degrades to [].
        const reciterPolicy = findTaskRolePolicies().find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes(
            "AnalysisOutput/",
          ),
        );
        expect(reciterPolicy).toBeDefined();
        const statements = reciterPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        expect(statements).toHaveLength(3);

        // DynamoDB statement: GetItem only, scoped to Analysis + GoldStandard.
        const ddbStmt = statements!.find((s) =>
          JSON.stringify(s.Action).includes("dynamodb:"),
        )!;
        expect(ddbStmt.Action).toBe("dynamodb:GetItem");
        // No Scan/Query — a keyed point read only.
        expect(JSON.stringify(ddbStmt.Action)).not.toContain("Scan");
        expect(JSON.stringify(ddbStmt.Action)).not.toContain("Query");
        const ddbResources = (
          Array.isArray(ddbStmt.Resource) ? ddbStmt.Resource : [ddbStmt.Resource]
        ) as string[];
        for (const r of ddbResources) expect(r).not.toBe("*");
        const ddbSerialized = JSON.stringify(ddbStmt.Resource);
        expect(ddbSerialized).toContain("table/Analysis");
        expect(ddbSerialized).toContain("table/GoldStandard");

        // S3 statement: GetObject only, scoped to the AnalysisOutput/* prefix.
        const s3Stmt = statements!.find((s) =>
          JSON.stringify(s.Action).includes("s3:"),
        )!;
        expect(s3Stmt.Action).toBe("s3:GetObject");
        const s3Resource = s3Stmt.Resource as string;
        expect(s3Resource).not.toBe("*");
        expect(s3Resource).toBe(
          "arn:aws:s3:::reciter-dynamodb/AnalysisOutput/*",
        );

        // KMS statement: Decrypt only, scoped to the single bucket CMK.
        const kmsStmt = statements!.find((s) =>
          JSON.stringify(s.Action).includes("kms:"),
        )!;
        expect(kmsStmt.Action).toBe("kms:Decrypt");
        const kmsResource = kmsStmt.Resource as string;
        expect(kmsResource).not.toBe("*");
        expect(kmsResource).toBe(
          "arn:aws:kms:us-east-1:665083158573:key/6b9d182c-8abc-48a0-ac90-7c47b55c829a",
        );
      });

      it("the cores claim-writeback grant is dynamodb:UpdateItem on table/reciterai only, never * or other writes (#1163)", () => {
        // SPS's first DynamoDB write: lib/cores/claim-writeback.ts mirrors an
        // owner claim onto the engine's reciterai item under THIS task role,
        // gated by CORE_CLAIM_WRITEBACK. Least-privilege: a single UpdateItem
        // (never Put/Delete/BatchWrite/Scan) scoped to exactly table/reciterai
        // -- never a bare `*`. Mirrors the ETL reciterai grant's account-tokened
        // ARN (EtlTaskRoleReciterAiPolicy).
        const writebackPolicy = findTaskRolePolicies().find((p) =>
          JSON.stringify(p.Properties?.PolicyDocument).includes(
            "dynamodb:UpdateItem",
          ),
        );
        expect(writebackPolicy).toBeDefined();
        const statements = writebackPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        expect(statements).toHaveLength(1);
        const stmt = statements![0];
        expect(stmt.Action).toBe("dynamodb:UpdateItem");
        // Exactly UpdateItem -- no over-grant from table.grantWriteData().
        const actionSerialized = JSON.stringify(stmt.Action);
        for (const forbidden of [
          "PutItem",
          "DeleteItem",
          "BatchWriteItem",
          "Scan",
          "Query",
        ]) {
          expect(actionSerialized).not.toContain(forbidden);
        }
        const resources = (
          Array.isArray(stmt.Resource) ? stmt.Resource : [stmt.Resource]
        ) as unknown[];
        for (const r of resources) expect(r).not.toBe("*");
        expect(JSON.stringify(stmt.Resource)).toContain("table/reciterai");
      });

      it("ships the three cores flags ON in prod — CORE_PUB_MODAL / CORE_PAGES / CORE_CLAIM_WRITEBACK (promoted 2026-07-22; inert until prod ETL Block 6 fills the core tables)", () => {
        const env = appContainerEnv();
        expect(env.get("CORE_PUB_MODAL")).toBe("on");
        expect(env.get("CORE_PAGES")).toBe("on");
        expect(env.get("CORE_CLAIM_WRITEBACK")).toBe("on");
      });

      it("the app ships the request-change mailer OFF with the verified From set (#160 Phase 2)", () => {
        // Dormant by default: the endpoint 503s + the client mailto: fallback
        // stays in force until ops flip the flag post-verification.
        const env = appContainerEnv();
        expect(env.get("SELF_EDIT_REQUEST_CHANGE_SEND")).toBe("off");
        expect(env.get("SCHOLARS_MAIL_FROM")).toBe("no-reply@scholars-mail.weill.cornell.edu");
      });

      it("activates the ReCiter pending-suggestions nudge in prod (SELF_EDIT_RECITER_PENDING_HINT — launch batch 1, #506)", () => {
        // Prod flipped 2026-07-05: staging soak complete (read-only DynamoDB hint,
        // offline-safe). Render-only; reversible via flag flip.
        expect(appContainerEnv().get("SELF_EDIT_RECITER_PENDING_HINT")).toBe("on");
      });

      it("activates the ORCID surface in prod (SELF_EDIT_ORCID_SUGGESTION: suggestion + Identifiers & Profiles tab + write; flipped 2026-09-22)", () => {
        expect(appContainerEnv().get("SELF_EDIT_ORCID_SUGGESTION")).toBe("on");
      });

      it("activates external profile links in prod (SELF_EDIT_PROFILE_LINKS: External Profiles card + profileLinks write + sameAs render; flipped 2026-09-22)", () => {
        expect(appContainerEnv().get("SELF_EDIT_PROFILE_LINKS")).toBe("on");
      });

      it("activates the ReCiter 'Not mine' reject in prod (RECITER_REJECT_SEND, launch batch 2, #746/#506)", () => {
        // Prod flipped 2026-07-05: staging soak complete + the item-3 VPC
        // consolidation gave prod ReCiter connectivity. Best-effort writeback;
        // failures record locally and are retried by etl:reciter-refresh.
        expect(appContainerEnv().get("RECITER_REJECT_SEND")).toBe("on");
      });

      it("activates the Methods lens in prod (METHODS_LENS_ENABLED + METHODS_LENS_SENSITIVE_GATE both ON, #962/#1481 go-live)", () => {
        // Prod go-live 2026-07-05: the staging soak is done and the prod data
        // steps are complete -- scholar_family/family_entity loaded (#1481) and
        // the #801 sensitivity overlay seeded on prod (38 rows mirrored from
        // staging). SENSITIVE_GATE MUST be on with ENABLED so the curated
        // live-animal families stay hidden on the public payload.
        expect(appContainerEnv().get("METHODS_LENS_ENABLED")).toBe("on");
        expect(appContainerEnv().get("METHODS_LENS_SENSITIVE_GATE")).toBe("on");
      });

      it("keeps the subtopic-grain grant matcher off in prod (GRANT_MATCHER_SUBTOPIC_GRAIN, staging-first)", () => {
        // Env-gated: on in staging, off in prod until the prod opportunity corpus
        // carries match_dsl/match_query and the staging soak completes. Off in
        // prod = the matcher runs the proven topic-vector path.
        expect(appContainerEnv().get("GRANT_MATCHER_SUBTOPIC_GRAIN")).toBe("off");
      });

      it("activates the family click-to-filter in prod (METHODS_LENS_FAMILY_FILTER, #819/#962 go-live)", () => {
        // Prod go-live 2026-07-05 with the sibling Methods-lens flags: the
        // pmids-bearing scholar_family rollup is loaded (#1481) and the staging soak is done.
        expect(appContainerEnv().get("METHODS_LENS_FAMILY_FILTER")).toBe("on");
        expect(appContainerEnv().get("METHODS_LENS_PAGES")).toBe("on"); // #824 armed both envs (now live in prod with ENABLED on)
      });

      it("enables the slug-request lifecycle in prod (#497, on in both envs)", () => {
        // Per the 2026-06-03 product decision the lifecycle is enabled in both
        // envs (no staging-only soak); activation is the manual cdk deploy.
        expect(appContainerEnv().get("SELF_EDIT_SLUG_REQUEST")).toBe("on");
      });

      it("enables the #742 overview generator in prod (SELF_EDIT_OVERVIEW_GENERATE=on, on in both envs)", () => {
        // Enabled in both envs per the 2026-06-05 operator decision; the AI
        // Gateway key is wired into the app task's secrets so the generator can
        // reach the gateway. Activation is the manual cdk deploy.
        expect(appContainerEnv().get("SELF_EDIT_OVERVIEW_GENERATE")).toBe("on");
      });

      it("activates overview streaming in prod and defaults the audience (SELF_EDIT_OVERVIEW_GENERATE_STREAM=on, OVERVIEW_AUDIENCE_DEFAULT=informed)", () => {
        // Prod flipped 2026-07-05 (launch batch 1, #506): the base generator is already
        // live in prod; the streamed response SHAPE sub-flag flips on after its staging soak.
        // The audience default ("informed") ships in both envs as the no-image-roll lever.
        const env = appContainerEnv();
        expect(env.get("SELF_EDIT_OVERVIEW_GENERATE_STREAM")).toBe("on");
        expect(env.get("OVERVIEW_AUDIENCE_DEFAULT")).toBe("informed");
      });

      it("activates the #917 biosketch generator in prod (EDIT_BIOSKETCH_GENERATE=on, launch batch 2; faithfulness pass ON; default version v8)", () => {
        // Prod flipped 2026-07-05 (#506): staging soak complete. The #917
        // faithfulness pass stays ON in both envs (grant document); the default
        // prompt version is v7 in both envs.
        const env = appContainerEnv();
        expect(env.get("EDIT_BIOSKETCH_GENERATE")).toBe("on");
        expect(env.get("BIOSKETCH_FAITHFULNESS_PASS")).toBe("on");
        expect(env.get("BIOSKETCH_PROMPT_VERSION_DEFAULT")).toBe("v8");
      });

      it("sources the superuser tier from the ED group with the allowlist emptied", () => {
        // Membership now flows from ITS:Library:Scholars/superuser-role (all
        // former allowlist CWIDs verified members, both envs); the allowlist is
        // an empty break-glass override. #1592 gave the app the LDAP route,
        // #1626 made the dynamic-group query correct+fast.
        const env = appContainerEnv();
        expect(env.get("SCHOLARS_SUPERUSER_GROUP_CN")).toBe(
          "ITS:Library:Scholars/superuser-role",
        );
        expect(env.get("SCHOLARS_SUPERUSER_CWIDS")).toBe("");
      });

      it("the task role has zero AWS managed policies attached", () => {
        // The grant lands as an inline AWS::IAM::Policy resource attached
        // to the role; the role itself must not import a managed policy.
        const roles = template.findResources("AWS::IAM::Role");
        const taskRole = Object.values(roles).find(
          (r) => r.Properties?.RoleName === "sps-task-prod",
        );
        expect(taskRole).toBeDefined();
        const managed = (taskRole?.Properties?.ManagedPolicyArns ?? []) as
          | unknown[];
        expect(managed).toHaveLength(0);
      });

      it("the task-execution role's logs grant covers the otel-collector log group", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const execPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" && r.Ref.includes("TaskExecutionRole"),
          );
        });
        const statements = execPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const logsStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("logs:PutLogEvents")
            : action === "logs:PutLogEvents";
        });
        const serialized = JSON.stringify(logsStmt?.Resource);
        // The execution-role logs grant references the otel-collector log
        // group's logical id; matching by the OtelCollectorLogGroup token
        // is enough to confirm the grant covers the sidecar's streams.
        expect(serialized).toMatch(/OtelCollectorLogGroup/);
      });
    });

    // ----------------------------------------------------------------
    // Audit pass for issue #431 § Scope (b).
    //
    // Five categories. The synth-time guards below close the gaps the
    // walk surfaced; categories with no gap are documented in the PR
    // body, not here.
    // ----------------------------------------------------------------
    describe("Audit (#431) -- deploy-only-gap preemption", () => {
      // -- Category 1: string-name AWS API refs --
      //
      // SecretsStack defines six entries; AppStack reads them by name via
      // `Secret.fromSecretNameV2`. A rename in SecretsStack that drops the
      // matching AppStack entry would silently dangle the reference -- the
      // synthesized template still resolves to a `secretsmanager:` ARN
      // template that doesn't exist, and AWS rejects only at task-start
      // (or, for the listener-rule dynamic ref, at deploy time). Assert
      // every expected secret name appears at least once in the synth.
      it("references every AppStack-consumed Secrets Manager name exactly as SecretsStack defines it", () => {
        const expected = [
          "scholars/prod/db/app-rw",
          "scholars/prod/db/app-ro",
          "scholars/prod/opensearch/app",
          "scholars/prod/revalidate-token",
          "scholars/prod/session-cookie-key",
          "scholars/saml-sp/prod/private-key",
          "scholars/prod/edge/origin-shared-secret",
          // ReciterDB connection (#465) and the SAML IdP signing cert (#466).
          "scholars/prod/etl/reciter",
          "scholars/prod/saml/idp-cert",
          // SAML SP public cert (#466) -- published in SP metadata.
          "scholars/saml-sp/prod/cert",
          // New Relic ingest key (B24) -- ADOT collector otlphttp/newrelic.
          "scholars/prod/newrelic-license-key",
          // Deploy-time migration DSN (ADR-009) -- injected into the migrate +
          // verify-grants tasks on the deploy execution role.
          "scholars/prod/db/migrate",
        ];
        const json = JSON.stringify(template.toJSON());
        for (const name of expected) {
          expect(json).toContain(name);
        }
      });

      // -- Category 3a: IAM `*` audit on the task-execution role --
      //
      // The deploy-role test already asserts "every Resource: `*` is the
      // ecr:GetAuthorizationToken exception". The same posture must hold
      // for the task-execution role -- otherwise a future PR can grant a
      // task-side `s3:*` or similar before review.
      it("the task-execution role policy uses `*` only on ecr:GetAuthorizationToken (account-level exception)", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const execPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) =>
              typeof r.Ref === "string" && r.Ref.includes("TaskExecutionRole"),
          );
        });
        expect(execPolicy).toBeDefined();
        const statements = execPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        for (const stmt of statements ?? []) {
          const action = stmt.Action as string | string[];
          const resource = stmt.Resource as unknown;
          const isAuthOnly = Array.isArray(action)
            ? action.length === 1 && action[0] === "ecr:GetAuthorizationToken"
            : action === "ecr:GetAuthorizationToken";
          if (isAuthOnly) {
            continue;
          }
          // Walk the Resource value (string or array); fail if any bare
          // `"*"` slips in. Tokenized ARNs (Fn::Join / Ref) are objects,
          // not strings, so this assertion only blocks the literal wild.
          const list = Array.isArray(resource) ? resource : [resource];
          for (const r of list) {
            expect(r).not.toBe("*");
          }
        }
      });

      // -- Category 3b: deploy-role iam:PassRole posture --
      //
      // The deploy role grants iam:PassRole on the three task-side roles (app
      // exec, deploy exec, task role). Without the
      // `iam:PassedToService=ecs-tasks.amazonaws.com` condition, the deploy
      // workflow could pass any of them to *any* service principal (Lambda,
      // EC2, EMR, ...). The condition is the confused-deputy guard; assert it
      // stays, and assert the deploy exec role is passable (ADR-009).
      it("deploy role iam:PassRole is conditioned to ecs-tasks.amazonaws.com", () => {
        const policies = template.findResources("AWS::IAM::Policy");
        const deployPolicy = Object.values(policies).find((p) => {
          const roles = p.Properties?.Roles as
            | Array<{ Ref?: string }>
            | undefined;
          return roles?.some(
            (r) => typeof r.Ref === "string" && r.Ref.includes("DeployRole"),
          );
        });
        const statements = deployPolicy?.Properties?.PolicyDocument
          ?.Statement as Array<Record<string, unknown>> | undefined;
        const passRoleStmt = statements?.find((s) => {
          const action = s.Action;
          return Array.isArray(action)
            ? action.includes("iam:PassRole")
            : action === "iam:PassRole";
        });
        expect(passRoleStmt).toBeDefined();
        const condition = passRoleStmt?.Condition as
          | { StringEquals?: Record<string, string> }
          | undefined;
        expect(condition?.StringEquals?.["iam:PassedToService"]).toBe(
          "ecs-tasks.amazonaws.com",
        );
        // ADR-009: the deploy execution role must be passable too, or RunTask
        // for the migrate / verify-grants / db-bootstrap tasks fails on
        // iam:PassRole at deploy time.
        expect(JSON.stringify(passRoleStmt?.Resource)).toContain(
          "DeployExecutionRole",
        );
      });

      // -- Category 4: standalone CfnSecurityGroupIngress count --
      //
      // Three SG-to-SG (or CIDR) ingresses are intentionally L1 to keep
      // the rules co-located with the listeners they support (see SG
      // comment in app-stack.ts): app :3000 from each ALB SG, plus the
      // #1507 :443 origin-TLS ingress. The public :80 ingress is retired
      // once the HTTPS origin leg is seeded. A future PR that adds a
      // wildcard ingress (e.g. `0.0.0.0/0` to a workload SG) should fail
      // this assertion before review.
      it("emits exactly three standalone AWS::EC2::SecurityGroupIngress resources", () => {
        template.resourceCountIs("AWS::EC2::SecurityGroupIngress", 3);
        const ingress = template.findResources(
          "AWS::EC2::SecurityGroupIngress",
        );
        const cidrIngressCount = Object.values(ingress).filter(
          (r) => r.Properties?.CidrIp === "0.0.0.0/0",
        ).length;
        // One rule uses 0.0.0.0/0: the #1507 :443 origin-TLS ingress. A
        // future addition of a wildcard rule on a workload SG must come
        // through review.
        expect(cidrIngressCount).toBe(1);
      });

      // -- Category 2 (post-deploy gap): no target group spans more than
      //    one load balancer (AWS-side constraint, #431 blocker #6).
      //
      // AWS enforces a strict 1:1 relationship between a target group and
      // a load balancer: the second listener-create on a shared TG fails
      // with "target groups cannot be associated with more than one load
      // balancer." CDK synth accepts the shape; the deploy rejects it.
      // The fix is one TG per ALB. This guard walks every listener (and
      // its rules) in the template, maps each TG reference to the
      // listener's parent LB, and fails if a TG is reachable from more
      // than one distinct LB.
      it("no target group is referenced by listeners on more than one ALB", () => {
        const listeners = template.findResources(
          "AWS::ElasticLoadBalancingV2::Listener",
        );
        const rules = template.findResources(
          "AWS::ElasticLoadBalancingV2::ListenerRule",
        );
        // Map listener logical-id -> LB logical-id.
        const listenerToLb = new Map<string, string>();
        for (const [id, r] of Object.entries(listeners)) {
          const lbRef = (r.Properties?.LoadBalancerArn as { Ref?: string } | undefined)
            ?.Ref;
          if (typeof lbRef === "string") {
            listenerToLb.set(id, lbRef);
          }
        }
        // Walk each listener's default actions + each rule's actions for
        // TargetGroupArn refs; collect TG -> LBs seen.
        const tgToLbs = new Map<string, Set<string>>();
        const collect = (listenerId: string, actions: unknown) => {
          const lb = listenerToLb.get(listenerId);
          if (lb === undefined) return;
          for (const a of (actions as Array<Record<string, unknown>> | undefined) ?? []) {
            const tgArn = (a.TargetGroupArn as { Ref?: string } | undefined)?.Ref;
            if (typeof tgArn === "string") {
              if (!tgToLbs.has(tgArn)) tgToLbs.set(tgArn, new Set());
              tgToLbs.get(tgArn)!.add(lb);
            }
            // ForwardConfig.TargetGroups (multi-TG weighted forward).
            const fc = a.ForwardConfig as
              | { TargetGroups?: Array<Record<string, unknown>> }
              | undefined;
            for (const tg of fc?.TargetGroups ?? []) {
              const arn = (tg.TargetGroupArn as { Ref?: string } | undefined)?.Ref;
              if (typeof arn === "string") {
                if (!tgToLbs.has(arn)) tgToLbs.set(arn, new Set());
                tgToLbs.get(arn)!.add(lb);
              }
            }
          }
        };
        for (const [id, r] of Object.entries(listeners)) {
          collect(id, r.Properties?.DefaultActions);
        }
        for (const r of Object.values(rules)) {
          const listenerRef = (r.Properties?.ListenerArn as { Ref?: string } | undefined)
            ?.Ref;
          if (typeof listenerRef === "string") {
            collect(listenerRef, r.Properties?.Actions);
          }
        }
        // Every TG that appears must belong to exactly one ALB.
        const violations: string[] = [];
        for (const [tg, lbs] of tgToLbs.entries()) {
          if (lbs.size > 1) {
            violations.push(`TG ${tg} reachable from LBs: ${[...lbs].sort().join(", ")}`);
          }
        }
        expect(violations).toEqual([]);
      });

      // -- Category 5: AWS-side name-length constraints --
      //
      // ALB names are bounded at 32 chars and TG names at 32 chars. IAM
      // role names are bounded at 64 chars. CDK synth accepts longer
      // values and the deploy fails. `prod`/`staging` are safe today, but
      // a future env literal (e.g. `dev-uat`) could overflow. Walk every
      // ALB/TG/IAM-role name and assert the limit.
      it("every ALB, target-group, and IAM role name fits the AWS-side length limit", () => {
        const lbs = template.findResources(
          "AWS::ElasticLoadBalancingV2::LoadBalancer",
        );
        for (const [id, r] of Object.entries(lbs)) {
          const name = r.Properties?.Name as string | undefined;
          if (typeof name === "string") {
            expect({ id, name, len: name.length, ok: name.length <= 32 })
              .toEqual({ id, name, len: name.length, ok: true });
          }
        }
        const tgs = template.findResources(
          "AWS::ElasticLoadBalancingV2::TargetGroup",
        );
        for (const [id, r] of Object.entries(tgs)) {
          const name = r.Properties?.Name as string | undefined;
          if (typeof name === "string") {
            expect({ id, name, len: name.length, ok: name.length <= 32 })
              .toEqual({ id, name, len: name.length, ok: true });
          }
        }
        const roles = template.findResources("AWS::IAM::Role");
        for (const [id, r] of Object.entries(roles)) {
          const name = r.Properties?.RoleName as string | undefined;
          if (typeof name === "string") {
            expect({ id, name, len: name.length, ok: name.length <= 64 })
              .toEqual({ id, name, len: name.length, ok: true });
          }
        }
      });
    });
  });

  describe("staging", () => {
    const { template } = buildAppStack("staging");

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    it("uses staging desiredCount = 1", () => {
      template.hasResourceProperties("AWS::ECS::Service", {
        DesiredCount: 1,
      });
    });

    it("activates the ReCiter 'Not mine' reject in staging first (RECITER_REJECT_SEND=on, #746)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("RECITER_REJECT_SEND")).toBe("on");
    });

    it("activates the clinical-trials profile section in staging first (CLINICAL_TRIALS_SECTION=on, #clinical-trials)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("CLINICAL_TRIALS_SECTION")).toBe("on");
    });

    it("activates the subtopic-grain grant matcher in staging first (GRANT_MATCHER_SUBTOPIC_GRAIN=on)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("GRANT_MATCHER_SUBTOPIC_GRAIN")).toBe("on");
    });

    it("enables the center collaboration network in staging first (CENTER_COLLABORATION_NETWORK=on, #1137)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("CENTER_COLLABORATION_NETWORK")).toBe("on");
    });

    it("enables the collaboration grant axis in staging first (CENTER_COLLABORATION_GRANT_AXIS=on, #1137 Phase 2)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("CENTER_COLLABORATION_GRANT_AXIS")).toBe("on");
    });

    it("activates the Methods lens in staging first (METHODS_LENS_ENABLED + METHODS_LENS_SENSITIVE_GATE both ON, #799/#801)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("METHODS_LENS_ENABLED")).toBe("on");
      expect(envByName.get("METHODS_LENS_SENSITIVE_GATE")).toBe("on");
      expect(envByName.get("METHODS_LENS_FAMILY_FILTER")).toBe("on"); // #819 staging-first
      expect(envByName.get("METHODS_LENS_PAGES")).toBe("on"); // #824 staging-first
    });

    it("enables the slug-request lifecycle in staging (#497, on in both envs)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("SELF_EDIT_SLUG_REQUEST")).toBe("on");
    });

    it("enables the #742 overview generator in staging (SELF_EDIT_OVERVIEW_GENERATE=on, on in both envs)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("SELF_EDIT_OVERVIEW_GENERATE")).toBe("on");
    });

    it("streams the overview generator in staging + defaults the audience (SELF_EDIT_OVERVIEW_GENERATE_STREAM=on, OVERVIEW_AUDIENCE_DEFAULT=informed)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("SELF_EDIT_OVERVIEW_GENERATE_STREAM")).toBe("on"); // staging-first sub-flag
      expect(envByName.get("OVERVIEW_AUDIENCE_DEFAULT")).toBe("informed");
    });

    it("enables the #917 v6 biosketch generator in staging (EDIT_BIOSKETCH_GENERATE=on, staging-first; faithfulness pass on; default version v8)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("EDIT_BIOSKETCH_GENERATE")).toBe("on");
      // #917 v7 — faithfulness pass ON in both envs (grant document); default prompt version v7.
      expect(envByName.get("BIOSKETCH_FAITHFULNESS_PASS")).toBe("on");
      expect(envByName.get("BIOSKETCH_PROMPT_VERSION_DEFAULT")).toBe("v8");
    });

    it("ships the ReCiter pending-suggestions nudge ON in staging (SELF_EDIT_RECITER_PENDING_HINT — live DynamoDB read for the soak)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("SELF_EDIT_RECITER_PENDING_HINT")).toBe("on");
    });

    it("ships the ORCID suggestion row ON in staging (SELF_EDIT_ORCID_SUGGESTION)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appContainer = (
        Object.values(taskDefs).find((r) => r.Properties?.Family === "sps-app-staging")
          ?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Environment?: Array<{ Name?: string; Value?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("SELF_EDIT_ORCID_SUGGESTION")).toBe("on");
    });

    it("autoscales between min=1 and max=3 for staging (#596)", () => {
      template.hasResourceProperties(
        "AWS::ApplicationAutoScaling::ScalableTarget",
        {
          ScalableDimension: "ecs:service:DesiredCount",
          MinCapacity: 1,
          MaxCapacity: 3,
        },
      );
    });

    it("owns (creates) the account-scoped OIDC provider (#491)", () => {
      // staging is the designated owner: it creates the single account-scoped
      // provider that prod (and any other env) imports.
      template.resourceCountIs("Custom::AWSCDKOpenIdConnectProvider", 1);
    });

    it("announces the registered prod SP entityID but keeps the staging ACS host (#466)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      const appContainer = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "app");
      const envByName = new Map(
        (appContainer?.Environment ?? []).map((e) => [
          e.Name as string,
          e.Value,
        ]),
      );
      // Staging reuses the single registered SP entityID (the prod host), but
      // its ACS stays the staging host so the response returns to staging.
      expect(envByName.get("SAML_SP_ENTITY_ID")).toBe(
        "https://scholars.weill.cornell.edu/api/auth/saml/metadata",
      );
      expect(envByName.get("SAML_SP_ACS_URL")).toBe(
        "https://scholars-staging.weill.cornell.edu/api/auth/saml/callback",
      );
      // IdP coordinates are shared with prod (same WCM prod IdP).
      expect(envByName.get("SAML_IDP_SSO_URL")).toBe(
        "https://login-proxy.weill.cornell.edu/idp/profile/SAML2/Redirect/SSO",
      );
    });

    it("injects the staging SAML IdP cert secret name (#466)", () => {
      const json = JSON.stringify(template.toJSON());
      expect(json).toContain("scholars/staging/saml/idp-cert");
    });

    it("uses staging Fargate sizing 1024 cpu / 2048 MiB on the app task definition", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-app-staging",
      );
      expect(appTaskDef).toBeDefined();
      // 2026-06-26 — bumped 512→1024 (0.5→1 vCPU) after a §6 load-test showed the
      // per-request taxonomy resolve saturating the app-tier CPU under concurrency.
      expect(appTaskDef?.Properties?.Cpu).toBe("1024");
      expect(appTaskDef?.Properties?.Memory).toBe("2048");
    });

    it("grants the audit INSERT to `'app_rw'@'10.46.160.%'` on staging (item-3 cutover)", () => {
      // Post-item-3-cutover staging's app user connects from the shared VPC's
      // app2 tier, so the host pattern is `10.46.160.%` (was `10.20.%` on the
      // standalone VPC). Guards the per-env appRwGranteeHost wiring.
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const bootstrap = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-db-bootstrap-staging",
      );
      expect(bootstrap).toBeDefined();
      const container = (
        bootstrap?.Properties?.ContainerDefinitions as
          | Array<{
              Name?: string;
              Environment?: Array<{ Name?: string; Value?: string }>;
            }>
          | undefined
      )?.find((c) => c.Name === "db-bootstrap");
      const envByName = new Map(
        (container?.Environment ?? []).map((e) => [e.Name as string, e.Value]),
      );
      expect(envByName.get("GRANTEE_HOST")).toBe("10.46.160.%");
    });

    it("provisions the verify-grants task on staging with all four role DSNs (ADR-009 Phase 2)", () => {
      const taskDefs = template.findResources("AWS::ECS::TaskDefinition");
      const verify = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === "sps-verify-grants-staging",
      );
      expect(verify).toBeDefined();
      const container = (
        verify?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Secrets?: Array<{ Name?: string }> }>
          | undefined
      )?.find((c) => c.Name === "verify-grants");
      expect(container).toBeDefined();
      const secretNames = container?.Secrets?.map((s) => s.Name).sort();
      expect(secretNames).toEqual([
        "APP_RO_DSN",
        "APP_RW_DSN",
        "BOOTSTRAP_DSN",
        "MIGRATE_DSN",
      ]);
    });

    it("uses 30-day log retention for staging (vs 90 days in prod)", () => {
      const groups = template.findResources("AWS::Logs::LogGroup");
      for (const resource of Object.values(groups)) {
        expect(resource.Properties?.RetentionInDays).toBe(30);
      }
    });

    it("OIDC sub claim admits only the staging GitHub Environment", () => {
      const roles = template.findResources("AWS::IAM::Role");
      const deployRole = Object.values(roles).find(
        (r) => r.Properties?.RoleName === "sps-deploy-staging",
      );
      expect(deployRole).toBeDefined();
      const statements = deployRole?.Properties?.AssumeRolePolicyDocument
        ?.Statement as Array<Record<string, unknown>> | undefined;
      const subClaim = statements?.[0]?.Condition as
        | { StringLike?: Record<string, string> }
        | undefined;
      const sub =
        subClaim?.StringLike?.["token.actions.githubusercontent.com:sub"];
      expect(sub).toBe("repo:wcmc-its/Scholars-Profile-System:environment:staging");
    });

    describe("scheduled drift check role (#1765, #1987)", () => {
      const findDriftRole = () => {
        const roles = template.findResources("AWS::IAM::Role");
        return Object.entries(roles).find(
          ([, r]) => r.Properties?.RoleName === "sps-drift-readonly",
        );
      };
      const driftStatements = () => {
        const [logicalId] = findDriftRole() ?? [];
        const policies = template.findResources("AWS::IAM::Policy");
        return Object.values(policies)
          .filter((p) =>
            (p.Properties?.Roles as Array<{ Ref?: string }> | undefined)?.some(
              (r) => r.Ref === logicalId,
            ),
          )
          .flatMap(
            (p) => p.Properties?.PolicyDocument?.Statement as Array<Record<string, unknown>>,
          );
      };

      it("trusts ONLY the drift-check GitHub Environment subject, exact match", () => {
        const role = findDriftRole()?.[1];
        expect(role).toBeDefined();
        const statements = role?.Properties?.AssumeRolePolicyDocument?.Statement as Array<
          Record<string, unknown>
        >;
        expect(statements).toHaveLength(1);
        expect(statements[0].Action).toBe("sts:AssumeRoleWithWebIdentity");
        expect(statements[0].Condition).toEqual({
          StringEquals: {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            "token.actions.githubusercontent.com:sub":
              "repo:wcmc-its/Scholars-Profile-System:environment:drift-check",
          },
        });
      });

      it("grants exactly the four read-only actions, scoped as documented", () => {
        const statements = driftStatements();
        const actions = statements.flatMap((s) =>
          Array.isArray(s.Action) ? (s.Action as string[]) : [s.Action as string],
        );
        expect([...actions].sort()).toEqual([
          "ecs:DescribeServices",
          "ecs:DescribeTaskDefinition",
          "states:DescribeStateMachine",
          "states:ListStateMachines",
        ]);
        for (const s of statements) expect(s.Effect).toBe("Allow");
        const byAction = (a: string) => statements.find((s) => s.Action === a);
        const services = JSON.stringify(byAction("ecs:DescribeServices")?.Resource);
        expect(services).toContain(":service/sps-cluster-staging/sps-app-staging");
        expect(services).toContain(":service/sps-cluster-prod/sps-app-prod");
        expect(services).not.toContain('"*"');
        expect(byAction("ecs:DescribeTaskDefinition")?.Resource).toBe("*");
        expect(byAction("states:ListStateMachines")?.Resource).toBe("*");
        const describe = JSON.stringify(byAction("states:DescribeStateMachine")?.Resource);
        expect(describe).toContain(":stateMachine:scholars-*");
        expect(describe).not.toMatch(/^"\*"$/);
      });

      it("is created only by the staging stack (account-scoped, like the OIDC provider)", () => {
        const { template: prodTemplate } = buildAppStack("prod");
        const prodRoles = prodTemplate.findResources("AWS::IAM::Role");
        expect(
          Object.values(prodRoles).some((r) => r.Properties?.RoleName === "sps-drift-readonly"),
        ).toBe(false);
      });
    });

    it("the env-config bootstrap override drives desiredCount to 0 when -c appDesiredCount=0 is set", () => {
      // Models the first-deploy two-step in the plan's § Deploy strategy.
      const fixture = makeFixture("staging");
      fixture.app.node.setContext("appDesiredCount", 0);
      const network = new NetworkStack(fixture.app, `Sps-Network-staging-zero`, {
        env: fixture.env,
        envConfig: fixture.envConfig,
      });
      const stack = new AppStack(fixture.app, `Sps-App-staging-zero`, {
        env: fixture.env,
        envConfig: fixture.envConfig,
        vpc: network.vpc,
      });
      const t = Template.fromStack(stack);
      t.hasResourceProperties("AWS::ECS::Service", { DesiredCount: 0 });
      // The bootstrap deploy must NOT attach a scalable target: a non-zero
      // MinCapacity would make App Auto Scaling immediately schedule the
      // floor tasks against an empty ECR, re-creating the failing-pull wait
      // the bootstrap exists to avoid (#596).
      t.resourceCountIs("AWS::ApplicationAutoScaling::ScalableTarget", 0);
      t.resourceCountIs("AWS::ApplicationAutoScaling::ScalingPolicy", 0);
    });
  });
});

// #2343 -- a manual `cdk deploy Sps-App-<env>` must be able to keep the
// pipeline's digest pin instead of re-registering the family on :latest.
describe("AppStack public ALB hardening (#1942)", () => {
  // #3115 -- the ORCID Connect client secret is wired in both envs: staging holds
  // the sandbox client, prod the production client. Never cross-wired.
  describe("ORCID Connect client secret (#3115)", () => {
    const orcidKeys = [
      "ORCID_CONNECT_CLIENT_ID",
      "ORCID_CONNECT_CLIENT_SECRET",
      "ORCID_CONNECT_TOKEN_KEY",
    ];
    function appSecrets(envName: "staging" | "prod"): string[] {
      const taskDefs = buildAppStack(envName).template.findResources(
        "AWS::ECS::TaskDefinition",
      );
      const appTaskDef = Object.values(taskDefs).find(
        (r) => r.Properties?.Family === `sps-app-${envName}`,
      );
      const app = (
        appTaskDef?.Properties?.ContainerDefinitions as
          | Array<{ Name?: string; Secrets?: Array<{ Name?: string }> }>
          | undefined
      )?.find((c) => c.Name === "app");
      return (app?.Secrets ?? []).map((x) => x.Name as string);
    }

    it.each(["staging", "prod"] as const)(
      "%s injects the three ORCID_CONNECT_* keys from its own env's secret",
      (envName) => {
        expect(appSecrets(envName)).toEqual(expect.arrayContaining(orcidKeys));
        const json = JSON.stringify(buildAppStack(envName).template.toJSON());
        expect(json).toContain(`scholars/${envName}/orcid-api`);
        const other = envName === "prod" ? "staging" : "prod";
        expect(json).not.toContain(`scholars/${other}/orcid-api`);
      },
    );
  });

  // #520 -- staging only until ServiceNow issues the production client; a ref to a
  // missing secret breaks task start.
  it("wires the ServiceNow secret in staging and never in prod (#520)", () => {
    const json = (e: "staging" | "prod") => JSON.stringify(buildAppStack(e).template.toJSON());
    for (const k of ["SERVICENOW_BASE", "SERVICENOW_CLIENT_ID", "SERVICENOW_CLIENT_SECRET"]) {
      expect(json("staging")).toContain(`scholars/staging/servicenow-api:${k}::`);
    }
    expect(json("prod")).not.toContain("servicenow-api");
    // The flag is on only where the secret exists.
    const flag = (v: string) => `{"Name":"REQUEST_CHANGE_SERVICENOW","Value":"${v}"}`;
    expect(json("staging")).toContain(flag("on"));
    expect(json("prod")).toContain(flag("off"));
  });

  describe.each(["staging", "prod"] as const)("%s", (envName) => {
    const { template } = buildAppStack(envName);

    function publicAlbAttributes(): Array<{ Key: string; Value: unknown }> {
      const albs = template.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer", {
        Properties: { Scheme: "internet-facing" },
      });
      expect(Object.keys(albs)).toHaveLength(1);
      return Object.values(albs)[0]!.Properties.LoadBalancerAttributes;
    }

    it("pins deletion protection, invalid-header drop and preserve-host on the public ALB", () => {
      expect(publicAlbAttributes()).toEqual(
        expect.arrayContaining([
          { Key: "deletion_protection.enabled", Value: "true" },
          { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
          { Key: "routing.http.preserve_host_header.enabled", Value: "false" },
        ]),
      );
    });

    it("ships access + connection logs to the dedicated AlbLogsBucket under per-env prefixes", () => {
      const attrs = publicAlbAttributes();
      expect(attrs).toEqual(
        expect.arrayContaining([
          { Key: "access_logs.s3.enabled", Value: "true" },
          { Key: "access_logs.s3.prefix", Value: `alb-access/${envName}` },
          { Key: "connection_logs.s3.enabled", Value: "true" },
          { Key: "connection_logs.s3.prefix", Value: `alb-conn/${envName}` },
        ]),
      );
      for (const key of ["access_logs.s3.bucket", "connection_logs.s3.bucket"]) {
        expect(attrs.find((a) => a.Key === key)?.Value).toEqual({
          Ref: expect.stringMatching(/^AlbLogsBucket[0-9A-F]{8}$/),
        });
      }
    });

    it("internal ALB: no deletion protection, drops invalid headers, logs under internal-alb/", () => {
      const albs = template.findResources("AWS::ElasticLoadBalancingV2::LoadBalancer", {
        Properties: { Scheme: "internal" },
      });
      expect(Object.keys(albs)).toHaveLength(1);
      const attrs = (Object.values(albs)[0]!.Properties.LoadBalancerAttributes ?? []) as Array<{
        Key: string;
        Value: unknown;
      }>;
      expect(attrs.find((a) => a.Key === "deletion_protection.enabled")?.Value).not.toBe("true");
      expect(attrs).toEqual(
        expect.arrayContaining([
          { Key: "routing.http.drop_invalid_header_fields.enabled", Value: "true" },
          { Key: "access_logs.s3.enabled", Value: "true" },
          { Key: "access_logs.s3.prefix", Value: `internal-alb/${envName}` },
        ]),
      );
      expect(attrs.find((a) => a.Key === "access_logs.s3.bucket")?.Value).toEqual({
        Ref: expect.stringMatching(/^AlbLogsBucket[0-9A-F]{8}$/),
      });
    });

    it("internal ALB SG has no 0.0.0.0/0 ingress (listener is open:false)", () => {
      const sgs = template.findResources("AWS::EC2::SecurityGroup");
      const ids = Object.keys(sgs).filter((id) => /^InternalAlbSecurityGroup[0-9A-F]{8}$/.test(id));
      expect(ids).toHaveLength(1);
      expect(sgs[ids[0]!]!.Properties.SecurityGroupIngress ?? []).toEqual([]);
      const standalone = Object.values(template.findResources("AWS::EC2::SecurityGroupIngress")).filter(
        (r) =>
          JSON.stringify(r.Properties.GroupId).includes("InternalAlbSecurityGroup") &&
          r.Properties.CidrIp === "0.0.0.0/0",
      );
      expect(standalone).toHaveLength(0);
    });

    it("AlbLogsBucket is SSE-S3, block-public, RETAIN, with a 90-day expiry", () => {
      const buckets = template.findResources("AWS::S3::Bucket");
      const ids = Object.keys(buckets).filter((id) => /^AlbLogsBucket[0-9A-F]{8}$/.test(id));
      expect(ids).toHaveLength(1);
      const bucket = buckets[ids[0]!]!;
      expect(bucket.DeletionPolicy).toBe("Retain");
      expect(bucket.UpdateReplacePolicy).toBe("Retain");
      expect(bucket.Properties.BucketEncryption).toEqual({
        ServerSideEncryptionConfiguration: [
          { ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
        ],
      });
      expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(bucket.Properties.LifecycleConfiguration.Rules).toEqual([
        expect.objectContaining({
          Id: `sps-alb-logs-expire-${envName}`,
          Status: "Enabled",
          ExpirationInDays: 90,
        }),
      ]);
    });

    it("AlbLogsBucket policy enforces SSL and grants ELB log delivery PutObject", () => {
      const policies = Object.values(template.findResources("AWS::S3::BucketPolicy")).filter((p) =>
        (p.Properties?.Bucket as { Ref?: string })?.Ref?.startsWith("AlbLogsBucket"),
      );
      expect(policies).toHaveLength(1);
      const statements = policies[0]!.Properties.PolicyDocument.Statement as Array<
        Record<string, unknown>
      >;
      expect(statements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Effect: "Deny",
            Condition: { Bool: { "aws:SecureTransport": "false" } },
          }),
          expect.objectContaining({ Effect: "Allow", Action: "s3:PutObject" }),
        ]),
      );
    });
  });
});

describe("AppStack app image digest pin (#2343)", () => {
  const DIGEST = `sha256:${"ab12".repeat(16)}`;

  function build(envName: "staging" | "prod", ctx: Record<string, unknown>) {
    const fixture = makeFixture(envName);
    for (const [k, v] of Object.entries(ctx)) fixture.app.node.setContext(k, v);
    const network = new NetworkStack(fixture.app, `Sps-Network-${envName}`, {
      env: fixture.env,
      envConfig: fixture.envConfig,
    });
    const stack = new AppStack(fixture.app, `Sps-App-${envName}`, {
      env: fixture.env,
      envConfig: fixture.envConfig,
      vpc: network.vpc,
    });
    return { stack, template: Template.fromStack(stack) };
  }

  type TaskDef = {
    Properties: { Family: string; ContainerDefinitions: Array<{ Name: string; Image: unknown }> };
  };

  /** The JSON-stringified Image of `container` in task family `family`. */
  function imageOf(template: Template, family: string, container: string): string {
    const all = Object.values(template.findResources("AWS::ECS::TaskDefinition")) as TaskDef[];
    const defs = all.filter((r) => r.Properties.Family === family);
    expect(defs).toHaveLength(1);
    const cd = defs[0].Properties.ContainerDefinitions.find((c) => c.Name === container);
    expect(cd).toBeDefined();
    return JSON.stringify(cd!.Image);
  }

  const errorsOf = (stack: AppStack) =>
    Annotations.fromStack(stack).findError("*", Match.stringLikeRegexp("#2343"));

  it("prod with -c appImageDigest pins sps-app and sps-migrate to repo@sha256 and raises no error", () => {
    const { stack, template } = build("prod", { appImageDigest: DIGEST });
    for (const [family, container] of [
      ["sps-app-prod", "app"],
      ["sps-migrate-prod", "migrate"],
    ]) {
      const image = imageOf(template, family, container);
      expect(image).toContain(`@${DIGEST}`);
      expect(image).not.toContain(":latest");
    }
    expect(errorsOf(stack)).toHaveLength(0);
  });

  it("prod without a digest and without the override carries an error (deploy/diff of Sps-App-prod fails)", () => {
    const { stack } = build("prod", {});
    expect(errorsOf(stack)).toHaveLength(1);
  });

  it("prod: the guard does not arm when the CLI selected only another stack (cdk deploy -e Sps-Edge-prod)", () => {
    const { stack, template } = build("prod", { "aws:cdk:bundling-stacks": ["Sps-Edge-prod"] });
    expect(errorsOf(stack)).toHaveLength(0);
    expect(imageOf(template, "sps-app-prod", "app")).toContain(":latest");
  });

  it("prod: the guard arms when the CLI selected Sps-App-prod (cdk deploy -e Sps-App-prod)", () => {
    const { stack } = build("prod", { "aws:cdk:bundling-stacks": ["Sps-App-prod"] });
    expect(errorsOf(stack)).toHaveLength(1);
  });

  it("prod with -c allowLatestAppImage=true synthesizes on :latest with no error (bootstrap / CI synth)", () => {
    const { stack, template } = build("prod", { allowLatestAppImage: "true" });
    expect(errorsOf(stack)).toHaveLength(0);
    expect(imageOf(template, "sps-app-prod", "app")).toContain(":latest");
  });

  it("staging is not gated: no digest -> :latest, no error", () => {
    const { stack, template } = build("staging", {});
    expect(errorsOf(stack)).toHaveLength(0);
    expect(imageOf(template, "sps-app-staging", "app")).toContain(":latest");
  });

  it("staging honours -c appImageDigest when given", () => {
    const { template } = build("staging", { appImageDigest: DIGEST });
    expect(imageOf(template, "sps-app-staging", "app")).toContain(`@${DIGEST}`);
  });

  it("the ETL-image families stay on :latest (deploy.yml pins them before each run-task)", () => {
    const { template } = build("prod", { appImageDigest: DIGEST });
    const image = imageOf(template, "sps-db-bootstrap-prod", "db-bootstrap");
    expect(image).toContain(":latest");
    expect(image).not.toContain(DIGEST);
  });

  it.each(["latest", "sha256:abc", `sha256:${"AB12".repeat(16)}`, "ab12".repeat(16)])(
    "a malformed appImageDigest (%s) fails synth",
    (bad) => {
      expect(() => build("prod", { appImageDigest: bad })).toThrow(/appImageDigest must be sha256/);
    },
  );
});

// Honors queue Run now: ONE action on ONE machine, and the flag ships dark.
describe("AppStack honors Run now", () => {
  for (const env of ["staging", "prod"] as const) {
    it(`${env}: grants states:StartExecution on scholars-honors-${env} only, flag off`, () => {
      const { template } = buildAppStack(env);
      const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter(
        (p) => p.Properties?.PolicyName === `sps-task-${env}-honors-run-now`,
      );
      expect(policies).toHaveLength(1);
      const statements = policies[0].Properties.PolicyDocument.Statement;
      expect(statements).toHaveLength(1);
      expect(statements[0].Action).toBe("states:StartExecution");
      expect(JSON.stringify(statements[0].Resource)).toContain(
        `:stateMachine:scholars-honors-${env}`,
      );
      const json = JSON.stringify(template.toJSON());
      expect(json).toContain('"Name":"HONORS_RUN_NOW","Value":"off"');
      expect(json).toContain('"Name":"HONORS_STATE_MACHINE_ARN"');
    });
  }
});
