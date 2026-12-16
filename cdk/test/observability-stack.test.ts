import * as fs from "node:fs";
import * as path from "node:path";
import { Match, Template } from "aws-cdk-lib/assertions";
import { type SpsEnvConfig } from "../lib/config";
import { AppStack } from "../lib/app-stack";
import { DataStack } from "../lib/data-stack";
import { DrBackupVaultStack } from "../lib/dr-backup-vault-stack";
import { EtlStack } from "../lib/etl-stack";
import { NetworkStack } from "../lib/network-stack";
import { SpsObservabilityStack } from "../lib/observability-stack";
import { makeFixture } from "./test-utils";

function buildObservabilityStack(
  envName: "staging" | "prod",
  envConfigOverride: Partial<SpsEnvConfig> = {},
): {
  template: Template;
  stack: SpsObservabilityStack;
  appTemplate: Template;
  data: DataStack;
} {
  const fixture = makeFixture(envName);
  const envConfig = { ...fixture.envConfig, ...envConfigOverride };
  const network = new NetworkStack(fixture.app, `Sps-Network-${envName}`, {
    env: fixture.env,
    envConfig,
  });
  const drVault = new DrBackupVaultStack(
    fixture.app,
    `Sps-DrBackupVault-${envName}`,
    {
      env: fixture.drEnv,
      envConfig,
      crossRegionReferences: true,
    },
  );
  const data = new DataStack(fixture.app, `Sps-Data-${envName}`, {
    env: fixture.env,
    envConfig,
    crossRegionReferences: true,
    vpc: network.vpc,
    drBackupVault: drVault.vault,
  });
  const app = new AppStack(fixture.app, `Sps-App-${envName}`, {
    env: fixture.env,
    envConfig,
    vpc: network.vpc,
  });
  const etl = new EtlStack(fixture.app, `Sps-Etl-${envName}`, {
    env: fixture.env,
    envConfig,
    vpc: network.vpc,
    ecsCluster: app.ecsCluster,
    etlEcrRepository: app.etlEcrRepository,
    bulkDataRuleEcrRepository: app.bulkDataRuleEcrRepository,
  });
  const stack = new SpsObservabilityStack(
    fixture.app,
    `Sps-Observability-${envName}`,
    {
      env: fixture.env,
      envConfig,
      appStack: app,
      dataStack: data,
      etlStack: etl,
    },
  );
  return {
    template: Template.fromStack(stack),
    stack,
    appTemplate: Template.fromStack(app),
    data,
  };
}

/**
 * Read an alarm's metric shape regardless of HOW the alarm expresses it.
 *
 * A single-metric alarm carries `MetricName`/`Statistic`/`Period` at the top
 * level. A metric-math alarm (#2302's `errors + throttles`) carries NONE of
 * those: it has a `Metrics` array whose entries each nest a `MetricStat`,
 * plus one entry holding the `Expression`. An assertion written against the
 * top-level properties would not fail when an alarm is converted to an
 * expression -- it would silently match nothing and stop checking.
 */
function alarmMetricShape(props: Record<string, unknown> | undefined): {
  names: string[];
  stats: string[];
  periods: number[];
  expression: string | undefined;
} {
  const metrics: unknown[] = Array.isArray(props?.Metrics)
    ? (props.Metrics as unknown[])
    : [];
  if (metrics.length === 0) {
    const name = props?.MetricName;
    const stat = props?.Statistic;
    const period = props?.Period;
    return {
      names: typeof name === "string" ? [name] : [],
      stats: typeof stat === "string" ? [stat] : [],
      periods: typeof period === "number" ? [period] : [],
      expression: undefined,
    };
  }
  const entries = metrics as ReadonlyArray<{
    Expression?: unknown;
    MetricStat?: {
      Period?: unknown;
      Stat?: unknown;
      Metric?: { MetricName?: unknown };
    };
  }>;
  return {
    names: entries
      .map((m) => m.MetricStat?.Metric?.MetricName)
      .filter((n): n is string => typeof n === "string")
      .sort(),
    stats: entries
      .map((m) => m.MetricStat?.Stat)
      .filter((s): s is string => typeof s === "string"),
    periods: entries
      .map((m) => m.MetricStat?.Period)
      .filter((p): p is number => typeof p === "number"),
    expression: entries
      .map((m) => m.Expression)
      .find((e): e is string => typeof e === "string"),
  };
}

// CloudWatch alarm descriptions accept the full printable-ASCII set (broader
// than EC2 SG-ingress descriptions). The invariant Footgun #6 protects
// against is non-ASCII characters (`->`, `--`, paragraph-sign, etc.) that
// silently pass synth and fail at deploy; alarm descriptions have the same
// failure-mode risk via SNS notification formatters even though the actual
// CloudWatch API is more permissive. Keep the assertion at "printable
// ASCII" so legitimate alarm text (percentages, math symbols) is allowed.
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

