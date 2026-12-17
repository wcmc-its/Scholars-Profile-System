import * as path from "node:path";
import { ArnFormat, CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as ce from "aws-cdk-lib/aws-ce";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as events from "aws-cdk-lib/aws-events";
import * as eventsTargets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { SnsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sns from "aws-cdk-lib/aws-sns";
import * as snsSubs from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { type Construct } from "constructs";
import { type AppStack } from "./app-stack";
import { type SpsEnvConfig } from "./config";
import { type DataStack } from "./data-stack";
import { type EtlStack } from "./etl-stack";

/**
 * The email subscribed to the **notify** topic (cost guardrails + low-urgency
 * fan-out). The page topic carries no email subscription — a Microsoft Teams
 * channel webhook is subscribed out-of-band per docs/oncall.md (B23 split).
 * ADR-008 records the address in the secrets-stack convention; this is the
 * operator's work email for live ops traffic, not the harness identity.
 */
export const NOTIFY_SUBSCRIBER_EMAIL = "paa2013@med.cornell.edu";

/**
 * Account-wide monthly budget ceiling. Calibrated to roughly 40% headroom
 * above the audited Phase 0+1 baseline (~$425/mo combined across both envs)
 * so it catches a runaway provisioning before the bill arrives without
 * false-firing on routine variance. Quarterly review per docs/SLOs.md.
 */
const MONTHLY_BUDGET_USD = 600;

/**
 * Cost Anomaly Detection threshold in USD. Compared against
 * `ANOMALY_TOTAL_IMPACT_ABSOLUTE` on the subscription; the baseline daily
 * spend at this writing is ~$14, a 4x spike (the kind we want to catch) is
 * north of $50, and a normal 1.5x bumpy day is under $20. Re-tune after the
 * first month of post-launch data.
 *
 * Note on naming: the prior `COST_ANOMALY_DAILY_USD` name was a leftover from
 * `frequency: "DAILY"` on the subscription, which is incompatible with SNS
 * subscribers (Cost Explorer rejects DAILY/WEEKLY + SNS at deploy time with
 * HTTP 400 -- see #440). The constant describes the *threshold*, not a
 * cadence; the subscription itself is IMMEDIATE.
 */
const COST_ANOMALY_THRESHOLD_USD = 50;

/** Latency SLO target in milliseconds. Mirrored from docs/SLOs.md. */
const LATENCY_P99_THRESHOLD_MS = 1500;

/**
 * CloudFront OriginLatency p99 warn threshold in milliseconds (#1936). Sits
 * 10s under CloudFront's default 30s OriginReadTimeout, which the dynamic
 * origin uses. Rationale at the alarm.
 */
const ORIGIN_LATENCY_P99_THRESHOLD_MS = 20000;

/**
 * Minimum absolute target-5xx count in a 5-minute window before the 5xx *rate*
 * alarm is allowed to evaluate. Without a floor, a single stray 5xx in a
 * low-traffic window reads as a huge rate and pages: this is what produced the
 * 2026-05-26 flap, where 1 error / 4 requests (25%) and 3 errors / 46 requests
 * (6.5%) both crossed the 1% threshold on a quiet ALB. Requiring a handful of
 * errors first preserves the SLO-rate semantics for a genuine burst at any
 * traffic level while ignoring the 1-3 stray-error noise. Re-tune in the SLO
 * review loop; tracked in docs/SLOs.md.
 */
const MIN_5XX_FOR_RATE_ALARM = 5;

/**
 * Threshold for the B02 edit_authz_denied alarm: more than 3 denials in a
 * 5-minute window, repeating for two consecutive windows. Distinguishes a
 * confused user (1-3 denials in a row) from a misconfigured bot or a
 * predicate regression.
 *
 * Lowered 10 -> 3 on 2026-07-19, which is the "re-tune after the first month
 * of staging traffic" this comment used to defer. The measured baseline is not
 * merely low, it is exactly zero: max 0.0 across 342 datapoints over 7 days,
 * and no fire in the two months since the filter was created. Against a true
 * zero, ">10 in each of two consecutive 5m windows" means 22+ denials in ten
 * minutes before anyone hears about it -- while the realistic shape of an
 * authz-predicate regression is a handful of denials per window, forever. That
 * leaks silently at 10 and is caught at 3, and 3 still excludes the confused
 * user this comment already defined as 1-3.
 */
const EDIT_AUTHZ_DENIED_THRESHOLD = 3;

/** Props for {@link SpsObservabilityStack}. */
export interface ObservabilityStackProps extends StackProps {
  /** Resolved per-environment configuration. */
  readonly envConfig: SpsEnvConfig;
  /** AppStack instance — read ALB / target group / ECS service references. */
  readonly appStack: AppStack;
  /** DataStack instance — read Aurora cluster / OpenSearch domain references. */
  readonly dataStack: DataStack;
  /**
   * EtlStack instance — its `etl-failures-{env}` topic is subscribed to the
   * on-call relay here so ETL step failures, the status/cadence CloudWatch
   * alarms, and the freshness heartbeat all reach Teams (#595). The topic
   * itself is owned by EtlStack; this stack only adds the relay subscription,
   * matching the appStack/dataStack "read the other stack's resources" pattern.
   */
  readonly etlStack: EtlStack;
}

/**
 * ObservabilityStack — alarms, alarm destination, and (prod only) the
 * account-wide cost guardrails (ADR-008, B22+B23).
 *
 * Per-env stack (`Sps-Observability-{env}`). Nine CloudWatch alarms cover
 * the public ALB / ECS / Aurora / OpenSearch surfaces plus the B02 edit-
 * surface 403 rate; every alarm publishes to the env's **page** SNS topic
 * (`sps-alarms-{env}`), which a Microsoft Teams channel webhook is subscribed
 * to via HTTPS out-of-band per docs/oncall.md. (Teams matches the WCM-native
 * ops pattern; ServiceNow incident integration tracked as a B23 follow-on.)
 *
 * The stack creates a second **notify** SNS topic (`sps-notify-{env}`) used
 * exclusively for low-urgency fan-out: the account-wide budget thresholds and
 * the Cost Anomaly Detection subscriber publish there, and the operator's
 * work email is subscribed there. The page topic carries zero email
 * subscriptions so a forecasted-budget tap can't wake on-call at 02:00 (B23).
 *
 * The budget and Cost Anomaly Detection monitor are account-wide AWS
 * resources, so they are created by the prod stack only -- deploying them
 * twice (once per env) would conflict on the AWS-side name. Staging synth
 * therefore contains zero AWS::Budgets::Budget and zero AWS::CE::*
 * resources; this is asserted by the test file.
 */
export class SpsObservabilityStack extends Stack {
  /** SNS topic every alarm in this stack publishes to. Teams channel webhook subscribed out-of-band. */
  public readonly alarmTopic: sns.Topic;
  /**
   * SNS topic for low-urgency fan-out: budget thresholds, cost-anomaly
   * subscriber, and the operator email. Separate from `alarmTopic` so a
   * forecasted-spend tap doesn't page on-call (B23).
   */
  public readonly notifyTopic: sns.Topic;
  /**
   * SNS topic for the P2 "warn" tier: data-freshness / reconciler / resource-
   * pressure alarms demoted off the page topic so the on-call channel carries
   * only customer-facing P1. The relay subscribes to it and posts to a
   * separate, quieter Teams channel (falling back to the page channel if that
   * channel's webhook is not yet provisioned).
   */
  public readonly warnTopic: sns.Topic;
  /**
   * Lambda that subscribes to {@link alarmTopic} and POSTs an Adaptive Card
   * to the Power Automate Teams webhook (B27). Replaces the direct SNS HTTPS
   * subscription that B23 originally documented -- empirically disproven
   * 2026-05-21 because the Power Automate `Request` trigger enforces a JSON
   * body type at the trigger level and SNS sends form-urlencoded; see
   * `docs/oncall.md` § Gotchas.
   */
  public readonly relayFunction: lambda.IFunction;

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    const { envConfig, appStack, dataStack } = props;
    const env = envConfig.envName;

    // Estate-consolidation decouple (docs/cutover-decouple-increments-2026-06-30.md):
    // when observabilityMetricsByName is on, the Aurora/OpenSearch alarms + dashboard
    // widgets read their metrics by literal cluster/domain NAME (config) instead of
    // via the dataStack.auroraCluster / .opensearchDomain L2 handles — which severs
    // the two Data->Observability cross-stack Ref exports so the useSharedVpc flip can
    // replace those resources without "cannot update an export in use". OFF (shipped)
    // keeps the handle path, byte-identical. Deploy ordering (runbook): flip this and
    // deploy Sps-Observability-<env> EXCLUSIVELY, BEFORE the Data deploy that removes
    // the export, or CloudFormation re-trips "cannot delete export in use".
    const metricsByName = envConfig.observabilityMetricsByName;
    if (
      metricsByName &&
      (!envConfig.auroraClusterIdentifier ||
        !envConfig.opensearchDomainName ||
        !envConfig.publicAlbFullName ||
        !envConfig.publicTargetGroupFullName)
    ) {
      throw new Error(
        `observabilityMetricsByName is on for env="${env}" but one of ` +
          `auroraClusterIdentifier/opensearchDomainName/publicAlbFullName/` +
          `publicTargetGroupFullName is not set — the by-name metrics would synth ` +
          `empty AWS/RDS + AWS/ES + AWS/ApplicationELB dimensions that never alarm ` +
          `(treatMissingData NOT_BREACHING). Assign the snapshot-restored cluster/` +
          `domain identifiers and the replaced ALB/target-group full names in config ` +
          `before flipping the flag.`,
      );
    }
    // Aurora (AWS/RDS) metric by literal DBClusterIdentifier — used when
    // metricsByName is on. period/label are per call-site.
    // `dimensions` merges EXTRA dimensions alongside DBClusterIdentifier. Needed
    // for ACUUtilization, where the bare cluster dimension averages every
    // instance and must be narrowed with Role=WRITER — see (5b).
    const dbMetric = (
      metricName: string,
      statistic: string,
      opts: {
        period: Duration;
        label?: string;
        dimensions?: Record<string, string>;
      },
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: "AWS/RDS",
        metricName,
        dimensionsMap: {
          DBClusterIdentifier: envConfig.auroraClusterIdentifier,
          ...opts.dimensions,
        },
        statistic,
        period: opts.period,
        label: opts.label,
      });
    // OpenSearch (AWS/ES) metric by literal DomainName. ClientId (the account) is
    // REQUIRED — without it the AWS/ES series is empty even with a correct DomainName.
    const osMetric = (
      metricName: string,
      statistic: string,
      opts: { period: Duration; label?: string },
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: "AWS/ES",
        metricName,
        dimensionsMap: {
          DomainName: envConfig.opensearchDomainName,
          ClientId: this.account,
        },
        statistic,
        period: opts.period,
        label: opts.label,
      });
    // Public ALB (AWS/ApplicationELB) metric by literal LoadBalancer full name —
    // used when metricsByName is on, severing the App->Observability ALB
    // LoadBalancerFullName export (edge 9). Target-group (edge 10) metrics also
    // carry the LoadBalancer dim and are built inline where used.
    const albMetric = (
      metricName: string,
      statistic: string,
      opts: { period: Duration; label?: string },
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: "AWS/ApplicationELB",
        metricName,
        dimensionsMap: { LoadBalancer: envConfig.publicAlbFullName },
        statistic,
        period: opts.period,
        label: opts.label,
      });

    // ------------------------------------------------------------------
    // SNS topics — page (alarms -> Teams channel) and notify (cost -> email)
    // ------------------------------------------------------------------
    // Page topic keeps the B22 name `sps-alarms-${env}` to avoid a
    // replacement-style logical-id churn on the existing CFN resource (and
    // to keep the staging-side email-confirmation grant chain intact across
    // the deploy). The Teams channel webhook is added as an HTTPS
    // subscription out-of-band per docs/oncall.md; no AWS::SNS::Subscription
    // is declared here.
    this.alarmTopic = new sns.Topic(this, "AlarmTopic", {
      topicName: `sps-alarms-${env}`,
      displayName: `SPS ${env} alarms (page)`,
    });

    // Notify topic carries the cost guardrail fan-out and the operator
    // email. Distinct topic, distinct logical id, distinct AWS-side name.
    this.notifyTopic = new sns.Topic(this, "NotifyTopic", {
      topicName: `sps-notify-${env}`,
      displayName: `SPS ${env} notifications (notify)`,
    });
    this.notifyTopic.addSubscription(
      new snsSubs.EmailSubscription(NOTIFY_SUBSCRIBER_EMAIL),
    );
    // Same defect #2279 fixed on the ETL topics, third instance. The prod-only
    // cost grantPublish() calls further down materialize an explicit
    // AWS::SNS::TopicPolicy, which REPLACES the implicit default policy that
    // let same-account CloudWatch publish — silently denying
    // sps-oncall-relay-errors-prod, i.e. the one alarm whose entire job is to
    // fire when the alert relay itself is broken.
    //
    // Granted in BOTH envs so the two topics keep one policy shape, and note
    // what that costs on staging: sps-notify-staging has no cost publishers, so
    // this call is what materializes a TopicPolicy there at all, deliberately
    // narrowing that topic from the permissive implicit default to
    // CloudWatch-only. Nothing else publishes to it today; anyone adding a
    // staging publisher must grant it here explicitly or be denied.
    //
    // aws:SourceAccount is the confused-deputy guard the default policy gave
    // away — a bare grantPublish would be broader than what we are restoring.
    this.notifyTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("cloudwatch.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [this.notifyTopic.topicArn],
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }),
    );

    // Warn topic carries the P2 tier: data-freshness / reconciler / resource-
    // pressure alarms that warrant attention but are not "wake on-call". The
    // on-call relay subscribes to it (below) and posts to a separate, quieter
    // Teams channel; if that channel's webhook is not yet provisioned the relay
    // falls back to the page channel, so demoting an alarm here never silently
    // drops it. Splitting the P2 traffic off the page topic is the core of the
    // alert-fatigue fix -- the page channel now carries only customer-facing
    // P1 (the app-unavailable composite, latency, and cluster-red).
    this.warnTopic = new sns.Topic(this, "WarnTopic", {
      topicName: `sps-warn-${env}`,
      displayName: `SPS ${env} warnings (P2)`,
    });

    const snsAction = new cwActions.SnsAction(this.alarmTopic);
    const warnAction = new cwActions.SnsAction(this.warnTopic);

    // ------------------------------------------------------------------
    // Public ALB alarms (3)
    // ------------------------------------------------------------------
    // (1) 5xx rate -- ratio of target-side 5xx to total request count, gated
    // behind a minimum absolute error count (MIN_5XX_FOR_RATE_ALARM). The bare
    // ratio false-fires on a quiet ALB: a single stray 5xx in a single-digit-
    // request window reads as 25%+ and pages (the 2026-05-26 flap). The outer
    // IF returns 0 until at least MIN_5XX_FOR_RATE_ALARM errors land in the
    // window, so transient one-off 5xx are ignored while a genuine burst still
    // trips the 1% threshold at any traffic level. Hard-down (0 healthy hosts)
    // is covered separately by the unhealthy-hosts alarm below.
    const alb5xxRate = new cloudwatch.MathExpression({
      expression: `IF(m5xx >= ${MIN_5XX_FOR_RATE_ALARM}, (m5xx / IF(reqs > 0, reqs, 1)) * 100, 0)`,
      usingMetrics: {
        m5xx: metricsByName
          ? albMetric("HTTPCode_Target_5XX_Count", "Sum", {
              period: Duration.minutes(5),
            })
          : appStack.publicAlb.metrics.httpCodeTarget(
              elbv2.HttpCodeTarget.TARGET_5XX_COUNT,
              { statistic: "Sum", period: Duration.minutes(5) },
            ),
        reqs: metricsByName
          ? albMetric("RequestCount", "Sum", { period: Duration.minutes(5) })
          : appStack.publicAlb.metrics.requestCount({
              statistic: "Sum",
              period: Duration.minutes(5),
            }),
      },
      label: "5xx rate (%) over 5m",
      period: Duration.minutes(5),
    });
    const alb5xxAlarm = new cloudwatch.Alarm(this, "PublicAlb5xxRateAlarm", {
      alarmName: `sps-alb-5xx-rate-${env}`,
      alarmDescription: `Public ALB target 5xx rate exceeds 1% over 5m (${env}). Burns the 99.5% availability SLO budget. See docs/SLOs.md. Next: check the ALB 5xx panel and the most recent deploy; roll back if the spike tracks a release, else pull app logs for the failing route.`,
      metric: alb5xxRate,
      threshold: 1,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      comparisonOperator:
        cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    // No direct action -- folded into the app-unavailable composite below so a
    // serving cascade pages once, not three times. Still evaluates (feeds the
    // composite + the reliability dashboard).

    // (2) Unhealthy host count -- requires both LoadBalancer + TargetGroup
    // dimensions; metric pulled off the target group directly.
    const unhealthyAlarm = new cloudwatch.Alarm(
      this,
      "PublicAlbUnhealthyHostsAlarm",
      {
        alarmName: `sps-alb-unhealthy-hosts-${env}`,
        alarmDescription: `Public ALB has zero healthy targets for 5 consecutive minutes (${env}). Circuit-breaker did not catch it -- real outage. Next: check ECS task health, the in-flight deploy, and the target-group health-check path.`,
        metric: metricsByName
          ? new cloudwatch.Metric({
              namespace: "AWS/ApplicationELB",
              metricName: "UnHealthyHostCount",
              dimensionsMap: {
                LoadBalancer: envConfig.publicAlbFullName,
                TargetGroup: envConfig.publicTargetGroupFullName,
              },
              statistic: "Maximum",
              period: Duration.minutes(1),
            })
          : appStack.publicTargetGroup.metrics.unhealthyHostCount({
              statistic: "Maximum",
              period: Duration.minutes(1),
            }),
        threshold: 0,
        evaluationPeriods: 5,
        datapointsToAlarm: 5,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    // No direct action -- folded into the app-unavailable composite below.

    // (3) Latency p99 -- the latency SLI directly.
    const latencyAlarm = new cloudwatch.Alarm(
      this,
      "PublicAlbLatencyP99Alarm",
      {
        alarmName: `sps-alb-latency-p99-${env}`,
        alarmDescription: `Public ALB target response time p99 > ${LATENCY_P99_THRESHOLD_MS}ms over 5m (${env}). Burns the latency SLO budget. See docs/SLOs.md. Next: open the reliability dashboard latency and Aurora SelectLatency panels; look for a slow query, a cold cache, or an undersized task.`,
        metric: metricsByName
          ? albMetric("TargetResponseTime", "p99", {
              period: Duration.minutes(5),
            })
          : appStack.publicAlb.metrics.targetResponseTime({
              statistic: "p99",
              period: Duration.minutes(5),
            }),
        threshold: LATENCY_P99_THRESHOLD_MS / 1000, // ALB metric is seconds
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    // Prod pages on latency; staging warns. The 1500ms bar is a PROD SLO, and
    // staging's traffic is not prod's: measured over 7 days to 2026-07-19,
    // staging p99 is p50 0.64s but p95 16.7s -- a bimodal shape that is the
    // eval/sweep/batch workload (sponsor-match fan-out, extraction runs, roster
    // sweeps), not a user-facing regression. That distribution crossed the bar
    // constantly: 10 pages in 7 days, the single largest noise source in the
    // estate and the only noisy alarm on the page topic. Prod over the same
    // window sat at p50 0.35s and fired once in 30 days.
    //
    // Deliberately NOT retuning the staging threshold: any number that
    // suppresses a 16.7s p95 is far too high to mean anything as a page, so a
    // "calibrated" staging threshold would be theatre. The honest statement is
    // that staging latency is not an on-call event -- nobody is waiting on a
    // staging response -- so it warns and stays visible without waking anyone.
    latencyAlarm.addAlarmAction(env === "prod" ? snsAction : warnAction);

    // ------------------------------------------------------------------
    // ECS service alarms (1)
    // ------------------------------------------------------------------
    // (4) Running task count below desired -- a math expression so the
    // alarm fires when running < desired regardless of the desired-count
    // value (handles bootstrap appDesiredCount=0 case correctly: 0 < 0 is
    // false, no false-fire).
    // DesiredTaskCount / RunningTaskCount are published only to the
    // ECS/ContainerInsights namespace (Container Insights is enabled on the
    // cluster, app-stack.ts), NOT the AWS/ECS namespace that
    // BaseService.metric() targets -- there they carry no data, so anything
    // built on them (this alarm and the dashboard widget below) silently
    // never receives datapoints. Build them explicitly against the right
    // namespace; dimensions come from the same service construct the CPU/mem
    // metrics already reference, so no new cross-stack export.
    const ecsTaskCountMetric = (
      metricName: "DesiredTaskCount" | "RunningTaskCount",
      statistic: string,
      label?: string,
    ) =>
      new cloudwatch.Metric({
        namespace: "ECS/ContainerInsights",
        metricName,
        dimensionsMap: {
          ClusterName: appStack.ecsService.cluster.clusterName,
          ServiceName: appStack.ecsService.serviceName,
        },
        statistic,
        period: Duration.minutes(1),
        ...(label ? { label } : {}),
      });

    const taskCountShortfall = new cloudwatch.MathExpression({
      expression: "desired - running",
      usingMetrics: {
        desired: ecsTaskCountMetric("DesiredTaskCount", "Maximum"),
        running: ecsTaskCountMetric("RunningTaskCount", "Minimum"),
      },
      label: "Desired - Running tasks (5m)",
      period: Duration.minutes(1),
    });
    const taskShortfallAlarm = new cloudwatch.Alarm(
      this,
      "EcsTaskShortfallAlarm",
      {
        alarmName: `sps-ecs-task-shortfall-${env}`,
        alarmDescription: `ECS service running task count is below desired for 5 consecutive minutes (${env}). Tasks died and are not being replaced. Next: check ECS service events for image-pull, capacity, or IAM failures and the recent deploy.`,
        metric: taskCountShortfall,
        threshold: 0,
        evaluationPeriods: 5,
        datapointsToAlarm: 5,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    // No direct action -- folded into the app-unavailable composite below.

    // ------------------------------------------------------------------
    // App task crash alarms (4) -- the 2026-11-20/21 OOM incident
    // ------------------------------------------------------------------
    // A scraper botnet drove prod app tasks into repeated heap OOMs (cause
    // fixed in #3505: ISR S3 calls not aborted on timeout). Prod logged 9 heap
    // OOMs on 11-12, 3 on 11-17, 3 on 11-18, 19 on 11-19 and 14 on 11-20, yet
    // from 11-11 to 11-21 the 5xx, unhealthy-hosts and task-shortfall alarms
    // and the composite below never went to ALARM: the other tasks kept
    // serving while ECS replaced each crashed one. ALB p99 latency was the
    // only signal.
    //
    // None of these is an app-unavailable composite child. That composite
    // means "public serving is down", which one replaced task is not, and a
    // child that is in ALARM holds the composite there, so a real outage that
    // starts meanwhile would not page.
    //
    // Tiering follows the latency alarm: a crash fails every request in flight
    // on that task, so it pages in prod and warns in staging, where nobody is
    // waiting on a response. The S3 error rate and memory pressure come before
    // a crash: warn in both envs. A heap OOM fires both the OOM and the crash
    // alarm on purpose: the first names the cause, the second also catches
    // crashes that log nothing (a container memory-limit kill, exit 137).
    const crashAction = env === "prod" ? snsAction : warnAction;

    // (4a) Node heap OOM. V8 prints "FATAL ERROR: ... JavaScript heap out of
    // memory" as the process dies; the quoted phrase is an exact substring
    // match. Zero on a healthy day, so alarm on the first.
    new logs.MetricFilter(this, "AppHeapOomMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-app-heap-oom-${env}`,
      filterPattern: logs.FilterPattern.literal('"JavaScript heap out of memory"'),
      metricNamespace: `SPS/App/${env}`, // env-scoped -- see (6b)
      metricName: "HeapOutOfMemory",
      metricValue: "1",
      defaultValue: 0,
    });
    new cloudwatch.Alarm(this, "AppHeapOomAlarm", {
      alarmName: `sps-app-heap-oom-${env}`,
      alarmDescription: `An app task ran out of JavaScript heap and crashed (${env}); every request in flight on it failed. ECS replaces the task, so the serving alarms stay OK. Next: check sps-app-isr-s3-errors-${env} and sps-app-memory-high-${env} (the 2026-11 OOMs were ISR S3 calls piling up under a scraper crawl, #3505), then the ALB request count and the edge WAF logs for a crawl.`,
      metric: new cloudwatch.Metric({
        namespace: `SPS/App/${env}`,
        metricName: "HeapOutOfMemory",
        statistic: "Sum",
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(warnAction); // P2 -- the same crash already pages via (4c)

    // (4b) ISR cache S3 errors running hot -- the lead-up to (4a). The handler
    // logs one JSON line per failed or timed-out S3 op (lib/cache/
    // s3-cache-handler.js, structured for this filter). Prod, Logs Insights,
    // 11-09 to 11-21: healthy days log 6-465 a day and at most 37 in any 5
    // minutes; crash days peak at 591-2455 in 5 minutes. 150 in each of two
    // consecutive 5-minute windows sits 4x over the healthy worst, and replayed
    // against that history it fires on all six crash days and no other day.
    new logs.MetricFilter(this, "AppIsrS3ErrorMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-app-isr-s3-errors-${env}`,
      filterPattern: logs.FilterPattern.stringValue("$.event", "=", "isr_cache_s3_error"),
      metricNamespace: `SPS/App/${env}`, // env-scoped -- see (6b)
      metricName: "IsrCacheS3Error",
      metricValue: "1",
      defaultValue: 0,
    });
    new cloudwatch.Alarm(this, "AppIsrS3ErrorAlarm", {
      alarmName: `sps-app-isr-s3-errors-${env}`,
      alarmDescription: `The ISR page cache is failing S3 calls at >= 150 per 5 minutes for 10 minutes (${env}); a healthy day logs at most a few dozen per 5 minutes. Pages still render (the cache falls open), but this is how the 2026-11 heap OOMs started. Next: in /aws/ecs/sps-app-${env}, filter { $.event = "isr_cache_s3_error" } and group by op + error; s3-timeout under heavy traffic means a crawl is outrunning the cache, so check the ALB request count and the edge WAF logs.`,
      metric: new cloudwatch.Metric({
        namespace: `SPS/App/${env}`,
        metricName: "IsrCacheS3Error",
        statistic: "Sum",
        period: Duration.minutes(5),
      }),
      threshold: 150,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(warnAction); // P2 -- pages still render

    // (4c) Any app task crash, whatever the cause. An essential container
    // exiting on its own stops the task with stopCode EssentialContainerExited;
    // deploys and scale-in stop tasks with ServiceSchedulerInitiated, so they
    // do not match.
    //
    // Alarmed through the rule's MatchedEvents metric rather than by sending
    // the event to the alarm topic: the relay renders any non-alarm payload
    // as an ETL Step Functions card ("SPS ETL step ... failed", Step Functions
    // link), so a direct event would need a new formatter, and it would post
    // one card per crash where an alarm posts one per 5-minute window.
    //
    // The SQS target is there for two reasons. AWS documents the rule metrics
    // but not whether a rule with no target emits them, and an alarm on a
    // metric that never arrives is silent. It also keeps the evidence: ECS
    // forgets a stopped task about an hour later, while the queue holds each
    // event (stop reason, container exit codes) for 14 days. A CloudWatch Logs
    // target would be easier to read but needs a custom-resource Lambda and an
    // account-wide log resource policy.
    const appTaskCrashRuleName = `sps-app-task-crash-${env}`;
    const appTaskCrashQueue = new sqs.Queue(this, "AppTaskCrashQueue", {
      queueName: `sps-app-task-crashes-${env}`,
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    new events.Rule(this, "AppTaskCrashRule", {
      ruleName: appTaskCrashRuleName,
      description: `SPS ${env}: an sps-app-${env} task stopped because an essential container exited (crash or OOM kill), not a deploy or scale-in.`,
      eventPattern: {
        source: ["aws.ecs"],
        detailType: ["ECS Task State Change"],
        detail: {
          lastStatus: ["STOPPED"],
          group: [`service:sps-app-${env}`],
          stopCode: ["EssentialContainerExited"],
        },
      },
      targets: [new eventsTargets.SqsQueue(appTaskCrashQueue)],
    });
    new cloudwatch.Alarm(this, "AppTaskCrashAlarm", {
      alarmName: `sps-app-task-crash-${env}`,
      alarmDescription: `An sps-app-${env} task crashed: an essential container exited on its own (${env}). Every request in flight on it failed; ECS replaces the task, so the serving alarms stay OK. Next: read the stopped-task events in the SQS queue sps-app-task-crashes-${env} (kept 14 days; stoppedReason and containers[].exitCode/reason). "OutOfMemoryError: Container killed due to memory usage" or exit 137 is the task memory limit; exit 134 with sps-app-heap-oom-${env} also firing is a JavaScript heap OOM.`,
      metric: new cloudwatch.Metric({
        namespace: "AWS/Events",
        metricName: "MatchedEvents",
        dimensionsMap: { RuleName: appTaskCrashRuleName },
        statistic: "Sum",
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(crashAction);

    // (4d) Task memory high. Maximum, not Average: on a service metric,
    // Maximum is the single fullest task, and one task climbing is what comes
    // before a crash. Prod daily peaks (5-minute Maximum): 16-64% from 11-06
    // to 11-16, then 91.8-93.1% every day from 11-17 to 11-21. 3 of 3 windows
    // over 85% would first have fired on 11-19, and 5 times through 11-21.
    // Staging never passed 45% in the same two weeks.
    // NODE_OPTIONS caps the heap at 75% of task memory (app-stack.ts), so
    // sustained use above 85% means the heap is at or near its cap.
    new cloudwatch.Alarm(this, "AppMemoryHighAlarm", {
      alarmName: `sps-app-memory-high-${env}`,
      alarmDescription: `An sps-app-${env} task has used > 85% of its memory for 15 minutes (${env}). The Node heap is capped at 75% of task memory, so this task is close to a heap OOM. Next: check sps-app-isr-s3-errors-${env} and the ALB request count for a crawl; if one task stays high on normal traffic, look for a leak since the last deploy.`,
      metric: appStack.ecsService.metricMemoryUtilization({
        statistic: "Maximum",
        period: Duration.minutes(5),
      }),
      threshold: 85,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(warnAction); // P2 -- leading indicator

    // ------------------------------------------------------------------
    // Edge origin-leg probe (#1934) -- the detector for the failure the
    // 2026-07-25 NetScaler cutover made single-point.
    // ------------------------------------------------------------------
    // Every alarm ABOVE reads an ALB- or ECS-side metric. After the cutover
    // CloudFront's only dynamic origin is the NetScaler VIP, so if the VIP
    // stops forwarding, requests never reach the ALB: RequestCount is 0, the
    // 5xx expression's MIN_5XX_FOR_RATE_ALARM guard returns 0, targets stay
    // healthy (the tasks are fine), and the task count is fine. All three
    // leaves stay OK through a total user-facing outage. That is not a
    // hypothesis -- during the 8m40s window on 2026-07-25 every 5xx metric had
    // ZERO datapoints and the composite never transitioned.
    //
    // A CloudFront error-RATE alarm does not fix it either, which is why one is
    // deliberately NOT added here: prod took roughly ONE viewer request during
    // that window, so there was no denominator. At this traffic level a rate
    // alarm is both blind to the outage and prone to reading a single stray 5xx
    // as 100%. The only thing that works is a probe that makes its own traffic.
    //
    // The probe cannot go through the public URL: the edge WAF allows two WCM
    // CIDRs and this Lambda egresses from an AWS address (see the Lambda's
    // docblock). It therefore checks the origin leg directly, plus that
    // CloudFront answers at all.
    const originProbeLogGroup = new logs.LogGroup(this, "EdgeOriginProbeLogGroup", {
      logGroupName: `/aws/lambda/sps-edge-origin-probe-${env}`,
      // Short retention on purpose: this log group's REASON to exist is the
      // Embedded Metric Format extraction, not the log lines. The metrics
      // outlive the logs.
      retention: logs.RetentionDays.TWO_WEEKS,
    });

    // Deliberately NO `Secret.fromSecretNameV2` import here. It buys nothing
    // once the probe addresses the secret by name: its `.secretArn` is the
    // suffix-less partial ARN that broke authorization, and its `grantRead`
    // renders only the `-??????` form. Both the identifier and the grant are
    // spelled out explicitly below so neither can drift back.
    const originSecretName = `scholars/${env}/edge/origin-shared-secret`;

    const originProbe = new NodejsFunction(this, "EdgeOriginProbeFunction", {
      functionName: `sps-edge-origin-probe-${env}`,
      entry: path.join(__dirname, "../lambda/edge-origin-probe/index.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_24_X,
      memorySize: 128,
      // Three sequential network probes at an 8s ceiling each, plus a cold
      // Secrets Manager fetch. 30s leaves headroom without letting a wedged
      // socket hold the invocation open.
      timeout: Duration.seconds(30),
      logGroup: originProbeLogGroup,
      environment: {
        ENVIRONMENT: env,
        ORIGIN_HOSTNAME: envConfig.edgeOriginHostname,
        // The NAME, not `originSecret.secretArn` -- that property strips the
        // AWS-generated suffix, and a partial ARN is the one SecretId form that
        // fails authorization here (see the Lambda's comment).
        ORIGIN_SECRET_ID: originSecretName,
        // Shallow ALB health path -- one in-memory flag, no DB. A deep check
        // here would page on a transient dependency blip that Aurora's own
        // alarms already cover.
        ORIGIN_HEALTH_PATH: "/api/health",
        EDGE_URL: envConfig.edgeCustomDomain
          ? `https://${envConfig.edgeCustomDomain}/`
          : "",
      },
      bundling: {
        externalModules: ["@aws-sdk/client-secrets-manager"],
        sourceMap: false,
        target: "node22",
      },
    });
    // NOT `originSecret.grantRead(...)`. That renders the resource as the
    // `-??????` suffix form only, and the deploy on 2026-07-25 proved it is not
    // enough: the live secret DOES carry an AWS-generated suffix, but
    // `fromSecretNameV2(...).secretArn` hands the Lambda the SUFFIX-LESS partial
    // ARN, and Secrets Manager authorizes against the identifier the CALLER
    // supplied rather than the resolved secret. So the wildcard never matched
    // and every probe run died with AccessDeniedException -- which the probe
    // dutifully reported as OriginProbeSuccess=0, i.e. a false outage page ~15
    // minutes later.
    //
    // Grant BOTH forms rather than depending on which identifier the SDK sends.
    // This is also correct if the secret is ever recreated without a suffix.
    const originSecretArnBase = Stack.of(this).formatArn({
      service: "secretsmanager",
      resource: "secret",
      resourceName: originSecretName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    originProbe.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "secretsmanager:GetSecretValue",
          "secretsmanager:DescribeSecret",
        ],
        resources: [originSecretArnBase, `${originSecretArnBase}-??????`],
      }),
    );

    // 5 minutes: fast enough that a real outage is caught inside the 15-minute
    // alarm window below, slow enough that the origin sees ~288 synthetic
    // requests/day rather than adding meaningful load.
    new events.Rule(this, "EdgeOriginProbeScheduleRule", {
      ruleName: `sps-edge-origin-probe-${env}`,
      description: `Run the SPS edge origin-leg health probe (${env}) every 5 minutes (#1934).`,
      schedule: events.Schedule.rate(Duration.minutes(5)),
      targets: [new eventsTargets.LambdaFunction(originProbe)],
    });

    /**
     * Build one of the probe's Embedded Metric Format metrics. The probe emits
     * these on stdout; CloudWatch Logs extracts them into `SPS/Edge-{env}`.
     *
     * The namespace carries the env literal rather than relying on the
     * `Environment` dimension alone, matching the log-derived-metric
     * convention the rest of this stack uses (and the test that pins it): two
     * envs sharing one namespace means a wrong dimension value silently mixes
     * staging signal into a prod page.
     *
     * Deliberately NO `label`: setting one makes CDK render the alarm through
     * the metric-math `Metrics` array instead of the flat
     * Namespace/MetricName/Statistic properties, which buys nothing for a
     * single-metric alarm and makes the template harder to assert against.
     */
    const probeMetric = (
      metricName: string,
      statistic: string,
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: `SPS/Edge-${env}`,
        metricName,
        dimensionsMap: { Environment: env },
        statistic,
        period: Duration.minutes(5),
      });

    // (4) Origin leg down. Minimum over 15 minutes so a single failed probe --
    // a dropped socket, a task rolling out of the target group -- does not
    // page; three consecutive failures is a real outage.
    //
    // treatMissingData is NOT_BREACHING, and the reasoning that first put
    // BREACHING here was wrong in a way worth recording. The intent was right --
    // a probe that stops running is a dead detector and must not read as
    // healthy -- but the mechanism was not: CloudWatch evaluates a newly
    // created alarm against its whole window IMMEDIATELY, and with BREACHING
    // every one of the three not-yet-existent datapoints counts as a breach. So
    // the alarm went ALARM seconds after creation, on a healthy system, and
    // paged through the composite. Measured on the staging deploy 2026-07-25:
    // created 17:58:11, ALARM 17:58:21. The 3-datapoint window does NOT defer
    // that, because the periods are treated as breaching rather than pending.
    //
    // The dead-detector signal is real and is kept -- moved to its own
    // warn-tier alarm on the probe's Invocations below, which is the thing that
    // actually goes missing when the detector dies. That separation is also
    // better on its own terms: "the origin is down" and "our monitoring broke"
    // are different incidents with different runbooks, and only the first
    // should wake someone as a serving outage.
    const originDownAlarm = new cloudwatch.Alarm(this, "EdgeOriginDownAlarm", {
      alarmName: `sps-edge-origin-down-${env}`,
      alarmDescription: `The CloudFront origin leg is failing (${env}): the synthetic probe could not get a 200 from the NetScaler VIP -> ALB :443 -> ECS path for 15 minutes, or the probe itself stopped reporting. The ALB/ECS alarms CANNOT see this -- if the VIP is down, requests never reach the ALB. Next: check the NetScaler VIP, the ALB :443 listener and its priority-1 X-Origin-Verify rule (a rotated secret presents identically), then the origin certificate. Backout (VIP -> ALB): docs/network-security-topology.md, section Origin backout.`,
      metric: probeMetric("OriginProbeSuccess", "Minimum"),
      threshold: 1,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // (5) CloudFront itself not answering -- DNS breakage, viewer-cert expiry,
    // a disabled distribution. Any HTTP status counts as reachable: a WAF 403
    // from this AWS-sourced address is the EXPECTED answer and still proves the
    // edge is alive.
    const edgeUnreachableAlarm = new cloudwatch.Alarm(
      this,
      "EdgeUnreachableAlarm",
      {
        alarmName: `sps-edge-unreachable-${env}`,
        alarmDescription: `CloudFront is not answering at the public hostname (${env}) for 15 minutes: TLS or DNS failed, not merely an error status. Next: check DNS resolution for the alias, the viewer certificate's expiry, and that the distribution is enabled and Deployed.`,
        metric: probeMetric("EdgeReachable", "Minimum"),
        threshold: 1,
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        // Same reasoning as the origin-down alarm above.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );

    // (6) Origin certificate expiry. NOT a page and NOT part of the composite:
    // this is a weeks-of-warning signal, not an outage.
    //
    // The origin cert is an InCommon wildcard living ON THE NETSCALER, not in
    // ACM -- so it has no auto-renewal, no RenewalEligibility, and no AWS-side
    // expiry event to hook. CloudFront hard-requires a valid, trusted,
    // name-matching origin certificate, so expiry is an instant 502 for 100% of
    // dynamic traffic. At this writing it expires 2027-01-01. 30 days is enough
    // lead time for a rotation that depends on another team's change process.
    const originCertExpiringAlarm = new cloudwatch.Alarm(
      this,
      "EdgeOriginCertExpiringAlarm",
      {
        alarmName: `sps-edge-origin-cert-expiring-${env}`,
        alarmDescription: `The CloudFront origin (NetScaler VIP) certificate expires in under 30 days (${env}). It is NOT in ACM and does NOT auto-renew -- rotation is a NetScaler/network-team change. On expiry CloudFront's origin handshake fails and every dynamic request returns 502. Next: raise the rotation with the network team; the cert owner is recorded in the runbook.`,
        metric: probeMetric("OriginCertDaysRemaining", "Minimum"),
        threshold: 30,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        // NOT breaching: a missed read is covered by the origin-down alarm
        // above, and paging twice for one fault is the noise this stack's
        // composite exists to avoid.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    originCertExpiringAlarm.addAlarmAction(warnAction);

    // (7) The detector itself stopped running. This is the half of the original
    // BREACHING intent that survives -- and `Invocations` is the honest metric
    // for it, because it is what actually goes missing when the probe dies
    // (a broken schedule, a throttle, a bad deploy), whereas a missing
    // OriginProbeSuccess is indistinguishable from an origin that is merely
    // down.
    //
    // Warn tier and NOT a composite child, deliberately: "our monitoring broke"
    // is not "the site is down", and conflating them is what produced a false
    // serving-outage page on 2026-07-25. It fires once briefly on first deploy
    // (no datapoints yet) and self-clears within a period -- acceptable on the
    // warn channel, unacceptable on the page channel, which is precisely why it
    // sits here.
    const probeStalledAlarm = new cloudwatch.Alarm(this, "EdgeProbeStalledAlarm", {
      alarmName: `sps-edge-probe-stalled-${env}`,
      alarmDescription: `The edge origin probe has not run for 15 minutes (${env}), so the origin-leg alarms are blind -- they cannot distinguish a healthy origin from an unmeasured one. This is a monitoring failure, not a serving outage. Next: check the sps-edge-origin-probe-${env} function's errors and its EventBridge schedule rule.`,
      metric: new cloudwatch.Metric({
        namespace: "AWS/Lambda",
        metricName: "Invocations",
        dimensionsMap: { FunctionName: originProbe.functionName },
        statistic: "Sum",
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    probeStalledAlarm.addAlarmAction(warnAction);

    // ------------------------------------------------------------------
    // App-unavailable composite (cascade dedup)
    // ------------------------------------------------------------------
    // The three serving-failure symptoms above (5xx burst, zero healthy hosts,
    // task shortfall) commonly fire together from one root cause -- e.g. Aurora
    // connection-pool exhaustion takes the app down, which trips all three and
    // previously posted three separate page cards for one incident. Folding
    // them into a CloudWatch composite pages ONCE on any of them; the children
    // stay action-less (they still evaluate, feeding this composite and the
    // dashboard). Latency and cluster-red remain independent P1 alarms --
    // distinct failure modes, not part of the serving-down cascade.
    //
    // #1934 adds the two EDGE-side leaves. They are in the same composite
    // because they are the same incident from the user's point of view -- the
    // site is down -- and because an origin-leg failure cascades into nothing
    // else, so it would otherwise page alone or, before this, not at all. The
    // cert-expiry alarm is deliberately NOT here: it is a warn-tier signal
    // weeks ahead of an outage, not the outage.
    const appUnavailableAlarm = new cloudwatch.CompositeAlarm(
      this,
      "AppUnavailableAlarm",
      {
        compositeAlarmName: `sps-app-unavailable-${env}`,
        alarmDescription: `Public serving is degraded or down (${env}): one or more of 5xx-rate / zero-healthy-hosts / task-shortfall / origin-leg-down / edge-unreachable is in ALARM. Single P1 page for the serving cascade. See docs/SLOs.md. Next: open the reliability dashboard. If ONLY the edge leaves fired, the ALB and ECS are healthy and the fault is upstream of them -- NetScaler VIP, the ALB :443 listener rule, or the origin certificate. If Aurora CPU/connections are also high, suspect DB connection-pool exhaustion; if it tracks the last deploy, roll back (DEPLOY-RUNBOOK.md).`,
        alarmRule: cloudwatch.AlarmRule.anyOf(
          cloudwatch.AlarmRule.fromAlarm(
            alb5xxAlarm,
            cloudwatch.AlarmState.ALARM,
          ),
          cloudwatch.AlarmRule.fromAlarm(
            unhealthyAlarm,
            cloudwatch.AlarmState.ALARM,
          ),
          cloudwatch.AlarmRule.fromAlarm(
            taskShortfallAlarm,
            cloudwatch.AlarmState.ALARM,
          ),
          cloudwatch.AlarmRule.fromAlarm(
            originDownAlarm,
            cloudwatch.AlarmState.ALARM,
          ),
          cloudwatch.AlarmRule.fromAlarm(
            edgeUnreachableAlarm,
            cloudwatch.AlarmState.ALARM,
          ),
        ),
      },
    );
    appUnavailableAlarm.addAlarmAction(snsAction);

    // ------------------------------------------------------------------
    // Aurora cluster alarms (2)
    // ------------------------------------------------------------------
    // (5) CPU -- catches hot loops + runaway queries.
    //
    // Staging sustains for 30m, prod for 15m. The THRESHOLD is right in both
    // envs; the SUSTAIN is what made staging noisy. Measured over 7 days to
    // 2026-07-19, staging CPU steady-state is p50 26.6% / p95 29.1% -- nowhere
    // near the bar -- but every single >80% datapoint fell in the 03:27-03:42
    // nightly ETL window, and all three alarm fires were that window. The spike
    // is real, expected, and 15-20 minutes long, so 3x5m was precisely tuned to
    // catch a batch job doing its job. 6x5m rides it out while still catching a
    // genuinely stuck query.
    //
    // The underlying capacity fact: staging's writer is SMALL (MaxCapacity 2.0)
    // and the ETL windows clip against that ceiling, so the ETL has little
    // headroom to absorb into. Retuning the alarm hides the symptom; sizing
    // staging would fix it.
    //
    // CORRECTED 2026-07-20. This note previously said ACUUtilization was "pinned
    // at 100% for the whole week". Measured over 7 days at 5-minute Averages,
    // that overstates it: p50 is 69.1% and the writer is hard-clipped at the
    // ceiling for 6.6 h/week (3.9% of periods), not continuously. Staging is
    // busy and clipped during ETL, not saturated around the clock -- so sizing
    // it is a throughput improvement, not an emergency. See (5b) for the full
    // distribution and for why staging gets no ACU alarm until it is resized.
    const auroraCpuSustainPeriods = env === "prod" ? 3 : 6;
    const auroraCpuAlarm = new cloudwatch.Alarm(this, "AuroraCpuAlarm", {
      alarmName: `sps-aurora-cpu-${env}`,
      alarmDescription: `Aurora cluster CPU > 80% sustained for ${auroraCpuSustainPeriods * 5}m (${env}). Likely a hot query loop or runaway analytic. Next: check Performance Insights or the slow-query log; scale ACUs only if the load is legitimate.`,
      metric: metricsByName
        ? dbMetric("CPUUtilization", "Average", { period: Duration.minutes(5) })
        : dataStack.auroraCluster.metricCPUUtilization({
            statistic: "Average",
            period: Duration.minutes(5),
          }),
      threshold: 80,
      evaluationPeriods: auroraCpuSustainPeriods,
      datapointsToAlarm: auroraCpuSustainPeriods,
      comparisonOperator:
        cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    auroraCpuAlarm.addAlarmAction(warnAction); // P2 -- leading indicator, not an outage

    // (5b) ACU saturation -- the thing (5) structurally CANNOT see. On Aurora
    // Serverless v2, CPUUtilization is a fraction of CURRENTLY PROVISIONED
    // capacity, so a cluster pinned at its MaxCapacity ceiling still reports low
    // CPU (prod: ~6% avg, 18.45% max) while having no headroom left. That makes
    // (5) unable to serve as the capacity leading indicator it is documented to
    // be. ACUUtilization is the metric that can.
    //
    // Measured over 7 days on the prod writer, 5-minute Averages (n=2016):
    //   p50 17.9   p90 25.2   p95 25.5   p99 31.0   max 52.90
    // At second resolution the true dwell at the ceiling is ~0.01% of the week
    // and the longest consecutive run at 100% is ONE SECOND -- bursts that scale
    // up and back down, i.e. Serverless v2 working correctly.
    //
    // A "100% at p95, >5% of the week pinned" reading predates this alarm and is
    // WRONG: it was p95 of HOURLY MAXIMA, a different quantity. Do not retune off
    // it. 80 sits 1.51x above the worst observed 5-minute Average (52.90) and
    // 3.1x above p95, and measured 0/2016 periods across the baseline week --
    // including the 03:47-04:17 nightly-ETL window where every top-five peak
    // lands. 3x5m of sustain cannot be tripped by the observed burst pattern.
    //
    // Role=WRITER is load-bearing, not decoration. The bare DBClusterIdentifier
    // dimension AVERAGES every instance in the cluster -- its SampleCount is
    // exactly 2x the per-instance series because prod runs a writer AND a reader
    // -- so a writer-only saturation reads (100+idle)/2 and could never reach 80.
    //
    // STAGING deliberately gets no ACU alarm, on the same 7-day window
    // (5-minute Averages, n=2016, MaxCapacity 2.0):
    //   p50 69.1   p90 76.6   p95 91.5   p99 100.0   max 100.0
    //   >=50% for 76.0% of the week (longest run 205 min)
    //   >=80% for  8.7% of the week (longest run  70 min)
    //   mean ServerlessDatabaseCapacity 1.27 of 2.0; hard-clipped at the ceiling
    //   for 6.6 h/week (3.9% of periods at >=1.9 ACU)
    //
    // So an 80/15m alarm here would NOT be permanently in ALARM -- but it would
    // fire on ~8.7% of the week in runs up to 70 minutes, several times a week,
    // every week, with the same un-actionable answer each time: staging is small.
    // That is noise, not signal, and it is the ceiling that needs fixing rather
    // than the threshold. Resize staging (see the sizing note on (5)), let it run
    // a week, re-measure, then apply this identical shape.
    if (metricsByName && env === "prod") {
      const auroraAcuAlarm = new cloudwatch.Alarm(this, "AuroraAcuAlarm", {
        alarmName: `sps-aurora-acu-${env}`,
        alarmDescription: `Aurora Serverless v2 WRITER ACUUtilization > 80% sustained for 15m (${env}) -- the cluster is approaching its MaxCapacity ceiling and has little headroom left to absorb load. sps-aurora-cpu-${env} CANNOT see this: on Serverless v2, CPU is a fraction of currently-provisioned capacity, so a pinned cluster still reads low CPU. Next: compare ServerlessDatabaseCapacity against the cluster MaxCapacity, correlate the window against the nightly ETL, and raise MaxCapacity if the load is legitimate.`,
        metric: dbMetric("ACUUtilization", "Average", {
          period: Duration.minutes(5),
          dimensions: { Role: "WRITER" },
        }),
        threshold: 80,
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      auroraAcuAlarm.addAlarmAction(warnAction); // P2 -- capacity leading indicator

      // (5b-reader) The same shape for the READER. App reads (db.read) go to the
      // cluster-ro endpoint, so the reader saturates on its own while the writer
      // idles. On 2026-12-16 a scraper deep-paging unit Publications tabs pinned
      // the reader at its ceiling for hours, and the writer-only alarm above
      // stayed silent. Baseline over the prior 7 days (5-minute Averages,
      // n=2016): p50 25.8, p95 58.0, p99 99.0. Every 3x5m run over 80 was
      // inside that incident (5 trips, all 12-16), with none on the other six days.
      const auroraReaderAcuAlarm = new cloudwatch.Alarm(this, "AuroraReaderAcuAlarm", {
        alarmName: `sps-aurora-reader-acu-${env}`,
        alarmDescription: `Aurora Serverless v2 READER ACUUtilization > 80% sustained for 15m (${env}) -- the reader serving app reads (db.read) is near its MaxCapacity ceiling; app read pools will start timing out. Next: find what it is running (a read-only probe can SELECT information_schema.PROCESSLIST as app_ro), check WAF logs for a scraper on the matching route, and only then consider raising MaxCapacity.`,
        metric: dbMetric("ACUUtilization", "Average", {
          period: Duration.minutes(5),
          dimensions: { Role: "READER" },
        }),
        threshold: 80,
        evaluationPeriods: 3,
        datapointsToAlarm: 3,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      auroraReaderAcuAlarm.addAlarmAction(warnAction); // P2 -- read-capacity leading indicator
    }

    // (6) Connection count -- catches connection-pool exhaustion before the app
    // starts surfacing connection errors. Threshold is absolute rather than
    // percent-of-max since Aurora Serverless v2 max scales with capacity and the
    // raw number is easier to reason about.
    //
    // RETUNED 2026-07-13 after this alarm slept through three saturation events.
    // The old values (>80, 3x5m sustained) were reasoned from "writer-pool
    // defaults + headroom" -- not measured -- and landed in the one dead zone
    // that cannot see the actual failure. Measured on staging instead:
    //
    //   normal daily peak   60   (07-07, 07-09, 07-10, 07-11)
    //   leaked-pool plateau 75   (07-08 sat here ALL DAY, under the threshold)
    //   saturation / cap    90   (07-06, 07-12, 07-13 -- app cannot connect)
    //
    // Each leaked Prisma pool is exactly +15 connections, so a leak parks the
    // cluster at 75 -- BELOW the old 80 threshold -- indefinitely and invisibly,
    // one app-task roll away from the 90 cap. And when it did cross 80 it was a
    // ~6-minute spike, shorter than the 15 minutes of sustain the alarm demanded.
    // It was structurally blind on both axes: the plateau was too low and the
    // spike was too short. On 2026-07-13 that cost a user-visible outage on
    // /api/edit/sponsor-match (pool timeout, active=0 idle=0) which nothing
    // caught -- a human reported it.
    //
    // 70 sits above the measured normal peak (60) with headroom, and below the
    // leak plateau (75), so it fires on the LEAK rather than on the outage the
    // leak eventually causes. 2x5m keeps a single deploy transient from paging.
    // Leak source + cleanup runbook: docs/performance-baseline.md.
    const auroraConnectionsAlarm = new cloudwatch.Alarm(
      this,
      "AuroraConnectionsAlarm",
      {
        alarmName: `sps-aurora-connections-${env}`,
        alarmDescription: `Aurora active connection count > 70 sustained over 10m (${env}). Normal peak is 60; each leaked Prisma pool adds exactly 15, and the cluster caps near 90. Most likely a one-off ECS probe/eval task that never called db.$disconnect() and is still RUNNING long after printing its output. Next: aws ecs list-tasks --cluster sps-cluster-${env} --family sps-etl-${env} --desired-status RUNNING, stop the zombies (read-only probes are data-safe), and watch DatabaseConnections drain. See docs/performance-baseline.md.`,
        metric: metricsByName
          ? dbMetric("DatabaseConnections", "Maximum", {
              period: Duration.minutes(5),
            })
          : dataStack.auroraCluster.metricDatabaseConnections({
              statistic: "Maximum",
              period: Duration.minutes(5),
            }),
        threshold: 70,
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    auroraConnectionsAlarm.addAlarmAction(warnAction); // P2 -- leading indicator

    // (6b) Prisma pool timeouts -- the HARM, not the leading indicator. (6) can
    // still be evaded (a leak that plateaus under 70, a cap change, a fan-out we
    // have not thought of); this fires whenever a request actually failed to get
    // a DB connection, whatever the cause. The app logs one JSON line per
    // occurrence: {"event":"edit_write_failed", ... "error":"pool timeout: failed
    // to retrieve a connection from pool after 10001ms (pool connections:
    // active=0 idle=0 limit=15)"}. `active=0 idle=0` means the pool could not
    // open a SINGLE connection -- the ceiling is the CLUSTER, not this task, so
    // recycling the app will not help; find what is holding the connections.
    //
    // One pool timeout is already a 500 in a user's face, so alarm on the first.
    //
    // ENV SUFFIX ON THE NAMESPACE IS LOAD-BEARING (Footgun #4, log-metric
    // edition). Staging and prod deploy this stack into the SAME account, so an
    // env-less namespace gives both envs ONE series: both metric filters write
    // it and both env alarms read it. Measured 2026-07-19 -- `list-metrics
    // --namespace SPS/Data` returned a single dimensionless DbPoolTimeout, and
    // sps-db-pool-timeout-prod (which pages on sps-alarms-prod) and
    // sps-db-pool-timeout-staging reported identical datapoint counts. A
    // staging pool timeout would have fired the PROD page.
    //
    // The idiomatic fix -- a metric-filter `dimensions: { Env: env }` -- is
    // rejected by AWS twice over: dimensions are mutually exclusive with
    // `defaultValue` (the zero-emission below is what proves the filter is
    // wired rather than phantom), and they require a JSON or space-delimited
    // pattern whose dimension VALUE is read from a log field -- a static
    // literal is not accepted, and the app does not log its env. Scoping the
    // namespace keeps both properties and costs nothing.
    new logs.MetricFilter(this, "DbPoolTimeoutMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-db-pool-timeout-${env}`,
      filterPattern: logs.FilterPattern.literal('"pool timeout"'),
      metricNamespace: `SPS/Data/${env}`,
      metricName: "DbPoolTimeout",
      metricValue: "1",
      defaultValue: 0,
    });

    const dbPoolTimeoutAlarm = new cloudwatch.Alarm(
      this,
      "DbPoolTimeoutAlarm",
      {
        alarmName: `sps-db-pool-timeout-${env}`,
        alarmDescription: `A request could not get a DB connection from the pool (${env}) -- users are seeing 500s right now. If the log line says active=0 idle=0, the Aurora cluster is at its connection cap and recycling the app will NOT help. Next: check DatabaseConnections on the cluster, then stop any zombie one-off ECS tasks holding pools (see the sps-aurora-connections-${env} alarm and docs/performance-baseline.md).`,
        metric: new cloudwatch.Metric({
          namespace: `SPS/Data/${env}`, // env-scoped -- see the filter above
          metricName: "DbPoolTimeout",
          statistic: "Sum",
          period: Duration.minutes(5),
        }),
        threshold: 0,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    dbPoolTimeoutAlarm.addAlarmAction(snsAction); // P1 -- users are getting 500s

    // ------------------------------------------------------------------
    // OpenSearch domain alarms (2)
    // ------------------------------------------------------------------
    // (7) JVM memory pressure -- GC pressure cascades into query latency.
    //
    // 2 of 3 windows, not 3 of 3. The comment on the breaker filter below
    // suspected this alarm was blind to short bursts; the 7-day baseline to
    // 2026-07-19 confirms it. Staging exceeded 85% on three separate datapoints
    // and the alarm never fired, because 3-of-3 demands 15 unbroken minutes
    // while these bursts run under 10. Requiring 2 of 3 converts a 10-minute
    // burst into a warn without touching the threshold -- which stays at 85
    // because prod's own max (85.1%) is already sitting on it.
    const openSearchJvmAlarm = new cloudwatch.Alarm(
      this,
      "OpenSearchJvmPressureAlarm",
      {
        alarmName: `sps-opensearch-jvm-pressure-${env}`,
        alarmDescription: `OpenSearch JVM memory pressure > 85% for 10m of any 15m window (${env}). GC pressure will cascade into query latency. Next: check shard count and query load on the dashboard; throttle heavy queries or scale the domain.`,
        metric: metricsByName
          ? osMetric("JVMMemoryPressure", "Maximum", {
              period: Duration.minutes(5),
            })
          : dataStack.opensearchDomain.metric("JVMMemoryPressure", {
              statistic: "Maximum",
              period: Duration.minutes(5),
            }),
        threshold: 85,
        evaluationPeriods: 3,
        datapointsToAlarm: 2,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    openSearchJvmAlarm.addAlarmAction(warnAction); // P2 -- GC pressure, not down yet

    // (8) Cluster status red -- shards unassigned, immediate.
    const openSearchRedAlarm = new cloudwatch.Alarm(
      this,
      "OpenSearchClusterRedAlarm",
      {
        alarmName: `sps-opensearch-cluster-red-${env}`,
        alarmDescription: `OpenSearch cluster status is RED (${env}). Shards unassigned -- searches affected. Next: check OpenSearch _cluster/health; reallocate or restore the affected index from snapshot.`,
        metric: metricsByName
          ? osMetric("ClusterStatus.red", "Maximum", {
              period: Duration.minutes(1),
            })
          : dataStack.opensearchDomain.metric("ClusterStatus.red", {
              statistic: "Maximum",
              period: Duration.minutes(1),
            }),
        threshold: 0,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    openSearchRedAlarm.addAlarmAction(snsAction);

    // (8b) Parent circuit-breaker trips. There is no CloudWatch metric for
    // these -- OpenSearch only surfaces them as a `circuit_breaking_exception`
    // in the *app* log when a query is refused, and that request fails with a
    // 500 (an app-level dependency failure is a 500, never a 502/503/504 --
    // #3014). The JVM-pressure alarm above is blind to them: it needs 15 minutes
    // sustained >85%, while a breaker trip is a ~2-minute burst (staging sat in
    // OK through a 97% spike, 2026-07-12). This filter is the direct signal --
    // one refused query is already a user-visible failure, so alarm on the
    // first one.
    new logs.MetricFilter(this, "OpenSearchBreakerMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-opensearch-breaker-${env}`,
      filterPattern: logs.FilterPattern.literal('"circuit_breaking_exception"'),
      metricNamespace: `SPS/Search/${env}`, // env-scoped -- see (6b)
      metricName: "OpenSearchCircuitBreaker",
      metricValue: "1",
      defaultValue: 0,
    });

    const openSearchBreakerAlarm = new cloudwatch.Alarm(
      this,
      "OpenSearchBreakerAlarm",
      {
        alarmName: `sps-opensearch-breaker-${env}`,
        alarmDescription: `OpenSearch refused a query with circuit_breaking_exception (${env}) -- the parent breaker tripped at 95% of heap and the request failed with a 500. The metric counts app-log lines containing circuit_breaking_exception, not HTTP status codes. Next: check JVMMemoryPressure Maximum on the domain; the node is undersized or a query burst (e.g. the sponsor-match fan-out) is too heavy for the heap.`,
        metric: new cloudwatch.Metric({
          namespace: `SPS/Search/${env}`, // env-scoped -- see (6b)
          metricName: "OpenSearchCircuitBreaker",
          statistic: "Sum",
          period: Duration.minutes(5),
        }),
        threshold: 0,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    openSearchBreakerAlarm.addAlarmAction(warnAction); // P2 -- degraded search, not down

    // ------------------------------------------------------------------
    // Edit authz-denied alarm (B02 #101)
    // ------------------------------------------------------------------
    // (9) edit_authz_denied rate -- the app log group records one JSON
    // line per 403 from the edit surface (`lib/auth/authz-events.ts`); the
    // metric filter pattern keys the count off the `event` field. A
    // sustained rate is a predicate bug or active probing -- a normal day
    // is 0; a confused user or a fat-fingered link is 1-3 in a row. The
    // threshold (> 10 in a 5-minute window, two consecutive windows)
    // separates those from a regression. Re-tune in staging.
    //
    // Filter pattern is keyed on the literal event name string emitted by
    // `logAuthzDenied()`. If that string ever changes, the filter silently
    // stops matching; the comment in `lib/auth/authz-events.ts` warns
    // future renamers of this binding.
    new logs.MetricFilter(this, "EditAuthzDeniedMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-edit-authz-denied-${env}`,
      filterPattern: logs.FilterPattern.stringValue(
        "$.event",
        "=",
        "edit_authz_denied",
      ),
      metricNamespace: `SPS/Auth/${env}`, // env-scoped -- see (6b)
      metricName: "EditAuthzDenied",
      metricValue: "1",
      defaultValue: 0,
    });

    const editAuthzDeniedAlarm = new cloudwatch.Alarm(
      this,
      "EditAuthzDeniedAlarm",
      {
        alarmName: `sps-edit-authz-denied-${env}`,
        alarmDescription: `Edit-surface 403 (edit_authz_denied) count > ${EDIT_AUTHZ_DENIED_THRESHOLD} in any 5m window for 2 consecutive windows (${env}). Sustained rate -- predicate bug or active probing. See docs/SLOs.md. Next: check for an authz-predicate regression in the last deploy, or active probing; review the edit_authz_denied logs for the actor and path.`,
        metric: new cloudwatch.Metric({
          namespace: `SPS/Auth/${env}`, // env-scoped -- see (6b)
          metricName: "EditAuthzDenied",
          statistic: "Sum",
          period: Duration.minutes(5),
        }),
        threshold: EDIT_AUTHZ_DENIED_THRESHOLD,
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    editAuthzDeniedAlarm.addAlarmAction(warnAction); // P2 -- security signal, review-in-hours

    // (9a) Role-check failures. Every LDAP-group role checker in lib/auth/*
    // (superuser, observer, research_security_viewer, data_sharing_viewer,
    // comms_steward, development, honors_curator, content_editor) logs one
    // JSON line per failed lookup: {"event":"<role>_check_failed","reason":...}.
    // The checks are fail-closed, so a broken or renamed ED group silently
    // removes that role from EVERYONE -- nothing 500s and nobody is told. This
    // has gone unnoticed for days more than once. A healthy day logs none, so
    // alarm on the first.
    //
    // The pattern keys off the shared `_check_failed` suffix (wildcard on a
    // JSON string value; verified with `aws logs test-metric-filter`), so a
    // new role checker that follows the naming is covered without a CDK
    // change. 1h period, missing = not breaching: one P2 post per hour while
    // the condition persists, not one per request.
    new logs.MetricFilter(this, "RoleCheckFailedMetricFilter", {
      logGroup: appStack.appLogGroup,
      filterName: `sps-role-check-failed-${env}`,
      filterPattern: logs.FilterPattern.stringValue(
        "$.event",
        "=",
        "*_check_failed",
      ),
      metricNamespace: `SPS/Auth/${env}`, // env-scoped -- see (6b)
      metricName: "RoleCheckFailed",
      metricValue: "1",
      defaultValue: 0,
    });

    new cloudwatch.Alarm(this, "RoleCheckFailedAlarm", {
      alarmName: `sps-role-check-failed-${env}`,
      alarmDescription: `An LDAP role check failed (${env}) -- some *_check_failed event was logged. Role checks are fail-closed, so a broken Enterprise Directory group silently removes that role from everyone. Next: in /aws/ecs/sps-app-${env}, filter { $.event = "*_check_failed" } and group by event + reason. group_not_found = the group cn env var points at a group ED no longer has (or a bad memberURL); ldap_* reasons = directory reachability. See lib/auth/ldap-group.ts.`,
      metric: new cloudwatch.Metric({
        namespace: `SPS/Auth/${env}`, // env-scoped -- see (6b)
        metricName: "RoleCheckFailed",
        statistic: "Sum",
        period: Duration.hours(1),
      }),
      threshold: 0,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(warnAction); // P2 -- a role is down, nothing is 500ing

    // ------------------------------------------------------------------
    // ETL heartbeat WARN lines -> sps-warn (#2190)
    // ------------------------------------------------------------------
    // (9b) The daily heartbeat (`etl:freshness`, 13:00 UTC) grades three WARN-tier
    // signals it must not fail on -- a step creeping toward its timeout (margin),
    // a step that was retried (several etl_run rows in one window), and a source
    // that ran but is not registered on Data Sync (unregistered). All three
    // only ever reached the heartbeat log, which nobody opens while the run is
    // green. Count the log lines and alarm each to the warn topic.
    //
    // Unstructured literal terms, not JSON patterns: the ECS awslogs lines are
    // plain text, and a JSON metric filter cannot parse an event with a text
    // prefix. The quoted phrase is an exact substring match.
    //
    // 🔴 MIRRORED from MARGIN_WARN_MARKER / RETRY_WARN_MARKER in
    // lib/etl/duration-margin.ts and UNREGISTERED_WARN_MARKER in
    // lib/etl/freshness-policy.ts (cdk/ cannot import lib/, and lib/ is in the
    // ETL image while cdk/ is not). tests/unit/duration-margin.test.ts and
    // tests/unit/etl-status-tracked-guard.test.ts read this file as text and
    // fail if any drifts.
    //
    // The log group is looked up BY NAME (EtlStack owns it as
    // `/aws/ecs/sps-etl-${env}`) rather than via `props.etlStack`: a token would
    // mint an EtlStack export that locks the log group against replacement, for
    // a name that is already a fixed convention.
    //
    // Topic policy: sps-warn-<env> has no explicit TopicPolicy, so the implicit
    // default (same-account publishers, CloudWatch included) applies -- the
    // #2279 trap (an explicit states-only policy muting every alarm) does not
    // arise. Whoever adds a grantPublish to warnTopic must also grant
    // cloudwatch.amazonaws.com, as EtlStack does for its topics.
    //
    // 1h period, missing = not breaching: the heartbeat runs once a day, so the
    // alarm goes ALARM once per heartbeat that still finds the condition and
    // back to OK when the hour rolls -- one P2 post per day while it persists,
    // not one per log line.
    const etlLogGroup = logs.LogGroup.fromLogGroupName(
      this,
      "EtlLogGroupByName",
      `/aws/ecs/sps-etl-${env}`,
    );
    const ETL_HEARTBEAT_WARNS: ReadonlyArray<{
      id: string;
      marker: string;
      metricName: string;
      alarmName: string;
      description: string;
    }> = [
      {
        id: "EtlDurationMargin",
        marker: "WARN margin", // = MARGIN_WARN_MARKER
        metricName: "EtlDurationMarginWarn",
        alarmName: `sps-etl-duration-margin-${env}`,
        description: `An ETL step's recent run used >= 80% of the timeout that would kill it (${env}) -- the next slow night fails hard. Logged by the etl:freshness heartbeat as "[freshness] WARN margin <source>: NEAR|OVER". Next: open /aws/ecs/sps-etl-${env}, filter "WARN margin" for the source and its % of timeout; see lib/etl/duration-margin.ts (#2190).`,
      },
      {
        id: "EtlRetryStorm",
        marker: "WARN retries", // = RETRY_WARN_MARKER
        metricName: "EtlRetryStormWarn",
        alarmName: `sps-etl-retry-storm-${env}`,
        description: `An ETL source has more than one etl_run row in one cadence window with at least one that did not end clean (${env}) -- Step Functions retried it (each retry is a fresh task and row), even if the last attempt succeeded. Logged by the etl:freshness heartbeat as "[freshness] WARN retries <source>". Next: open /aws/ecs/sps-etl-${env}, filter "WARN retries", then that source's failed attempt's log; see gradeRetries in lib/etl/duration-margin.ts (#2190).`,
      },
      {
        id: "EtlUnregistered",
        marker: "WARN unregistered", // = UNREGISTERED_WARN_MARKER
        metricName: "EtlUnregisteredWarn",
        alarmName: `sps-etl-unregistered-${env}`,
        description: `An ETL source wrote an etl_run row in the last 30 days but is not registered in TRACKED or UNSCHEDULED (${env}) -- a scheduled job nobody added to Data Sync, so its freshness is never graded. Logged by the etl:freshness heartbeat as "[freshness] WARN unregistered <source>". Next: open /edit/etl-status ("Not registered") or filter /aws/ecs/sps-etl-${env} for "WARN unregistered", then add the source to lib/etl/freshness-policy.ts.`,
      },
    ];
    for (const w of ETL_HEARTBEAT_WARNS) {
      new logs.MetricFilter(this, `${w.id}MetricFilter`, {
        logGroup: etlLogGroup,
        filterName: w.alarmName,
        filterPattern: logs.FilterPattern.literal(`"${w.marker}"`),
        metricNamespace: `SPS/Etl/${env}`, // env-scoped -- see (6b)
        metricName: w.metricName,
        metricValue: "1",
        defaultValue: 0,
      });
      new cloudwatch.Alarm(this, `${w.id}Alarm`, {
        alarmName: w.alarmName,
        alarmDescription: w.description,
        metric: new cloudwatch.Metric({
          namespace: `SPS/Etl/${env}`,
          metricName: w.metricName,
          statistic: "Sum",
          period: Duration.hours(1),
        }),
        threshold: 0,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(warnAction); // P2 -- nothing failed yet; review in hours
    }

    // ------------------------------------------------------------------
    // On-call relay Lambda (B27)
    // ------------------------------------------------------------------
    // SNS -> Lambda -> Adaptive Card JSON POST to a Power Automate Teams
    // workflow URL. B23 originally documented `aws sns subscribe --protocol
    // https` against the workflow URL directly; that path was empirically
    // disproven 2026-05-21 -- the Power Automate `Request` trigger enforces
    // a JSON body type at the trigger level (not at schema validation) and
    // SNS hardcodes `Content-Type: application/x-www-form-urlencoded` on
    // HTTPS delivery, so SNS subscribe attempts fail with HTTP 400 and the
    // subscription silently never lands. The Lambda exists to bridge that
    // gap (see `docs/oncall.md` § Gotchas for the full evidence trail).
    //
    // No VPC attach -- the Lambda's only outbound URL is sourced from a
    // secret we control, SSRF surface is nil (zero user-controlled URL
    // inputs), and VPC-attaching would force a NAT for one HTTPS POST per
    // alarm. Documented as a deliberate non-VPC decision in the threat
    // model (SPEC § Threat model T8).
    const teamsWebhookSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "TeamsWebhookSecret",
      `scholars/${env}/oncall/teams-webhook-url`,
    );

    // P2 warn-channel webhook. Optional by design: the relay falls back to the
    // page channel when this secret is absent (lambda/oncall-relay/index.ts
    // getWarnWebhookUrl), so alarms can be demoted to the warn topic and ship
    // before the second Teams channel + its Power Automate webhook are
    // provisioned. `fromSecretNameV2` grants read on the name-scoped ARN
    // whether or not the secret exists yet; the runtime GetSecretValue
    // tolerates ResourceNotFound. To activate: create the secret with the
    // workflow URL, no redeploy needed (cold start picks it up).
    const teamsWarnWebhookSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "TeamsWarnWebhookSecret",
      `scholars/${env}/oncall/teams-webhook-url-warn`,
    );

    // Explicit log group rather than NodejsFunction's `logRetention` prop --
    // the prop pulls in a CloudFormation custom resource (a second
    // AWS::Lambda::Function and IAM::Role per stack) which would double the
    // Lambda + role count and break the SPEC's 1-Lambda assertion. Owning
    // the log group also gives a stable name we can reference in the
    // runbook (`/aws/lambda/sps-oncall-relay-${env}`).
    const relayLogGroup = new logs.LogGroup(this, "OncallRelayLogGroup", {
      logGroupName: `/aws/lambda/sps-oncall-relay-${env}`,
      retention: logs.RetentionDays.ONE_MONTH,
    });

    // Dead-letter queue for the paging path. An async Lambda invocation retries
    // twice and then DISCARDS the event. On 2026-07-19 the prod relay hit
    // `TypeError: fetch failed` POSTing to the Teams webhook, burned all three
    // attempts inside three minutes (13:05:11 / 13:06:05 / 13:08:11), and the
    // message was gone -- and that message was the daily Freshness page
    // reporting a 34-day-stale Spotlight artifact (#1813).
    //
    // `sps-oncall-relay-errors-${env}` did its job: it fired and emailed. But
    // it can only say a delivery FAILED, never what the lost card said. This
    // queue keeps the SNS event so a dropped page stays readable and can be
    // replayed. 14 days is the SQS maximum -- a page lost on a Friday must
    // still be recoverable after a holiday.
    //
    // Queue depth IS the relay watchdog's signal (below): a message here is a
    // page that was actually lost, not an attempt that a retry later delivered.
    const relayDlq = new sqs.Queue(this, "OncallRelayDlq", {
      queueName: `sps-oncall-relay-dlq-${env}`,
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    const relay = new NodejsFunction(this, "OncallRelayFunction", {
      functionName: `sps-oncall-relay-${env}`,
      deadLetterQueue: relayDlq,
      entry: path.join(__dirname, "../lambda/oncall-relay/index.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_24_X,
      memorySize: 256,
      // Two delivery attempts (warn, then page) at up to 10 s each plus the
      // secret fetch. At 10 s total, one hung Teams POST used the whole budget,
      // so the page fallback never ran (12-13: one CVE card lost to the DLQ).
      timeout: Duration.seconds(30),
      logGroup: relayLogGroup,
      environment: {
        TEAMS_WEBHOOK_SECRET_ARN: teamsWebhookSecret.secretArn,
        TEAMS_WARN_WEBHOOK_SECRET_ARN: teamsWarnWebhookSecret.secretArn,
      },
      bundling: {
        // Provided by the Lambda runtime; bundling it duplicates the SDK
        // into the deployable and inflates cold start.
        externalModules: ["@aws-sdk/client-secrets-manager"],
        // Source maps off per SPEC § Decisions locked -- bundle is small,
        // stack traces are line-accurate enough without them. Flip on if
        // a prod stack-trace ever shows wrong line numbers.
        sourceMap: false,
        target: "node22",
      },
    });
    this.relayFunction = relay;

    teamsWebhookSecret.grantRead(relay);
    teamsWarnWebhookSecret.grantRead(relay);
    relay.addEventSource(new SnsEventSource(this.alarmTopic));
    relay.addEventSource(new SnsEventSource(this.warnTopic));

    // #595 — also relay ETL failures to Teams. EtlStack publishes three signal
    // types to `etl-failures-{env}`: per-step Catch SnsPublish, the
    // status/cadence CloudWatch alarms (SnsAction), and the freshness-heartbeat
    // status alarm. The topic shipped with NO subscriber (B23's PagerDuty
    // wiring never landed), so 8+ nights of nightly-cadence failures went unseen.
    //
    // The subscription is declared HERE (not via topic.addSubscription, which
    // places the AWS::SNS::Subscription in the topic's owning stack = EtlStack)
    // to avoid a stack dependency cycle: ObservabilityStack already depends on
    // EtlStack via `failureTopic`, so an EtlStack->ObservabilityStack edge (the
    // subscription referencing this relay) would cycle. Constructing the
    // Subscription + invoke permission in this stack's scope keeps both
    // resources on the existing ObservabilityStack->EtlStack edge. The relay
    // handles both payload shapes (adaptive-card.ts isCloudWatchAlarmPayload).
    new sns.Subscription(this, "EtlFailuresRelaySubscription", {
      topic: props.etlStack.failureTopic,
      protocol: sns.SubscriptionProtocol.LAMBDA,
      endpoint: relay.functionArn,
    });
    relay.addPermission("AllowEtlFailuresTopicInvoke", {
      principal: new iam.ServicePrincipal("sns.amazonaws.com"),
      sourceArn: props.etlStack.failureTopic.topicArn,
      action: "lambda:InvokeFunction",
    });

    // PR-7 — subscribe the same relay to the P1 page topic (abort-tier step
    // failures). Same in-this-stack wiring as EtlFailures above to avoid the
    // EtlStack->ObservabilityStack cycle. severityForRecord routes any non-warn
    // topic (etl-page-* included) to the page channel, so no relay change.
    new sns.Subscription(this, "EtlPageRelaySubscription", {
      topic: props.etlStack.pageTopic,
      protocol: sns.SubscriptionProtocol.LAMBDA,
      endpoint: relay.functionArn,
    });
    relay.addPermission("AllowEtlPageTopicInvoke", {
      principal: new iam.ServicePrincipal("sns.amazonaws.com"),
      sourceArn: props.etlStack.pageTopic.topicArn,
      action: "lambda:InvokeFunction",
    });

    // Failure-mode design (SPEC § Failure-mode design): if this Lambda
    // errors, route to the NOTIFY topic (email) -- not the page topic --
    // because the page topic IS this Lambda; routing failure back through
    // itself either silently flaps or recursively masks the original alarm.
    // Email is the out-of-band fallback.
    //
    // Fires on a page that was actually LOST, not on a failed attempt. A
    // single Teams 5xx throws, ticks Errors, and the async retry a minute later
    // usually delivers it (2026-10-06 05:07 UTC: 502, delivered 05:08) -- an
    // Errors >= 1 alarm emailed "paging-path delivery is at risk" for an alert
    // that arrived. The DLQ only receives an event after all three attempts
    // fail, so its depth is the real failure. The alarm stays ALARM until the
    // queue is emptied, i.e. until someone has read the lost page.
    //
    // Throttles stay in (#2302): a throttled async invocation is retried for up
    // to 6 hours before it reaches the DLQ, so a sustained throttle (including
    // the reserved-concurrency mute in docs/oncall.md) must signal on its own.
    // 5-minute period: SQS publishes queue metrics at 5-minute granularity.
    const relayErrorsAlarm = new cloudwatch.Alarm(this, "OncallRelayErrors", {
      alarmName: `sps-oncall-relay-errors-${env}`,
      alarmDescription: `A Teams alert (${env}) could not be delivered after 3 attempts, or the relay is being throttled. Lost alerts are kept in the SQS queue sps-oncall-relay-dlq-${env} -- read them there; each message is the original alarm. This alarm clears once that queue is empty. Check /aws/lambda/sps-oncall-relay-${env} for the cause (usually the Teams workflow URL in Secrets Manager).`,
      metric: new cloudwatch.MathExpression({
        expression: "lost + throttles",
        usingMetrics: {
          lost: relayDlq.metricApproximateNumberOfMessagesVisible({
            period: Duration.minutes(5),
            statistic: "Maximum",
          }),
          throttles: relay.metricThrottles({
            period: Duration.minutes(5),
            statistic: "Sum",
          }),
        },
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      comparisonOperator:
        cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    relayErrorsAlarm.addAlarmAction(new cwActions.SnsAction(this.notifyTopic));

    // ------------------------------------------------------------------
    // Prod-only: account-wide cost guardrail
    // ------------------------------------------------------------------
    // Budget and Cost Anomaly Detection are account-scoped resources. If
    // both the staging and prod stacks created them, CloudFormation would
    // conflict on the AWS-side name on the second deploy. Guarded behind
    // env === "prod"; staging synth contains zero of these resources, which
    // is asserted in the test file.
    if (env === "prod") {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetName: "sps-monthly-budget",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: {
            amount: MONTHLY_BUDGET_USD,
            unit: "USD",
          },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              comparisonOperator: "GREATER_THAN",
              notificationType: "FORECASTED",
              threshold: 50,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [
              {
                subscriptionType: "SNS",
                address: this.notifyTopic.topicArn,
              },
            ],
          },
          {
            notification: {
              comparisonOperator: "GREATER_THAN",
              notificationType: "FORECASTED",
              threshold: 80,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [
              {
                subscriptionType: "SNS",
                address: this.notifyTopic.topicArn,
              },
            ],
          },
          {
            notification: {
              comparisonOperator: "GREATER_THAN",
              notificationType: "ACTUAL",
              threshold: 100,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [
              {
                subscriptionType: "SNS",
                address: this.notifyTopic.topicArn,
              },
            ],
          },
        ],
      });

      // AWS Budgets publishes to SNS via the AWS Budgets service principal;
      // grant it Publish on the **notify** topic (B23 page/notify split).
      // Without this the budget notifications silently no-op.
      this.notifyTopic.grantPublish(
        new iam.ServicePrincipal("budgets.amazonaws.com"),
      );

      const anomalyMonitor = new ce.CfnAnomalyMonitor(
        this,
        "AnomalyMonitor",
        {
          monitorName: "sps-anomaly-monitor",
          monitorType: "DIMENSIONAL",
          monitorDimension: "SERVICE",
        },
      );

      // `frequency` must be IMMEDIATE when any subscriber is `Type: SNS`;
      // Cost Explorer rejects DAILY/WEEKLY + SNS at deploy time with HTTP 400
      // ("Daily or weekly frequencies only support Email subscriptions"). CDK
      // does not synth-validate this combinatoric constraint -- see #440 and
      // the synth-time guard in `test/observability-stack.test.ts`.
      // Semantically correct: the threshold below describes the *condition*
      // for an alert; IMMEDIATE means alert on detection, matching the rest
      // of this stack's posture.
      new ce.CfnAnomalySubscription(this, "AnomalySubscription", {
        subscriptionName: "sps-anomaly-subscription",
        frequency: "IMMEDIATE",
        monitorArnList: [anomalyMonitor.ref],
        subscribers: [
          {
            type: "SNS",
            address: this.notifyTopic.topicArn,
            status: "CONFIRMED",
          },
        ],
        thresholdExpression: JSON.stringify({
          Dimensions: {
            Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
            MatchOptions: ["GREATER_THAN_OR_EQUAL"],
            Values: [String(COST_ANOMALY_THRESHOLD_USD)],
          },
        }),
      });

      // Cost Anomaly Detection publishes via a different service principal,
      // also against the notify topic (B23 page/notify split).
      this.notifyTopic.grantPublish(
        new iam.ServicePrincipal("costalerts.amazonaws.com"),
      );
    }

    // ------------------------------------------------------------------
    // Reliability dashboard (Build A).
    //
    // One at-a-glance CloudWatch dashboard per env (`sps-reliability-${env}`,
    // both envs) over the four user-facing reliability surfaces -- public
    // ALB, CloudFront edge, the ECS service, the Aurora cluster. Read-only:
    // it graphs the same L2 metric handles the alarms above evaluate, so the
    // board and the page topic never disagree about "healthy". See
    // docs/SLOs.md for the targets each panel tracks.
    //
    // Why a CloudWatch dashboard at all when New Relic is the primary APM:
    // New Relic's free-tier metric retention is 8 days, but CloudWatch keeps
    // 1-second/1-minute metrics rolled up to 15 months. This board is the
    // long-horizon, vendor-neutral source of truth for the SLO review loop
    // and post-incident timelines that reach back past New Relic's window --
    // and it survives a New Relic outage or contract lapse. New Relic stays
    // the day-to-day APM; this is the durable reliability mirror.
    //
    // CloudFront caveat (read before editing the CF row): CloudFront only
    // publishes metrics in us-east-1 under a mandatory `Region` dimension
    // valued "Global". The aws-cdk-lib 2.254 `distribution.metric*` helpers
    // set ONLY `dimensionsMap: { DistributionId }` -- they omit the Region
    // dimension and do not pin the metric region -- so a graph built from
    // them shows no data. Every CloudFront series below is therefore a raw
    // `cloudwatch.Metric` with the full dimension set + `region: "us-east-1"`
    // via the `cfMetric` helper. The DistributionId comes from config
    // (`envConfig.cloudFrontDistributionId`), NOT the EdgeStack L2 handle: this
    // stack deploys standalone while EdgeStack is frozen behind the #502
    // NetScaler/WAF decision (importing the handle would force an Edge redeploy
    // that, without the live domain/cert/cidr context, would strip prod's alias
    // + cert + WAF). OriginLatency is a paid CloudFront additional metric that
    // needs `publishAdditionalMetrics: true` on the distribution; that flag is
    // set in edge-stack.ts but only takes effect on the NEXT Edge deploy, so
    // the OriginLatency panel below stays empty until Edge is redeployed. The
    // rest of the CF row graphs the always-available standard metrics.
    // ------------------------------------------------------------------

    /**
     * Build a CloudFront metric the way CloudFront actually publishes it:
     * namespace AWS/CloudFront, dimensions { DistributionId, Region: "Global" },
     * pinned to us-east-1. The 2.254 L2 `distribution.metric*` helpers omit
     * the Region dimension, which yields an empty graph -- hence this raw
     * fallback. DistributionId comes from config (decoupled from the frozen
     * EdgeStack -- see the caveat comment above).
     */
    const cfMetric = (
      metricName: string,
      statistic: string,
      label: string,
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: "AWS/CloudFront",
        metricName,
        dimensionsMap: {
          DistributionId: envConfig.cloudFrontDistributionId,
          Region: "Global",
        },
        statistic,
        period: Duration.minutes(5),
        region: "us-east-1",
        label,
      });

    // (8) CloudFront OriginLatency p99 approaching the origin read timeout
    // (#1936). The dynamic origin runs on CloudFront's DEFAULT
    // OriginReadTimeout of 30s (edge-stack.ts sets none). A response slower
    // than that becomes a CloudFront 504 while the app logs a success, and the
    // ALB latency alarm above cannot see the NetScaler hop at all. This is the
    // early warning: p99 origin round-trip > 20s means requests are getting
    // within ~10s of the cutoff.
    //
    // Threshold rationale, from live data (read-only probe 2026-10-05, 5-min
    // p99 over 2026-09-30..10-05): prod max 8.6s, zero windows > 10s; staging
    // max 24.4s, one window > 20s, four > 10s (the eval/batch workload). 20s
    // stays clear of normal prod and leaves 10s of headroom under 30s. 2 of 3
    // 5-minute datapoints so a single slow window (one extraction run on a
    // quiet distribution, where p99 is effectively the max) does not fire.
    //
    // treatMissingData NOT_BREACHING: at SPS traffic most 5-minute windows have
    // no requests at all (~9% of prod windows carried a datapoint over that
    // span), and no traffic is not slowness. An origin that stops answering is
    // the origin-down alarm's job, not this one's.
    //
    // Warn tier, both envs, NOT a composite child: it is a leading indicator of
    // 504s, not an outage, and it mirrors the other direct-action CloudFront
    // alarm (origin-cert expiry).
    //
    // Same metric shape as the dashboard's cfMetric (us-east-1, DistributionId
    // + Region=Global); this stack is in us-east-1 for both envs, so the alarm
    // and metric regions match. No `label`, so the alarm renders flat.
    // OriginLatency is in milliseconds.
    const originLatencyAlarm = new cloudwatch.Alarm(
      this,
      "EdgeOriginLatencyP99Alarm",
      {
        alarmName: `sps-edge-origin-latency-p99-${env}`,
        alarmDescription: `CloudFront OriginLatency p99 > ${ORIGIN_LATENCY_P99_THRESHOLD_MS}ms in 2 of 3 5-minute windows (${env}). The origin read timeout is CloudFront's 30s default, so requests this slow are close to becoming CloudFront 504s that the app logs as successes. Next: compare with the ALB latency panel -- if the ALB is fast, the delay is the NetScaler hop; if the ALB is also slow, find the slow route (Bedrock-backed API routes first). Do not raise OriginReadTimeout until the NetScaler timeout is confirmed with the network team (#1936).`,
        metric: new cloudwatch.Metric({
          namespace: "AWS/CloudFront",
          metricName: "OriginLatency",
          dimensionsMap: {
            DistributionId: envConfig.cloudFrontDistributionId,
            Region: "Global",
          },
          statistic: "p99",
          period: Duration.minutes(5),
          region: "us-east-1",
        }),
        threshold: ORIGIN_LATENCY_P99_THRESHOLD_MS,
        evaluationPeriods: 3,
        datapointsToAlarm: 2,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    originLatencyAlarm.addAlarmAction(warnAction);

    // ------------------------------------------------------------------
    // Bot defense on /search (ADR-017)
    // ------------------------------------------------------------------
    /**
     * An edge WAF metric as AWS publishes it for a CLOUDFRONT-scope web ACL:
     * namespace AWS/WAFV2 in us-east-1, dimensions { WebACL, Rule }, where
     * Rule is the rule's `metricName` in edge-stack.ts
     * (`sps-edge-<env>-<rule name>`). Names are spelled out here rather than
     * imported: this stack is decoupled from the manually deployed EdgeStack.
     * A rule that has never matched publishes no datapoints at all.
     */
    const wafWebAclName = `sps-edge-${env}-wcm-only`;
    const wafMetric = (
      metricName: string,
      rule: string | undefined,
      label: string,
    ): cloudwatch.Metric =>
      new cloudwatch.Metric({
        namespace: "AWS/WAFV2",
        metricName,
        dimensionsMap: {
          WebACL: wafWebAclName,
          ...(rule ? { Rule: `sps-edge-${env}-${rule}` } : {}),
        },
        statistic: "Sum",
        period: Duration.minutes(5),
        region: "us-east-1",
        label,
      });

    // The surge rule challenging anything means a first-time visitor whose
    // first page is a /search link is seeing the WAF interstitial: tokenless
    // /search page loads across all clients passed 300 per 5 minutes
    // (edge-stack.ts `search-challenge-tokenless-surge`). In normal operation
    // the rule matches nothing and the metric has no datapoints, hence
    // NOT_BREACHING and a threshold of zero. Warn tier: the site is up and
    // the rule is doing its job; a person should look at who is surging.
    const searchSurgeAlarm = new cloudwatch.Alarm(
      this,
      "SearchChallengeSurgeAlarm",
      {
        alarmName: `sps-search-challenge-surge-${env}`,
        alarmDescription: `The /search surge rule is challenging visitors (${env}): tokenless /search page loads across all clients exceeded 300 per 5 minutes, so first-time visitors landing on a /search link now get the WAF interstitial until the surge ends. Next: run the saved Logs Insights query "sps-${env}/waf/search-tokenless-page-loads-by-client" to see who is surging (user agent, country, distinct IPs). A scraper wave needs no action unless it persists; real traffic growth means raising the limit in cdk/lib/edge-stack.ts. See docs/ADR-017-search-bot-defense.md.`,
        metric: new cloudwatch.Metric({
          namespace: "AWS/WAFV2",
          metricName: "ChallengeRequests",
          dimensionsMap: {
            WebACL: wafWebAclName,
            Rule: `sps-edge-${env}-search-challenge-tokenless-surge`,
          },
          statistic: "Sum",
          period: Duration.minutes(5),
          region: "us-east-1",
        }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    searchSurgeAlarm.addAlarmAction(warnAction);

    // The fingerprint rule (#3518) blocks one browser fingerprint sending
    // more than 300 off-campus /search requests per 5 minutes: the
    // 2026-11-20 headless farm. Quiet in normal operation, so any block is
    // worth a look: it is either the farm back (fine) or a shared
    // fingerprint catching real people (raise the limit).
    const fingerprintBlockAlarm = new cloudwatch.Alarm(
      this,
      "SearchFingerprintBlockAlarm",
      {
        alarmName: `sps-search-fingerprint-blocks-${env}`,
        alarmDescription: `The /search fingerprint rate rule is blocking (${env}): one browser fingerprint sent more than 300 off-campus /search requests in 5 minutes and now gets the Too many requests page. Next: run the saved Logs Insights query "sps-${env}/waf/search-by-rule-and-action" and check the search-fingerprint-rate-limit row. Many IPs on one fingerprint with a bot user agent is the headless farm and needs no action. A handful of IPs with ordinary browsers means real people share the fingerprint: raise the limit in cdk/lib/edge-stack.ts.`,
        metric: new cloudwatch.Metric({
          namespace: "AWS/WAFV2",
          metricName: "BlockedRequests",
          dimensionsMap: {
            WebACL: wafWebAclName,
            Rule: `sps-edge-${env}-search-fingerprint-rate-limit`,
          },
          statistic: "Sum",
          period: Duration.minutes(5),
          region: "us-east-1",
        }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator:
          cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      },
    );
    fingerprintBlockAlarm.addAlarmAction(warnAction);

    // Saved Logs Insights queries over the edge WAF logs, for the question
    // the metrics cannot answer: who is this. The log group is created by
    // EdgeStack (`aws-waf-logs-sps-<env>`); a query definition only stores
    // its name, so there is no cross-stack reference.
    const wafLogGroupName = `aws-waf-logs-sps-${env}`;
    const NO_VALID_TOKEN = "@message like /awswaf:managed:token:(absent|rejected)/";
    const wafQueries: Array<{ id: string; name: string; query: string }> = [
      {
        id: "WafQuerySearchByRule",
        name: "search-by-rule-and-action",
        query: [
          "filter httpRequest.uri like /^\\/search/",
          'stats count(*) as requests, count_distinct(httpRequest.clientIp) as ips by action, terminatingRuleId, strcontains(httpRequest.args, "_rsc") as clientNavigation',
          "sort requests desc",
        ].join("\n| "),
      },
      {
        id: "WafQueryTokenlessPageLoadsRate",
        name: "search-tokenless-page-loads-per-5m",
        query: [
          `filter httpRequest.uri like /^\\/search/ and ${NO_VALID_TOKEN} and not strcontains(httpRequest.args, "_rsc")`,
          "stats count(*) as pageLoads by bin(5m) as window, action",
          "sort window desc",
        ].join("\n| "),
      },
      {
        id: "WafQueryTokenlessPageLoadsByClient",
        name: "search-tokenless-page-loads-by-client",
        query: [
          `filter httpRequest.uri like /^\\/search/ and ${NO_VALID_TOKEN} and not strcontains(httpRequest.args, "_rsc")`,
          'parse @message /"name":"[Uu]ser-[Aa]gent","value":"(?<userAgent>[^"]*)"/',
          "stats count(*) as requests, count_distinct(httpRequest.clientIp) as ips by userAgent, httpRequest.country, action",
          "sort requests desc",
          "limit 50",
        ].join("\n| "),
      },
      {
        id: "WafQueryChallengedByReferrer",
        name: "search-challenged-by-referrer",
        query: [
          'filter httpRequest.uri like /^\\/search/ and action = "CHALLENGE"',
          'parse @message /"name":"[Rr]eferer","value":"https?:\\/\\/(?<referrerHost>[^\\/"]+)/',
          'stats count(*) as requests, count_distinct(httpRequest.clientIp) as ips by terminatingRuleId, referrerHost, strcontains(httpRequest.args, "_rsc") as clientNavigation',
          "sort requests desc",
          "limit 50",
        ].join("\n| "),
      },
    ];
    for (const q of wafQueries) {
      new logs.CfnQueryDefinition(this, q.id, {
        name: `sps-${env}/waf/${q.name}`,
        logGroupNames: [wafLogGroupName],
        queryString: q.query,
      });
    }

    const dashboard = new cloudwatch.Dashboard(this, "ReliabilityDashboard", {
      dashboardName: `sps-reliability-${env}`,
    });

    // ---- ALB row ----------------------------------------------------
    const albLatencyWidget = new cloudwatch.GraphWidget({
      title: "ALB latency p50/p90/p99 (s)",
      width: 12,
      height: 6,
      left: [
        metricsByName
          ? albMetric("TargetResponseTime", "p50", {
              period: Duration.minutes(5),
              label: "p50",
            })
          : appStack.publicAlb.metrics.targetResponseTime({
              statistic: "p50",
              period: Duration.minutes(5),
              label: "p50",
            }),
        metricsByName
          ? albMetric("TargetResponseTime", "p90", {
              period: Duration.minutes(5),
              label: "p90",
            })
          : appStack.publicAlb.metrics.targetResponseTime({
              statistic: "p90",
              period: Duration.minutes(5),
              label: "p90",
            }),
        metricsByName
          ? albMetric("TargetResponseTime", "p99", {
              period: Duration.minutes(5),
              label: "p99",
            })
          : appStack.publicAlb.metrics.targetResponseTime({
              statistic: "p99",
              period: Duration.minutes(5),
              label: "p99",
            }),
      ],
      leftYAxis: { min: 0, label: "seconds" },
    });

    const albTrafficWidget = new cloudwatch.GraphWidget({
      title: "ALB requests + 5xx/4xx (5m sum)",
      width: 12,
      height: 6,
      left: [
        metricsByName
          ? albMetric("RequestCount", "Sum", {
              period: Duration.minutes(5),
              label: "Requests",
            })
          : appStack.publicAlb.metrics.requestCount({
              statistic: "Sum",
              period: Duration.minutes(5),
              label: "Requests",
            }),
      ],
      leftYAxis: { min: 0, label: "requests" },
      right: [
        metricsByName
          ? albMetric("HTTPCode_Target_5XX_Count", "Sum", {
              period: Duration.minutes(5),
              label: "Target 5xx",
            })
          : appStack.publicAlb.metrics.httpCodeTarget(
              elbv2.HttpCodeTarget.TARGET_5XX_COUNT,
              {
                statistic: "Sum",
                period: Duration.minutes(5),
                label: "Target 5xx",
              },
            ),
        metricsByName
          ? albMetric("HTTPCode_Target_4XX_Count", "Sum", {
              period: Duration.minutes(5),
              label: "Target 4xx",
            })
          : appStack.publicAlb.metrics.httpCodeTarget(
              elbv2.HttpCodeTarget.TARGET_4XX_COUNT,
              {
                statistic: "Sum",
                period: Duration.minutes(5),
                label: "Target 4xx",
              },
            ),
        metricsByName
          ? albMetric("HTTPCode_ELB_5XX_Count", "Sum", {
              period: Duration.minutes(5),
              label: "ELB 5xx",
            })
          : appStack.publicAlb.metrics.httpCodeElb(
              elbv2.HttpCodeElb.ELB_5XX_COUNT,
              {
                statistic: "Sum",
                period: Duration.minutes(5),
                label: "ELB 5xx",
              },
            ),
      ],
      rightYAxis: { min: 0, label: "errors" },
    });

    // ---- CloudFront row ---------------------------------------------
    const cfErrorWidget = new cloudwatch.GraphWidget({
      title: "CloudFront error rate (%) + requests",
      width: 8,
      height: 6,
      left: [
        cfMetric("TotalErrorRate", "Average", "Total error rate"),
        cfMetric("4xxErrorRate", "Average", "4xx rate"),
        cfMetric("5xxErrorRate", "Average", "5xx rate"),
      ],
      leftYAxis: { min: 0, max: 100, label: "percent" },
      right: [cfMetric("Requests", "Sum", "Requests")],
      rightYAxis: { min: 0, label: "requests" },
    });

    const cfVolumeWidget = new cloudwatch.GraphWidget({
      title: "CloudFront bytes downloaded (5m sum)",
      width: 8,
      height: 6,
      left: [cfMetric("BytesDownloaded", "Sum", "Bytes downloaded")],
      leftYAxis: { min: 0, label: "bytes" },
    });

    // OriginLatency is a CloudFront additional metric (EdgeStack enables it via
    // publishAdditionalMetrics); the average + p99 origin round-trip is the
    // edge-to-ALB time and the first thing to check when ALB latency looks fine
    // but users report slow edges. ms (additional metrics are reported in ms).
    const cfLatencyWidget = new cloudwatch.GraphWidget({
      title: "CloudFront origin latency (ms)",
      width: 8,
      height: 6,
      left: [
        cfMetric("OriginLatency", "Average", "Origin latency avg"),
        cfMetric("OriginLatency", "p99", "Origin latency p99"),
      ],
      leftYAxis: { min: 0, label: "ms" },
    });

    // ---- ECS row ----------------------------------------------------
    const ecsUtilWidget = new cloudwatch.GraphWidget({
      title: "ECS CPU / Memory (%)",
      width: 12,
      height: 6,
      left: [
        appStack.ecsService.metricCpuUtilization({
          statistic: "Average",
          period: Duration.minutes(5),
          label: "CPU %",
        }),
        appStack.ecsService.metricMemoryUtilization({
          statistic: "Average",
          period: Duration.minutes(5),
          label: "Memory %",
        }),
      ],
      leftYAxis: { min: 0, max: 100, label: "percent" },
    });

    const ecsTasksWidget = new cloudwatch.GraphWidget({
      title: "ECS running vs desired tasks",
      width: 12,
      height: 6,
      left: [
        ecsTaskCountMetric("RunningTaskCount", "Minimum", "Running (min)"),
        ecsTaskCountMetric("DesiredTaskCount", "Maximum", "Desired (max)"),
      ],
      leftYAxis: { min: 0, label: "tasks" },
    });

    // ---- Aurora row (three-up, width 8 each = 24-col grid) ----------
    const auroraCpuWidget = new cloudwatch.GraphWidget({
      title: "Aurora CPU (%)",
      width: 8,
      height: 6,
      left: [
        metricsByName
          ? dbMetric("CPUUtilization", "Average", {
              period: Duration.minutes(5),
              label: "CPU %",
            })
          : dataStack.auroraCluster.metricCPUUtilization({
              statistic: "Average",
              period: Duration.minutes(5),
              label: "CPU %",
            }),
      ],
      leftYAxis: { min: 0, max: 100, label: "percent" },
    });

    const auroraConnWidget = new cloudwatch.GraphWidget({
      title: "Aurora connections",
      width: 8,
      height: 6,
      left: [
        metricsByName
          ? dbMetric("DatabaseConnections", "Maximum", {
              period: Duration.minutes(5),
              label: "Connections (max)",
            })
          : dataStack.auroraCluster.metricDatabaseConnections({
              statistic: "Maximum",
              period: Duration.minutes(5),
              label: "Connections (max)",
            }),
      ],
      leftYAxis: { min: 0, label: "connections" },
    });

    // SelectLatency has no dedicated L2 helper in 2.254 -- use the generic
    // `.metric(name, props)` accessor (same pattern as the OpenSearch alarms).
    const auroraSelectLatencyWidget = new cloudwatch.GraphWidget({
      title: "Aurora SelectLatency (ms)",
      width: 8,
      height: 6,
      left: [
        metricsByName
          ? dbMetric("SelectLatency", "Average", {
              period: Duration.minutes(5),
              label: "Select latency",
            })
          : dataStack.auroraCluster.metric("SelectLatency", {
              statistic: "Average",
              period: Duration.minutes(5),
              label: "Select latency",
            }),
      ],
      leftYAxis: { min: 0, label: "ms" },
    });

    // Bot defense on /search (ADR-017). Three questions, left to right: is
    // anyone being challenged, what is being blocked outright, and are real
    // browsers earning tokens silently.
    const wafChallengeWidget = new cloudwatch.GraphWidget({
      title: "/search challenged, no valid token (5m sum)",
      width: 8,
      height: 6,
      left: [
        wafMetric(
          "ChallengeRequests",
          "search-challenge-tokenless",
          "In-site navigation (always challenged)",
        ),
        wafMetric(
          "ChallengeRequests",
          "search-challenge-tokenless-surge",
          "Page load during a surge (should be flat)",
        ),
      ],
      leftYAxis: { min: 0, label: "requests" },
    });

    const wafBlockWidget = new cloudwatch.GraphWidget({
      title: "/search blocked or CAPTCHA (5m sum)",
      width: 8,
      height: 6,
      left: [
        wafMetric("BlockedRequests", "search-block-bots", "Self-identified bots"),
        wafMetric("BlockedRequests", "search-block-scraper-ua", "Scraper user agent"),
        wafMetric("BlockedRequests", "search-rate-limit", "Per-IP rate limit"),
        wafMetric(
          "CaptchaRequests",
          "AWSManagedRulesBotControlRuleSet-Targeted",
          "Automation signals (CAPTCHA)",
        ),
      ],
      leftYAxis: { min: 0, label: "requests" },
    });

    // Web-ACL-level (no Rule dimension): challenges run by the SDK that
    // CloudFront inserts into every page, i.e. tokens earned in the background.
    const wafSilentTokenWidget = new cloudwatch.GraphWidget({
      title: "Silent WAF tokens, all pages (5m sum)",
      width: 8,
      height: 6,
      left: [
        wafMetric("ChallengesAttemptedSdk", undefined, "Attempted"),
        wafMetric("ChallengesSolvedSdk", undefined, "Solved"),
      ],
      leftYAxis: { min: 0, label: "challenges" },
    });

    // ---- Compose: a TextWidget header (full-width 24) forces a row break
    // before each section; addWidgets lays out left-to-right wrapping at the
    // 24-column grid edge. -------------------------------------------------
    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: `# SPS reliability -- ${env}\nALB / CloudFront / ECS / Aurora. Read-only mirror of the page-topic alarms. See docs/SLOs.md.`,
        width: 24,
        height: 2,
      }),
    );
    dashboard.addWidgets(
      new cloudwatch.TextWidget({ markdown: "## Public ALB", width: 24, height: 1 }),
    );
    dashboard.addWidgets(albLatencyWidget, albTrafficWidget);
    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: "## CloudFront edge",
        width: 24,
        height: 1,
      }),
    );
    dashboard.addWidgets(cfLatencyWidget, cfErrorWidget, cfVolumeWidget);
    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown:
          "## Bot defense on /search\nEdge WAF rules from docs/ADR-017. For who is behind a spike, run the saved Logs Insights queries under `sps-" +
          env +
          "/waf/`.",
        width: 24,
        height: 2,
      }),
    );
    dashboard.addWidgets(wafChallengeWidget, wafBlockWidget, wafSilentTokenWidget);
    dashboard.addWidgets(
      new cloudwatch.TextWidget({ markdown: "## ECS service", width: 24, height: 1 }),
    );
    dashboard.addWidgets(ecsUtilWidget, ecsTasksWidget);
    dashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: "## Aurora cluster",
        width: 24,
        height: 1,
      }),
    );
    dashboard.addWidgets(
      auroraCpuWidget,
      auroraConnWidget,
      auroraSelectLatencyWidget,
    );

    // ------------------------------------------------------------------
    // Outputs
    // ------------------------------------------------------------------
    new CfnOutput(this, "AlarmTopicArn", {
      value: this.alarmTopic.topicArn,
      description:
        "SNS topic every CloudWatch alarm publishes to (page). The Teams channel webhook is subscribed out-of-band per docs/oncall.md.",
    });
    new CfnOutput(this, "NotifyTopicArn", {
      value: this.notifyTopic.topicArn,
      description:
        "SNS topic for cost guardrails + low-urgency fan-out (notify). Operator email subscription lands here, not on the page topic.",
    });
    new CfnOutput(this, "WarnTopicArn", {
      value: this.warnTopic.topicArn,
      description:
        "SNS topic for the P2 warn tier (data-freshness / reconciler / resource-pressure). Relayed to a separate Teams channel, falling back to the page channel if scholars/{env}/oncall/teams-webhook-url-warn is unset.",
    });
    new CfnOutput(this, "OncallRelayFunctionArn", {
      value: relay.functionArn,
      description:
        "Lambda that relays page topic SNS events to a Teams workflow as Adaptive Card JSON (B27). Reads workflow URL from scholars/{env}/oncall/teams-webhook-url at cold start.",
    });
  }
}