describe("SpsObservabilityStack", () => {
  // ----------------------------------------------------------------------
  // Prod
  // ----------------------------------------------------------------------
  describe("prod", () => {
    const { template } = buildObservabilityStack("prod");

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    it("creates exactly 29 CloudWatch alarms (14 platform + 1 B27 relay-errors + 5 edge + 3 ETL heartbeat warns + 1 /search surge + 1 fingerprint block + 4 app task crash)", () => {
      template.resourceCountIs("AWS::CloudWatch::Alarm", 29);
    });

    it("every alarm name contains the prod env literal (Footgun #4)", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      const names = Object.values(alarms)
        .map((r) => r.Properties?.AlarmName as string | undefined)
        .filter((n): n is string => typeof n === "string");
      expect(names).toHaveLength(29);
      for (const name of names) {
        expect(name).toMatch(/-prod$/);
      }
    });

    it("alarm names cover the twelve platform surfaces, the B27 relay-errors alarm, the four #1934 edge alarms, and the #1936 origin-latency alarm", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      const names = Object.values(alarms)
        .map((r) => r.Properties?.AlarmName as string | undefined)
        .filter((n): n is string => typeof n === "string")
        .sort();
      expect(names).toEqual(
        [
          "sps-alb-5xx-rate-prod",
          "sps-alb-latency-p99-prod",
          "sps-alb-unhealthy-hosts-prod",
          "sps-app-heap-oom-prod",
          "sps-app-isr-s3-errors-prod",
          "sps-app-memory-high-prod",
          "sps-app-task-crash-prod",
          "sps-aurora-acu-prod",
          "sps-aurora-reader-acu-prod",
          "sps-aurora-connections-prod",
          "sps-aurora-cpu-prod",
          "sps-db-pool-timeout-prod",
          "sps-ecs-task-shortfall-prod",
          "sps-edge-origin-cert-expiring-prod",
          "sps-edge-origin-down-prod",
          "sps-edge-origin-latency-p99-prod",
          "sps-edge-probe-stalled-prod",
          "sps-edge-unreachable-prod",
          "sps-edit-authz-denied-prod",
          "sps-role-check-failed-prod",
          "sps-etl-duration-margin-prod",
          "sps-etl-retry-storm-prod",
          "sps-etl-unregistered-prod",
          "sps-opensearch-breaker-prod",
          "sps-opensearch-cluster-red-prod",
          "sps-opensearch-jvm-pressure-prod",
          "sps-oncall-relay-errors-prod",
          "sps-search-challenge-surge-prod",
          "sps-search-fingerprint-blocks-prod",
        ].sort(),
      );
    });

    it("every alarm description is ASCII-only (Footgun #6)", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      for (const r of Object.values(alarms)) {
        const desc = r.Properties?.AlarmDescription as string | undefined;
        if (desc !== undefined) {
          expect(desc).toMatch(PRINTABLE_ASCII);
        }
      }
    });

    it("each simple alarm has at most one action; the five composite-child alarms have none", () => {
      // 5xx-rate / unhealthy-hosts / task-shortfall / origin-down /
      // edge-unreachable feed the app-unavailable composite and carry no direct
      // action (so a serving cascade pages once via the composite, not five
      // times). Every other simple alarm publishes to exactly one topic --
      // including the #1934 cert-expiry alarm, which is warn-tier and
      // deliberately NOT a composite child.
      const childNames = new Set([
        "sps-alb-5xx-rate-prod",
        "sps-alb-unhealthy-hosts-prod",
        "sps-ecs-task-shortfall-prod",
        "sps-edge-origin-down-prod",
        "sps-edge-unreachable-prod",
      ]);
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      for (const r of Object.values(alarms)) {
        const name = r.Properties?.AlarmName as string | undefined;
        const actions = (r.Properties?.AlarmActions ?? []) as unknown[];
        if (typeof name === "string" && childNames.has(name)) {
          expect(actions).toHaveLength(0);
        } else {
          expect(actions).toHaveLength(1);
        }
      }
    });

    it("latency alarm threshold matches the SLO doc value (1.5s)", () => {
      const latency = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: {
          AlarmName: "sps-alb-latency-p99-prod",
        },
      });
      const props = Object.values(latency)[0]?.Properties;
      expect(props?.Threshold).toBe(1.5);
    });

    it("5xx-rate alarm uses a math expression, not a raw count", () => {
      const fivexx = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: {
          AlarmName: "sps-alb-5xx-rate-prod",
        },
      });
      const props = Object.values(fivexx)[0]?.Properties;
      expect(props?.Metrics).toBeDefined();
      // Threshold is 1% (percentage); MathExpression returns a percentage.
      expect(props?.Threshold).toBe(1);
    });

    it("5xx-rate alarm gates the rate behind a minimum absolute 5xx count", () => {
      // Regression guard for the 2026-05-26 low-traffic flap: a single stray
      // 5xx in a single-digit-request window must not page. The expression
      // returns 0 until at least MIN_5XX_FOR_RATE_ALARM (5) errors land.
      const fivexx = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: {
          AlarmName: "sps-alb-5xx-rate-prod",
        },
      });
      const props = Object.values(fivexx)[0]?.Properties;
      const metrics = (props?.Metrics ?? []) as Array<{ Expression?: string }>;
      const expr = metrics.find((m) => typeof m.Expression === "string")
        ?.Expression;
      expect(expr).toContain("m5xx >= 5");
    });

    it("creates three SNS topics (page + notify + warn) with the documented names", () => {
      template.resourceCountIs("AWS::SNS::Topic", 3);
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-alarms-prod",
      });
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-notify-prod",
      });
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-warn-prod",
      });
    });

    it("notify topic has exactly one email subscription to the operator", () => {
      // Five AWS::SNS::Subscription resources total: email on notify topic,
      // Lambda on page topic (the B27 relay), Lambda on the new warn topic
      // (relay routes it to the P2 channel), (#595) Lambda on the cross-stack
      // etl-failures topic, and (PR-7) Lambda on the cross-stack etl-page topic.
      template.resourceCountIs("AWS::SNS::Subscription", 5);
      template.hasResourceProperties("AWS::SNS::Subscription", {
        Protocol: "email",
        Endpoint: "paa2013@med.cornell.edu",
      });
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-prod",
      )?.[0];
      expect(notifyLogicalId).toBeDefined();
      const subs = template.findResources("AWS::SNS::Subscription");
      const emailSub = Object.values(subs).find(
        (r) =>
          (r.Properties as { Protocol?: string } | undefined)?.Protocol ===
          "email",
      );
      const topicRef = (emailSub?.Properties as
        | { TopicArn?: { Ref?: string } }
        | undefined)?.TopicArn?.Ref;
      expect(topicRef).toBe(notifyLogicalId);
    });

    it("page topic carries exactly one SNS::Subscription -- the B27 Lambda relay", () => {
      const subs = template.findResources("AWS::SNS::Subscription");
      const topics = template.findResources("AWS::SNS::Topic");
      const pageLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-alarms-prod",
      )?.[0];
      const pageSubs = Object.values(subs).filter(
        (r) =>
          ((r.Properties as { TopicArn?: { Ref?: string } } | undefined)
            ?.TopicArn?.Ref ?? "") === pageLogicalId,
      );
      expect(pageSubs).toHaveLength(1);
      const proto = (pageSubs[0]?.Properties as { Protocol?: string } | undefined)
        ?.Protocol;
      expect(proto).toBe("lambda");
    });

    it("platform alarms route by severity tier: P1 -> page, P2 -> warn, relay-errors -> notify, composite-children -> none", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      const topicId = (name: string): string | undefined =>
        Object.entries(topics).find(
          ([, r]) =>
            (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
            name,
        )?.[0];
      const pageId = topicId("sps-alarms-prod");
      const warnId = topicId("sps-warn-prod");
      const notifyId = topicId("sps-notify-prod");
      expect(pageId).toBeDefined();
      expect(warnId).toBeDefined();
      expect(notifyId).toBeDefined();

      // Expected single-action destination per alarm; undefined = no action
      // (the composite-child indicators).
      const expected: Record<string, string | undefined> = {
        "sps-alb-latency-p99-prod": pageId,
        "sps-opensearch-breaker-prod": warnId,
        "sps-opensearch-cluster-red-prod": pageId,
        "sps-aurora-cpu-prod": warnId,
        // Serverless v2 ceiling indicator. prod-only by design — staging is
        // permanently at its MaxCapacity, so the alarm would be born in ALARM.
        "sps-aurora-acu-prod": warnId,
        "sps-aurora-reader-acu-prod": warnId,
        "sps-aurora-connections-prod": warnId,
        "sps-db-pool-timeout-prod": pageId,
        "sps-opensearch-jvm-pressure-prod": warnId,
        "sps-edit-authz-denied-prod": warnId,
        "sps-role-check-failed-prod": warnId,
        // #2190 -- the heartbeat's WARN lines: nothing has failed yet.
        "sps-etl-duration-margin-prod": warnId,
        "sps-etl-retry-storm-prod": warnId,
        "sps-etl-unregistered-prod": warnId,
        "sps-oncall-relay-errors-prod": notifyId,
        // #1934 -- origin-cert expiry is weeks of lead time, not an outage, so
        // it warns rather than pages and stays out of the composite.
        "sps-edge-origin-cert-expiring-prod": warnId,
        // The dead-detector signal: a monitoring failure, not a serving outage.
        "sps-edge-probe-stalled-prod": warnId,
        // #1936 -- origin latency near the 30s read timeout is a leading
        // indicator of 504s, not an outage: warn tier, not a composite child.
        "sps-edge-origin-latency-p99-prod": warnId,
        // ADR-017 -- the surge rule firing means visitors are being
        // challenged, not that the site is down: warn tier.
        "sps-search-challenge-surge-prod": warnId,
        "sps-search-fingerprint-blocks-prod": warnId,
        // 2026-11 OOM incident -- a crash fails in-flight requests: page in
        // prod, once, via the task-crash alarm. The OOM alarm names the cause
        // of that same crash, so it warns rather than paging a second time.
        // The S3 error rate and memory pressure come before it: warn.
        "sps-app-heap-oom-prod": warnId,
        "sps-app-task-crash-prod": pageId,
        "sps-app-isr-s3-errors-prod": warnId,
        "sps-app-memory-high-prod": warnId,
        "sps-alb-5xx-rate-prod": undefined,
        "sps-alb-unhealthy-hosts-prod": undefined,
        "sps-ecs-task-shortfall-prod": undefined,
        // #1934 composite children -- the edge leaves page via the composite.
        "sps-edge-origin-down-prod": undefined,
        "sps-edge-unreachable-prod": undefined,
      };

      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      let seen = 0;
      for (const r of Object.values(alarms)) {
        const name = r.Properties?.AlarmName as string | undefined;
        if (typeof name !== "string") continue;
        expect(Object.prototype.hasOwnProperty.call(expected, name)).toBe(true);
        seen++;
        const actions = (r.Properties?.AlarmActions ?? []) as Array<{
          Ref?: string;
        }>;
        const dest = expected[name];
        if (dest === undefined) {
          expect(actions).toHaveLength(0);
        } else {
          expect(actions).toHaveLength(1);
          expect(actions[0]?.Ref).toBe(dest);
        }
      }
      // 27 in prod; staging is 26 — it gets no ACU alarm (see the note above).
      expect(seen).toBe(29);
    });

    it("creates the app-unavailable composite that pages on the serving cascade", () => {
      template.resourceCountIs("AWS::CloudWatch::CompositeAlarm", 1);
      const composites = template.findResources(
        "AWS::CloudWatch::CompositeAlarm",
      );
      const props = Object.values(composites)[0]?.Properties as
        | {
            AlarmName?: string;
            AlarmRule?: unknown;
            AlarmActions?: Array<{ Ref?: string }>;
          }
        | undefined;
      expect(props?.AlarmName).toBe("sps-app-unavailable-prod");
      // Rule ORs the three serving-failure indicators (referenced by construct id).
      const rule = JSON.stringify(props?.AlarmRule);
      expect(rule).toContain("ALARM");
      expect(rule).toContain("PublicAlb5xxRateAlarm");
      expect(rule).toContain("PublicAlbUnhealthyHostsAlarm");
      expect(rule).toContain("EcsTaskShortfallAlarm");
      // Pages on the page topic (P1).
      const topics = template.findResources("AWS::SNS::Topic");
      const pageId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-alarms-prod",
      )?.[0];
      expect(props?.AlarmActions).toHaveLength(1);
      expect(props?.AlarmActions?.[0]?.Ref).toBe(pageId);
    });

    it("creates the account-wide monthly budget (prod only) with three notifications", () => {
      template.resourceCountIs("AWS::Budgets::Budget", 1);
      const budgets = template.findResources("AWS::Budgets::Budget");
      const props = Object.values(budgets)[0]?.Properties;
      expect(props?.Budget?.BudgetName).toBe("sps-monthly-budget");
      expect(props?.Budget?.BudgetLimit?.Amount).toBe(600);
      expect(props?.Budget?.TimeUnit).toBe("MONTHLY");
      const notifs = props?.NotificationsWithSubscribers as
        | unknown[]
        | undefined;
      expect(notifs).toHaveLength(3);
    });

    it("budget subscribers all point at the notify topic (B23 split)", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-prod",
      )?.[0];
      expect(notifyLogicalId).toBeDefined();
      const budgets = template.findResources("AWS::Budgets::Budget");
      const props = Object.values(budgets)[0]?.Properties;
      const notifs = (props?.NotificationsWithSubscribers ?? []) as Array<{
        Subscribers: Array<{
          Address: { Ref?: string } | string;
          SubscriptionType: string;
        }>;
      }>;
      const addresses = notifs.flatMap((n) =>
        n.Subscribers.map((s) =>
          typeof s.Address === "string" ? s.Address : s.Address?.Ref,
        ),
      );
      expect(addresses).toHaveLength(3);
      for (const ref of addresses) {
        expect(ref).toBe(notifyLogicalId);
      }
    });

    it("cost-anomaly subscriber points at the notify topic (B23 split)", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-prod",
      )?.[0];
      const subs = template.findResources("AWS::CE::AnomalySubscription");
      const props = Object.values(subs)[0]?.Properties as
        | {
            Subscribers?: Array<{
              Address: { Ref?: string } | string;
              Type: string;
            }>;
          }
        | undefined;
      expect(props?.Subscribers).toHaveLength(1);
      const addr = props?.Subscribers?.[0]?.Address;
      const ref = typeof addr === "string" ? addr : addr?.Ref;
      expect(ref).toBe(notifyLogicalId);
    });

    it("creates the Cost Anomaly Detection monitor + subscription (prod only)", () => {
      template.resourceCountIs("AWS::CE::AnomalyMonitor", 1);
      template.resourceCountIs("AWS::CE::AnomalySubscription", 1);
      template.hasResourceProperties("AWS::CE::AnomalyMonitor", {
        MonitorName: "sps-anomaly-monitor",
        MonitorType: "DIMENSIONAL",
        MonitorDimension: "SERVICE",
      });
    });

    // Footgun #7 (#440): Cost Explorer rejects `Frequency: DAILY|WEEKLY` when
    // any subscriber is `Type: SNS` -- HTTP 400 at deploy time, no CDK synth
    // signal. Mirror the #429 / #431 pattern: assert the legal value AND
    // assert zero of the illegal ones, so a future PR that flips back to
    // DAILY for any reason is caught at vitest time.
    it("AnomalySubscription frequency is IMMEDIATE (Cost Explorer + SNS subscriber constraint, Footgun #7)", () => {
      template.hasResourceProperties("AWS::CE::AnomalySubscription", {
        Frequency: "IMMEDIATE",
      });
      template.resourcePropertiesCountIs(
        "AWS::CE::AnomalySubscription",
        { Frequency: Match.stringLikeRegexp("DAILY|WEEKLY") },
        0,
      );
    });

    it("AnomalySubscription subscribers are all Type: SNS pointed at notify topic", () => {
      // Belt-and-suspenders for the Frequency constraint above: if the
      // subscriber list ever gains an EMAIL row, that's fine on its own, but
      // the Frequency=IMMEDIATE assertion must still hold (any SNS subscriber
      // forces IMMEDIATE -- mixing EMAIL doesn't relax it).
      const subs = template.findResources("AWS::CE::AnomalySubscription");
      const props = Object.values(subs)[0]?.Properties as
        | { Subscribers?: Array<{ Type: string }> }
        | undefined;
      expect(props?.Subscribers).toBeDefined();
      expect(props!.Subscribers!.length).toBeGreaterThanOrEqual(1);
      const snsSubs = props!.Subscribers!.filter((s) => s.Type === "SNS");
      expect(snsSubs.length).toBeGreaterThanOrEqual(1);
    });

    it("grants budgets.amazonaws.com and costalerts.amazonaws.com publish on the notify topic only (B23)", () => {
      const policies = template.findResources("AWS::SNS::TopicPolicy");
      // Exactly one topic policy in the stack — on the notify topic.
      expect(Object.keys(policies)).toHaveLength(1);
      const policy = Object.values(policies)[0];
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-prod",
      )?.[0];
      const pageLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-alarms-prod",
      )?.[0];
      const policyTopicsRaw = policy?.Properties?.Topics as
        | Array<{ Ref?: string }>
        | undefined;
      const policyTopicRefs = (policyTopicsRaw ?? [])
        .map((t) => t.Ref)
        .filter((r): r is string => typeof r === "string");
      expect(policyTopicRefs).toContain(notifyLogicalId);
      expect(policyTopicRefs).not.toContain(pageLogicalId);
      const statements = policy?.Properties?.PolicyDocument?.Statement as Array<{
        Action: string;
        Principal: { Service: string };
      }>;
      const services = statements
        .map((s) => s.Principal?.Service)
        .filter((s): s is string => typeof s === "string")
        .sort();
      expect(services).toContain("budgets.amazonaws.com");
      expect(services).toContain("costalerts.amazonaws.com");
    });

    // #2279 fixed this on the ETL topics and left sps-notify carrying the same
    // defect: an explicit TopicPolicy REPLACES SNS's implicit default, so a
    // topic that grants any service principal without also granting CloudWatch
    // silently denies every alarm pointed at it. Here that is
    // sps-oncall-relay-errors-prod — the alarm whose whole job is to fire when
    // the relay is broken. Asserted over EVERY policy in the stack so the next
    // topic to acquire one fails here instead of in production.
    it("every explicit SNS topic policy lets cloudwatch publish, source-account scoped", () => {
      const policies = template.findResources("AWS::SNS::TopicPolicy");
      expect(Object.keys(policies).length).toBeGreaterThan(0);
      const missing: string[] = [];
      for (const [id, policy] of Object.entries(policies)) {
        const statements = (policy?.Properties?.PolicyDocument?.Statement ??
          []) as Array<{
          Action?: unknown;
          Principal?: { Service?: unknown };
          Condition?: { StringEquals?: Record<string, unknown> };
        }>;
        const ok = statements.some((s) => {
          const svc = s.Principal?.Service;
          const services = typeof svc === "string" ? [svc] : Array.isArray(svc) ? svc : [];
          if (!services.includes("cloudwatch.amazonaws.com")) return false;
          const actions = typeof s.Action === "string" ? [s.Action] : (s.Action as string[]) ?? [];
          if (!actions.includes("sns:Publish")) return false;
          // A bare grant is broader than the default policy it restores.
          return s.Condition?.StringEquals?.["aws:SourceAccount"] !== undefined;
        });
        if (!ok) missing.push(id);
      }
      expect(missing).toEqual([]);
    });

    it("emits AlarmTopicArn, NotifyTopicArn, and OncallRelayFunctionArn CFN outputs", () => {
      template.hasOutput("AlarmTopicArn", {});
      template.hasOutput("NotifyTopicArn", {});
      template.hasOutput("WarnTopicArn", {});
      template.hasOutput("OncallRelayFunctionArn", {});
    });

    it("new SNS topic display names + NotifyTopicArn description are printable ASCII (Footgun #6)", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      for (const r of Object.values(topics)) {
        const dn = (r.Properties as { DisplayName?: string } | undefined)
          ?.DisplayName;
        if (typeof dn === "string") expect(dn).toMatch(PRINTABLE_ASCII);
      }
      const outputs = template.findOutputs("NotifyTopicArn");
      const desc = Object.values(outputs)[0]?.Description as
        | string
        | undefined;
      expect(desc).toBeDefined();
      expect(desc!).toMatch(PRINTABLE_ASCII);
    });

    it("introduces exactly two log groups -- the B27 relay's and the #1934 edge probe's", () => {
      // Pre-B27 this asserted zero; each Lambda owns its log group explicitly
      // (rather than via NodejsFunction `logRetention`, which would inflate the
      // Lambda + Role counts via a CFN custom resource).
      template.resourceCountIs("AWS::Logs::LogGroup", 2);
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: "/aws/lambda/sps-oncall-relay-prod",
        RetentionInDays: 30,
      });
      // Shorter retention on the probe: its reason to exist is the Embedded
      // Metric Format extraction, and the metrics outlive the log lines.
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: "/aws/lambda/sps-edge-origin-probe-prod",
        RetentionInDays: 14,
      });
    });

    it("creates the B02 edit_authz_denied metric filter on the app log group", () => {
      template.resourceCountIs("AWS::Logs::MetricFilter", 9);
      const filters = template.findResources("AWS::Logs::MetricFilter", {
        Properties: { FilterName: "sps-edit-authz-denied-prod" },
      });
      const props = Object.values(filters)[0]?.Properties;
      expect(props?.FilterPattern).toBe('{ $.event = "edit_authz_denied" }');
      const transforms = props?.MetricTransformations as
        | Array<{
            MetricNamespace: string;
            MetricName: string;
            MetricValue: string;
          }>
        | undefined;
      expect(transforms).toHaveLength(1);
      expect(transforms?.[0]?.MetricNamespace).toBe("SPS/Auth/prod");
      expect(transforms?.[0]?.MetricName).toBe("EditAuthzDenied");
      // The log group reference resolves to AppStack's app log group via
      // CloudFormation `Fn::ImportValue`; assert the destination LogGroupName
      // shape matches the AppStack-owned env-prefixed group.
      const logGroupName = props?.LogGroupName;
      expect(logGroupName).toBeDefined();
    });

    // #2190 -- the etl:freshness heartbeat's WARN lines reach sps-warn. The
    // patterns are quoted literal phrases (the ECS log lines are plain text, so
    // a JSON pattern would never match), on the ETL log group BY NAME (no
    // EtlStack export), and their text is drift-tested against
    // lib/etl/duration-margin.ts in tests/unit/duration-margin.test.ts.
    it.each([
      ["sps-etl-duration-margin-prod", '"WARN margin"', "EtlDurationMarginWarn"],
      ["sps-etl-retry-storm-prod", '"WARN retries"', "EtlRetryStormWarn"],
      ["sps-etl-unregistered-prod", '"WARN unregistered"', "EtlUnregisteredWarn"],
    ])("%s counts %s on the ETL log group into SPS/Etl/prod", (name, pattern, metric) => {
      template.hasResourceProperties("AWS::Logs::MetricFilter", {
        FilterName: name,
        LogGroupName: "/aws/ecs/sps-etl-prod",
        FilterPattern: pattern,
        MetricTransformations: [
          Match.objectLike({
            MetricNamespace: "SPS/Etl/prod",
            MetricName: metric,
            MetricValue: "1",
            DefaultValue: 0,
          }),
        ],
      });
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: name,
        Namespace: "SPS/Etl/prod",
        MetricName: metric,
        Statistic: "Sum",
        Threshold: 0,
        ComparisonOperator: "GreaterThanThreshold",
        TreatMissingData: "notBreaching",
      });
    });

    it("the warn topic carries no explicit TopicPolicy, so CloudWatch alarms can publish (#2279)", () => {
      // An explicit policy REPLACES the implicit same-account default; one that
      // granted only some service would silently mute every alarm on the topic.
      const topics = template.findResources("AWS::SNS::Topic");
      const warnId = Object.entries(topics).find(
        ([, r]) => (r.Properties as { TopicName?: string }).TopicName === "sps-warn-prod",
      )?.[0];
      const policies = template.findResources("AWS::SNS::TopicPolicy");
      const onWarn = Object.values(policies).filter((p) =>
        JSON.stringify(p.Properties?.Topics ?? []).includes(`"${warnId}"`),
      );
      expect(onWarn).toEqual([]);
    });

    it("alarms on the first circuit_breaking_exception in the app log", () => {
      const filters = template.findResources("AWS::Logs::MetricFilter", {
        Properties: { FilterName: "sps-opensearch-breaker-prod" },
      });
      expect(Object.keys(filters)).toHaveLength(1);
      expect(Object.values(filters)[0]?.Properties?.FilterPattern).toBe(
        '"circuit_breaking_exception"',
      );
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-opensearch-breaker-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Threshold).toBe(0);
      expect(props?.DatapointsToAlarm).toBe(1);
      expect(props?.Namespace).toBe("SPS/Search/prod");
    });

    it("the edit_authz_denied alarm has the right threshold and SNS action", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-edit-authz-denied-prod" },
      });
      expect(Object.keys(alarms)).toHaveLength(1);
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Threshold).toBe(3);
      expect(props?.EvaluationPeriods).toBe(2);
      expect(props?.DatapointsToAlarm).toBe(2);
      expect(props?.ComparisonOperator).toBe("GreaterThanThreshold");
      expect(props?.Statistic).toBe("Sum");
      expect(props?.Period).toBe(300);
      expect(props?.Namespace).toBe("SPS/Auth/prod");
      expect(props?.MetricName).toBe("EditAuthzDenied");
      expect(props?.TreatMissingData).toBe("notBreaching");
      const actions = props?.AlarmActions as unknown[] | undefined;
      expect(actions).toHaveLength(1);
    });

    it("the role-check-failed filter + alarm catch every *_check_failed event and warn", () => {
      template.hasResourceProperties("AWS::Logs::MetricFilter", {
        FilterName: "sps-role-check-failed-prod",
        FilterPattern: '{ $.event = "*_check_failed" }',
        MetricTransformations: [
          Match.objectLike({
            MetricNamespace: "SPS/Auth/prod",
            MetricName: "RoleCheckFailed",
            MetricValue: "1",
            DefaultValue: 0,
          }),
        ],
      });
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-role-check-failed-prod" },
      });
      expect(Object.keys(alarms)).toHaveLength(1);
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Threshold).toBe(0);
      expect(props?.ComparisonOperator).toBe("GreaterThanThreshold");
      expect(props?.Statistic).toBe("Sum");
      expect(props?.Period).toBe(3600);
      expect(props?.Namespace).toBe("SPS/Auth/prod");
      expect(props?.MetricName).toBe("RoleCheckFailed");
      expect(props?.TreatMissingData).toBe("notBreaching");
    });

    // --------------------------------------------------------------------
    // 2026-11 OOM incident -- app task crash alarms. ECS replaced each
    // crashed task before the serving alarms could see it; ALB p99 latency
    // was the only signal.
    // --------------------------------------------------------------------
    const filterOn = (filterName: string): unknown =>
      Object.values(
        template.findResources("AWS::Logs::MetricFilter", {
          Properties: { FilterName: filterName },
        }),
      )[0]?.Properties?.LogGroupName;

    it("alarms on the first JavaScript heap OOM in the app log", () => {
      template.hasResourceProperties("AWS::Logs::MetricFilter", {
        FilterName: "sps-app-heap-oom-prod",
        FilterPattern: '"JavaScript heap out of memory"',
        MetricTransformations: [
          Match.objectLike({
            MetricNamespace: "SPS/App/prod",
            MetricName: "HeapOutOfMemory",
            MetricValue: "1",
            DefaultValue: 0,
          }),
        ],
      });
      // Same (app) log group as the edit_authz_denied filter.
      expect(filterOn("sps-app-heap-oom-prod")).toEqual(filterOn("sps-edit-authz-denied-prod"));
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-app-heap-oom-prod",
        Namespace: "SPS/App/prod",
        MetricName: "HeapOutOfMemory",
        Statistic: "Sum",
        Period: 300,
        Threshold: 1,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        ComparisonOperator: "GreaterThanOrEqualToThreshold",
        TreatMissingData: "notBreaching",
      });
    });

    it("warns when ISR cache S3 errors reach 150 per 5 minutes for two windows", () => {
      template.hasResourceProperties("AWS::Logs::MetricFilter", {
        FilterName: "sps-app-isr-s3-errors-prod",
        FilterPattern: '{ $.event = "isr_cache_s3_error" }',
        MetricTransformations: [
          Match.objectLike({
            MetricNamespace: "SPS/App/prod",
            MetricName: "IsrCacheS3Error",
            MetricValue: "1",
            DefaultValue: 0,
          }),
        ],
      });
      expect(filterOn("sps-app-isr-s3-errors-prod")).toEqual(
        filterOn("sps-edit-authz-denied-prod"),
      );
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-app-isr-s3-errors-prod",
        Namespace: "SPS/App/prod",
        MetricName: "IsrCacheS3Error",
        Statistic: "Sum",
        Period: 300,
        Threshold: 150,
        EvaluationPeriods: 2,
        DatapointsToAlarm: 2,
        ComparisonOperator: "GreaterThanOrEqualToThreshold",
        TreatMissingData: "notBreaching",
      });
      // The filter keys on the event name the cache handler logs; a rename
      // there would silently stop the metric.
      const handler = fs.readFileSync(
        path.resolve(__dirname, "../../lib/cache/s3-cache-handler.js"),
        "utf8",
      );
      expect(handler).toContain('event: "isr_cache_s3_error"');
    });

    it("counts app task crashes with an EventBridge rule that skips deploys and scale-in", () => {
      template.hasResourceProperties("AWS::Events::Rule", {
        Name: "sps-app-task-crash-prod",
        State: "ENABLED",
        EventPattern: {
          source: ["aws.ecs"],
          "detail-type": ["ECS Task State Change"],
          detail: {
            lastStatus: ["STOPPED"],
            group: ["service:sps-app-prod"],
            // Deploys and scale-in stop tasks with ServiceSchedulerInitiated.
            stopCode: ["EssentialContainerExited"],
          },
        },
        Targets: [Match.objectLike({ Arn: Match.anyValue() })],
      });
      // The target keeps each stopped-task event for 14 days, after ECS has
      // forgotten the task.
      template.hasResourceProperties("AWS::SQS::Queue", {
        QueueName: "sps-app-task-crashes-prod",
        MessageRetentionPeriod: 1209600,
        SqsManagedSseEnabled: true,
      });
      // Alarmed on the rule's own metric, by its literal name: the relay
      // would render a raw event as an ETL Step Functions card.
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-app-task-crash-prod",
        Namespace: "AWS/Events",
        MetricName: "MatchedEvents",
        Dimensions: [{ Name: "RuleName", Value: "sps-app-task-crash-prod" }],
        Statistic: "Sum",
        Period: 300,
        Threshold: 1,
        EvaluationPeriods: 1,
        DatapointsToAlarm: 1,
        ComparisonOperator: "GreaterThanOrEqualToThreshold",
        TreatMissingData: "notBreaching",
      });
    });

    it("warns when the fullest app task stays above 85% memory for 15 minutes", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-app-memory-high-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Namespace).toBe("AWS/ECS");
      expect(props?.MetricName).toBe("MemoryUtilization");
      // Maximum = the single fullest task; Average would dilute it.
      expect(props?.Statistic).toBe("Maximum");
      expect(props?.Period).toBe(300);
      expect(props?.Threshold).toBe(85);
      expect(props?.EvaluationPeriods).toBe(3);
      expect(props?.DatapointsToAlarm).toBe(3);
      expect(props?.ComparisonOperator).toBe("GreaterThanThreshold");
      expect(props?.TreatMissingData).toBe("notBreaching");
      const dims = (props?.Dimensions ?? []) as Array<{ Name: string }>;
      expect(dims.map((d) => d.Name).sort()).toEqual(["ClusterName", "ServiceName"]);
    });

    it("keeps the task crash alarms out of the app-unavailable composite", () => {
      // The composite means public serving is down. A crash that ECS replaced
      // is not that, and a child in ALARM would hold the composite there and
      // swallow the page for a real outage that starts meanwhile.
      const composites = template.findResources("AWS::CloudWatch::CompositeAlarm");
      const rule = JSON.stringify(Object.values(composites)[0]?.Properties?.AlarmRule as unknown);
      for (const id of [
        "AppHeapOomAlarm",
        "AppIsrS3ErrorAlarm",
        "AppTaskCrashAlarm",
        "AppMemoryHighAlarm",
      ]) {
        expect(rule).not.toContain(id);
      }
    });

    // --------------------------------------------------------------------
    // B27 -- on-call relay Lambda + Errors alarm
    // --------------------------------------------------------------------
    it("creates exactly two Lambda functions (B27 on-call relay + #1934 edge probe)", () => {
      template.resourceCountIs("AWS::Lambda::Function", 2);
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "sps-oncall-relay-prod",
        Runtime: "nodejs24.x",
        MemorySize: 256,
        Timeout: 10,
        Handler: "index.handler",
        Environment: {
          Variables: {
            TEAMS_WEBHOOK_SECRET_ARN: Match.anyValue(),
            TEAMS_WARN_WEBHOOK_SECRET_ARN: Match.anyValue(),
          },
        },
      });
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "sps-edge-origin-probe-prod",
        Runtime: "nodejs24.x",
        Handler: "index.handler",
        Environment: {
          Variables: {
            ENVIRONMENT: "prod",
            // The probe must dial the NetScaler VIP, NOT the public alias --
            // the edge WAF would block it from an AWS source address, and the
            // point is to exercise the origin leg the ALB alarms cannot see.
            ORIGIN_HOSTNAME: "cf-ns-scholars.weill.cornell.edu",
            ORIGIN_HEALTH_PATH: "/api/health",
            EDGE_URL: "https://scholars.weill.cornell.edu/",
            ORIGIN_SECRET_ID: "scholars/prod/edge/origin-shared-secret",
          },
        },
      });
    });

    // --------------------------------------------------------------------
    // #1934 -- edge origin-leg probe
    // --------------------------------------------------------------------
    it("the edge probe runs on a 5-minute schedule", () => {
      template.hasResourceProperties("AWS::Events::Rule", {
        Name: "sps-edge-origin-probe-prod",
        ScheduleExpression: "rate(5 minutes)",
        State: "ENABLED",
      });
    });

    it("the origin-down alarm does NOT treat missing data as breaching", () => {
      // Regression guard for a real false page on 2026-07-25. This alarm
      // originally used BREACHING to catch a dead probe, but CloudWatch
      // evaluates a new alarm's whole window immediately, so all three
      // not-yet-existent datapoints counted as breaches and it went ALARM ten
      // seconds after creation on a healthy system -- paging through the
      // composite. The dead-probe signal lives in sps-edge-probe-stalled-<env>
      // instead, which is warn-tier and outside the composite.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-edge-origin-down-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.TreatMissingData).toBe("notBreaching");
      expect(props?.ComparisonOperator).toBe("LessThanThreshold");
      expect(props?.Threshold).toBe(1);
      expect(props?.EvaluationPeriods).toBe(3);
      expect(props?.DatapointsToAlarm).toBe(3);
      expect(props?.Namespace).toBe("SPS/Edge-prod");
      expect(props?.MetricName).toBe("OriginProbeSuccess");
      // Minimum, not Average: one failed probe in three must not be averaged
      // away into a passing datapoint.
      expect(props?.Statistic).toBe("Minimum");
    });

    it("the dead-detector signal is warn-tier and OUTSIDE the composite", () => {
      // The half of the original BREACHING intent that survives. It keys on
      // Lambda Invocations -- the thing that actually goes missing when the
      // probe dies -- rather than on a missing OriginProbeSuccess, which is
      // indistinguishable from an origin that is merely down.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-edge-probe-stalled-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Namespace).toBe("AWS/Lambda");
      expect(props?.MetricName).toBe("Invocations");
      expect(props?.TreatMissingData).toBe("breaching");
      expect(props?.AlarmActions).toHaveLength(1);
      // Must NOT be a composite child -- a monitoring failure is not a
      // serving outage, and conflating them is what caused the false page.
      const composites = template.findResources(
        "AWS::CloudWatch::CompositeAlarm",
      );
      const rule = JSON.stringify(
        Object.values(composites)[0]?.Properties?.AlarmRule as unknown,
      );
      expect(rule).not.toContain("EdgeProbeStalledAlarm");
    });

    it("the origin-cert alarm warns 30 days out and is NOT a composite child", () => {
      // The origin cert is an InCommon wildcard on the NetScaler, not in ACM:
      // no auto-renewal and no AWS-side expiry event, so this is the only
      // warning that exists. Expiry is an instant 502 for all dynamic traffic.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-edge-origin-cert-expiring-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Threshold).toBe(30);
      expect(props?.ComparisonOperator).toBe("LessThanThreshold");
      expect(props?.MetricName).toBe("OriginCertDaysRemaining");
      // Warn tier -- exactly one action, and it is not the page topic.
      expect(props?.AlarmActions).toHaveLength(1);
    });

    it("the origin-latency alarm reads CloudFront OriginLatency p99 under the 30s read timeout (#1936)", () => {
      // CloudFront publishes only in us-east-1 under DistributionId +
      // Region=Global; missing either dimension yields an alarm with no data.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-edge-origin-latency-p99-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      expect(props?.Namespace).toBe("AWS/CloudFront");
      expect(props?.MetricName).toBe("OriginLatency");
      expect(props?.ExtendedStatistic).toBe("p99");
      expect(props?.Dimensions).toEqual(
        expect.arrayContaining([
          { Name: "DistributionId", Value: expect.any(String) },
          { Name: "Region", Value: "Global" },
        ]),
      );
      expect(props?.Dimensions).toHaveLength(2);
      // ms; must stay below CloudFront's default 30s OriginReadTimeout.
      expect(props?.Threshold).toBe(20000);
      expect(props?.Threshold).toBeLessThan(30000);
      expect(props?.ComparisonOperator).toBe("GreaterThanThreshold");
      expect(props?.EvaluationPeriods).toBe(3);
      expect(props?.DatapointsToAlarm).toBe(2);
      expect(props?.TreatMissingData).toBe("notBreaching");
      expect(props?.AlarmActions).toHaveLength(1);
      const composites = template.findResources(
        "AWS::CloudWatch::CompositeAlarm",
      );
      const rule = JSON.stringify(
        Object.values(composites)[0]?.Properties?.AlarmRule as unknown,
      );
      expect(rule).not.toContain("EdgeOriginLatencyP99Alarm");
    });

    it("the app-unavailable composite includes both edge leaves", () => {
      // Regression guard for the 2026-07-25 finding: the composite ORed three
      // ALB/ECS leaves, every one of which stays OK when the NetScaler VIP
      // stops forwarding, because the requests never reach the ALB at all.
      const composites = template.findResources(
        "AWS::CloudWatch::CompositeAlarm",
      );
      const rule = Object.values(composites)[0]?.Properties
        ?.AlarmRule as unknown;
      const serialized = JSON.stringify(rule);
      expect(serialized).toContain("EdgeOriginDownAlarm");
      expect(serialized).toContain("EdgeUnreachableAlarm");
    });

    it("the relay has a dead-letter queue so a dropped page stays recoverable", () => {
      // Regression guard for 2026-07-19: three `fetch failed` retries exhausted
      // in three minutes and the event -- the daily Freshness page for a
      // 34-day-stale Spotlight artifact -- was discarded with no way to read it
      // back. The errors alarm reports THAT a delivery failed, never WHAT was
      // lost; only the DLQ preserves the payload.
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "sps-oncall-relay-prod",
        DeadLetterConfig: { TargetArn: Match.anyValue() },
      });
      template.hasResourceProperties("AWS::SQS::Queue", {
        QueueName: "sps-oncall-relay-dlq-prod",
        MessageRetentionPeriod: 1209600, // 14 days, the SQS maximum
        SqsManagedSseEnabled: true,
      });
    });

    it("RELAY Lambda env vars carry only the secret ARN -- no URL-shaped values (T3)", () => {
      // Scoped to the relay by FunctionName, NOT `Object.values(fns)[0]`:
      // #1934 added a second Lambda, and index-0 selection would silently
      // start asserting against whichever function synthesizes first.
      //
      // The invariant is specific to the RELAY: its Teams webhook URL is a
      // secret and must arrive via Secrets Manager, never inlined into an env
      // var. It does NOT generalize -- the edge probe legitimately carries the
      // public `EDGE_URL`, which is the site's own published hostname.
      const fns = template.findResources("AWS::Lambda::Function", {
        Properties: { FunctionName: "sps-oncall-relay-prod" },
      });
      expect(Object.keys(fns)).toHaveLength(1);
      const props = Object.values(fns)[0]?.Properties as
        | { Environment?: { Variables?: Record<string, unknown> } }
        | undefined;
      const vars = props?.Environment?.Variables ?? {};
      expect(new Set(Object.keys(vars))).toEqual(
        new Set(["TEAMS_WEBHOOK_SECRET_ARN", "TEAMS_WARN_WEBHOOK_SECRET_ARN"]),
      );
      // No env-var key should match /url/i (T3 -- defense against a later
      // PR that smuggles the resolved URL into env vars by mistake).
      for (const k of Object.keys(vars)) {
        expect(k).not.toMatch(/url/i);
      }
    });

    it("the edge probe carries no secret VALUE in its environment", () => {
      // The probe reads the origin shared secret from Secrets Manager at
      // runtime. Its env carries the secret's ARN only -- a resolved 64-char
      // literal here would put the origin-guard secret in every
      // GetFunctionConfiguration caller's reach.
      const fns = template.findResources("AWS::Lambda::Function", {
        Properties: { FunctionName: "sps-edge-origin-probe-prod" },
      });
      const vars =
        ((Object.values(fns)[0]?.Properties as
          | { Environment?: { Variables?: Record<string, unknown> } }
          | undefined)?.Environment?.Variables ?? {}) as Record<string, unknown>;
      for (const [key, value] of Object.entries(vars)) {
        if (typeof value !== "string") continue;
        expect(value).not.toMatch(/^[0-9a-f]{32,}$/);
        if (/secret/i.test(key)) expect(key).toMatch(/_(ARN|ID)$/);
      }
    });

    it("Lambda IAM policy grants secretsmanager:GetSecretValue on the env-specific secret only", () => {
      // Walk the Lambda's default policy by hand -- `template.hasResource
      // Properties` won't help because the synthesized `Resource` is an
      // `Fn::Join` of tokens (region partition + account + name), not a
      // plain string Match.stringLikeRegexp can compare against.
      const policies = template.findResources("AWS::IAM::Policy");
      const lambdaPolicies = Object.entries(policies).filter(([id]) =>
        id.startsWith("OncallRelayFunctionServiceRoleDefaultPolicy"),
      );
      expect(lambdaPolicies).toHaveLength(1);
      const stmts = (lambdaPolicies[0]![1].Properties as {
        PolicyDocument?: {
          Statement?: Array<{
            Effect: string;
            Action: string[] | string;
            Resource: unknown;
          }>;
        };
      }).PolicyDocument?.Statement;
      expect(stmts).toBeDefined();
      expect(stmts!.length).toBeGreaterThanOrEqual(1);
      const grantStmt = stmts!.find((s) => {
        const acts = Array.isArray(s.Action) ? s.Action : [s.Action];
        return acts.includes("secretsmanager:GetSecretValue");
      });
      expect(grantStmt).toBeDefined();
      expect(grantStmt!.Effect).toBe("Allow");
      // Resource is the Fn::Join arn of the teams-webhook secret. Serialize
      // it and grep for the env-scoped name fragment -- that's the only
      // shape we care about for least-priv.
      expect(JSON.stringify(grantStmt!.Resource)).toContain(
        "scholars/prod/oncall/teams-webhook-url",
      );

      // Defense in depth: confirm the Lambda's default policy has NO
      // wildcard Action or wildcard Resource. The AWSLambdaBasicExecutionRole
      // managed policy is fine because it's a service-role attachment on
      // the role itself, not a statement in the default-policy doc.
      for (const pol of Object.values(policies)) {
        const allStmts = (pol.Properties as {
          PolicyDocument?: { Statement?: Array<{ Action?: unknown; Resource?: unknown }> };
        }).PolicyDocument?.Statement;
        if (!Array.isArray(allStmts)) continue;
        for (const s of allStmts) {
          const actions = Array.isArray(s.Action) ? s.Action : [s.Action];
          for (const a of actions) {
            expect(a).not.toBe("*");
          }
          const resources = Array.isArray(s.Resource) ? s.Resource : [s.Resource];
          for (const r of resources) {
            expect(r).not.toBe("*");
          }
        }
      }
    });

    it("Lambda's execution role attaches AWSLambdaBasicExecutionRole only", () => {
      const roles = template.findResources("AWS::IAM::Role");
      // Find the Lambda's service role -- the one whose AssumeRole principal is lambda.amazonaws.com.
      const lambdaRole = Object.values(roles).find((r) => {
        const stmts = (r.Properties as {
          AssumeRolePolicyDocument?: {
            Statement?: Array<{ Principal?: { Service?: string } }>;
          };
        }).AssumeRolePolicyDocument?.Statement;
        return stmts?.some((s) => s.Principal?.Service === "lambda.amazonaws.com");
      });
      expect(lambdaRole).toBeDefined();
      const managed = (lambdaRole?.Properties as
        | { ManagedPolicyArns?: unknown[] }
        | undefined)?.ManagedPolicyArns;
      expect(managed).toHaveLength(1);
    });

    it("the Lambda is the sole subscriber on the page topic", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      const pageLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-alarms-prod",
      )?.[0];
      const subs = template.findResources("AWS::SNS::Subscription", {
        Properties: { Protocol: "lambda" },
      });
      // Scope to the PAGE topic. The relay also subscribes to the cross-stack
      // etl-failures topic (#595), whose TopicArn is an Fn::ImportValue (no
      // `.Ref`), so it is excluded by the page-topic-ref filter -- the relay is
      // still the SOLE subscriber on the page topic itself.
      const pageSubs = Object.values(subs).filter(
        (s) =>
          ((s.Properties as { TopicArn?: { Ref?: string } } | undefined)
            ?.TopicArn?.Ref ?? "") === pageLogicalId,
      );
      expect(pageSubs).toHaveLength(1);
      const sub = pageSubs[0]?.Properties as
        | { TopicArn?: { Ref?: string }; Endpoint?: { "Fn::GetAtt"?: string[] } }
        | undefined;
      expect(sub?.TopicArn?.Ref).toBe(pageLogicalId);
      expect(sub?.Endpoint?.["Fn::GetAtt"]?.[0]).toMatch(/^OncallRelayFunction/);
    });

    it("OncallRelayErrors alarm watches DLQ depth + Throttles (#2302) via a MathExpression, threshold >= 1 over 5m, routes to the NOTIFY topic", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-oncall-relay-errors-prod" },
      });
      expect(Object.keys(alarms)).toHaveLength(1);
      const props = Object.values(alarms)[0]?.Properties;

      // DLQ depth = a page lost after all three attempts; a retried-then-
      // delivered 5xx must NOT fire (the Errors metric did). A throttled async
      // invocation sits in Lambda's retry queue for up to 6h before the DLQ,
      // so Throttles must stay summed in (#2302).
      const shape = alarmMetricShape(props);
      expect(shape.names).toEqual(["ApproximateNumberOfMessagesVisible", "Throttles"]);
      expect(shape.names).not.toContain("Errors");
      expect(shape.expression).toBe("lost + throttles");
      expect(shape.stats).toEqual(["Maximum", "Sum"]);
      expect(shape.periods).toEqual([300, 300]);

      expect(props?.Threshold).toBe(1);
      expect(props?.ComparisonOperator).toBe("GreaterThanOrEqualToThreshold");
      expect(props?.EvaluationPeriods).toBe(1);
      expect(props?.DatapointsToAlarm).toBe(1);
      expect(props?.TreatMissingData).toBe("notBreaching");

      // Routes to NOTIFY topic, not page -- SPEC § Failure-mode design.
      // The page topic flows through this Lambda; routing its failure
      // alarm back through itself would either flap silently or mask the
      // original alarm. Notify (email) is the out-of-band fallback.
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-prod",
      )?.[0];
      const actions = props?.AlarmActions as Array<{ Ref?: string }> | undefined;
      expect(actions).toHaveLength(1);
      expect(actions?.[0]?.Ref).toBe(notifyLogicalId);
    });

    it("OncallRelayErrors alarm still fires on a Throttles-only breach (no Errors) -- the #2302 gap", () => {
      // This test does not simulate a runtime breach (that's CloudWatch's
      // job); it asserts the alarm's declared math is capable of one. A
      // MathExpression's Metrics array carries an id per input plus one
      // `ReturnData: true` entry for the expression result itself -- if the
      // Throttles metric were ever dropped from `usingMetrics`, or the
      // expression stopped summing it, a sustained Throttles-only signal
      // (e.g. the reserved-concurrency mute path in docs/oncall.md) would
      // again produce zero signal on this alarm, silently.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-oncall-relay-errors-prod" },
      });
      const props = Object.values(alarms)[0]?.Properties;
      const metrics = (
        Array.isArray(props?.Metrics) ? props.Metrics : []
      ) as ReadonlyArray<{
        Id?: string;
        Expression?: string;
        ReturnData?: boolean;
        MetricStat?: { Metric?: { MetricName?: string; Namespace?: string } };
      }>;
      const throttlesEntry = metrics.find(
        (m) => m.MetricStat?.Metric?.MetricName === "Throttles",
      );
      expect(throttlesEntry).toBeDefined();
      expect(throttlesEntry?.MetricStat?.Metric?.Namespace).toBe("AWS/Lambda");
      const expressionEntry = metrics.find(
        (m) => typeof m.Expression === "string",
      );
      expect(expressionEntry?.Expression).toContain("throttles");
      expect(expressionEntry?.ReturnData).toBe(true);
    });

    it("Lambda function names, alarm name, OncallRelayFunctionArn output description are printable ASCII (Footgun #6)", () => {
      // Every function, not `Object.values(fns)[0]` -- #1934 added a second.
      const fns = template.findResources("AWS::Lambda::Function");
      const fnNames = Object.values(fns)
        .map(
          (r) => (r.Properties as { FunctionName?: string } | undefined)
            ?.FunctionName,
        )
        .filter((n): n is string => typeof n === "string");
      expect(fnNames).toHaveLength(2);
      for (const fnName of fnNames) expect(fnName).toMatch(PRINTABLE_ASCII);
      const alarmName = "sps-oncall-relay-errors-prod";
      expect(alarmName).toMatch(PRINTABLE_ASCII);
      const outputs = template.findOutputs("OncallRelayFunctionArn");
      const desc = Object.values(outputs)[0]?.Description as string | undefined;
      expect(desc).toBeDefined();
      expect(desc!).toMatch(PRINTABLE_ASCII);
    });

    it("emits the OncallRelayFunctionArn CFN output", () => {
      template.hasOutput("OncallRelayFunctionArn", {});
    });

    // --------------------------------------------------------------------
    // Build A -- reliability dashboard
    // --------------------------------------------------------------------
    it("creates exactly one reliability dashboard", () => {
      template.resourceCountIs("AWS::CloudWatch::Dashboard", 1);
    });

    it("dashboard name carries the env literal (Footgun #4)", () => {
      template.hasResourceProperties("AWS::CloudWatch::Dashboard", {
        DashboardName: "sps-reliability-prod",
      });
    });

    // --------------------------------------------------------------------
    // Bot defense on /search (ADR-017)
    // --------------------------------------------------------------------
    it("warns when the /search surge rule challenges anyone", () => {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-search-challenge-surge-prod",
        Namespace: "AWS/WAFV2",
        MetricName: "ChallengeRequests",
        Dimensions: Match.arrayWith([
          { Name: "Rule", Value: "sps-edge-prod-search-challenge-tokenless-surge" },
          { Name: "WebACL", Value: "sps-edge-prod-wcm-only" },
        ]),
        Statistic: "Sum",
        Threshold: 0,
        ComparisonOperator: "GreaterThanThreshold",
        // The rule matches nothing in normal operation, so no datapoints.
        TreatMissingData: "notBreaching",
      });
    });

    it("warns when the fingerprint rate rule blocks anyone", () => {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-search-fingerprint-blocks-prod",
        Namespace: "AWS/WAFV2",
        MetricName: "BlockedRequests",
        Dimensions: Match.arrayWith([
          { Name: "Rule", Value: "sps-edge-prod-search-fingerprint-rate-limit" },
          { Name: "WebACL", Value: "sps-edge-prod-wcm-only" },
        ]),
        Threshold: 0,
        TreatMissingData: "notBreaching",
      });
    });

    it("saves the WAF log queries against this env's log group", () => {
      const defs = Object.values(
        template.findResources("AWS::Logs::QueryDefinition"),
      ).map((r) => r.Properties);
      expect(defs.map((d) => d.Name).sort()).toEqual([
        "sps-prod/waf/search-by-rule-and-action",
        "sps-prod/waf/search-challenged-by-referrer",
        "sps-prod/waf/search-tokenless-page-loads-by-client",
        "sps-prod/waf/search-tokenless-page-loads-per-5m",
      ]);
      for (const d of defs) {
        expect(d.LogGroupNames).toEqual(["aws-waf-logs-sps-prod"]);
      }
    });

    it("dashboard has the bot-defense row with the edge WAF rule metrics", () => {
      const body = JSON.stringify(
        Object.values(template.findResources("AWS::CloudWatch::Dashboard"))[0]
          ?.Properties?.DashboardBody,
      );
      expect(body).toContain("Bot defense on /search");
      expect(body).toContain("sps-edge-prod-search-challenge-tokenless-surge");
      expect(body).toContain("ChallengesSolvedSdk");
    });

    it("dashboard body references a metric token for every surface", () => {
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const body = Object.values(dashboards)[0]?.Properties?.DashboardBody;
      // DashboardBody is an Fn::Join of literal JSON fragments + token refs
      // (the CloudFront DistributionId import etc.); metric NAMES are always
      // literals. Serialize the whole structure and grep the literals.
      const serialized = JSON.stringify(body);
      expect(serialized).toContain("TargetResponseTime"); // ALB latency
      expect(serialized).toContain("RequestCount"); // ALB traffic
      expect(serialized).toContain("HTTPCode_Target_5XX_Count"); // ALB 5xx
      expect(serialized).toContain("AWS/CloudFront"); // CF namespace
      expect(serialized).toContain("TotalErrorRate"); // CF error rate
      expect(serialized).toContain("OriginLatency"); // CF origin latency (additional metric)
      expect(serialized).toContain("CPUUtilization"); // ECS + Aurora CPU
      expect(serialized).toContain("DatabaseConnections"); // Aurora connections
      expect(serialized).toContain("SelectLatency"); // Aurora select latency
      expect(serialized).toContain("RunningTaskCount"); // ECS tasks
    });

    it("CloudFront dashboard metrics carry the mandatory Region=Global dimension and us-east-1 pin", () => {
      // Regression guard: the L2 distribution.metric* helpers omit Region in
      // 2.254 (empty graph). cfMetric() must set Region: "Global" + region pin.
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const serialized = JSON.stringify(
        Object.values(dashboards)[0]?.Properties?.DashboardBody,
      );
      // The dashboard body is an Fn::Join, so after JSON.stringify the
      // dimension key surfaces as the escaped token `\"Region\"`; assert on
      // the bare token (same convention as the metric-name greps above).
      expect(serialized).toContain("Region");
      expect(serialized).toContain("Global");
      expect(serialized).toContain("us-east-1");
    });

    it("dashboard name is printable ASCII (Footgun #6)", () => {
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const name = (
        Object.values(dashboards)[0]?.Properties as
          | { DashboardName?: string }
          | undefined
      )?.DashboardName;
      expect(name).toBeDefined();
      expect(name!).toMatch(PRINTABLE_ASCII);
    });
  });

  // ----------------------------------------------------------------------
  // Staging
  // ----------------------------------------------------------------------
  describe("staging", () => {
    const { template } = buildObservabilityStack("staging");

    it("matches the snapshot", () => {
      expect(template.toJSON()).toMatchSnapshot();
    });

    it("creates exactly 27 CloudWatch alarms (12 platform + 1 B27 relay-errors + 5 edge + 3 ETL heartbeat warns + 1 /search surge + 1 fingerprint block + 4 app task crash)", () => {
      template.resourceCountIs("AWS::CloudWatch::Alarm", 27);
    });

    it("every alarm name contains the staging env literal", () => {
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      const names = Object.values(alarms)
        .map((r) => r.Properties?.AlarmName as string | undefined)
        .filter((n): n is string => typeof n === "string");
      expect(names).toHaveLength(27);
      for (const name of names) {
        expect(name).toMatch(/-staging$/);
      }
    });

    it("creates three SNS topics (page + notify + warn) with the staging env literals", () => {
      template.resourceCountIs("AWS::SNS::Topic", 3);
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-alarms-staging",
      });
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-notify-staging",
      });
      template.hasResourceProperties("AWS::SNS::Topic", {
        TopicName: "sps-warn-staging",
      });
    });

    it("page topic carries the B27 Lambda subscription; notify topic has the operator email", () => {
      // Five AWS::SNS::Subscription resources: email on notify, lambda on
      // page, lambda on the new warn topic, (#595) lambda on the cross-stack
      // etl-failures topic, and (PR-7) lambda on the cross-stack etl-page topic.
      template.resourceCountIs("AWS::SNS::Subscription", 5);
      template.hasResourceProperties("AWS::SNS::Subscription", {
        Protocol: "email",
        Endpoint: "paa2013@med.cornell.edu",
      });
      const subs = template.findResources("AWS::SNS::Subscription");
      const topics = template.findResources("AWS::SNS::Topic");
      const pageLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-alarms-staging",
      )?.[0];
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-staging",
      )?.[0];

      const pageSubs = Object.values(subs).filter(
        (r) =>
          ((r.Properties as { TopicArn?: { Ref?: string } } | undefined)
            ?.TopicArn?.Ref ?? "") === pageLogicalId,
      );
      expect(pageSubs).toHaveLength(1);
      expect(
        (pageSubs[0]?.Properties as { Protocol?: string } | undefined)?.Protocol,
      ).toBe("lambda");

      const notifySubs = Object.values(subs).filter(
        (r) =>
          ((r.Properties as { TopicArn?: { Ref?: string } } | undefined)
            ?.TopicArn?.Ref ?? "") === notifyLogicalId,
      );
      expect(notifySubs).toHaveLength(1);
      expect(
        (notifySubs[0]?.Properties as { Protocol?: string } | undefined)
          ?.Protocol,
      ).toBe("email");
    });

    it("staging platform alarms route by severity tier (P1 page / P2 warn / composite-children none)", () => {
      const topics = template.findResources("AWS::SNS::Topic");
      const topicId = (name: string): string | undefined =>
        Object.entries(topics).find(
          ([, r]) =>
            (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
            name,
        )?.[0];
      const pageId = topicId("sps-alarms-staging");
      const warnId = topicId("sps-warn-staging");
      const notifyId = topicId("sps-notify-staging");
      const expected: Record<string, string | undefined> = {
        // Latency is the ONE tier that differs between envs: prod pages,
        // staging warns. Staging's batch p99 crossed the prod SLO bar 10 times
        // in 7 days and no user was waiting on any of them.
        "sps-alb-latency-p99-staging": warnId,
        "sps-opensearch-breaker-staging": warnId,
        "sps-opensearch-cluster-red-staging": pageId,
        "sps-aurora-cpu-staging": warnId,
        "sps-aurora-connections-staging": warnId,
        "sps-db-pool-timeout-staging": pageId,
        "sps-opensearch-jvm-pressure-staging": warnId,
        "sps-edit-authz-denied-staging": warnId,
        "sps-role-check-failed-staging": warnId,
        "sps-etl-duration-margin-staging": warnId,
        "sps-etl-retry-storm-staging": warnId,
        "sps-etl-unregistered-staging": warnId,
        "sps-oncall-relay-errors-staging": notifyId,
        // #1934 -- same tiering as prod: cert expiry warns, the two edge
        // outage leaves page through the composite.
        "sps-edge-origin-cert-expiring-staging": warnId,
        "sps-edge-probe-stalled-staging": warnId,
        "sps-edge-origin-latency-p99-staging": warnId,
        "sps-search-challenge-surge-staging": warnId,
        "sps-search-fingerprint-blocks-staging": warnId,
        // The two crash alarms follow latency: prod pages, staging warns --
        // nobody is waiting on a staging response.
        "sps-app-heap-oom-staging": warnId,
        "sps-app-task-crash-staging": warnId,
        "sps-app-isr-s3-errors-staging": warnId,
        "sps-app-memory-high-staging": warnId,
        "sps-alb-5xx-rate-staging": undefined,
        "sps-alb-unhealthy-hosts-staging": undefined,
        "sps-ecs-task-shortfall-staging": undefined,
        "sps-edge-origin-down-staging": undefined,
        "sps-edge-unreachable-staging": undefined,
      };
      const alarms = template.findResources("AWS::CloudWatch::Alarm");
      let seen = 0;
      for (const r of Object.values(alarms)) {
        const name = r.Properties?.AlarmName as string | undefined;
        if (typeof name !== "string") continue;
        expect(Object.prototype.hasOwnProperty.call(expected, name)).toBe(true);
        seen++;
        const actions = (r.Properties?.AlarmActions ?? []) as Array<{
          Ref?: string;
        }>;
        const dest = expected[name];
        if (dest === undefined) {
          expect(actions).toHaveLength(0);
        } else {
          expect(actions).toHaveLength(1);
          expect(actions[0]?.Ref).toBe(dest);
        }
      }
      expect(seen).toBe(27);
    });

    it("creates the app-unavailable composite in staging too", () => {
      template.resourceCountIs("AWS::CloudWatch::CompositeAlarm", 1);
      template.hasResourceProperties("AWS::CloudWatch::CompositeAlarm", {
        AlarmName: "sps-app-unavailable-staging",
      });
    });

    it("staging Lambda + alarm shape mirrors prod (env literal differs only)", () => {
      template.resourceCountIs("AWS::Lambda::Function", 2);
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "sps-oncall-relay-staging",
        Runtime: "nodejs24.x",
        MemorySize: 256,
        Timeout: 10,
      });
      // #1934 -- the edge probe exists in staging too, pointed at STAGING's own
      // VIP. Getting this wrong would have staging's alarm silently reporting
      // on prod's origin leg.
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "sps-edge-origin-probe-staging",
        Environment: {
          Variables: {
            ENVIRONMENT: "staging",
            ORIGIN_HOSTNAME: "cf-ns-scholars-staging.weill.cornell.edu",
            EDGE_URL: "https://scholars-staging.weill.cornell.edu/",
          },
        },
      });
      // IAM policy scope-check: walk the default policy and confirm the
      // staging-scoped name fragment shows up under the secrets statement.
      const policies = template.findResources("AWS::IAM::Policy");
      const lambdaPolicy = Object.entries(policies).find(([id]) =>
        id.startsWith("OncallRelayFunctionServiceRoleDefaultPolicy"),
      );
      expect(lambdaPolicy).toBeDefined();
      const stmts = (lambdaPolicy![1].Properties as {
        PolicyDocument?: { Statement?: Array<{ Action: string[] | string; Resource: unknown }> };
      }).PolicyDocument?.Statement;
      const grant = stmts!.find((s) => {
        const acts = Array.isArray(s.Action) ? s.Action : [s.Action];
        return acts.includes("secretsmanager:GetSecretValue");
      });
      expect(JSON.stringify(grant!.Resource)).toContain(
        "scholars/staging/oncall/teams-webhook-url",
      );
      // Relay-errors alarm routes to NOTIFY topic in staging too.
      const alarms = template.findResources("AWS::CloudWatch::Alarm", {
        Properties: { AlarmName: "sps-oncall-relay-errors-staging" },
      });
      expect(Object.keys(alarms)).toHaveLength(1);
      const props = Object.values(alarms)[0]?.Properties;
      const topics = template.findResources("AWS::SNS::Topic");
      const notifyLogicalId = Object.entries(topics).find(
        ([, r]) =>
          (r.Properties as { TopicName?: string } | undefined)?.TopicName ===
          "sps-notify-staging",
      )?.[0];
      const actions = props?.AlarmActions as Array<{ Ref?: string }> | undefined;
      expect(actions?.[0]?.Ref).toBe(notifyLogicalId);
    });

    it("emits AlarmTopicArn, NotifyTopicArn, and OncallRelayFunctionArn CFN outputs", () => {
      template.hasOutput("AlarmTopicArn", {});
      template.hasOutput("NotifyTopicArn", {});
      template.hasOutput("WarnTopicArn", {});
      template.hasOutput("OncallRelayFunctionArn", {});
    });

    // The staging-vs-prod divergence at the core of this stack: cost
    // resources are account-wide and would clash on AWS-side name if both
    // envs created them. Asserted-zero in staging.
    it("creates NO budget resources (prod-only)", () => {
      template.resourceCountIs("AWS::Budgets::Budget", 0);
    });

    it("creates NO Cost Anomaly Detection resources (prod-only)", () => {
      template.resourceCountIs("AWS::CE::AnomalyMonitor", 0);
      template.resourceCountIs("AWS::CE::AnomalySubscription", 0);
    });

    // Unlike the budget/anomaly resources, the B02 metric filter + alarm are
    // log-group-scoped (per-env) rather than account-wide. They must ship in
    // both envs so staging traffic exercises the binding before prod.
    it("creates the B02 edit_authz_denied metric filter in staging (not prod-only)", () => {
      template.resourceCountIs("AWS::Logs::MetricFilter", 9);
      template.hasResourceProperties("AWS::Logs::MetricFilter", {
        FilterPattern: '{ $.event = "edit_authz_denied" }',
      });
    });

    it("creates the role-check-failed alarm in staging too", () => {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-role-check-failed-staging",
        Namespace: "SPS/Auth/staging",
      });
    });

    it("the staging task crash rule matches only the staging app service", () => {
      // A prod group here would have staging's alarm counting prod crashes.
      template.hasResourceProperties("AWS::Events::Rule", {
        Name: "sps-app-task-crash-staging",
        EventPattern: Match.objectLike({
          detail: Match.objectLike({ group: ["service:sps-app-staging"] }),
        }),
      });
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-app-task-crash-staging",
        Dimensions: [{ Name: "RuleName", Value: "sps-app-task-crash-staging" }],
      });
    });

    it("creates the edit_authz_denied alarm with the staging env name", () => {
      template.hasResourceProperties("AWS::CloudWatch::Alarm", {
        AlarmName: "sps-edit-authz-denied-staging",
        Threshold: 3,
      });
    });

    it("does not grant cost-publisher service principals on the topic (prod-only)", () => {
      const policies = template.findResources("AWS::SNS::TopicPolicy");
      if (Object.keys(policies).length === 0) {
        // No topic policy at all in staging -- equivalent to no grants.
        return;
      }
      const statements = Object.values(policies)[0]?.Properties?.PolicyDocument
        ?.Statement as Array<{ Principal: { Service?: string } }> | undefined;
      const services = (statements ?? [])
        .map((s) => s.Principal?.Service)
        .filter((s): s is string => typeof s === "string");
      expect(services).not.toContain("budgets.amazonaws.com");
      expect(services).not.toContain("costalerts.amazonaws.com");
    });

    // Staging had NO topic policy before this grant, so the CloudWatch statement
    // is what materializes one — deliberately narrowing sps-notify-staging from
    // the permissive implicit default. Kept identical to prod so the two envs
    // cannot drift into different policy shapes.
    it("every explicit SNS topic policy lets cloudwatch publish, source-account scoped", () => {
      const policies = template.findResources("AWS::SNS::TopicPolicy");
      expect(Object.keys(policies).length).toBeGreaterThan(0);
      const missing: string[] = [];
      for (const [id, policy] of Object.entries(policies)) {
        const statements = (policy?.Properties?.PolicyDocument?.Statement ??
          []) as Array<{
          Action?: unknown;
          Principal?: { Service?: unknown };
          Condition?: { StringEquals?: Record<string, unknown> };
        }>;
        const ok = statements.some((s) => {
          const svc = s.Principal?.Service;
          const services = typeof svc === "string" ? [svc] : Array.isArray(svc) ? svc : [];
          if (!services.includes("cloudwatch.amazonaws.com")) return false;
          const actions = typeof s.Action === "string" ? [s.Action] : (s.Action as string[]) ?? [];
          if (!actions.includes("sns:Publish")) return false;
          return s.Condition?.StringEquals?.["aws:SourceAccount"] !== undefined;
        });
        if (!ok) missing.push(id);
      }
      expect(missing).toEqual([]);
    });

    // --------------------------------------------------------------------
    // Build A -- reliability dashboard
    // --------------------------------------------------------------------
    it("creates exactly one reliability dashboard", () => {
      template.resourceCountIs("AWS::CloudWatch::Dashboard", 1);
    });

    it("dashboard name carries the env literal (Footgun #4)", () => {
      template.hasResourceProperties("AWS::CloudWatch::Dashboard", {
        DashboardName: "sps-reliability-staging",
      });
    });

    it("dashboard body references a metric token for every surface", () => {
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const body = Object.values(dashboards)[0]?.Properties?.DashboardBody;
      // DashboardBody is an Fn::Join of literal JSON fragments + token refs
      // (the CloudFront DistributionId import etc.); metric NAMES are always
      // literals. Serialize the whole structure and grep the literals.
      const serialized = JSON.stringify(body);
      expect(serialized).toContain("TargetResponseTime"); // ALB latency
      expect(serialized).toContain("RequestCount"); // ALB traffic
      expect(serialized).toContain("HTTPCode_Target_5XX_Count"); // ALB 5xx
      expect(serialized).toContain("AWS/CloudFront"); // CF namespace
      expect(serialized).toContain("TotalErrorRate"); // CF error rate
      expect(serialized).toContain("OriginLatency"); // CF origin latency (additional metric)
      expect(serialized).toContain("CPUUtilization"); // ECS + Aurora CPU
      expect(serialized).toContain("DatabaseConnections"); // Aurora connections
      expect(serialized).toContain("SelectLatency"); // Aurora select latency
      expect(serialized).toContain("RunningTaskCount"); // ECS tasks
    });

    it("CloudFront dashboard metrics carry the mandatory Region=Global dimension and us-east-1 pin", () => {
      // Regression guard: the L2 distribution.metric* helpers omit Region in
      // 2.254 (empty graph). cfMetric() must set Region: "Global" + region pin.
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const serialized = JSON.stringify(
        Object.values(dashboards)[0]?.Properties?.DashboardBody,
      );
      // The dashboard body is an Fn::Join, so after JSON.stringify the
      // dimension key surfaces as the escaped token `\"Region\"`; assert on
      // the bare token (same convention as the metric-name greps above).
      expect(serialized).toContain("Region");
      expect(serialized).toContain("Global");
      expect(serialized).toContain("us-east-1");
    });

    it("dashboard name is printable ASCII (Footgun #6)", () => {
      const dashboards = template.findResources("AWS::CloudWatch::Dashboard");
      const name = (
        Object.values(dashboards)[0]?.Properties as
          | { DashboardName?: string }
          | undefined
      )?.DashboardName;
      expect(name).toBeDefined();
      expect(name!).toMatch(PRINTABLE_ASCII);
    });
  });

  // ----------------------------------------------------------------------
  // Cross-env separation of the log-derived metrics
  // ----------------------------------------------------------------------
  // Regression guard for a live defect found 2026-07-19: all three MetricFilters
  // published into an env-less namespace (SPS/Data, SPS/Search, SPS/Auth). Both
  // envs deploy into the SAME account, so each was ONE series that both envs'
  // filters wrote and both envs' alarms read -- a staging pool timeout would
  // have fired sps-db-pool-timeout-prod onto the prod P1 page topic. Neither
  // env's own suite could see it: each asserted its own namespace in isolation
  // and both passed. Only comparing the two templates catches it.
  describe("log-derived metrics are scoped per env", () => {
    const prod = buildObservabilityStack("prod").template;
    const staging = buildObservabilityStack("staging").template;

    const namespaces = (t: typeof prod, resource: string): string[] => {
      const found = t.findResources(resource);
      return Object.values(found)
        .flatMap((r) => {
          const p = r.Properties ?? {};
          const transforms = p.MetricTransformations as
            | Array<{ MetricNamespace?: string }>
            | undefined;
          return transforms !== undefined
            ? transforms.map((x) => x.MetricNamespace)
            : [p.Namespace as string | undefined];
        })
        .filter((n): n is string => typeof n === "string")
        .filter((n) => n.startsWith("SPS/"));
    };

    it("every MetricFilter namespace carries its env literal", () => {
      const prodNs = namespaces(prod, "AWS::Logs::MetricFilter");
      const stagingNs = namespaces(staging, "AWS::Logs::MetricFilter");
      expect(prodNs).toHaveLength(9);
      expect(stagingNs).toHaveLength(9);
      for (const n of prodNs) expect(n).toMatch(/\/prod$/);
      for (const n of stagingNs) expect(n).toMatch(/\/staging$/);
    });

    it("no log-derived namespace is shared between prod and staging", () => {
      const shared = namespaces(prod, "AWS::Logs::MetricFilter").filter((n) =>
        namespaces(staging, "AWS::Logs::MetricFilter").includes(n),
      );
      expect(shared).toEqual([]);
    });

    it("each env's alarms read a namespace its own env writes", () => {
      for (const [t, env] of [
        [prod, "prod"],
        [staging, "staging"],
      ] as const) {
        const written = new Set(namespaces(t, "AWS::Logs::MetricFilter"));
        const read = namespaces(t, "AWS::CloudWatch::Alarm");
        // Twelve alarms live under SPS/: the log-derived ones (MetricFilter; three
        // of them the ETL heartbeat warns) plus the #1934 edge alarms. The rest key on AWS/* namespaces and
        // are filtered out above.
        expect(read).toHaveLength(12);
        for (const n of read) {
          // The invariant that matters in BOTH cases: the namespace carries
          // this env's literal, so one env can never read the other's signal.
          expect(n).toMatch(new RegExp(`/${env}$|-${env}$`));
          // The edge metrics are Embedded Metric Format -- CloudWatch Logs
          // extracts them straight from the probe's stdout, so they have no
          // MetricFilter to match against. Every OTHER SPS/ namespace must
          // still be written by a filter in the same template.
          if (!n.startsWith("SPS/Edge-")) expect(written.has(n)).toBe(true);
        }
      }
    });
  });
});

// Increment 2 of the VPC-consolidation decouple campaign
// (docs/cutover-decouple-increments-2026-06-30.md): observabilityMetricsByName
// switches the Aurora/OpenSearch metrics to literal-name dimensions, severing the
// two Data->Observability cross-stack Ref exports. Asserted with Template matchers
// (no second snapshot) so the cutover output is never baked into the committed
// snapshots; flag-off byte-identity is enforced by the unchanged main snapshot above.
describe("SpsObservabilityStack — metric-by-name decouple (cutover increment 2)", () => {
  const BYNAME = {
    observabilityMetricsByName: true,
    auroraClusterIdentifier: "sps-prod-cutover-cluster",
    opensearchDomainName: "sps-prod-cutover-os",
    publicAlbFullName: "app/sps-prod-alb/0abc123def456789",
    publicTargetGroupFullName: "targetgroup/sps-prod-tg/0def456abc123789",
  } as const;

  it("Aurora alarms key on the literal DBClusterIdentifier (AWS/RDS, no cross-stack import)", () => {
    const { template } = buildObservabilityStack("prod", BYNAME);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "AWS/RDS",
      Dimensions: [
        { Name: "DBClusterIdentifier", Value: "sps-prod-cutover-cluster" },
      ],
    });
  });

  it("OpenSearch alarms key on the literal DomainName + ClientId (AWS/ES)", () => {
    const { template } = buildObservabilityStack("prod", BYNAME);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "AWS/ES",
      Dimensions: Match.arrayWith([
        { Name: "DomainName", Value: "sps-prod-cutover-os" },
      ]),
    });
  });

  it("severs BOTH Data->Observability Ref export edges (DataStack publishes neither once by-name is on)", () => {
    const { data } = buildObservabilityStack("prod", BYNAME);
    const json = JSON.stringify(Template.fromStack(data).toJSON());
    expect(json).not.toMatch(/ExportsOutputRefAuroraCluster/);
    expect(json).not.toMatch(/ExportsOutputRefOpenSearch/);
  });

  it("default (flag off) keeps the handle path → DataStack still exports the Aurora Ref", () => {
    const { data } = buildObservabilityStack("prod", {
      observabilityMetricsByName: false,
    });
    const json = JSON.stringify(Template.fromStack(data).toJSON());
    expect(json).toMatch(/ExportsOutputRefAuroraCluster/);
  });

  it("Public ALB alarms key on the literal LoadBalancer full name (AWS/ApplicationELB, no import)", () => {
    const { template } = buildObservabilityStack("prod", BYNAME);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "AWS/ApplicationELB",
      Dimensions: [
        { Name: "LoadBalancer", Value: "app/sps-prod-alb/0abc123def456789" },
      ],
    });
  });

  it("Unhealthy-hosts metric keys on the literal LoadBalancer + TargetGroup (AWS/ApplicationELB)", () => {
    const { template } = buildObservabilityStack("prod", BYNAME);
    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      Namespace: "AWS/ApplicationELB",
      MetricName: "UnHealthyHostCount",
      Dimensions: Match.arrayWith([
        {
          Name: "TargetGroup",
          Value: "targetgroup/sps-prod-tg/0def456abc123789",
        },
      ]),
    });
  });

  it("severs the App->Observability ALB + target-group full-name export edges (9/10)", () => {
    const { appTemplate } = buildObservabilityStack("prod", BYNAME);
    const outputs = JSON.stringify(appTemplate.findOutputs("*"));
    expect(outputs).not.toMatch(/LoadBalancerFullName/);
    expect(outputs).not.toMatch(/TargetGroupFullName/);
  });

  it("default (flag off) keeps the ALB metric handles → App still exports the ALB/TG full names", () => {
    const { appTemplate } = buildObservabilityStack("prod", {
      observabilityMetricsByName: false,
    });
    const outputs = JSON.stringify(appTemplate.findOutputs("*"));
    expect(outputs).toMatch(/LoadBalancerFullName/);
    expect(outputs).toMatch(/TargetGroupFullName/);
  });

  it("throws at synth when by-name is on but the cluster/domain identifiers are blank", () => {
    expect(() =>
      buildObservabilityStack("prod", {
        observabilityMetricsByName: true,
        auroraClusterIdentifier: "",
        opensearchDomainName: "",
        publicAlbFullName: "",
        publicTargetGroupFullName: "",
      }),
    ).toThrow(/auroraClusterIdentifier\/opensearchDomainName/);
  });
});
