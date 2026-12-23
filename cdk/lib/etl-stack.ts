import {
  Annotations,
  CfnOutput,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  type StackProps,
} from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cloudwatchActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as events from "aws-cdk-lib/aws-events";
import * as eventsTargets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sns from "aws-cdk-lib/aws-sns";
import * as ssm from "aws-cdk-lib/aws-ssm";
import * as sfn from "aws-cdk-lib/aws-stepfunctions";
import * as tasks from "aws-cdk-lib/aws-stepfunctions-tasks";
import { type Construct } from "constructs";
import { SCHOLARS_MAIL_CONFIG_SET, SCHOLARS_MAIL_FROM, type SpsEnvConfig } from "./config";
import { resolveSharedSg, resolveTierSubnets } from "./shared-vpc-subnets";
import { drCurationBackupBucketName } from "./dr-backup-vault-stack";
import { CLIPS_PREFIX, FUNDING_PREFIX, inboundMailBucketName } from "./inbound-mail-stack";

/** Props for {@link EtlStack}. */
export interface EtlStackProps extends StackProps {
  /** Resolved per-environment configuration. */
  readonly envConfig: SpsEnvConfig;
  /**
   * VPC every workload runs in. Flag-off: the standalone NetworkStack VPC.
   * Optional and currently unused (ECS RunTask resolves the VPC from
   * `ecsCluster`); omitted when {@link SpsEnvConfig.useSharedVpc} is on, since
   * NetworkStack is not synthesized then.
   */
  readonly vpc?: ec2.IVpc;
  /** ECS cluster the ETL task family runs in (from AppStack). */
  readonly ecsCluster: ecs.ICluster;
  /**
   * ECR repo holding the dedicated ETL batch image (from AppStack). The ETL
   * scripts are `tsx`-based and need the full dep tree + source, so they run
   * the `scholars-etl-*` image, not the standalone app image (#454).
   */
  readonly etlEcrRepository: ecr.IRepository;
  /**
   * ECR repo holding the `scripts/bulk-data-rule/` Python pipeline image
   * (from AppStack). Separate from `etlEcrRepository` -- this pipeline is
   * Python (pandas/sqlalchemy/pymysql), not `tsx`, and runs as a manually
   * triggered one-off `run-task`, never a Step Functions step
   * (containerization design, 2026-08-14).
   */
  readonly bulkDataRuleEcrRepository: ecr.IRepository;
  /**
   * #2196 -- TEST SEAM. Acks applied on top of the checked-in StepSpecs, keyed
   * by step id, so the ack wiring can be exercised without acking a real step.
   * bin/ never passes it; a real ack belongs on the StepSpec, in review. An id
   * that matches no graded step throws at synth.
   */
  readonly stepAckOverrides?: Readonly<Record<string, StepAck>>;
}

/**
 * One step in a state machine. `id` is the construct id (and the
 * `$.startFrom` token operators pass to skip ahead); `npmScript` is the
 * `npm run` script the container executes; `external` marks sources that
 * need a per-source secret from SecretsStack.
 *
 * `tier` classifies how a failure of this step is handled (reliability-audit
 * PR-7). Only the nightly/weekly cadence steps set it:
 *   - `"abort"`   — failure PAGES (publishes to `etl-page-<env>`) and STOPS the
 *                   chain (`.next(Fail)`). For the spine (Ed/Dynamodb/
 *                   search:index) + the terminal Integrity validator: a
 *                   stale-but-coherent site beats a broken one. (Reciter is a
 *                   spine source but tier:"continue" — its volume guard makes a
 *                   refusal coherent, not broken, so it must not freeze the
 *                   enrichers; see the step comment / #1679.)
 *   - `"continue"`— failure WARNS (publishes to the existing `etl-failures-<env>`)
 *                   and PROCEEDS to the next step (`.next(successor)`). For the
 *                   enrichers, whose absence degrades gracefully.
 *   - omitted     — legacy: failure warns (`etl-failures-<env>`) and stops the
 *                   chain. Kept for the single-step / non-cadence machines
 *                   (annual, heartbeat) whose one failure mode should not page.
 */
interface StepSpec {
  readonly id: string;
  readonly npmScript: string;
  readonly external: boolean;
  readonly tier?: "abort" | "continue";
  /** #2196 -- see {@link StepAck}. Continue-tier steps only. */
  readonly ack?: StepAck;
}

/**
 * #2196 -- acknowledge a KNOWN continue-tier step failure so it stops failing
 * the whole run. Since #2191/#2194 a continue-tier step that fails all its
 * retries leaves `$.error` behind and the run ends `DegradedRun`, which fires
 * `sps-etl-<cadence>-status-<env>`. A step that is known-broken for a known
 * reason (an upstream outage with a date on it) then fails EVERY night, and the
 * status alarm cries wolf until a real failure is one more red run among many.
 * Same failure mode, and the same shape of fix, as the freshness ack (#2192,
 * `FreshnessAck` in lib/etl/freshness-policy.ts) -- one dialect, not two.
 *
 * An acked failure still notifies (`Notify<id>` -> `etl-failures-<env>`, the
 * subject says ACK) and is still recorded -- its Catch writes `$.acked` instead
 * of `$.error` -- but it does not degrade the execution.
 *
 * `until` is mandatory and enforced AT RUNTIME, not at synth: the Catch path
 * compares `$$.State.EnteredTime` against it, and past it copies `$.acked` into
 * `$.error`, grading the failure normally with no redeploy. An unparseable
 * `until` fails CLOSED: the ack is ignored (the step is wired exactly as if it
 * had none) and synth warns. An ack that has already expired at synth is still
 * wired -- runtime grades it normally -- so the template never depends on the
 * date it was synthesized; synth warns so it gets removed.
 */
export interface StepAck {
  /** ISO date/timestamp. From this instant the ack no longer applies. */
  readonly until: string;
  /** Why this failure is accepted, and what would end it. */
  readonly reason: string;
}

/**
 * EtlStack — Step Functions state machines + cadence/status alarms
 * (B08 + B20).
 *
 * Stack 4 of the six in ADR-008. Provisions three Step Functions state
 * machines (nightly / weekly / annual), the EventBridge cadence rules that
 * fire them, an SNS topic for failures, two CloudWatch alarms per state
 * machine (status + cadence), the SG-to-SG ingress that finally makes the
 * internal ALB reachable from the ETL task family, and a single Fargate
 * task family that runs `npm run etl:<source>` against the dedicated ETL
 * batch image (`scholars-etl-*`, not the standalone app image -- #454).
 *
 * Deliberate deviations from `docs/PRODUCTION_ADDENDUM.md` and the source
 * issue text — documented inline and in PRODUCTION_ADDENDUM § EtlStack:
 *
 * - **D1.** Task integration is ECS RunTask `.sync` (`RUN_JOB`), not
 *   Lambda. Today's `etl/*` scripts are Node entrypoints invoked via
 *   `npm run etl:<source>` against the ETL batch image; packaging each as a
 *   Lambda would multiply build/CI/maintenance surface and run into the
 *   15-min Lambda execution cap for `reciter` and similar long ETLs.
 * - **D3.** The annual hierarchy state machine's manual-approval gate is
 *   an `SnsPublish.waitForTaskToken` directly — no bespoke Lambda. An
 *   operator runs `aws stepfunctions send-task-success --task-token <t>`
 *   from the runbook.
 * - **D4.** Cadence + status alarms use the native Step Functions
 *   `ExecutionsFailed` and `ExecutionsStarted` metrics. An Aurora-polling
 *   Lambda variant is not introduced here; the metric-based alarms cover
 *   the same failure modes with fewer moving parts.
 * - **D7.** Cadences: nightly `cron(0 7 * * ? *)`, weekly
 *   `cron(0 12 ? * SUN *)`, annual `cron(0 9 1 7 ? *)` — all UTC.
 *
 * Cross-stack handoff: this stack consumes the AppStack ECS cluster and
 * the dedicated ETL ECR repo via constructor props (CDK auto-wires the
 * cross-stack export).
 * The internal ALB security group id is consumed via
 * `Fn::ImportValue("Sps-App-${env}-InternalAlbSecurityGroupId")` — the
 * one additive `CfnOutput` we added to AppStack for that purpose (per the
 * plan's resolved coordination item #3).
 */
export class EtlStack extends Stack {
  /** SNS topic every failure / cadence alarm publishes to (B23 wires PagerDuty). */
  public readonly failureTopic: sns.Topic;
  /**
   * P1 page topic for abort-tier step failures (reliability-audit PR-7). The
   * on-call relay routes any topic that is neither `sps-warn-*` nor
   * `etl-failures-*` to the page channel, so this needs no relay change; the
   * subscription is wired in ObservabilityStack (same cycle-avoidance pattern
   * as `failureTopic`).
   */
  public readonly pageTopic: sns.Topic;
  /** Fargate task family every state-machine step launches. */
  public readonly etlTaskDefinition: ecs.FargateTaskDefinition;
  /**
   * One-off `scripts/bulk-data-rule/` pipeline task family. No cadence step
   * launches this -- an operator does, via `aws ecs run-task` (containerization
   * design, 2026-08-14). Not part of any state machine below.
   */
  public readonly bulkDataRuleTaskDefinition: ecs.FargateTaskDefinition;
  /** Three cadence state machines: nightly, weekly, annual. */
  public readonly nightlyStateMachine: sfn.StateMachine;
  public readonly weeklyStateMachine: sfn.StateMachine;
  public readonly annualStateMachine: sfn.StateMachine;
  /** #595 data-freshness heartbeat — daily etl_run staleness check. */
  public readonly heartbeatStateMachine: sfn.StateMachine;
  /** Honors-list scraper, `scholars-honors-<env>`: weekly + the console's Run now. */
  public readonly honorsStateMachine: sfn.StateMachine;
  /** Funding digest import, started when a digest email lands in the inbound mail bucket. */
  public readonly fundingDigestStateMachine: sfn.StateMachine;

  constructor(scope: Construct, id: string, props: EtlStackProps) {
    super(scope, id, props);

    const { envConfig, ecsCluster, etlEcrRepository, bulkDataRuleEcrRepository } = props;
    // Item-3 pass 2a: import the ETL SG by id from the SSM param NetworkStack
    // publishes (pass 1) instead of the cross-stack handle — severs the SG `Ref`
    // export that would lock the useSharedVpc flip. Used only as `.securityGroupId`
    // and as a `securityGroups` array member, both valid on an imported SG.
    const etlSecurityGroup = resolveSharedSg(this, envConfig, "etl", "EtlSg");
    const env = envConfig.envName;
    // `vpc` is in props for future SG lookups + API consistency with the
    // other stacks. ECS RunTask resolves the VPC from `ecsCluster`, so
    // we don't reference it directly here.
    void props.vpc;

    // ------------------------------------------------------------------
    // SG-to-SG ingress: internal ALB SG admits :80 from the ETL SG.
    //
    // AppStack left the internal ALB unreachable on purpose — its TODO at
    // the SG construction comment names EtlStack as the owner of this
    // rule. AppStack exports the SG id as `Sps-App-${env}-InternalAlbSecurityGroupId`
    // (one additive CfnOutput per the plan); we import it and attach a
    // standalone `CfnSecurityGroupIngress` so the rule sits in this stack
    // regardless of which SG it modifies (mirrors AppStack's pattern that
    // breaks the App <-> Network cycle).
    // ------------------------------------------------------------------
    // Item-3 pass 2b: read the internal-ALB SG id from the SSM param AppStack
    // publishes (pass 1) instead of the cross-stack named export — severs the
    // App→Etl import (edge 6) that would lock the flip (the internal ALB replaces
    // onto the shared VPC). The standalone ingress below is otherwise unchanged.
    const internalAlbSgId = ssm.StringParameter.valueForStringParameter(
      this,
      `/sps/${env}/app/internal-alb-sg-id`,
    );
    new ec2.CfnSecurityGroupIngress(this, "InternalAlbIngressFromEtl", {
      groupId: internalAlbSgId,
      ipProtocol: "tcp",
      fromPort: 80,
      toPort: 80,
      sourceSecurityGroupId: etlSecurityGroup.securityGroupId,
      description: `ETL SG to SPS internal ALB HTTP (${env}) -- /api/revalidate`,
    });

    // Estate-consolidation subnet placement (plan §4.4): every ETL Fargate task
    // (cadence + reconcilers + curated backup + opportunity projection + the ED
    // import side) lands in the app2 tier when useSharedVpc is on, else the
    // standalone Sps VPC's PRIVATE_WITH_EGRESS — byte-identical otherwise. Built
    // ONCE and reused by every task placement below. (#1310's cross-VPC
    // relocation branch was removed in the supersede — plan §8.8.)
    const etlTaskSubnets = resolveTierSubnets(this, envConfig, "app", "EtlTaskSubnet");
    const etlTaskSecurityGroups: ec2.ISecurityGroup[] = [etlSecurityGroup];

    // ------------------------------------------------------------------
    // ETL secrets, looked up by name (SecretsStack owns the stubs; values
    // are seeded out-of-band). Two classes:
    //
    //  - **Shared** -- db/etl writer DSN + opensearch/etl user + the
    //    revalidate bearer the closing revalidate step posts.
    //  - **Per-source credentials** -- the six external sources whose
    //    config loaders read granular `SCHOLARS_*` connection vars
    //    (ed/asms/infoed/coi/reciter/jenzabar). Each secret's JSON keys are exactly
    //    those granular var names (pinned during staging/prod bring-up); we
    //    fan each key out into its own env var below so the script reads
    //    `process.env.SCHOLARS_*` with no SDK fetch coupling (#442).
    //
    // The dynamodb/spotlight/hierarchy sources reach ReciterAI's DynamoDB
    // table and S3 buckets through the task role (IAM), not an injected
    // credential -- so they are deliberately absent from the consumer ARN
    // list, and their non-secret config (table name, bucket names, prefix)
    // lives in the task `environment:` block. Nine consumer ARNs total.
    // ------------------------------------------------------------------
    const dbEtlSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "EtlDbSecret",
      `scholars/${env}/db/etl`,
    );
    // DB_TLS -- verified TLS from every ETL task to Aurora (lib/db-tls.ts): the
    // mariadb pools in lib/db.ts require TLS and verify the server cert against
    // the RDS CA bundle in the image (certs/). Same per-env value as AppStack's
    // `dbTls`: ON in both envs (staging probe showed TLSv1.3 on 2026-11-03). Set on every task def holding an Aurora DSN (the
    // base/fan-out defs via baseEnvironment, plus both reconcilers); NOT on
    // bulk-data-rule, whose DB is reciterdb. Rollback = "off" + cdk deploy.
    const dbTls = "on";
    // Dedicated reciterdb credential for scripts/bulk-data-rule/ (containerization
    // design, 2026-08-14). Deliberately its own secret, not a share of the
    // per-source EtlReciter secret below (SOURCES_SECRET_IDS) -- that secret's
    // keys are SCHOLARS_RECITERDB_* (the TS loader's env names); the Python
    // scripts read plain DB_HOST/DB_USERNAME/DB_PASSWORD/DB_NAME
    // (scripts/bulk-data-rule/attribute.py), so reusing it would need either an
    // entrypoint remap or edits across all 8 scripts. Also narrower than
    // SOURCES_SECRET_IDS's group: this pipeline never touches Asms/Infoed/
    // Coi/Jenzabar, so it gets its own role below, not a seat on that task.
    const bulkDataRuleSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "BulkDataRuleSecret",
      `scholars/${env}/etl/bulk-data-rule`,
    );
    // Read-only app DSN — injected ONLY into the main `sps-etl-${env}` task def
    // (below) as DATABASE_URL_RO, so `scripts/run-staging-probe.sh` runs its
    // "READ-ONLY probe" against the SELECT-only Aurora user instead of the
    // read-write ETL DSN. Not fanned into baseSecrets (the fan-out defs never
    // run probes and must not carry it) and its exec-role grant is scoped to
    // this def's execution role only.
    const appRoSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "AppRoSecret",
      `scholars/${env}/db/app-ro`,
    );
    const opensearchEtlSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "EtlOpensearchSecret",
      `scholars/${env}/opensearch/etl`,
    );
    const revalidateTokenSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "RevalidateTokenSecret",
      `scholars/${env}/revalidate-token`,
    );

    /**
     * One external source whose config loader reads granular `SCHOLARS_*`
     * connection vars. `keys` are the secret's JSON field names -- identical
     * to the env-var names the source reads -- each injected via
     * `ecs.Secret.fromSecretsManager(secret, key)`. A key absent from the
     * seeded secret JSON fails ECS task-start, so this list must mirror the
     * pinned shape exactly.
     */
    interface CredentialedSource {
      readonly constructId: string;
      readonly secretName: string;
      readonly keys: readonly string[];
    }
    const credentialedSources: readonly CredentialedSource[] = [
      {
        constructId: "EtlSecretEd",
        secretName: `scholars/${env}/etl/ed`,
        keys: ["SCHOLARS_LDAP_URL", "SCHOLARS_LDAP_BIND_DN", "SCHOLARS_LDAP_BIND_PASSWORD"],
      },
      {
        constructId: "EtlSecretAsms",
        secretName: `scholars/${env}/etl/asms`,
        keys: [
          "SCHOLARS_ASMS_HOST",
          "SCHOLARS_ASMS_PORT",
          "SCHOLARS_ASMS_DATABASE",
          "SCHOLARS_ASMS_USERNAME",
          "SCHOLARS_ASMS_PASSWORD",
        ],
      },
      {
        constructId: "EtlSecretInfoed",
        secretName: `scholars/${env}/etl/infoed`,
        keys: ["SCHOLARS_INFOED_DB_URL", "SCHOLARS_INFOED_USERNAME", "SCHOLARS_INFOED_PASSWORD"],
      },
      {
        // COI + FRT SQL Server (lib/sources/mssql-coi-frt.ts):
        // the COI disclosures view, and the Faculty Review Tool mentee tables.
        // Kept under the existing etl/coi secret name rather than a new
        // secret, since Sps-Secrets-prod can't mint one; COI moved here off
        // the old MySQL host.
        constructId: "EtlSecretCoi",
        secretName: `scholars/${env}/etl/coi`,
        keys: [
          "SCHOLARS_COI_FRT_SERVER",
          "SCHOLARS_COI_FRT_PORT",
          "SCHOLARS_COI_FRT_DATABASE",
          "SCHOLARS_COI_FRT_USERNAME",
          "SCHOLARS_COI_FRT_PASSWORD",
        ],
      },
      {
        constructId: "EtlSecretReciter",
        secretName: `scholars/${env}/etl/reciter`,
        keys: [
          "SCHOLARS_RECITERDB_HOST",
          "SCHOLARS_RECITERDB_PORT",
          "SCHOLARS_RECITERDB_DATABASE",
          "SCHOLARS_RECITERDB_USERNAME",
          "SCHOLARS_RECITERDB_PASSWORD",
        ],
      },
      {
        // #608 -- the nightly etl:jenzabar step reads PhD primary-mentor rows
        // from the Jenzabar SQL Server via lib/sources/mssql-jenzabar.ts.
        constructId: "EtlSecretJenzabar",
        secretName: `scholars/${env}/etl/jenzabar`,
        keys: [
          "SCHOLARS_JENZABAR_SERVER",
          "SCHOLARS_JENZABAR_PORT",
          "SCHOLARS_JENZABAR_DATABASE",
          "SCHOLARS_JENZABAR_USERNAME",
          "SCHOLARS_JENZABAR_PASSWORD",
        ],
      },
      {
        // #746 — the etl:reciter-refresh scanner delivers self-edit "Not mine"
        // rejects to ReCiter's gold standard and fires the delayed, per-uid
        // re-score (analysisRefreshFlag=true). Holds the ReCiter ADMIN api-key,
        // so it lives ONLY in the ETL task — never the public web app — keeping
        // the admin credential out of the internet-facing tier. The base URL is
        // not secret but travels with the key so the two can't drift. Dormant
        // until RECITER_REJECT_SEND=on (env below) + the secret is seeded.
        constructId: "EtlSecretReciterApi",
        secretName: `scholars/${env}/reciter-api`,
        keys: ["RECITER_API_BASE_URL", "RECITER_API_KEY"],
      },
      {
        // etl:ctsc-roster — the CTSC investigators-and-trainees feed (the one
        // the ReCiter Institutional Client reads). The URL is an internal
        // hostname, so it travels in the secret with the token rather than in
        // this public repo.
        constructId: "EtlSecretCtsc",
        secretName: `scholars/${env}/etl/ctsc`,
        keys: ["CTSC_FEED_URL", "CTSC_FEED_TOKEN"],
      },
    ];
    const perSourceSecrets = credentialedSources.map((src) =>
      secretsmanager.Secret.fromSecretNameV2(this, src.constructId, src.secretName),
    );
    // #1508 -- secrets grouped by the task def that injects them, so no ETL
    // step carries a credential it doesn't use. Base secrets ride every def;
    // each per-source secret rides only its group's def (and that def's
    // execution role reads only those ARNs). The group membership below is the
    // authoritative source→step mapping: verified against which lib/sources/*
    // loader each cadence step's npm script imports.
    const baseSecretArns = [
      dbEtlSecret.secretArn,
      opensearchEtlSecret.secretArn,
      revalidateTokenSecret.secretArn,
    ];
    const perSourceByConstructId = new Map(
      credentialedSources.map((src, i) => [src.constructId, { src, secret: perSourceSecrets[i] }]),
    );
    // Which per-source secrets each non-base task def carries (by construct id).
    const SOURCES_SECRET_IDS = [
      "EtlSecretAsms",
      "EtlSecretInfoed",
      "EtlSecretCoi",
      "EtlSecretReciter",
      "EtlSecretJenzabar",
    ];
    const LDAP_SECRET_IDS = ["EtlSecretEd"];
    const RECITER_API_SECRET_IDS = ["EtlSecretReciterApi"];
    // CTSC roster: the feed token plus the ED bind (it resolves CWIDs/emails in
    // ED). Its own def so the feed token rides no other step.
    const CTSC_SECRET_IDS = ["EtlSecretEd", "EtlSecretCtsc"];
    const secretArnsFor = (ids: string[]): string[] =>
      ids.map((id) => {
        const e = perSourceByConstructId.get(id);
        if (!e) throw new Error(`unknown ETL secret construct id: ${id}`);
        return e.secret.secretArn;
      });
    // Fan a group's per-source secrets into the granular `SCHOLARS_*` env vars
    // its config loaders read (#442). The injected env-var name equals the
    // secret's JSON key; a key absent from the seeded secret fails task-start,
    // so `keys` must match the seeded shape exactly.
    const fanSecrets = (ids: string[]): { [k: string]: ecs.Secret } => {
      const out: { [k: string]: ecs.Secret } = {};
      for (const id of ids) {
        const e = perSourceByConstructId.get(id);
        if (!e) throw new Error(`unknown ETL secret construct id: ${id}`);
        for (const key of e.src.keys) {
          out[key] = ecs.Secret.fromSecretsManager(e.secret, key);
        }
      }
      return out;
    };

    // ------------------------------------------------------------------
    // CloudWatch log group for the ETL task family.
    // ------------------------------------------------------------------
    const logRetention =
      env === "prod" ? logs.RetentionDays.THREE_MONTHS : logs.RetentionDays.ONE_MONTH;
    const etlLogGroup = new logs.LogGroup(this, "EtlLogGroup", {
      logGroupName: `/aws/ecs/sps-etl-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ------------------------------------------------------------------
    // IAM role split — same execution/task pattern AppStack uses (B06).
    //
    // - Execution role: ECR pull, secret injection at task-start, log
    //   stream write. This BASE role's `secretsmanager:GetSecretValue` lists
    //   ONLY the three base ARNs -- never `*`, never a per-source secret
    //   (#1508). The sources/ldap/reciter-api defs get their own scoped roles
    //   below. Asserted in the tests.
    // - Task role: identity the running ETL Node process assumes. Today
    //   the scripts read secrets via env vars (injected by ECS), so the
    //   task role itself has zero AWS-API permissions.
    // ------------------------------------------------------------------
    const taskExecutionRole = new iam.Role(this, "EtlTaskExecutionRole", {
      roleName: `sps-etl-task-exec-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS ETL ECS task-execution role (${env}). Pulls images, injects secrets, writes logs.`,
    });
    taskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    taskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ],
        resources: [etlEcrRepository.repositoryArn],
      }),
    );
    taskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["secretsmanager:GetSecretValue"],
        // appRoSecret rides the base execution role (main `sps-etl-${env}` def)
        // only — NOT baseSecretArns, which the fan-out defs' roles also read.
        resources: [...baseSecretArns, appRoSecret.secretArn],
      }),
    );
    taskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [etlLogGroup.logGroupArn, `${etlLogGroup.logGroupArn}:*`],
      }),
    );

    const taskRole = new iam.Role(this, "EtlTaskRole", {
      roleName: `sps-etl-task-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS ETL ECS task role (${env}). ETL runtime identity; read-only access to the three ReciterAI-published IAM-based sources (DynamoDB table + spotlight/hierarchy artifact buckets).`,
    });

    // ------------------------------------------------------------------
    // ReciterAI source grants (read-only).
    //
    // Three ETL steps reach their inputs through THIS task role rather than
    // an injected per-source secret. The `environment:` block below pins
    // their non-secret config (table/bucket names); this policy is the
    // matching IAM grant. Without it each step fails closed at run time
    // (AccessDenied -> exit 1 -> the step's Retry/Catch in the state
    // machine). Each resource is exactly what the step reads -- never a
    // service-wide `*`:
    //
    //   etl:dynamodb     (nightly) dynamodb:Scan  table/reciterai
    //   etl:identity     (nightly) dynamodb:Scan  table/Identity
    //   etl:orcid-evidence (weekly) dynamodb:Scan table/Identity (identity.institutions,
    //                    ORCID queue v2 history_match; same grant and table name)
    //   etl:spotlight    (weekly)  s3:GetObject   wcmc-reciterai-artifacts/spotlight/*
    //   etl:scholar-tool (nightly) s3:GetObject   wcmc-reciterai-artifacts/tools/*
    //   etl:hierarchy    (annual)  s3:GetObject   wcmc-reciterai-hierarchy/*
    //   etl:ed:import-email-visibility (bridge) s3:GetObject wcmc-reciterai-artifacts/ed/*
    //   etl:dynamodb     (nightly) s3:GetObject   wcmc-reciterai-artifacts/grants/*
    //
    // Read-only: the steps Scan the table and GetObject the artifacts; they
    // never write back to ReciterAI's (account-shared) stores. The bucket
    // and table names are the same literals injected in `environment:` below
    // -- a rename must touch both. Spotlight, tools, and ed are prefix-scoped
    // (`spotlight/*`, `tools/*`, `ed/*`) because `wcmc-reciterai-artifacts` is a
    // shared bucket; hierarchy takes the whole bucket because
    // `wcmc-reciterai-hierarchy` is dedicated to it. The `ed/*` prefix is the
    // email-visibility bridge artifact (a WCM-side client uploads the release
    // codes there; the in-VPC import reads them — #443 LDAP workaround).
    // No secretsmanager reference, so the "zero secretsmanager on the ETL
    // task role" assertion (etl-stack.test.ts) still holds.
    // ------------------------------------------------------------------
    new iam.Policy(this, "EtlTaskRoleReciterAiPolicy", {
      policyName: `sps-etl-task-${env}-reciterai`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["dynamodb:Scan"],
          resources: [
            `arn:aws:dynamodb:${this.region}:${this.account}:table/reciterai`,
            // #918 — etl:identity scans the Identity table for ORCID iDs to
            // populate Scholar.orcid. Scoped to this account, matching the
            // account-shared reciterai store. OPERATOR: confirm the Identity
            // table resides in this account before enabling the schedule —
            // else this ARN needs a cross-account assume-role. The step
            // fail-and-catches in the state machine if the grant is wrong, so
            // a misconfiguration alarms the one step, not the nightly chain.
            `arn:aws:dynamodb:${this.region}:${this.account}:table/Identity`,
          ],
        }),
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:GetObject"],
          resources: [
            "arn:aws:s3:::wcmc-reciterai-artifacts/spotlight/*",
            "arn:aws:s3:::wcmc-reciterai-artifacts/tools/*",
            "arn:aws:s3:::wcmc-reciterai-artifacts/ed/*",
            // #443 — etl:mentoring:import-copubs reads the mentee co-pub bridge
            // NDJSON (exported WCM-side) from here.
            "arn:aws:s3:::wcmc-reciterai-artifacts/mentoring/*",
            // #928 — etl:mentoring:import-citing reads the publication cited-by
            // bridge NDJSON (exported WCM-side) from here.
            "arn:aws:s3:::wcmc-reciterai-artifacts/citations/*",
            // clinical-trials — etl:clinical-trials:import reads the trial bridge
            // NDJSON (reciterdb exported from a reachable client) from here (#443
            // workaround, same shape as the ed/ and mentoring/ bridges).
            "arn:aws:s3:::wcmc-reciterai-artifacts/clinical-trials/*",
            // MCC shared-resource report: etl:ilab:import reads the quarterly iLab
            // core charges export (ilab/charges.xlsx) from here.
            "arn:aws:s3:::wcmc-reciterai-artifacts/ilab/*",
            // Report 30: etl:cancer-trials:import reads the cancer center's hand
            // files (portfolio, accrual exports, reviewed names) from here.
            "arn:aws:s3:::wcmc-reciterai-artifacts/cancer-trials/*",
            // #2618 — etl:dynamodb reads grants/latest/manifest.json for its
            // `generated_at`, which is the only liveness trace
            // reciterai-grants-daily leaves (that pipeline writes no STAGE#
            // ledger row, unlike the six stages mirrored alongside it).
            //
            // Added AFTER #2618 shipped, and the miss is worth recording: the
            // grants read was written on the assumption that the ETL already
            // "had the bucket" because etl:scholar-tool reads tools/ from it.
            // It does not. EVERY entry in this list is PREFIX-scoped on
            // purpose, so the first nightly logged AccessDenied and the
            // ReciterAI-grants row read `never-ran` in both envs. The read is
            // fail-soft, so the cost was one false red row rather than the
            // nightly -- but a new prefix here is a cdk deploy, never just a
            // merge, and #2618's claim of "no new IAM" was only true of the
            // DynamoDB-sourced tiers.
            "arn:aws:s3:::wcmc-reciterai-artifacts/grants/*",
            "arn:aws:s3:::wcmc-reciterai-hierarchy/*",
          ],
        }),
      ],
    });

    // #3348 — etl:mentoring:refresh (MentoringBridgeWeekly) WRITES the bridge
    // NDJSON it then imports. Its own policy, not the ReciterAI one (pinned
    // Scan/GetObject-only). PutObject only, scoped to this env's sub-prefix, so
    // one env can never overwrite the other's products (export-copubs reads the
    // env's own DB, so they differ). The reads stay on the GetObject grant above
    // (`mentoring/*`, `citations/*`).
    new iam.Policy(this, "EtlTaskRoleMentoringBridgeExportPolicy", {
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:PutObject"],
          resources: [
            `arn:aws:s3:::wcmc-reciterai-artifacts/mentoring/${env}/*`,
            `arn:aws:s3:::wcmc-reciterai-artifacts/citations/${env}/*`,
          ],
        }),
      ],
    });

    // Inbound mail — etl:news-clips (clips/) and etl:funding-digest (funding/)
    // list + read the raw emails SES drops into the account-wide inbound-mail
    // bucket (cdk/lib/inbound-mail-stack.ts, prod-app singleton), and the
    // funding digest writes to the ReciterAI SUBMISSION queue. Its own policy,
    // not the ReciterAI one: listing and a queue write are needed here, and that
    // policy is pinned Scan/GetObject-only. Every statement is prefix-scoped.
    new iam.Policy(this, "EtlTaskRoleInboundMailPolicy", {
      policyName: `sps-etl-task-${env}-inbound-mail`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:GetObject"],
          resources: [
            `arn:aws:s3:::${inboundMailBucketName(this.account)}/${CLIPS_PREFIX}*`,
            `arn:aws:s3:::${inboundMailBucketName(this.account)}/${FUNDING_PREFIX}*`,
          ],
        }),
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:ListBucket"],
          resources: [`arn:aws:s3:::${inboundMailBucketName(this.account)}`],
          conditions: { StringLike: { "s3:prefix": [`${CLIPS_PREFIX}*`, `${FUNDING_PREFIX}*`] } },
        }),
        // etl:funding-digest submits new digest links to the SAME queue the
        // /edit/grant-matcha intake panel writes: PutItem + Query (the dedup
        // read), pinned to the SUBMISSION partition exactly as the app role's
        // TaskRoleOpportunitySubmissionPolicy is. No Delete/Update: the ETL
        // never retracts. Prod-only at runtime (shared table), not here.
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["dynamodb:PutItem", "dynamodb:Query"],
          resources: [`arn:aws:dynamodb:${this.region}:${this.account}:table/reciterai`],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["SUBMISSION"] },
          },
        }),
      ],
    });

    // etl:area-signal-inputs queues grant and trial texts for ReciterAI's
    // research-area scoring: Query (the keys already queued) + PutItem (new
    // texts only, under attribute_not_exists), pinned to the AREAINPUT
    // partition exactly as the SUBMISSION grants above are. No Update/Delete:
    // the ReciterAI drain owns an item's status once it is queued, and the
    // scored AREASIGNAL# items come back through etl:dynamodb's existing Scan.
    // Both envs write the one shared table; keys are text hashes, so the two
    // nightlies converge on the same items.
    new iam.Policy(this, "EtlTaskRoleAreaSignalInputsPolicy", {
      policyName: `sps-etl-task-${env}-area-signal-inputs`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["dynamodb:PutItem", "dynamodb:Query"],
          resources: [`arn:aws:dynamodb:${this.region}:${this.account}:table/reciterai`],
          conditions: {
            "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["AREAINPUT"] },
          },
        }),
      ],
    });

    // ------------------------------------------------------------------
    // Bedrock grant for the NCI Table 2A cancer-relevance judgment calls
    // (scripts/backfills/2026-08-08-cancer-center-nci-2a-import.ts, via
    // lib/edit/cancer-center-funding-generator.ts's inferCancerFundingJudgments).
    // That backfill runs on THIS task family (npx tsx, per
    // docs/DEPLOY-RUNBOOK.md's Backfill task invocation section — the app
    // image has no tsx/scripts/lib at all), so the ETL task role, not the
    // app one, needs the grant.
    //
    // Originally STAGING ONLY (this was the ETL role's first-ever Bedrock
    // grant — this repo's own CLAUDE.md flags the ETL role's Bedrock-lessness
    // as intentional, "a 'cheap LLM call' is a second Sonnet call" — so it
    // was scoped narrowly to unblock the staging rollout of one backfill
    // first, prod deliberately excluded pending its own review). Now applies
    // to prod too, so a prod run is POSSIBLE once someone chooses to run it —
    // this grant alone is NOT a decision to actually import into prod. The
    // staging rows this backfill has written so far are still 100%
    // `source: "llm"`, unreviewed (the /edit tab's own banner says review
    // before this leaves the building) — that review, not this IAM grant, is
    // the real gate on a prod population run.
    //
    // Sonnet 5.5 + the Sonnet 4.x family only, not Opus —
    // inferCancerFundingJudgments and the newsroom honors ETL call
    // DEFAULT_EXTRACT_MODEL (lib/llm/models.ts), a Sonnet 5.5 id, and nothing
    // in this CDK app overrides CANCER_FUNDING_MODEL to anything else. Sonnet
    // 4.x stays granted so a CANCER_FUNDING_MODEL rollback to the previous
    // generation needs no IAM change. Same resource-ARN shape as the app task role's
    // TaskRoleBedrockPolicy (app-stack.ts): the us. cross-region inference
    // profile plus the underlying AWS-owned foundation model, region `*`
    // because a us. profile call fans out across us-east-1/-2/us-west-2.
    // ------------------------------------------------------------------
    new iam.Policy(this, "EtlTaskRoleBedrockPolicy", {
      policyName: `sps-etl-task-${env}-bedrock`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["bedrock:InvokeModel"],
          resources: [
            `arn:aws:bedrock:*:${this.account}:inference-profile/us.anthropic.claude-sonnet-4-*`,
            "arn:aws:bedrock:*::foundation-model/anthropic.claude-sonnet-4-*",
            // Sonnet 5.5 for the weekly fundable-work scorer (etl/fundable-work). Pinned to
            // 5-5, not a sonnet-5 glob, so a later family bump stays a reviewed change.
            `arn:aws:bedrock:*:${this.account}:inference-profile/us.anthropic.claude-sonnet-5-5*`,
            "arn:aws:bedrock:*::foundation-model/anthropic.claude-sonnet-5-5*",
          ],
        }),
      ],
    });

    // ------------------------------------------------------------------
    // Custom-metric grant (Phase 0a opportunity corpus freshness).
    //
    // etl:dynamodb Block 7 emits `SPS/ETL` / `OpportunityCorpusIngestAgeDays`
    // (per-source MAX(ingested_at) age) right after the GRANT# -> opportunity
    // projection — see etl/dynamodb/grant-opportunity-etl.ts. The freshness
    // alarm below watches that metric. `cloudwatch:PutMetricData` supports no
    // resource-level scoping (the resource must be `*`); the condition key
    // confines the grant to this app's custom namespace, so the role still
    // cannot write into `AWS/*` or any other namespace.
    // ------------------------------------------------------------------
    new iam.Policy(this, "EtlTaskRoleCloudWatchMetricPolicy", {
      policyName: `sps-etl-task-${env}-cloudwatch-metrics`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["cloudwatch:PutMetricData"],
          resources: ["*"],
          conditions: { StringEquals: { "cloudwatch:namespace": "SPS/ETL" } },
        }),
      ],
    });

    // ------------------------------------------------------------------
    // #538 weekly feedback digest (etl:feedback-digest) emails the Scholars
    // project lead via SESv2. Mirrors the app task role's TaskRoleSesPolicy:
    // one action, identity-scoped resource, and a From condition pinned to the
    // shared SCHOLARS_MAIL_FROM so this role can send ONLY as that address.
    // ------------------------------------------------------------------
    new iam.Policy(this, "EtlTaskRoleSesPolicy", {
      policyName: `sps-etl-task-${env}-ses`,
      roles: [taskRole],
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          // SendRawEmail: an HTML message with inline logos (etl:orcid-campaign)
          // goes out as raw MIME, which SES authorizes under this second action
          // even through the v2 SendEmail call. Same From condition.
          actions: ["ses:SendEmail", "ses:SendRawEmail"],
          resources: [
            `arn:aws:ses:${this.region}:${this.account}:identity/*`,
            `arn:aws:ses:${this.region}:${this.account}:configuration-set/${SCHOLARS_MAIL_CONFIG_SET}`,
          ],
          conditions: { StringEquals: { "ses:FromAddress": SCHOLARS_MAIL_FROM } },
        }),
      ],
    });

    // ------------------------------------------------------------------
    // Curated-tables logical-backup bucket (belt-and-suspenders over AWS
    // Backup / Aurora PITR).
    //
    // Staging is the system-of-record for the hand-curated, staging-
    // authoritative tables — org-unit structure/names/leaders/descriptions and
    // the methods-&-tools family-visibility overlays, including edits made by
    // external Comms collaborators. AWS Backup (daily, 14d, cross-region) +
    // PITR already protect the whole cluster, but those are whole-cluster
    // restores capped at the 14-day window. The `backup:curated` step
    // (scripts/backups/export-curated-tables.ts) writes a small, diffable,
    // long-lived gzipped SQL dump of just those tables here.
    //
    // SPS-account-owned (unlike the cross-account ReciterAI artifact buckets,
    // which the task role may only READ). Versioned so an accidental overwrite
    // of the `latest/` pointer is recoverable; dated objects are kept
    // indefinitely (they are tiny); old noncurrent versions and incomplete
    // multipart uploads age out. Name left CFN-generated (env-scoped via the
    // stack name) and injected into the task as CURATION_BACKUP_BUCKET below,
    // mirroring the logs/analytics bucket pattern.
    // ------------------------------------------------------------------
    // Explicit, env-named replication role (footgun #4: every role carries the
    // env literal). CDK does NOT attach replication permissions to a role you
    // pass in, so they are granted explicitly right after the bucket below.
    const curationReplicationRole = new iam.Role(this, "CurationBackupReplicationRole", {
      roleName: `sps-etl-${env}-curation-backup-replication`,
      assumedBy: new iam.ServicePrincipal("s3.amazonaws.com"),
    });
    const drCurationBucketArn = `arn:aws:s3:::${drCurationBackupBucketName(env)}`;
    const curationBackupBucket = new s3.Bucket(this, "CurationBackupBucket", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: "expire-noncurrent-versions",
          noncurrentVersionExpiration: Duration.days(90),
          abortIncompleteMultipartUploadAfter: Duration.days(7),
        },
      ],
      // Cross-region copy of the backup output (only the
      // `sps-curation-backups/` prefix -- not scratch inputs or bulk-data-rule
      // output) to the DR-region bucket owned by Sps-DrBackupVault-<env>.
      // Delete markers are NOT replicated, so a delete here never removes
      // the DR copy. Deploy Sps-DrBackupVault-<env> first (it creates the
      // destination bucket).
      replicationRole: curationReplicationRole,
      replicationRules: [
        {
          id: "curation-backups-to-dr-region",
          priority: 1,
          filter: { prefix: "sps-curation-backups/" },
          deleteMarkerReplication: false,
          destination: s3.Bucket.fromBucketAttributes(this, "DrCurationBackupBucket", {
            bucketName: drCurationBackupBucketName(envConfig.envName),
            region: envConfig.drRegion,
          }),
        },
      ],
    });
    curationReplicationRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetReplicationConfiguration", "s3:ListBucket"],
        resources: [curationBackupBucket.bucketArn],
      }),
    );
    curationReplicationRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "s3:GetObjectVersionForReplication",
          "s3:GetObjectVersionAcl",
          "s3:GetObjectVersionTagging",
        ],
        resources: [curationBackupBucket.arnForObjects("*")],
      }),
    );
    curationReplicationRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:ReplicateObject", "s3:ReplicateTags"],
        resources: [`${drCurationBucketArn}/*`],
      }),
    );
    // The task role's write grant — PutObject (+ Abort*) on this bucket. The
    // dump step uploads here; restores read it out-of-band by an operator.
    curationBackupBucket.grantPut(taskRole);
    // Scratch-input READ grant, `scratch-input/*` only — never the whole
    // bucket (the `sps-curation-backups/` prefix above is backup output, not
    // an input source the ETL role needs to read). A one-off TS backfill
    // (scripts/backfills/*) sometimes needs an external data file too big for
    // an ECS RunTask container override (8192-char cap, hit running the NCI
    // Table 2A import against staging — a laptop-only 833KB OSRA-derived
    // JSON). An operator uploads it here from a laptop (already has broader
    // S3 access); the task downloads it back. Reuses the one bucket the ETL
    // role already owns end-to-end rather than standing up a second bucket
    // for a rare need.
    curationBackupBucket.grantRead(taskRole, "scratch-input/*");

    // ------------------------------------------------------------------
    // Grants bulk-export bucket — nightly NDJSON dump of every `Grant` row
    // (scripts/exports/grants-bulk-export.ts, `export:grants-bulk`) for the
    // Research Informatics cross-account consumer. Replaces a rejected live
    // "bulk API" idea (measured ~58-67 MB per full-cohort JSON response, too
    // heavy for a synchronous web-tier route).
    //
    // DIFFERENT trust boundary than curationBackupBucket above: that bucket
    // is internal-only (task role write, operator-only read); this one is
    // deliberately readable by an external AWS account (the cross-account
    // bucket policy is added below, gated with the schedule -- see the
    // `grantsExportScheduleEnabled` block further down).
    //
    // Single persistent key (`grants.ndjson`), overwritten every run -- every
    // export is a full snapshot, not a delta, so there is no restore need for
    // prior versions. Versioning deliberately OFF (unlike curationBackupBucket):
    // the persistent-key design means "the last good export" is always at the
    // one key, and turning versioning on here would only accumulate noncurrent
    // copies of a value nothing ever needs to roll back to.
    //
    // Bucket + grantPut + the GRANTS_EXPORT_BUCKET env injection (below) are
    // UNCONDITIONAL in both envs -- like curationBackupBucket -- so an
    // operator can hand-run `export:grants-bulk` via run-task before the
    // schedule/cross-account grant go live. Only the schedule + the
    // cross-account read policy are gated by `grantsExportScheduleEnabled`.
    // ------------------------------------------------------------------
    const grantsExportBucket = new s3.Bucket(this, "GrantsExportBucket", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    // The task role's write grant -- PutObject (+ Abort*) on this bucket. The
    // export step uploads here; the cross-account consumer only ever gets a
    // narrow GetObject via the resource policy below, never this grant.
    grantsExportBucket.grantPut(taskRole);

    // ------------------------------------------------------------------
    // ETL task family. One image, one container -- per-step
    // differentiation lives in ContainerOverrides at state-machine task
    // construction time (`command: ["npm","run","etl:<source>"]`). Base
    // env carries the db/etl + opensearch/etl + revalidate-token secrets
    // every step needs; each external source's per-source secret is fanned
    // out into the granular `SCHOLARS_*` env vars its config loader reads
    // (#442). The IAM-based sources (dynamodb/spotlight/hierarchy) take
    // their non-secret config from the `environment:` block.
    // ------------------------------------------------------------------
    const containerImage = ecs.ContainerImage.fromEcrRepository(etlEcrRepository, "latest");
    this.etlTaskDefinition = new ecs.FargateTaskDefinition(this, "EtlTaskDefinition", {
      family: `sps-etl-${env}`,
      cpu: envConfig.etlTaskCpu,
      memoryLimitMiB: envConfig.etlTaskMemoryMiB,
      executionRole: taskExecutionRole,
      taskRole,
    });
    // Base secrets every ETL task def carries (#1508). Per-source secrets are
    // NOT fanned in here -- they go only on the task def whose steps read them
    // (see the task-def units below), so a public-API/IAM step never receives
    // the LDAP bind password or the ReCiter admin key.
    const baseSecrets: { [k: string]: ecs.Secret } = {
      DATABASE_URL: ecs.Secret.fromSecretsManager(dbEtlSecret),
      // Cutover de-coupling (§8.4): when on, OPENSEARCH_NODE comes from the
      // secret's `node` key instead of the dropped cross-stack export.
      ...(envConfig.openSearchNodeFromSecret
        ? {
            OPENSEARCH_NODE: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "node"),
          }
        : {}),
      OPENSEARCH_USER: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "username"),
      OPENSEARCH_PASS: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "password"),
      // Read by etl/orchestrate.ts as SCHOLARS_REVALIDATE_TOKEN -- the
      // env-var name is the contract. #447
      SCHOLARS_REVALIDATE_TOKEN: ecs.Secret.fromSecretsManager(revalidateTokenSecret),
      // etl:fundable-work. Keyless OpenAlex shares a $0.10/day budget per NAT IP
      // and 429s for the rest of the day once it is spent; a key has its own.
      // The SecureString must exist in SSM before deploy or every ETL task fails to start.
      OPENALEX_API_KEY: ecs.Secret.fromSsmParameter(
        ssm.StringParameter.fromSecureStringParameterAttributes(this, "OpenAlexApiKey", {
          parameterName: `/sps/${env}/etl/openalex-api-key`,
        }),
      ),
      // NCBI E-utilities key, BORROWED from ReCiter (there is no Scholars key), so
      // it is deliberately not named NCBI_API_KEY: the other PubMed steps read that
      // name and would start spending ReCiter's 10 requests a second at whatever
      // hour they run. Only etl:pubmed-systematic-reviews reads this one, and it is
      // the first weekly step (Sunday 12:00 UTC) because ReCiter's daily retrieval
      // starts at 17:30 UTC. The SecureString must exist in SSM before deploy or
      // every ETL task fails to start.
      // USPTO Open Data Portal key for the PatentsView downloads (etl:patent-citations:refresh,
      // sent only to *.uspto.gov). A personal key, by decision (2026-11-27). The SecureString
      // must exist in SSM before deploy or every ETL task fails to start.
      USPTO_ODP_API_KEY: ecs.Secret.fromSsmParameter(
        ssm.StringParameter.fromSecureStringParameterAttributes(this, "UsptoOdpApiKey", {
          parameterName: `/sps/${env}/etl/uspto-odp-api-key`,
        }),
      ),
      NCBI_SHARED_API_KEY: ecs.Secret.fromSsmParameter(
        ssm.StringParameter.fromSecureStringParameterAttributes(this, "NcbiApiKey", {
          parameterName: `/sps/${env}/etl/ncbi-api-key`,
        }),
      ),
    };
    // Internal-ALB origin (http://<dns>), read once from the App stack's SSM
    // param; feeds SCHOLARS_BASE_URL and SCHOLARS_INTERNAL_ALB_ORIGIN (#1478).
    const internalAlbOrigin = `http://${ssm.StringParameter.valueForStringParameter(
      this,
      `/sps/${env}/app/internal-alb-dns`,
    )}`;
    // Non-secret config the IAM-based sources read, shared by every ETL task
    // def (#442/#1508). Values match the source-script defaults; pinned here so
    // the deployed config is explicit rather than implicit in code. These
    // resources are reached via the task role (IAM), not an injected credential
    // -- the EtlTaskRoleReciterAiPolicy above is the matching read grant:
    //   dynamodb  -> ReciterAI publication table (task-role scan)
    //   spotlight -> ReciterAI artifacts bucket + key prefix
    //   hierarchy -> ReciterAI hierarchy bucket
    const baseEnvironment: { [k: string]: string } = {
      NODE_ENV: "production",
      // Verified TLS to Aurora (see `dbTls` above).
      DB_TLS: dbTls,
      // Deployment env name for steps whose behavior is env-scoped —
      // etl:freshness skips SLA entries for sources a given env's cadence
      // deliberately omits (none today; InfoEd was the last, until #2906).
      SCHOLARS_ENV: env,
      // #538 weekly feedback digest (etl:feedback-digest). The sender is the
      // shared verified identity the SES grant above is conditioned on; the
      // export link in the mail uses the PUBLIC origin (SCHOLARS_BASE_URL here
      // is the internal ALB). The recipient is resolved from SSM at DEPLOY time
      // so no address lives in this public repo: the operator creates
      // `/sps/<env>/etl/feedback-digest-recipient` (comma-separated addresses; a
      // single space disables the digest) BEFORE deploying, or the deploy fails.
      SCHOLARS_MAIL_FROM,
      FEEDBACK_SITE_ORIGIN: new URL(envConfig.samlSpAcsUrl).origin,
      FEEDBACK_DIGEST_RECIPIENT: ssm.StringParameter.valueForStringParameter(
        this,
        `/sps/${env}/etl/feedback-digest-recipient`,
      ),
      // OpenAlex "polite pool" contact (lib/seo/openalex.ts mailtoFromEnv), read by
      // etl:fundable-work. From SSM at deploy time for the same reason as the
      // digest recipient above: no address in this public repo. Create
      // `/sps/<env>/etl/openalex-mailto` before deploying, or the deploy fails.
      OPENALEX_MAILTO: ssm.StringParameter.valueForStringParameter(
        this,
        `/sps/${env}/etl/openalex-mailto`,
      ),
      // #485 — the search:index build holds the full corpus graph in memory
      // (178k+ publications). Node's default old-space cap (~2 GB) OOM-kills
      // the task well under the container limit; pin the heap to ~85% of the
      // 8 GB task memory (etlTaskMemoryMiB) so it can use what's allocated.
      NODE_OPTIONS: "--max-old-space-size=7168",
      SCHOLARS_DYNAMODB_TABLE: "reciterai",
      // #918 — etl:identity scans this table for ORCID iDs → Scholar.orcid.
      SCHOLARS_IDENTITY_TABLE: "Identity",
      ARTIFACTS_BUCKET: "wcmc-reciterai-artifacts",
      ARTIFACT_PREFIX: "spotlight",
      // Media Highlights — etl:news-clips (ClipsNightly) reads SES-delivered mail.
      // Media Highlights + funding digest read SES-delivered mail from here.
      INBOUND_MAIL_BUCKET: inboundMailBucketName(this.account),
      CLIPS_PREFIX,
      HIERARCHY_BUCKET: "wcmc-reciterai-hierarchy",
      // #794 — A2 canonical tools taxonomy (etl:scholar-tool). Same shared
      // artifacts bucket as spotlight, under the tools/ prefix.
      TOOLS_BUCKET: "wcmc-reciterai-artifacts",
      TOOLS_PREFIX: "tools",
      // scholar_tool producer switch (#794). "ddb" (legacy DynamoDB Block 5)
      // was the reversible default; "s3" makes etl:scholar-tool the sole
      // scholar_tool writer over the A2 canonical taxonomy and also populates
      // scholar_family (the #799 Methods lens). Cutover complete for BOTH envs:
      // staging soaked on "s3", prod signed off 2026-07-06 (reverses a team
      // deferral + unblocks ReciterAI's legacy TOOL# deletion). Rollback = set
      // back to "ddb". Applied via cdk deploy --exclusively Sps-Etl-<env>; run
      // etl:scholar-tool after the deploy.
      SCHOLAR_TOOL_SOURCE: "s3",
      // Systematic review rule in etl:scholar-tool: when exactly "on", the papers
      // PubMed's systematic review filter matches (pubmed_systematic_review, filled
      // weekly by etl:pubmed-systematic-reviews) are merged into the "Systematic
      // review and meta-analysis" method family before scholar_family is replaced.
      // On in both environments.
      // The flag state is part of the run signature etl:scholar-tool stores, so
      // the first nightly after a flip (on or off) rebuilds without --force.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      METHOD_FAMILY_SR_RULE: "on",
      // RePORTER grants v2 PMID-overlap matcher — step 0 of etl:reporter-grants.
      // Resolves lateral recruits with no person_nih_profile row (name →
      // candidate profile_ids → PMID overlap → auto-lock K≥3 / propose K=2). A
      // per-run scholar cap (REPORTER_MATCH_V2_MAX_PER_RUN, code default 500)
      // bounds the nightly RePORTER call volume; tune it once the prod cohort
      // is sized. Prod flipped 2026-08-17 (#1468, staging match-quality soak
      // signed off). Applied via cdk deploy --exclusively Sps-Etl-<env> (CD
      // only rolls the image, never deploys infra).
      REPORTER_MATCH_V2: "on",
      // #3071 — etl:reporter-grants default-hides (system Suppression, created_by
      // "system-unverified", user-revocable) an award from a NAME-ONLY resolved
      // NIH profile (name_query / name_match) when neither a WCM org in its
      // history nor a confirmed publication ties it to the scholar. Staging
      // first; prod flipped 2026-10-27 after the staging queue was reviewed.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      REPORTER_GRANTS_CORROBORATION_HIDE: "on",
      // ORCID librarian queue — etl:orcid-evidence (OrcidEvidenceWeekly) confirms an
      // iD whose public record lists the scholar's email as VERIFIED (method
      // email_verified, never over an iD on file) only when this is exactly "on";
      // otherwise it logs the would-confirm count and cwids. Prod on: the staging
      // would-confirm list (124) was reviewed 2026-10-24. Staging stays off: its
      // OrcidPush is dry-run, so a staging confirm never reaches Identity.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_EMAIL_AUTOCONFIRM: env === "prod" ? "on" : "off",
      // ORCID invitation emails (etl:orcid-campaign, OrcidCampaignWeekly). It
      // sends only when ORCID_CAMPAIGN_SEND is exactly "on"; otherwise the step
      // logs who it would mail and writes nothing. Off in both envs until the
      // staging allowlist send and the prod dry run are reviewed. The allowlist
      // (CWIDs; when set, only those people are mailed, and the job refuses to
      // send outside prod without one) comes from SSM at DEPLOY time so no CWID
      // lives in this public repo: create
      // `/sps/<env>/etl/orcid-campaign-allowlist` (a single space = no
      // allowlist) BEFORE deploying, or the deploy fails. Links use
      // FEEDBACK_SITE_ORIGIN above.
      ORCID_CAMPAIGN_SEND: env === "prod" ? "off" : "off",
      ORCID_CAMPAIGN_MAX_PER_RUN: "200",
      ORCID_CAMPAIGN_ALLOWLIST: ssm.StringParameter.valueForStringParameter(
        this,
        `/sps/${env}/etl/orcid-campaign-allowlist`,
      ),
      // ORCID queue v2 (decision C) — etl:orcid-evidence lets history_match (the
      // scholar's own prior institutions) satisfy the institutional condition for
      // Strong only when this is exactly "on". Off: history_match and
      // evidence_detail are still written and the run logs the band moves the term
      // would make; the spec's Phasing step 2 compares those counts before the
      // switch. On in both envs since 2026-10-26: the staging run's moves were
      // 322 shared_only->strong and 331 weak->moderate, reviewed and approved.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_HISTORY_BAND: "on",
      // ORCID queue — etl:orcid-evidence lets the accepted papers that print an iD next
      // to the scholar's name count toward the match strength (two or more are Strong,
      // one is Moderate) only when this is exactly "on". Off: the papers are still
      // written and listed on the card, and the run logs the band moves they would make.
      // On in both envs since 2026-11-24, after a review of the staging run.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_BYLINE_BAND: "on",
      // ORCID queue — etl:orcid-evidence lets the byline iDs Crossref prints (reciterdb
      // pubsource_article_orcid) count and contest like PubMed's only when this is
      // exactly "on". It matters only with ORCID_BYLINE_BAND on. Off: Crossref's papers
      // are listed on the card and the run logs the band moves they would make. On in
      // both envs since 2026-11-25, after a review of the staging run.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_BYLINE_CROSSREF: "on",
      // ORCID queue, scoring from the decisions made so far: three etl:orcid-evidence
      // rules, each applied only when its flag is exactly "on". Off: the facts are
      // still written (evidence_detail nameOnly, rpmRejected, titles), the card shows
      // them, and the run logs the band moves the rule would make. None raises a band.
      // Off in both envs until a staging run's logged moves are reviewed.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      // A pair found by the ORCID name search alone, with fewer than 3 shared papers,
      // no uncontested byline paper and no verified email, is Weak. On in both envs
      // since 2026-12-07: the all-Cornell + Ithaca sweep (#3900) added thousands of
      // name-only pairs; staging logged 3,965 moderate->weak.
      ORCID_NAME_ONLY_CAP: "on",
      // A paper ReCiter rejected in Publication Manager's inference for the pair keeps
      // the iD out of Strong and Shared papers only.
      ORCID_RPM_REJECTED_CONTESTS: env === "prod" ? "off" : "off",
      // A Cornell employment entry whose title and department equal ours, on a record
      // whose name agrees, exempts a pair from the name-only cap. Its only effect.
      // On in both envs since 2026-12-11: 68 weak->moderate, a 25-pair staging sample all
      // exact Cornell title + department matches.
      ORCID_TITLE_SIGNAL: "on",
      // A record with a Weill Cornell line (not plain "Cornell") whose start or end year
      // is within one of an appointment of ours, or with one shared paper, is Strong when
      // the names agree, nobody competes and ReCiter rejected none of its papers. It
      // also lifts the name-only cap. The former-people rule (#4058), for scholars. On
      // prod's decided pairs 2026-12-21: 251 right, 2 wrong, 90 open. Off in both envs
      // until a staging run's logged moves are reviewed.
      ORCID_WEILL_LINE_BAND: env === "prod" ? "off" : "off",
      // A record tied to the scholar by two or more kinds of evidence (a Cornell or WCM
      // entry; our department or division on it; another institution from their history;
      // a shared paper or an accepted byline that prints the iD) is Strong when the names
      // agree, nobody competes and ReCiter rejected none of its papers. It lifts the
      // name-only cap. The staging run of 2026-12-22, checked against prod's decisions:
      // 256 right, 603 open, 11 in conflict, of which 2 are the wrong person. On in both;
      // remove the flag after a prod run.
      ORCID_TWO_KINDS_BAND: env === "prod" ? "on" : "on",
      // A record with a Weill Cornell line whose exact given + family name no other
      // ORCID record carries is Strong when the names agree, nobody competes and
      // ReCiter rejected none of its papers. No dates or shared paper needed. The run
      // asks ORCID for the name count of each pair the rule could move, flag on or off.
      // On prod's decided pairs 2026-12-21: 87 right, 0 wrong, 117 open. On in both
      // envs since 2026-12-21; the staging run moved 389 pairs, all to Strong.
      ORCID_UNIQUE_NAME_BAND: env === "prod" ? "on" : "on",
      // The unique-name rule asks for a line on the scholar's own campus: a Weill
      // Cornell line for a WCM scholar, a plain Cornell line (Cornell University,
      // Cornell Tech, the Johnson school) or public @cornell.edu email for an Ithaca
      // one. Off, any scholar needs a Weill Cornell line. The run counts names for
      // these pairs and logs the moves, flag on or off. On staging since the
      // 2026-12-22 staging run logged its moves (1,160 Ithaca pairs to Strong, 14
      // out); on prod since the staging run applied them.
      ORCID_UNIQUE_NAME_OWN_CAMPUS: env === "prod" ? "on" : "on",
      // ORCID queue, Confirmed view: etl:orcid-evidence also scores each scholar's iD
      // on file (same facts and band as a candidate) only when this is exactly "on",
      // writing those rows with on_file = true. Every reader of open candidates
      // filters them out, and the run keeps them out of its own counts, logs,
      // orcid_pair_seen and the email auto-confirm. Off: no such row is written and
      // the run is what it was. On costs one ORCID /record fetch per iD on file that
      // no candidate row names. On in both envs since 2026-12-07.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_EVIDENCE_ON_FILE: "on",
      // Ithaca ORCID plan, step 1 — etl:ithaca-roster writes Cornell Ithaca scholar
      // rows only when this is exactly "on"; otherwise it logs the counts it would
      // write. On in both envs since 2026-11-19: the prod dry run matched the
      // staging load (9,305 rows to create, 0 held by WCM rows).
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ITHACA_ROSTER: "on",
      // Ithaca ORCID plan, step 2 — Cornell Ithaca rows join ORCID curation: Affiliation
      // Manager and Identity candidates (etl:orcid-candidates, etl:identity) and evidence
      // scoring (etl:orcid-evidence), only when this is exactly "on". Never auto-confirmed
      // and never pushed, whatever the value. On in both envs since 2026-11-19.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ITHACA_ORCID_CURATION: "on",
      // Ithaca ORCID plan, step 5 — etl:orcid-candidates mirrors ReCiterDB's web-page
      // ORCID inferences (pubsource_web_orcid_inference) as source web_page_seed, only
      // when this AND ITHACA_ORCID_CURATION are exactly "on". Strong suggestions,
      // confirmed one at a time, never bulk. On in both envs since 2026-11-22: the M3
      // hand-check passed and the staging queue (367 candidates) was reviewed.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ITHACA_WEB_SEED_ORCID: "on",
      // ORCID queue: etl:orcid-candidates reads reciterdb's authorship_review for iDs
      // printed on publications waiting for review that nobody has on file and whose
      // rows point at one person (source authorship_byline), only when this is exactly
      // "on". WCM and Cornell Ithaca people alike. A lead for a librarian to check:
      // never strong on its own, never bulk-confirmed, never auto-confirmed. Off, the
      // source reads empty and the delete pass removes its rows. On in both envs since
      // 2026-12-03, after the staging run and a review of the staging queue.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_AUTHORSHIP_BYLINE: "on",
      // RPM byline ORCID -> Scholars (Roadmap/rpm-orcid-to-scholars-not-in-scholars-plan.md,
      // step 3): etl:orcid-candidates reads reciterdb rpm_orcid_proposal (pairs a
      // Publication Manager curator sent from the /authorships ORCID panel) only when
      // this is exactly "on". A live scholar's pair -> orcid_candidate source
      // rpm_proposal; anyone else's -> person_orcid_proposal (mirror) and
      // person_orcid_candidate kind reciter_person (only when no row holds the pair),
      // with one ORCID /record fetch per iD the registry sweep has not kept. Off, the
      // source reads empty and the delete passes remove its undecided rows. Table or
      // grant not there yet: logged, rows kept. On in both envs.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_RPM_PROPOSAL: "on",
      // ORCID registry sweep: etl:orcid-registry (OrcidRegistryWeekly) also keeps every
      // swept record (orcid_registry_record) and name-matches the ones with no live
      // scholar row to alumni and former scholars (person_orcid_candidate), only when
      // this is exactly "on". Off, the run reads and writes nothing beyond the sweep.
      // Read by the Not in Scholars view. On in both envs since 2026-12-07.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_REGISTRY_KEEP: "on",
      // ORCID registry sweep, DOI search step: for active WCM scholars with no iD and
      // no suggestion from any source, etl:orcid-registry searches pub.orcid.org for
      // records that list the scholar's own DOIs and writes orcid_candidate source
      // orcid_doi_search (name agrees, 3+ of their papers on the record, one iD per
      // scholar and one scholar per iD), only when this is exactly "on". Off, the step
      // makes no request and leaves that source's rows alone. An ORCID outage skips
      // the step and keeps the last run's rows; it never fails the sweep. Staging first.
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      ORCID_DOI_SEARCH: env === "prod" ? "off" : "on",
      // Scholars searched per run (one search request each, plus one works read per
      // name-agreeing record). The rest are reached on later runs, least recently
      // searched first.
      ORCID_DOI_SEARCH_MAX: "1500",
      // Research security dashboard — etl:research-security copies reciterdb's
      // watch-list screen (sensitive, per-person) into research_security_* only
      // when this is exactly "on"; otherwise the step reads and writes nothing.
      // Staging and prod read the SAME reciterdb, and the step throws (and
      // alarms nightly) if watchlist_match is absent or holds fewer than 1,000
      // rows. ON in staging since reciterdb's first collectAffiliations apply
      // run finished (2026-11-18, about 99,000 match rows). ON in prod since
      // 2026-11-23. Compared with the 2026-10-29 workbook on 2026-11-24: papers
      // reconcile; 35 of its 67 funding flags are missing (all non-PubMed, cause open).
      // Applied via cdk deploy --exclusively Sps-Etl-<env>.
      RESEARCH_SECURITY_ETL: "on",
      // OpenSearch domain endpoint (https://...). Default: plaintext env from
      // the DataStack export. When openSearchNodeFromSecret is on (cutover
      // de-coupling §8.4), the export is dropped and OPENSEARCH_NODE is
      // injected from the opensearch secret's `node` key (baseSecrets).
      // lib/search.ts reads OPENSEARCH_NODE; USER/PASS come from secrets. #447
      ...(envConfig.openSearchNodeFromSecret
        ? {}
        : {
            OPENSEARCH_NODE: `https://${Fn.importValue(
              `Sps-Data-${env}-OpenSearchDomainEndpoint`,
            )}`,
          }),
      // #479 — cadence revalidate step POSTs to /api/revalidate on the
      // VPC-private internal ALB (HTTP :80; no TLS on the internal listener).
      // The ETL SG -> internal-ALB-SG :80 ingress is already opened at the
      // top of this stack. `etl/revalidate/index.ts` validates this origin
      // against its allowlist before sending the bearer token.
      SCHOLARS_BASE_URL: internalAlbOrigin,
      // #1478 — the exact origin the revalidate allowlist accepts for the
      // internal ALB. Same SSM value as SCHOLARS_BASE_URL, so an ALB
      // replacement self-heals on the next Sps-Etl deploy (no name regex);
      // a one-var run-task override of SCHOLARS_BASE_URL is still refused.
      SCHOLARS_INTERNAL_ALB_ORIGIN: internalAlbOrigin,
      // #746 — the etl:reciter-refresh scanner (operator-run for now) reads
      // this to deliver any deferred ReCiter rejects and fire the delayed,
      // per-uid feature-generator re-score. STAGING-FIRST: ON in staging, OFF
      // in prod until the staging soak completes; the EventBridge → Step
      // Function schedule is a follow-up.
      RECITER_REJECT_SEND: env === "staging" ? "on" : "off",
      // #1258 — gate for the MeSH derived-anchor producer (etl:mesh-anchors).
      // "0.9" mines descriptor→topic anchors from publication_topic.score ≥ 0.9
      // papers; a value > 1 is the kill-switch (zero derived rows, curated-only).
      // STAGING-FIRST: on in staging now, prod held at "2" until the staging
      // soak signs off — then drop this override to enable prod.
      MESH_ANCHOR_SCORE_MIN: env === "staging" ? "0.9" : "2",
      // Destination bucket for the `backup:curated` logical-dump step. The
      // task role is granted PutObject on exactly this bucket above; the
      // script defaults the key prefix to "sps-curation-backups".
      CURATION_BACKUP_BUCKET: curationBackupBucket.bucketName,
      // Destination bucket for the `export:grants-bulk` nightly NDJSON dump.
      // The task role is granted PutObject on exactly this bucket above; the
      // script defaults the object key to "grants.ndjson".
      GRANTS_EXPORT_BUCKET: grantsExportBucket.bucketName,
      // #728 — write gate for the ED delegated-admin importer (etl:ed:admins,
      // the EdAdmins nightly step). "on" enables per-unit UnitAdmin `curator`
      // upserts + reconcile; anything else keeps the job in dry-run (no writes,
      // no deletes). Read only by etl/ed-admins/index.ts, which runs on the
      // LDAP task def — every task def shares baseEnvironment, but only that
      // step consumes it. Enabled unconditionally in BOTH envs (a live dry-run
      // resolved ~618 grants with the #1576 active-member guard working). The
      // app-stack copy (app-stack.ts, "off") is documentation-only — no app
      // runtime code reads it — and is deliberately left untouched here.
      SELF_EDIT_ED_ADMINS_IMPORT: "on",
      // SCHOLAR_TITLE_RESOLUTION (#2719) — read by etl/ed/index.ts's
      // title-resolution post-pass. Matches the app-stack.ts copy. Turning it
      // off returns every title to override ?? ED primary on the next nightly.
      SCHOLAR_TITLE_RESOLUTION: "on",
      // SCHOLAR_DEGREE_PICKER — read by etl/ed/index.ts to apply scholars'
      // degree picks to Scholar.postnominal. Matches the app-stack.ts copy.
      SCHOLAR_DEGREE_PICKER: "on",
      // #718 -- publications-index exclusion of pubs with zero displayable WCM
      // authors (isRequireDisplayableAuthorEnabled, lib/search-index-docs.ts),
      // read by the search:index build (SearchIndexNightly / SearchIndexWeekly
      // steps, which run on this baseUnit task def). Companion flag in
      // app-stack.ts's app container (read by the suppress/revoke fast-path)
      // — both must agree for flag parity. DEFAULT OFF BOTH ENVS -- wiring
      // only; the staging-first flip + publications reindex are separate
      // operator rollout steps (#718 activation checklist), not part of this
      // change.
      SEARCH_REQUIRE_DISPLAYABLE_AUTHOR: "off",
    };
    const etlContainer = this.etlTaskDefinition.addContainer("etl", {
      image: containerImage,
      containerName: "etl",
      essential: true,
      logging: ecs.LogDriver.awsLogs({
        logGroup: etlLogGroup,
        streamPrefix: "etl",
      }),
      environment: baseEnvironment,
      // DATABASE_URL_RO is on THIS def only (the probe target); the fan-out
      // defs below get baseSecrets without it.
      secrets: { ...baseSecrets, DATABASE_URL_RO: ecs.Secret.fromSecretsManager(appRoSecret) },
    });

    // ------------------------------------------------------------------
    // #1508 — the other three task defs, one per credential group, so no ETL
    // step carries a credential it doesn't use. Each has its OWN execution role
    // scoped to only the secret ARNs its def injects (base + group); the task
    // role (runtime identity) is shared -- it holds no secrets. `taskUnitFor`
    // (below) routes each step to the right def by npm script.
    // ------------------------------------------------------------------
    const makeEtlExecRole = (
      idSuffix: string,
      familySuffix: string,
      perSourceArns: string[],
    ): iam.Role => {
      const role = new iam.Role(this, `Etl${idSuffix}TaskExecutionRole`, {
        roleName: `sps-etl-${familySuffix}-task-exec-${env}`,
        assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
        description: `SPS ETL ${familySuffix} ECS task-execution role (${env}). Pulls images, injects only the ${familySuffix}-group secrets, writes logs.`,
      });
      role.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["ecr:GetAuthorizationToken"],
          resources: ["*"],
        }),
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: [
            "ecr:BatchCheckLayerAvailability",
            "ecr:GetDownloadUrlForLayer",
            "ecr:BatchGetImage",
          ],
          resources: [etlEcrRepository.repositoryArn],
        }),
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["secretsmanager:GetSecretValue"],
          resources: [...baseSecretArns, ...perSourceArns],
        }),
      );
      role.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
          resources: [etlLogGroup.logGroupArn, `${etlLogGroup.logGroupArn}:*`],
        }),
      );
      return role;
    };
    const makeEtlTaskUnit = (
      idSuffix: string,
      familySuffix: string,
      secretIds: string[],
    ): { taskDefinition: ecs.FargateTaskDefinition; container: ecs.ContainerDefinition } => {
      const td = new ecs.FargateTaskDefinition(this, `Etl${idSuffix}TaskDefinition`, {
        family: `sps-etl-${familySuffix}-${env}`,
        cpu: envConfig.etlTaskCpu,
        memoryLimitMiB: envConfig.etlTaskMemoryMiB,
        executionRole: makeEtlExecRole(idSuffix, familySuffix, secretArnsFor(secretIds)),
        taskRole,
      });
      const container = td.addContainer("etl", {
        image: containerImage,
        containerName: "etl",
        essential: true,
        logging: ecs.LogDriver.awsLogs({
          logGroup: etlLogGroup,
          streamPrefix: "etl",
        }),
        environment: baseEnvironment,
        secrets: { ...baseSecrets, ...fanSecrets(secretIds) },
      });
      return { taskDefinition: td, container };
    };
    const baseUnit = {
      taskDefinition: this.etlTaskDefinition,
      container: etlContainer,
    };
    const sourcesUnit = makeEtlTaskUnit("Sources", "sources", SOURCES_SECRET_IDS);
    // ORCID /read-public token for etl:orcid-evidence (initOrcidAuth): the app's
    // ORCID Connect client (scholars/<env>/orcid-api, see app-stack.ts), so the
    // weekly run gets its own ORCID rate limit instead of the shared anonymous
    // one (2026-12-20: 553 of 1,206 fetches failed late in an anonymous run). A
    // refused token falls back to anonymous. Staging's ORCID_CONNECT_* keys are a
    // sandbox client, which pub.orcid.org refuses (2026-12-21: HTTP 401, then an
    // anonymous run stopped by rate limits), so staging reads a copy of the
    // production client under ORCID_PUBLIC_* in its own secret. Rotating the
    // production client means updating that copy too. addSecret grants the
    // sources execution role read on this secret only.
    const orcidKey = env === "prod" ? "ORCID_CONNECT" : "ORCID_PUBLIC";
    const orcidApiSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      "EtlOrcidApiSecret",
      `scholars/${env}/orcid-api`,
    );
    sourcesUnit.container.addSecret(
      "ORCID_CLIENT_ID",
      ecs.Secret.fromSecretsManager(orcidApiSecret, `${orcidKey}_CLIENT_ID`),
    );
    sourcesUnit.container.addSecret(
      "ORCID_CLIENT_SECRET",
      ecs.Secret.fromSecretsManager(orcidApiSecret, `${orcidKey}_CLIENT_SECRET`),
    );
    // ASMS_TLS_VERIFY -- verify the ASMS SQL Server certificate (Amazon RDS for
    // SQL Server, chains to the RDS CA bundle in the image) instead of
    // trustServerCertificate:true (lib/sources/mssql-asms.ts). Only etl:asms
    // reads it, and it runs on this def. On in both envs since the 11-05 staging
    // nightly Asms step ran green with it on. Rollback = "off" + cdk deploy. InfoEd, COI/FRT and Jenzabar are NOT covered: those servers
    // present SQL Server's self-signed fallback cert, nothing to verify against.
    sourcesUnit.container.addEnvironment("ASMS_TLS_VERIFY", "on");
    const ldapUnit = makeEtlTaskUnit("Ldap", "ldap", LDAP_SECRET_IDS);
    // reciter-api def: the ReCiter ADMIN api-key (#746). Two scripts run on it:
    // the operator-run `etl:reciter-refresh` (launched via `run-task
    // --task-definition sps-etl-reciter-api-<env>`, see OPERATIONS-RUNBOOK) and
    // the nightly `etl:orcid-push` (the OrcidPush step, routed here by
    // RECITER_API_SCRIPTS below). Isolating the key on its own def keeps it off
    // every other cadence step and off the web tier.
    const reciterApiUnit = makeEtlTaskUnit("ReciterApi", "reciter-api", RECITER_API_SECRET_IDS);
    const ctscUnit = makeEtlTaskUnit("Ctsc", "ctsc", CTSC_SECRET_IDS);
    // Both envs' reciter-api secrets point at the SAME ReCiter, so one Identity
    // table: a live staging OrcidPush would write staging's (test-edited)
    // scholar.orcid into it, and prod's Identity pull would import it. Staging
    // runs the step GET-only (still proves reachability); prod alone writes.
    reciterApiUnit.container.addEnvironment(
      "ORCID_PUSH_DRY_RUN",
      envConfig.envName === "prod" ? "0" : "1",
    );

    // ------------------------------------------------------------------
    // scripts/bulk-data-rule/ pipeline — dedicated one-off task def
    // (containerization design, 2026-08-14). NOT built on makeEtlTaskUnit
    // above: that helper is wired to the `tsx`-based etlEcrRepository image,
    // the shared `taskRole`, and the SCHOLARS_* secret fan-out -- none of
    // which fit a standalone Python image with its own narrow secret. Not
    // part of any cadence state machine below either: this pipeline stays
    // manually triggered (`aws ecs run-task --task-definition
    // sps-bulk-data-rule-<env>`), never a Step Functions step -- the
    // human-curated taxonomy and live uncached full-text scan both want a
    // person reviewing a run's output before it's trusted. No alarm, no
    // schedule, by design (see doc's Non-goals).
    //
    // Narrow-scoped on purpose: reusing sourcesUnit's role would mean this
    // pipeline's third-party Python packages and live external-service
    // fetches -- a materially larger supply-chain/injection surface than the
    // TS loaders that role was scoped for -- sit alongside Asms/Infoed/Coi
    // credentials this pipeline never touches. Same VPC/subnet/SG as every
    // other step above (etlTaskSubnets/etlSecurityGroup); only the role and
    // secret are new.
    // ------------------------------------------------------------------
    const bulkDataRuleLogGroup = new logs.LogGroup(this, "BulkDataRuleLogGroup", {
      logGroupName: `/aws/ecs/sps-bulk-data-rule-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const bulkDataRuleTaskExecutionRole = new iam.Role(this, "BulkDataRuleTaskExecutionRole", {
      roleName: `sps-bulk-data-rule-task-exec-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS bulk-data-rule ECS task-execution role (${env}). Pulls the dedicated Python image, injects only the bulk-data-rule secret, writes logs.`,
    });
    bulkDataRuleTaskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    bulkDataRuleTaskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ],
        resources: [bulkDataRuleEcrRepository.repositoryArn],
      }),
    );
    bulkDataRuleTaskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["secretsmanager:GetSecretValue"],
        resources: [bulkDataRuleSecret.secretArn],
      }),
    );
    bulkDataRuleTaskExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [bulkDataRuleLogGroup.logGroupArn, `${bulkDataRuleLogGroup.logGroupArn}:*`],
      }),
    );

    const bulkDataRuleTaskRole = new iam.Role(this, "BulkDataRuleTaskRole", {
      roleName: `sps-bulk-data-rule-task-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS bulk-data-rule ECS task role (${env}). Runtime identity; write-only on its own prefix of the curation-backup bucket (provenance sync), plus read/write on the shared full-text store (wcmc-reciterai-artifacts/fulltext/).`,
    });
    // Provenance sync target (design decision #1): the entrypoint `aws s3
    // sync`s its working dir (intermediate CSVs + a run-manifest: image
    // digest, git SHA, row counts, timestamp) here at the end of every run.
    // Reuses curationBackupBucket under its own prefix rather than standing
    // up a second bucket -- same reasoning as that bucket's scratch-input
    // grant above. This is the audit trail for what a run wrote, not a
    // deliverable channel -- .xlsx reports stay analyst-local against
    // downloaded row data (design decision #1).
    curationBackupBucket.grantPut(bulkDataRuleTaskRole, "bulk-data-rule/*");
    // `grantPut` alone 403s the entrypoint's `aws s3 sync` at the ListBucket call sync makes
    // first to compare local vs. remote before uploading -- PutObject on the prefix isn't
    // enough (caught this session: first real containerized run wrote its 377 dataset_deposit
    // rows fine, then failed at the sync step). Same prefix-scoped ListBucket pattern as
    // analytics-stack.ts's rollup Lambda.
    bulkDataRuleTaskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["s3:ListBucket"],
        resources: [curationBackupBucket.bucketArn],
        conditions: { StringLike: { "s3:prefix": ["bulk-data-rule/*"] } },
      }),
    );
    // Shared full-text store with ReciterAI pipeline_cores: scan2.py's ft() reads through
    // `fulltext/pmc/{PMCID}.xml` before fetching Europe PMC / NCBI, and writes back the XML plus
    // the `fulltext/pmid/{pmid}` -> PMCID map on a live fetch, so neither pipeline re-fetches what
    // the other already has. Best-effort in the script (a denial just falls back to live), so a
    // broken grant degrades silently -- check the run log for `S3 full-text read failed`.
    // ListBucket (prefix-scoped) is what turns a missing key into 404 instead of 403.
    bulkDataRuleTaskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: ["arn:aws:s3:::wcmc-reciterai-artifacts/fulltext/*"],
      }),
    );
    bulkDataRuleTaskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["s3:ListBucket"],
        resources: ["arn:aws:s3:::wcmc-reciterai-artifacts"],
        conditions: { StringLike: { "s3:prefix": ["fulltext/*"] } },
      }),
    );

    this.bulkDataRuleTaskDefinition = new ecs.FargateTaskDefinition(
      this,
      "BulkDataRuleTaskDefinition",
      {
        family: `sps-bulk-data-rule-${env}`,
        // Lean, not the 8 GB ETL sizing: pandas over a five-figure PMID
        // corpus, not the full-cohort ETL. Bump if a real run OOMs.
        cpu: 1024,
        memoryLimitMiB: 2048,
        executionRole: bulkDataRuleTaskExecutionRole,
        taskRole: bulkDataRuleTaskRole,
      },
    );
    this.bulkDataRuleTaskDefinition.addContainer("bulk-data-rule", {
      image: ecs.ContainerImage.fromEcrRepository(bulkDataRuleEcrRepository, "latest"),
      containerName: "bulk-data-rule",
      essential: true,
      logging: ecs.LogDriver.awsLogs({
        logGroup: bulkDataRuleLogGroup,
        streamPrefix: "bulk-data-rule",
      }),
      environment: {
        CURATION_BACKUP_BUCKET: curationBackupBucket.bucketName,
        CURATION_BACKUP_PREFIX: "bulk-data-rule",
        // Enables scan2.py's shared S3 full-text tier (grant above); unset = disk-only.
        FULLTEXT_S3_BUCKET: "wcmc-reciterai-artifacts",
      },
      secrets: {
        DB_HOST: ecs.Secret.fromSecretsManager(bulkDataRuleSecret, "DB_HOST"),
        DB_USERNAME: ecs.Secret.fromSecretsManager(bulkDataRuleSecret, "DB_USERNAME"),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(bulkDataRuleSecret, "DB_PASSWORD"),
        DB_NAME: ecs.Secret.fromSecretsManager(bulkDataRuleSecret, "DB_NAME"),
      },
    });

    // Route each step's npm script to the task def whose secrets it needs;
    // everything not listed runs on the base def (base secrets only).
    const LDAP_SCRIPTS = new Set([
      "etl:ed",
      // #728 — the ED delegated-admin importer reads the same Web Directory
      // over LDAP as etl:ed (the #443 in-VPC bind), so it must route to the
      // LDAP task def to carry SCHOLARS_LDAP_*. Runs in the nightly right
      // after Ed (needs the Department/Division/Center rows etl:ed creates).
      "etl:ed:admins",
      "etl:ed:export-email-visibility",
    ]);
    const SOURCES_SCRIPTS = new Set([
      "etl:reciter",
      "etl:reciter:coi-statements",
      "etl:orcid-candidates",
      // Reads reciterdb authorship_review (open rows per byline ORCID iD).
      "etl:orcid-authorship-impact",
      // Reads reciterdb authorship_review + external_article (OpenAlex-lane attribution).
      "etl:fundable-work",
      // Writes reciterdb `scholar_active` (prod only; dry run elsewhere).
      "etl:scholar-active-export",
      // ORCID queue v2.1: reads reciterdb person_article (each candidate work's
      // ReCiter assertion for the scholar), so the sources family since then.
      "etl:orcid-evidence",
      // Reads reciterdb identity_cornell_current + pubsource_orcid_person.
      "etl:identity-links",
      // Reads reciterdb identity_cornell_current/_hr/_directory.
      "etl:ithaca-roster",
      "etl:asms",
      "etl:infoed",
      "etl:infoed-biosketch",
      "etl:coi",
      "etl:frt",
      "etl:jenzabar",
      "etl:reporter",
      "etl:clinical-trials",
      "etl:data-sharing",
      // Reads reciterdb watchlist_match / watchlist_funding_flag + authorship.
      "etl:research-security",
      "etl:journal-impact-factor",
      // #3348 — exports the mentoring/cited-by bridge products from reciterdb,
      // then imports them (etl/mentoring/refresh.ts).
      "etl:mentoring:refresh",
      // Reads reciterdb analysis_nih_cites (the citation links).
      "etl:policy-citations",
      // Reads reciterdb analysis_nih_cites_clin (the clinical citation links).
      "etl:clinical-citations",
      // Reads reciterdb analysis_nih_cites (links between two Scholars papers).
      "etl:citation-links",
    ]);
    // The ReCiter ADMIN key: only the scripts that call the engine's HTTP API.
    // `etl:reciter-refresh` is operator-run on this def by hand (not a step), so
    // it is not listed; listing it would change nothing.
    const RECITER_API_SCRIPTS = new Set(["etl:orcid-push"]);
    const CTSC_SCRIPTS = new Set(["etl:ctsc-roster"]);
    const taskUnitFor = (
      npmScript: string,
    ): { taskDefinition: ecs.FargateTaskDefinition; container: ecs.ContainerDefinition } =>
      LDAP_SCRIPTS.has(npmScript)
        ? ldapUnit
        : SOURCES_SCRIPTS.has(npmScript)
          ? sourcesUnit
          : RECITER_API_SCRIPTS.has(npmScript)
            ? reciterApiUnit
            : CTSC_SCRIPTS.has(npmScript)
              ? ctscUnit
              : baseUnit;

    // ------------------------------------------------------------------
    // SNS topic. No subscriptions in this PR; B23 wires PagerDuty.
    // Server-side encryption ON (cheap default that any future external
    // subscriber inherits without re-deploying this stack).
    // ------------------------------------------------------------------
    this.failureTopic = new sns.Topic(this, "EtlFailureTopic", {
      topicName: `etl-failures-${env}`,
      displayName: `SPS ETL failures (${env})`,
    });

    // Allow Step Functions AND CloudWatch Alarms to publish.
    //
    // ⚠ Both principals are REQUIRED, and the second one is not optional polish.
    // `grantPublish` materializes an explicit AWS::SNS::TopicPolicy, which
    // REPLACES the implicit default policy SNS would otherwise apply — the one
    // that lets the owning account (and therefore CloudWatch) publish. Granting
    // only `states` therefore silently revokes every alarm action on this topic:
    // alarms still transition to ALARM, and every send returns "Failed to
    // execute action". Measured 2026-08-06: 30 alarms mute, six real prod
    // transitions dropped between 07-13 and 08-04.
    //
    // Verify with `describe-alarm-history --history-item-type Action`, never
    // `describe-alarms` — the alarm looks healthy either way.
    //
    // The CloudWatch grant carries an aws:SourceAccount condition on purpose.
    // A bare grantPublish is BROADER than the implicit default policy it is
    // restoring: the default let only the owning account publish, so granting
    // the service principal unconditionally hands any account's alarms a path
    // in. The condition is the confused-deputy guard the default gave away.
    this.failureTopic.grantPublish(new iam.ServicePrincipal("states.amazonaws.com"));
    this.failureTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("cloudwatch.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [this.failureTopic.topicArn],
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }),
    );

    // AWS Backup failure alert. Without this a failed daily Aurora backup, or
    // a failed cross-region copy to the DR vault, is silent. Matched by the SPS
    // cluster ARN prefix: the account is shared, so other teams' backup jobs
    // must not alert here, and a prefix survives the cluster being re-created.
    // Copy-job events are emitted in the SOURCE region, so this one us-east-1
    // rule covers both. The payload mimics the Step Functions failure event
    // ({env, step, error}) so the on-call relay renders it as a failure card.
    // The SnsTopic target adds an events.amazonaws.com publish grant to the
    // topic's existing explicit policy (CloudWatch + states stay granted above).
    new events.Rule(this, "AwsBackupFailureRule", {
      ruleName: `sps-aws-backup-failure-${env}`,
      description: `SPS ${env}: AWS Backup or copy job for the Aurora cluster FAILED, ABORTED or EXPIRED`,
      eventPattern: {
        source: ["aws.backup"],
        detailType: ["Backup Job State Change", "Copy Job State Change"],
        detail: {
          state: ["FAILED", "ABORTED", "EXPIRED"],
          resourceArn: [{ prefix: `arn:aws:rds:${this.region}:${this.account}:cluster:sps-data-${env}-` }],
        },
      },
      targets: [
        new eventsTargets.SnsTopic(this.failureTopic, {
          message: events.RuleTargetInput.fromObject({
            env,
            step: "AwsBackup",
            error: `${events.EventField.fromPath("$.detail-type")} ${events.EventField.fromPath("$.detail.state")}: ${events.EventField.fromPath("$.detail.statusMessage")}`,
          }),
        }),
      ],
    });

    // Image vulnerability alert (OPERATIONS-RUNBOOK § Patching). Amazon
    // Inspector (enabled by CLI, not CDK) continuously scans the scholars-*
    // ECR repos and emits one event per new finding. Prod only: every staging
    // merge pushes a new image, and each push re-reports every known CVE as a
    // fresh finding, so a staging rule would post the same cards several times
    // a day. Prod pushes only on a prod deploy. Only ACTIVE findings with a fix
    // available are actionable.
    //
    // CRITICAL only. This fires once per CVE per image digest, so with HIGH
    // included one prod deploy posted ~27 cards and a newly published CVE
    // re-fired for every retained image (2,764 cards in 7 days, 2026-12),
    // sharing the Teams flow with real alerts. HIGH findings have a 30-day
    // target and are covered by the Monday patch review.
    //
    // Inspector suppression rules do NOT stop these events: each new image
    // digest creates fresh findings that are emitted as ACTIVE before the
    // suppression applies. To accept a finding, exclude it in this pattern.
    // (#3378 excluded the npm CLI path until #3340 removed npm from the app
    // image; the etl image keeps npm, so its CRITICAL findings alert.)
    if (env === "prod") {
      new events.Rule(this, "InspectorImageFindingRule", {
        ruleName: `sps-image-vulnerability-${env}`,
        description: `SPS ${env}: Inspector found a fixable CRITICAL vulnerability in a prod image`,
        eventPattern: {
          source: ["aws.inspector2"],
          detailType: ["Inspector2 Finding"],
          detail: {
            severity: ["CRITICAL"],
            status: ["ACTIVE"],
            fixAvailable: ["YES"],
            resources: {
              details: {
                awsEcrContainerImage: {
                  repositoryName: [`scholars-app-${env}`, `scholars-etl-${env}`],
                },
              },
            },
          },
        },
        targets: [
          new eventsTargets.SnsTopic(this.failureTopic, {
            message: events.RuleTargetInput.fromObject({
              env,
              step: "ImageVulnerability",
              error: `${events.EventField.fromPath("$.detail.severity")} ${events.EventField.fromPath("$.detail.title")} in ${events.EventField.fromPath("$.detail.resources[0].details.awsEcrContainerImage.repositoryName")}. Fix: OPERATIONS-RUNBOOK, Patching section`,
            }),
          }),
        ],
      });
    }

    // PR-7 — P1 page topic. Abort-tier step failures publish here (vs the
    // warn-tier etl-failures topic); the relay's severityForRecord defaults any
    // non-warn topic to the page channel, so no lambda change is needed.
    this.pageTopic = new sns.Topic(this, "EtlPageTopic", {
      topicName: `etl-page-${env}`,
      displayName: `SPS ETL page (${env})`,
    });
    // Same two principals, same reason, same source-account condition as
    // failureTopic above. No alarm points here today, so the replaced default
    // policy is latent rather than live — it would deny the first alarm ever
    // pointed at the page tier.
    this.pageTopic.grantPublish(new iam.ServicePrincipal("states.amazonaws.com"));
    this.pageTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal("cloudwatch.amazonaws.com")],
        actions: ["sns:Publish"],
        resources: [this.pageTopic.topicArn],
        conditions: { StringEquals: { "aws:SourceAccount": this.account } },
      }),
    );

    // ------------------------------------------------------------------
    // Helper -- build a step's SNS-notify state. The topic depends on the
    // tier (page vs failures); buildStateMachine chains .next(Fail|successor)
    // after it. Construct id `Notify${id}` is stable across the refactor.
    // ------------------------------------------------------------------
    //
    // #2196 -- an acked step's Catch writes `$.acked`, not `$.error`, so its
    // notify reads the error from there and says ACK (and until when) up front.
    // The subject is fixed at synth, so it cannot know whether the ack has
    // expired by the time it fires; `ackUntil` lets the reader check, and an
    // expired ack still fails the run (the AckCheck Choice in buildStateMachine).
    const buildNotify = (spec: StepSpec, topic: sns.Topic, ack?: StepAck): tasks.SnsPublish =>
      new tasks.SnsPublish(this, `Notify${spec.id}`, {
        topic,
        subject:
          ack === undefined
            ? `SPS ETL ${env} -- ${spec.id} failed`
            : `SPS ETL ${env} -- ${spec.id} failed (ACK until ${ack.until})`,
        message: sfn.TaskInput.fromObject({
          env,
          step: spec.id,
          stateMachine: sfn.JsonPath.stateMachineName,
          execution: sfn.JsonPath.executionName,
          ...(ack === undefined
            ? { error: sfn.JsonPath.stringAt("$.error") }
            : {
                error: sfn.JsonPath.stringAt("$.acked"),
                ackUntil: ack.until,
                ackReason: ack.reason,
              }),
        }),
        // #2191 -- keep `$` (and the `$.error` the Catch just wrote) instead of
        // replacing it with the SNS MessageId. Without this the marker a
        // continue-tier failure leaves behind dies at the very next state, and
        // the terminal DegradedRun check below can never see it.
        resultPath: sfn.JsonPath.DISCARD,
      });

    // ------------------------------------------------------------------
    // Helper -- build one step's EcsRunTask + retry. The Catch is wired in
    // buildStateMachine (a continue-tier step routes failure to its successor,
    // which only the chaining loop knows -- PR-7).
    // ------------------------------------------------------------------
    const buildStep = (spec: StepSpec): sfn.TaskStateBase => {
      // #1508 — run on the task def whose secrets this step's script needs.
      const unit = taskUnitFor(spec.npmScript);
      const task = new tasks.EcsRunTask(this, `Task${spec.id}`, {
        integrationPattern: sfn.IntegrationPattern.RUN_JOB,
        cluster: ecsCluster,
        taskDefinition: unit.taskDefinition,
        launchTarget: new tasks.EcsFargateLaunchTarget({
          platformVersion: ecs.FargatePlatformVersion.LATEST,
        }),
        assignPublicIp: false,
        // app2 tier when useSharedVpc is on, else the local Sps VPC (plan §4.4).
        subnets: etlTaskSubnets,
        securityGroups: etlTaskSecurityGroups,
        containerOverrides: [
          {
            containerDefinition: unit.container,
            command: ["npm", "run", spec.npmScript],
          },
        ],
        // .sync polls every 5 s. Per-attempt cap cut 24h -> 4h (PR-7): the
        // longest observed step is ~12 min and search:index worst case is well
        // under 1h, so 4h bounds a pathological hang while keeping a wedged
        // nightly from colliding with the (now noon) Sunday weekly. The
        // machine-level 24h timeout (buildStateMachine) is the outer backstop.
        taskTimeout: sfn.Timeout.duration(Duration.hours(4)),
        // #2191 -- a step's ECS result is never read by any downstream state
        // (the only `$.` reads in this stack are `$.error`), and the ASL default
        // ResultPath of `$` would overwrite the whole state with it. Discarding
        // it lets `$.error` survive to the end of the chain.
        resultPath: sfn.JsonPath.DISCARD,
      });
      task.addRetry({
        errors: ["States.TaskFailed", "States.Timeout"],
        maxAttempts: 2,
        backoffRate: 2,
        interval: Duration.seconds(30),
      });
      return task;
    };

    // ------------------------------------------------------------------
    // #2196 -- the ack that applies to a step, or undefined. Same rules as
    // ackState() in lib/etl/freshness-policy.ts (#2192), minus the clock: that
    // is read at runtime (AckCheck<id>), so expiry needs no redeploy.
    //   - only continue-tier steps can be acked. Any other tier stops the chain
    //     at its own Fail, so an ack could only hide WHICH step failed -- that
    //     is a config error, so it throws.
    //   - an unparseable `until` fails CLOSED: warned, then ignored, so the step
    //     grades exactly as if it had no ack. A typo must never silence a step.
    //   - an already-expired `until` is still wired (runtime grades it
    //     normally); it is only warned about, so the template stays independent
    //     of the synth date and the dead ack gets removed.
    // ------------------------------------------------------------------
    const ackOverrides = props.stepAckOverrides ?? {};
    const ackOverridesUsed = new Set<string>();
    const resolveAck = (spec: StepSpec): StepAck | undefined => {
      const override = ackOverrides[spec.id];
      if (override !== undefined) ackOverridesUsed.add(spec.id);
      const ack = override ?? spec.ack;
      if (ack === undefined) return undefined;
      if (spec.tier !== "continue") {
        throw new Error(
          `#2196: step ${spec.id} has an ack but is not tier "continue" -- only a ` +
            `continue-tier failure can be acknowledged`,
        );
      }
      const until = Date.parse(ack.until);
      if (Number.isNaN(until)) {
        Annotations.of(this).addWarning(
          `#2196: ack on step ${spec.id} has an unparseable until "${ack.until}" -- ` +
            `ignoring the ack; a failure of ${spec.id} still degrades the run`,
        );
        return undefined;
      }
      if (until <= Date.now()) {
        Annotations.of(this).addWarning(
          `#2196: ack on step ${spec.id} expired ${ack.until} -- it no longer applies ` +
            `(a failure degrades the run again); remove it`,
        );
      }
      return ack;
    };

    // ------------------------------------------------------------------
    // Helper -- build a state machine from an ordered list of steps,
    // prefixing it with a top-level Choice on $.startFrom so operators
    // can skip ahead (`aws stepfunctions start-execution --input
    // '{"startFrom":"<id>"}'`). Falls through to step[0] when the input
    // is absent or matches the first step.
    // ------------------------------------------------------------------
    const buildStateMachine = (
      smId: string,
      cadenceName: string,
      steps: ReadonlyArray<StepSpec>,
      tail?: sfn.IChainable,
      timeout: Duration = Duration.hours(24),
    ): sfn.StateMachine => {
      if (steps.length === 0) {
        throw new Error("state machine requires at least one step");
      }
      // #2191 -- terminal outcome. A continue-tier step that fails all its
      // retries notifies and hands on to its successor, so every remaining step
      // still runs -- but the execution then reported SUCCEEDED with the step
      // dead inside it. Measured on prod: 2 of the 20 nightlies from 2026-07-17
      // to 08-05 ended green with a dead step (Infoed 08-05, Tools 07-17), and
      // the InfoEd one hid a dead grant import for a day.
      //
      // `$.error` is written by every Catch below and, now that the step task
      // and its notify both DISCARD their results, survives to here. Its mere
      // PRESENCE is the signal -- the value is the last error, and which steps
      // died is already on `etl-failures-<env>` / `etl-page-<env>`.
      //
      // This deliberately re-points `sps-etl-<cadence>-status`: it used to mean
      // "the pipeline stopped early", it now means "the pipeline did not fully
      // succeed". A degraded run shows FAILED even though every step ran, so
      // read the `Notify*` states to see which one died.
      const acks = steps.map((s) => resolveAck(s));
      const outcome = new sfn.Choice(this, `${smId}Outcome`);
      // #2196 -- an acked failure leaves `$.acked`, which on its own does NOT
      // degrade the run (the Succeed below; the marker rides out in the
      // execution output). When the run is degraded anyway, say so in the
      // cause: either another step failed outright, or an ack had expired by
      // the time its step failed and AckExpired<id> promoted it to `$.error`.
      // Only added to machines that carry an ack, so with none configured the
      // ASL is byte-identical to #2191's.
      if (acks.some((a) => a !== undefined)) {
        outcome.when(
          sfn.Condition.and(sfn.Condition.isPresent("$.error"), sfn.Condition.isPresent("$.acked")),
          new sfn.Fail(this, `${smId}DegradedWithAck`, {
            error: "DegradedRun",
            cause:
              "every step ran, but at least one continue-tier step failed all retries " +
              "-- and at least one failure was ACKed (#2196): an ACK past its until " +
              "counts as a failure, a live one does not. See the Notify* states " +
              "(ACK in the subject) and the etl-failures topic for which",
          }),
        );
      }
      outcome
        .when(
          sfn.Condition.isPresent("$.error"),
          new sfn.Fail(this, `${smId}Degraded`, {
            error: "DegradedRun",
            cause:
              "every step ran, but at least one continue-tier step failed all retries " +
              "-- see the Notify* states and the etl-failures topic for which",
          }),
        )
        .otherwise(new sfn.Succeed(this, `${smId}Complete`));
      // The annual machine passes an approval-gate tail; the outcome check goes
      // after it either way, so no machine can end without being graded.
      const end: sfn.IChainable =
        tail !== undefined ? sfn.Chain.start(tail).next(outcome) : outcome;

      // Build each step task once, then wire BOTH transitions per step: the
      // success edge to its successor (task[i] -> task[i+1] -> ... -> end) and
      // the tiered failure edge (PR-7). The Choice below fans into this same
      // graph, so entering mid-chain still walks the rest of the sequence.
      const stepTasks = steps.map((s) => buildStep(s));
      const startStates = stepTasks as sfn.TaskStateBase[];
      for (let i = 0; i < steps.length; i++) {
        const spec = steps[i];
        const task = startStates[i];
        // Successor: the next step, else the tail + outcome check (annual), else
        // the outcome check on its own.
        const successor: sfn.IChainable =
          i < startStates.length - 1 ? startStates[i + 1] : end;
        task.next(successor);
        // Failure wiring by tier (StepSpec.tier):
        //   continue -> warn (etl-failures) then CONTINUE to the successor;
        //   abort    -> page (etl-page) then STOP (Fail);
        //   omitted  -> warn (etl-failures) then STOP (Fail)  [legacy].
        // resultPath keeps the error payload out of `$` so it can flow into a
        // continue-successor harmlessly (steps use static container overrides,
        // never state input; the startFrom Choice runs once at the top).
        const ack = acks[i];
        if (spec.tier === "continue" && ack !== undefined) {
          // #2196 -- acked: Catch -> Notify (ACK) -> AckClock -> AckCheck.
          // Expiry is decided HERE, at runtime, so it takes effect without a
          // deploy. Step Functions Choice rules compare state-input paths, so
          // AckClock first copies the failure's own `$$.State.EnteredTime` into
          // `$.ackClock.at`. Before `until` -> straight to the successor with
          // only `$.acked` set. From `until` on -> AckExpired copies `$.acked`
          // into `$.error`, and the run degrades exactly as an un-acked failure
          // would. Neither Pass state may write `$` itself: both name a
          // sub-path, or they would wipe the run's markers (#2191).
          const untilTs = new Date(Date.parse(ack.until)).toISOString().replace(/\.\d{3}Z$/, "Z");
          const ackCheck = new sfn.Choice(this, `AckCheck${spec.id}`)
            .when(sfn.Condition.timestampLessThan("$.ackClock.at", untilTs), successor)
            .otherwise(
              new sfn.Pass(this, `AckExpired${spec.id}`, {
                inputPath: "$.acked",
                resultPath: "$.error",
              }).next(successor),
            );
          task.addCatch(
            buildNotify(spec, this.failureTopic, ack)
              .next(
                new sfn.Pass(this, `AckClock${spec.id}`, {
                  parameters: { "at.$": "$$.State.EnteredTime" },
                  resultPath: "$.ackClock",
                }),
              )
              .next(ackCheck),
            { errors: ["States.ALL"], resultPath: "$.acked" },
          );
        } else if (spec.tier === "continue") {
          task.addCatch(buildNotify(spec, this.failureTopic).next(successor), {
            errors: ["States.ALL"],
            resultPath: "$.error",
          });
        } else {
          const topic = spec.tier === "abort" ? this.pageTopic : this.failureTopic;
          task.addCatch(
            buildNotify(spec, topic).next(
              new sfn.Fail(this, `Fail${spec.id}`, { cause: `${spec.id} failed` }),
            ),
            { errors: ["States.ALL"], resultPath: "$.error" },
          );
        }
      }
      // Top-level Choice. Each branch enters at a different stepTask; because
      // each stepTask was already chained to its successor above, entering
      // mid-chain still walks the rest of the sequence.
      const choice = new sfn.Choice(this, `${smId}StartFromChoice`);
      for (let i = 0; i < steps.length; i++) {
        choice.when(
          // Guard the value test with isPresent. A scheduled invocation
          // passes `{}` (no startFrom key), and Step Functions raises
          // `States.Runtime: Invalid path '$.startFrom'` when a Choice tests
          // a path that is absent from the input. isPresent makes the And
          // short-circuit to false for the missing-key case, so it falls
          // through to the strict-fail / otherwise branches below.
          sfn.Condition.and(
            sfn.Condition.isPresent("$.startFrom"),
            sfn.Condition.stringEquals("$.startFrom", steps[i].id),
          ),
          stepTasks[i],
        );
      }
      // Strict startFrom (PR-7): a PRESENT but unmatched startFrom is an
      // operator typo. Fail loudly instead of silently running the whole chain
      // via otherwise. Ordered AFTER the per-step matches (Choice conditions
      // evaluate in insertion order) and BEFORE otherwise, which now handles
      // only the absent-key (scheduled `{}`) case.
      choice.when(
        sfn.Condition.isPresent("$.startFrom"),
        new sfn.Fail(this, `${smId}UnknownStartFrom`, {
          error: "UnknownStartFrom",
          cause: "unknown startFrom step id",
        }),
      );
      choice.otherwise(stepTasks[0] as sfn.State);
      const logGroup = new logs.LogGroup(this, `${smId}LogGroup`, {
        logGroupName: `/aws/states/${cadenceName}-${env}`,
        retention: logRetention,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      return new sfn.StateMachine(this, smId, {
        stateMachineName: `scholars-${cadenceName}-${env}`,
        stateMachineType: sfn.StateMachineType.STANDARD,
        definitionBody: sfn.DefinitionBody.fromChainable(choice),
        // Hard cap so a wedged execution can't outlive its cadence. Defaults to
        // 24h; callers with a legitimately longer worst-case chain (e.g. the
        // annual machine's approval gate) pass an explicit override.
        timeout,
        logs: {
          destination: logGroup,
          level: sfn.LogLevel.ERROR,
          includeExecutionData: false,
        },
        tracingEnabled: true,
      });
    };

    // ------------------------------------------------------------------
    // Cadence definitions. The nightly machine carries the ED chain head
    // first (orchestrate.ts already aborts the cascade on ED failure --
    // we do the same here implicitly via the Catch block on the first
    // step). Both cadences close with a full OpenSearch rebuild
    // (`search:index` -- atomic alias-swap, so reads never see a gap)
    // then an ISR revalidate sweep (#479 — POSTs to /api/revalidate on
    // the internal ALB; without it ISR pages only refresh on their 6h
    // TTL after a cadence run). mesh-coverage runs nightly only: it
    // recomputes the publication.mesh_terms numerator off ReCiter, which
    // is a nightly source, so a weekly pass would recompute against an
    // unchanged snapshot. dynamodb runs nightly too: ReciterAI recomputes the
    // per-publication Impact / topic / synopsis outputs daily, so a weekly pull
    // surfaced them up to a week late -- nightly keeps Scholars within a day of
    // the upstream scores. (spotlight stays weekly: it is a rotating showcase,
    // and it reads the already-persisted Impact, now refreshed nightly.)
    // Per-cadence step ids keep `Task${id}` unique
    // (otherwise the `Task${id}` construct id collides across machines).
    // (vivo-redirect is a manual cutover-prep tool, never a cadence step.)
    // ------------------------------------------------------------------
    const nightlySteps: ReadonlyArray<StepSpec> = [
      { id: "Ed", npmScript: "etl:ed", external: true, tier: "abort" },
      // #728 — ED delegated-admin importer. Reads Web Directory delegated-admin
      // tags over LDAP → per-unit `curator` UnitAdmin grants (fail-closed,
      // best-effort). external:true (needs the LDAP secret; routed to the LDAP
      // task def via LDAP_SCRIPTS above). MUST follow Ed: it needs the
      // Department/Division/Center rows etl:ed creates; unresolvable N-codes
      // are skipped-and-logged. tier:"continue" — a failure warns and proceeds;
      // it must NOT abort the nightly. Writes are enabled by
      // SELF_EDIT_ED_ADMINS_IMPORT="on" in baseEnvironment (else dry-run).
      { id: "EdAdmins", npmScript: "etl:ed:admins", external: true, tier: "continue" },
      // CTSC roster → the `ctsc` center (etl/ctsc-roster). After Ed so the
      // scholar set it links against is tonight's. tier:"continue": a missed
      // night leaves last night's roster, and the step refuses a short feed.
      { id: "CtscRoster", npmScript: "etl:ctsc-roster", external: true, tier: "continue" },
      // Ithaca ORCID plan, step 1 — Cornell Ithaca people as hidden scholar rows
      // (campus 'ithaca', status 'external'). After Ed: ED claims a row first when
      // someone joins WCM. Reads reciterdb, so the sources family. Writes only when
      // ITHACA_ROSTER is "on" (else logs counts). tier:"continue": no public data.
      { id: "IthacaRoster", npmScript: "etl:ithaca-roster", external: true, tier: "continue" },
      // #1679 — tier:"continue", NOT "abort". etl:reciter's source-volume guard
      // (lib/etl-guard.ts) REFUSES to write on a >20% source-row drop, so a
      // guard refusal leaves the publication table at its last-good rows —
      // stale, but coherent: the exact state the abort rationale calls
      // acceptable. Aborting here froze 15 downstream steps (COI, identity,
      // MeSH, retractions, search index, revalidate, integrity) for 3+ days in
      // prod when ReCiterDB #122 tripped the guard. "continue" still WARNS to
      // etl-failures (→ Teams) so the upstream loss is surfaced, then proceeds;
      // a rare true crash self-heals on the next good run.
      { id: "Reciter", npmScript: "etl:reciter", external: true, tier: "continue" },
      // PubMed competing-interest statements — same WCM-ReciterDB path as Reciter
      // (reads reporting_conflicts), so external:true and placed right after it.
      // Seeds publication_conflict_statement for the COI-gap source below.
      {
        id: "ReciterCoiStatements",
        npmScript: "etl:reciter:coi-statements",
        external: true,
        tier: "continue",
      },
      // Research security dashboard — reciterdb's watch-list screen joined to
      // current authorship → research_security_* (read by /edit/research-security
      // only). Same ReciterDB path as Reciter, so external:true and placed after
      // it. Writes only when RESEARCH_SECURITY_ETL is "on" (else reads nothing).
      // tier:"continue": a missed night, or the step refusing an empty or
      // implausibly small source, leaves last night's copy and warns.
      { id: "ResearchSecurity", npmScript: "etl:research-security", external: true, tier: "continue" },
      // RPM ORCID candidates (inferred + admin-entered) → orcid_candidate, read by
      // /edit/orcid-coverage only. Same ReciterDB path as Reciter, so external:true
      // and placed with it; tier:"continue" — a missed night just leaves last
      // night's mirror, and the step refuses to write on an empty read.
      { id: "OrcidCandidates", npmScript: "etl:orcid-candidates", external: true, tier: "continue" },
      // Open authorship_review rows per byline ORCID iD → orcid_open_authorship, read
      // by /edit/orcid-coverage only (counts per iD, no person). Same ReciterDB path,
      // so external:true, right after the candidates it is joined to. Read-only
      // against reciterdb, so no env flag. tier:"continue": it ends normally when
      // authorship_review.byline_orcid is absent or not granted, and refuses to
      // replace a non-empty table with an empty read; either way last night's rows
      // stay and the page hides them once they are 48 hours old.
      {
        id: "OrcidAuthorshipImpact",
        npmScript: "etl:orcid-authorship-impact",
        external: true,
        tier: "continue",
      },
      { id: "Asms", npmScript: "etl:asms", external: true, tier: "continue" },
      // #2906 — InfoEd runs in BOTH envs. It was excluded from staging on
      // 2026-06-22 for a CIDR overlap that only bit the per-env scholars-dev
      // peering design; the 06-30 shared-VPC decision replaced that design, and
      // staging's sources tasks now run in the same subnets as prod's, with the
      // same all-egress SG shape and the same InfoEd secret names.
      { id: "Infoed", npmScript: "etl:infoed", external: true, tier: "continue" },
      { id: "Coi", npmScript: "etl:coi", external: true, tier: "continue" },
      // COI-gap recommendations moved to the weekly machine (Paul, 2026-08-16,
      // see CoiGapWeekly below) — it reads SPS-DB only and computes against
      // whatever the Coi/ReciterCoiStatements steps above have already
      // written, so it never needed same-night freshness.
      // #608 mentoring source — moved from the weekly machine to nightly (operator
      // request) so grad-school mentoring chips refresh within a day. Reads its own
      // MSSQL credential (etl/jenzabar), external:true. Chips are ISR-only (not
      // indexed), so it only needs to precede the closing revalidate.
      { id: "JenzabarNightly", npmScript: "etl:jenzabar", external: true, tier: "continue" },
      // Research-area signals: queue eligible grant and trial TEXTS for
      // ReciterAI's area scoring (PutItem to the reciterai AREAINPUT partition,
      // EtlTaskRoleAreaSignalInputsPolicy) and stamp grant/clinical_trial rows
      // with their text key. After Infoed (tonight's grants) and BEFORE Dynamodb,
      // so ReciterAI's daily drain scores tonight's inputs today and the next
      // nightly's Dynamodb projects them. tier:"continue": a missed night only
      // delays new texts by a day; the ranking it feeds is flag-gated.
      { id: "AreaSignalInputs", npmScript: "etl:area-signal-inputs", external: true, tier: "continue" },
      // After the source ETLs (so a freshly matched publication is enriched the
      // same night) and before search:index (so the rebuilt index carries the
      // day's scores).
      { id: "Dynamodb", npmScript: "etl:dynamodb", external: true, tier: "abort" },
      // scholar.orcid → WCM Identity through the ReCiter engine API. Scholars is
      // the ORCID authority (2026-10, #3189): Identity is the downstream copy.
      // After Dynamodb (scholar rows exist) and BEFORE Identity, so the pull
      // below reads tonight's push as `unchanged` and files only a genuinely
      // different Identity iD as a candidate. On the reciter-api def
      // (RECITER_API_SCRIPTS) because it needs the ADMIN key, which no other
      // cadence step carries. Compare-then-write is what makes it safe to run
      // forever: the Institutional Client's rebuild still nulls Identity.orcid
      // nightly (IC #155), so this re-heals the wipe each morning until that fix
      // ships, then reads `equal`. tier:"continue" — a missed night leaves
      // Identity as the IC left it; the step itself throws on a dead API, so the
      // freshness row stays honest.
      { id: "OrcidPush", npmScript: "etl:orcid-push", external: true, tier: "continue" },
      // #918 — WCM Identity's iDs → `identity` candidates in orcid_candidate
      // (DynamoDB Scan, external:true). Never writes scholar.orcid (#3189).
      // After OrcidPush (see above).
      { id: "Identity", npmScript: "etl:identity", external: true, tier: "continue" },
      // Active scholars → reciterdb `scholar_active`, which Publication Manager
      // reads to make its ORCID field read-only. After OrcidPush, so
      // has_confirmed_orcid matches what Identity now holds. Writes in prod only
      // (both envs share one reciterdb); a dry run in staging. tier:"continue" —
      // a missed night leaves yesterday's set, and PM treats it as missing past 48 h.
      { id: "ScholarActiveExport", npmScript: "etl:scholar-active-export", external: true, tier: "continue" },
      // #794 — A2 canonical tools taxonomy → scholar_tool. Runs after Dynamodb
      // (whose scholar projection the cwid FK targets) and before SearchIndex.
      // external:true — reads s3://wcmc-reciterai-artifacts/tools/ via the task
      // role (no per-source secret). A no-op while SCHOLAR_TOOL_SOURCE=ddb;
      // the sole scholar_tool writer once flipped to s3.
      { id: "Tools", npmScript: "etl:scholar-tool", external: true, tier: "continue" },
      // #2051 part B — family_sensitivity_overlay (#801) and
      // family_suppression_overlay (#800) were on-demand only, so each env held
      // whatever the last manual run left behind and nothing kept staging/prod
      // in sync: prod's suppression overlay sat empty for an unknown period on
      // a surface whose entire purpose is controlling public visibility. Both
      // read a checked-in curated CSV (etl/family-sensitivity|suppression/
      // curated.csv) and write SPS-DB only via a SEED-SAFE reseed that never
      // touches a steward-owned row, so external:false, no per-source secret.
      // MUST follow Tools (etl:scholar-tool) -- the sole writer of
      // `scholar_family`, which suppression validates every curated label
      // against and both overlays join on the exact (supercategory,
      // family_label) string.
      {
        id: "FamilySensitivityNightly",
        npmScript: "etl:family-sensitivity",
        external: false,
        tier: "continue",
      },
      {
        id: "FamilySuppressionNightly",
        npmScript: "etl:family-suppression",
        external: false,
        tier: "continue",
      },
      {
        id: "MeshCoverageNightly",
        npmScript: "etl:mesh-coverage",
        external: false,
        tier: "continue",
      },
      // #1258 — curated + derived descriptor→topic anchors. SPS-DB only (reads
      // publication.mesh_terms × publication_topic), so external:false. Runs after
      // MeshCoverage (mesh_terms fresh) and Dynamodb (publication_topic fresh).
      // BOTH ENVS as of #2016. The staging-only exclusion is retired: the curated
      // anchors have soaked in the staging nightly since 2026-06-25 (#1283).
      //
      // Prod's MESH_ANCHOR_SCORE_MIN stays at "2" deliberately — see the env block
      // above. That is the second, INDEPENDENT gate: this change promotes the 143
      // CURATED rows only, and prod still derives zero. One variable at a time,
      // because the two populations answer different questions (a hand-reviewed
      // lay-term alias vs. a mined co-occurrence) and deserve separate verdicts.
      //
      // Promoting also REPAIRS prod rather than merely extending it. The loader is
      // a full replace, and prod currently holds 248 rows from a single on-demand
      // run on 2026-06-02: 8 curated (the CSV had exactly 8 rows that day) plus 240
      // derived from the v1 precision ratio, which fanned one descriptor onto up to
      // 7 topics. v2 (#1258) replaced that with a relevance-weighted share, so under
      // today's SCORE_MIN=2 no current run could reproduce those 240 rows — they are
      // unreachable state that nothing else will ever clean up. First prod run
      // deletes them and leaves 143 curated / 0 derived.
      {
        id: "MeshAnchorNightly",
        npmScript: "etl:mesh-anchors",
        external: false,
        tier: "continue",
      } as StepSpec,
      // #2093 part A — mesh_curated_alias held whatever the last on-demand
      // `etl:mesh-aliases` run left behind, per env, with nothing keeping the
      // two in sync (same failure class as #2051's family-sensitivity/
      // suppression gap). external:false — reads the checked-in curated CSV
      // and writes SPS-DB only, no per-source secret. No ordering dependency
      // on MeshCoverage/MeshAnchor (it doesn't read mesh_terms or
      // publication_topic); grouped here with the other curated-MeSH step.
      {
        id: "MeshAliasNightly",
        npmScript: "etl:mesh-aliases",
        external: false,
        tier: "continue",
      },
      // #604 -- stamp publication_type='Retraction' on PubMed-retracted originals
      // ReCiter hasn't re-fetched yet. MUST run after Reciter (whose upsert
      // overwrites publication_type from ReciterDB) and before SearchIndex (so
      // the rebuilt index reflects the stamp). Re-applying nightly is how an
      // un-retraction self-heals: Reciter restores the real type, then this step
      // simply no longer re-stamps the PMID. external:false -- it reads public
      // PubMed E-utilities (NAT egress), no per-source WCM secret.
      {
        id: "PubMedRetractions",
        npmScript: "etl:pubmed-retractions",
        external: false,
        tier: "continue",
      },
      // Media Highlights — parses the External Affairs "WCM in the News" digests
      // SES delivered to S3 (etl/news/clips.ts) into PENDING news_mention rows
      // for /edit/news-queue. external:false (S3 + SPS DB, no WCM secret);
      // continue-tier so a bad digest alarms this step, never the chain. Before
      // Sps-InboundMail is deployed (or any mail arrives) the run is a 0-row success.
      { id: "ClipsNightly", npmScript: "etl:news-clips", external: false, tier: "continue" },
      // News mentions — reads the WCM Newsroom feed for scholar mentions. Nightly
      // so new stories reach /edit/news-queue within a day (was weekly). No LDAP
      // (external:false), and tier:"continue" so a newsroom outage warns and
      // proceeds rather than aborting the chain. Incremental by default: it stops
      // after the first feed page that is fully ingested (a page or two per run);
      // a full backfill is an operator run with NEWS_BACKFILL=1. Before
      // SearchIndexNightly/RevalidateNightly so new mentions render the same night.
      { id: "NewsNightly", npmScript: "etl:news", external: false, tier: "continue" },
      // #2596 — materialize Scholar.rosterProminence/rosterLeadershipTier from
      // lib/api/prominence.ts. After Ed (titles), Infoed (PI grants) and
      // Dynamodb (scored pubs, h-index), whose outputs it scores. SPS-DB only,
      // so external:false. `continue`: a guard refusal leaves last night's
      // order in place (stale but coherent) and still warns via etl-failures.
      {
        id: "RosterProminenceNightly",
        npmScript: "etl:roster-prominence",
        external: false,
        tier: "continue",
      },
      // Avatar gate (lib/headshot.ts headshotUrl): the app emits no photo URL for
      // a scholar persisted has_headshot=false, so it never asks the directory
      // for a photo it knows is missing. This re-probes ONLY those rows nightly
      // (etl/headshot --missing) so a newly uploaded photo appears within about
      // a day. Same shape as the weekly HeadshotPresence step: public directory
      // over NAT egress, no credential, SPS-DB only. Placed BEFORE
      // SearchIndexNightly so the people index (which carries hasHeadshot) and
      // the revalidated pages pick up a flipped verdict the same night.
      // Center publication cancer relevance (etl/center-pub-relevance): scores new or
      // changed member pubs (default window: last calendar year onward; decided rows
      // are skipped by input hash) via rules + Sonnet 5.5, then fills PubMed author
      // affiliations for the collab matrix. Aurora + Bedrock + public EFetch, so
      // external:false. After Reciter (the pub load); `continue` keeps prior rows.
      { id: "CenterPubRelevanceNightly", npmScript: "etl:center-pub-relevance", external: false, tier: "continue" },
      // NCI 2A grant disease areas (etl/nci2a-grant-disease): Sonnet classifies each
      // report 2 award's own areas on the latest cycle, skipping rows whose input is
      // unchanged, so most nights ask nothing. Aurora + Bedrock only, so external:false.
      // `continue`: a missed night leaves last night's areas, still valid.
      { id: "Nci2aGrantDiseaseNightly", npmScript: "etl:nci2a-grant-disease", external: false, tier: "continue" },
      // Report 26's scoped row set (etl/translational-portfolio): rebuilds
      // translational_portfolio_author_pub from publication_author + publication
      // in one transaction, refusing an empty or >50% shrunk fill. After Reciter
      // (authorships) and Dynamodb (stages); SPS-DB only, so external:false.
      // `continue`: a missed night keeps last night's rows, still correct as of then.
      { id: "TranslationalPortfolioNightly", npmScript: "etl:translational-portfolio", external: false, tier: "continue" },
      { id: "HeadshotMissingNightly", npmScript: "etl:headshot:missing", external: false, tier: "continue" },
      { id: "SearchIndexNightly", npmScript: "search:index", external: false, tier: "abort" },
      { id: "RevalidateNightly", npmScript: "etl:revalidate", external: false, tier: "continue" },
      // Reliability-audit PR-5 — terminal volume gate. Reads etl_run
      // rowsProcessed history, spine-table floors, and live OpenSearch alias
      // doc-counts; a violation exits 1 -> Catch -> SNS so an implausible end
      // state pages instead of silently serving. Runs LAST so it validates
      // what the night actually published. external:false — SPS DB + in-VPC
      // OpenSearch only.
      { id: "IntegrityNightly", npmScript: "etl:integrity", external: false, tier: "abort" },
    ];
    const weeklySteps: ReadonlyArray<StepSpec> = [
      // PubMed systematic review flags (etl/pubmed-systematic-reviews) — asks PubMed
      // which corpus PMIDs its own systematic review filter matches and keeps that
      // set in pubmed_systematic_review. Public NCBI E-utilities over NAT egress and
      // the SPS database only, so external:false (not in SOURCES_SCRIPTS). One call
      // per 100 PMIDs across the whole corpus every week. `continue` — a miss leaves
      // last week's flags in place; its own guards abort before a bad write. FIRST on
      // purpose: it uses the NCBI key borrowed from ReCiter (NCBI_SHARED_API_KEY),
      // and 12:00 UTC is well clear of ReCiter's 17:30 UTC daily retrieval.
      {
        id: "PubMedSystematicReviewsWeekly",
        npmScript: "etl:pubmed-systematic-reviews",
        external: false,
        tier: "continue",
      },
      { id: "Completeness", npmScript: "etl:completeness", external: false, tier: "continue" },
      // Data Quality dashboard headshot signal (docs/data-quality-dashboard-spec.md).
      // Probes the PUBLIC WCM directory (`identityImageEndpoint`, which 404s when no
      // photo exists) per active scholar and persists has_headshot — the app can't
      // know presence otherwise (it derives the URL from the cwid, client-side).
      // Reads the directory over NAT egress with no credential (like etl:nsf), so
      // external:false; mutates SPS-DB only. Weekly cadence is plenty for a slow-
      // changing signal; incremental by default (re-probes never-checked + rows
      // older than HEADSHOT_STALE_DAYS = 13, `lib/headshot-presence.ts`). That
      // threshold is pinned ABOVE this rule's 7-day period on purpose (#2210):
      // at the previous 30 days each row was only re-probed every 30-37 days, so
      // a scholar who gained a photo stayed listed as missing for five weeks.
      // Measured cost of a full wave in prod (2026-07-06): 9,389 probes in 3m21s.
      { id: "HeadshotPresence", npmScript: "etl:headshot", external: false, tier: "continue" },
      // Regenerates cancer_taxonomy_descriptor from docs/cancer-taxonomy-ruleset.csv,
      // so a merged ruleset PR takes effect without a hand run. Otherwise it only
      // ran chained after the annual etl:mesh. Short-circuits (no write) when
      // neither the ruleset sha nor the MeSH release changed, so weekly is near-free.
      // BEFORE both consumers below. `continue`: on failure (an unresolved ruleset
      // row) they read last week's table, and freshness flags the source.
      { id: "CancerTaxonomyWeekly", npmScript: "etl:cancer-taxonomy", external: false, tier: "continue" },
      // Cancer Center collaboration-recommendations v2 Reports tab
      // (`/edit/reports/1`) — precomputes both axes (PubMed collaboration +
      // cancer-relevance) for every full-time faculty member against each
      // center with a program taxonomy. Aurora-only (no LDAP/WCM network
      // dependency), so external:false. `continue` — this is advisory data
      // for a review tab, not on the critical path any other step depends on.
      { id: "CancerCenterCollabReport", npmScript: "etl:cancer-center-collab-report", external: false, tier: "continue" },
      // Cancer Center disease-assignment curator UI (`CancerCenterDiseaseAssignment`,
      // #edit surfaces `CancerCenterDiseaseDecision` on top of it). Same shape as
      // CancerCenterCollabReport above: Aurora-only (reads cancer_taxonomy_descriptor
      // + the person rollup, no LDAP/WCM network dependency), so external:false.
      // Weekly matches this feature's current maturity -- no public consumer yet to
      // demand tighter freshness -- and `continue` so a failure here (or an unseeded
      // cancer_taxonomy_descriptor) never aborts the rest of the weekly chain.
      { id: "CancerCenterDiseaseAssignmentsWeekly", npmScript: "etl:cancer-center-disease-assignments", external: false, tier: "continue" },
      // COI-gap recommendations (Paul, 2026-08-16; was CoiGap on the nightly
      // machine — see the nightlySteps comment above). Aurora-only (disclosed
      // COI from the Coi step + PubMed statements from ReciterCoiStatements,
      // both nightly), so external:false. Computes against whatever the most
      // recent nightly already wrote; same-night freshness was never
      // load-bearing, so weekly is plenty. `continue` — zero candidates until
      // the WCM statement path is flowing must not abort the weekly chain.
      { id: "CoiGapWeekly", npmScript: "etl:coi-gap", external: false, tier: "continue" },
      // Faculty Review Tool self-reported mentees -> frt_mentee (etl/frt). FRT is
      // an annual review, but the read is ~30k rows, so weekly picks up a new
      // review year whenever it lands without a date to schedule around. Same
      // SQL Server + secret as etl:coi (sources def). `continue`: feeds /edit
      // suggestions and report 7 only.
      { id: "FrtWeekly", npmScript: "etl:frt", external: true, tier: "continue" },
      { id: "Spotlight", npmScript: "etl:spotlight", external: true, tier: "continue" },
      // Grant-enrichment sources (#608). They key off the `grant` table that
      // etl:infoed refreshes nightly; neither needs 24h freshness, so they batch
      // here weekly instead of weighting the nightly critical path. RePORTER +
      // NSF precede search:index so the funding index carries the refreshed
      // abstracts/keywords. Both are full-scan, not new-rows-only: RePORTER's
      // grant<->publication bridge and renewal-year applId/abstract updates accrue
      // to EXISTING grants, so a delta scan would miss them. RePORTER reads
      // ReciterDB (etl/reciter secret) and NSF hits the public NSF Awards API
      // (no credential -- NAT egress only, so external: false). (Jenzabar moved to
      // the nightly machine so mentoring chips refresh daily.)
      { id: "ReporterWeekly", npmScript: "etl:reporter", external: true, tier: "continue" },
      { id: "NsfWeekly", npmScript: "etl:nsf", external: false, tier: "continue" },
      // #658 -- the remaining grant/PI enrichers, completing the set. Both read
      // PUBLIC sources (Gates BMGF CSV; NIH RePORTER API) over NAT egress with no
      // credential -> external: false, no SecretsStack wiring. Gates (an NSF twin:
      // 90-day TTL + source-precedence guard) precedes search:index so its abstracts
      // are indexed; nih-profile feeds profile/grant deep-links, not the index.
      { id: "GatesWeekly", npmScript: "etl:gates", external: false, tier: "continue" },
      { id: "NihProfileWeekly", npmScript: "etl:nih-profile", external: false, tier: "continue" },
      // ORCID registry sweep (etl/orcid-registry) -> orcid_candidate. Reads the PUBLIC
      // pub.orcid.org API over NAT egress with no credential today (an ORCID client
      // token is optional and read from env when present), so external: false like
      // NSF/Gates; writes Aurora only (same mirror contract as etl:orcid-candidates,
      // which stays on the nightly + sources family for its reciterdb read). Weekly
      // because the registry moves slowly; `continue` because the only consumer is
      // the advisory /edit/orcid-coverage dashboard, never the public profile.
      { id: "OrcidRegistryWeekly", npmScript: "etl:orcid-registry", external: false, tier: "continue" },
      // NIH biosketches from InfoEd proposal PDFs (etl/infoed-biosketch) -> infoed_biosketch,
      // plus their email-attributed ORCID iDs -> orcid_candidate (source infoed_biosketch).
      // InfoEd credentials, so the sources family (SOURCES_SCRIPTS). Before
      // OrcidEvidenceWeekly so the new candidates are scored the same run. `continue`:
      // feeds /edit and the ORCID queue only, never the public profile.
      { id: "InfoedBiosketchWeekly", npmScript: "etl:infoed-biosketch", external: true, tier: "continue" },
      // Public MyNCBI bibliographies (etl/myncbi) for the URLs on scholars' own biosketches
      // -> myncbi_bibliography / myncbi_citation, for the bibliography-discrepancy report.
      // Right after InfoedBiosketchWeekly so a new URL is fetched the same run. Public
      // pages over NAT egress, no secret, so the base family (external: false). Each
      // scholar at most every 30 days, one request every 2s. `continue`: report data only.
      { id: "MyncbiWeekly", npmScript: "etl:myncbi", external: false, tier: "continue" },
      // ORCID invitation emails (etl/orcid-campaign): one invite per profile
      // holder who has not connected an iD, one reminder 30 days later, then
      // nothing. Reads and writes SPS-DB only and sends through SES with the
      // task role, so the base family (external: false). Dry run unless
      // ORCID_CAMPAIGN_SEND is on. `continue`: a failed send run must not stop
      // the weekly refresh, and the next run picks up whoever was missed.
      { id: "OrcidCampaignWeekly", npmScript: "etl:orcid-campaign", external: false, tier: "continue" },
      // ORCID candidate evidence (etl/orcid-evidence) -> orcid_candidate_evidence, the
      // bands /edit/orcid-queue reads, then the email auto-confirm (behind
      // ORCID_EMAIL_AUTOCONFIRM, off). Right after OrcidRegistryWeekly so it scores the
      // fresh candidates; one public /record per iD over NAT egress with no credential.
      // v2 also Scans the Identity table for each scholar's prior institutions through
      // the shared task role (the etl:identity grant), no secret. v2.1 resolves DOIs to
      // PMIDs on the public NCBI E-utilities (NAT egress, optional NCBI_API_KEY) and
      // reads each candidate work's ReCiter assertion from reciterdb person_article, so
      // it runs on the sources family (SOURCES_SCRIPTS) and is external: true. `continue`:
      // the queue is a librarian tool.
      { id: "OrcidEvidenceWeekly", npmScript: "etl:orcid-evidence", external: true, tier: "continue" },
      // Cross-campus duplicates (etl/identity-links) -> scholar_identity_link, read by
      // report 22: WCM scholars that are probably also a Cornell (Ithaca) person under a
      // NetID. Reads reciterdb (the Cornell roster and ORCID iDs), so the sources family
      // and external: true. Its "known" band needs scholar.netid, which the nightly Ed
      // step fills. `continue`: superuser report data only.
      { id: "IdentityLinksWeekly", npmScript: "etl:identity-links", external: true, tier: "continue" },
      // PR-7 — three ready-but-uncadenced sources, now scheduled weekly ahead of
      // search:index so their fresh rows are indexed. POPS reads the public
      // directory (no secret); reporter-grants + clinical-trials read ReciterDB
      // (external). Their entrypoints record etl_run via withEtlRun (freshness).
      // (reporter-grants rows only reach the funding index since #2285; before
      // that the funding build dropped every `reporter:` id, so this ordering
      // bought nothing for that source.)
      { id: "PopsWeekly", npmScript: "etl:pops", external: false, tier: "continue" },
      {
        id: "ReporterGrantsWeekly",
        npmScript: "etl:reporter-grants",
        external: true,
        tier: "continue",
      },
      {
        id: "ClinicalTrialsWeekly",
        npmScript: "etl:clinical-trials",
        external: true,
        tier: "continue",
      },
      // etl:clinical-trials full-replaces clinical_trial, which nulls every
      // trial's area_text_key; re-derive it now rather than leaving trials out
      // of the research-area ranking until the next nightly. Same script as the
      // nightly AreaSignalInputs step (idempotent: only new texts are queued).
      {
        id: "AreaSignalInputsWeekly",
        npmScript: "etl:area-signal-inputs",
        external: true,
        tier: "continue",
      },
      // Dataset deposits — direct path (reads reciterdb.dataset_deposit), not the
      // export/import bridge; #2337 decided this once the ClinicalTrialsWeekly step
      // above already proved in-VPC reciterdb reachability in both envs. Weekly, not
      // nightly: the upstream source is a manually-run compliance pipeline, not a
      // daily feed. `continue` — a source outage or reciterdb hiccup must never abort
      // the weekly chain. Records an etl_run row via withEtlRun("DataSharing", ...)
      // for freshness tracking (lib/etl/freshness-policy.ts).
      {
        id: "DataSharingWeekly",
        npmScript: "etl:data-sharing",
        external: true,
        tier: "continue",
      },
      // #3348 — mentoring co-pub + cited-by bridge refresh, previously run only
      // by hand. Exports from reciterdb (in-VPC, same path as DataSharingWeekly)
      // to env-scoped S3 keys, then runs the five bridge importers, each of which
      // records its own etl_run row for freshness (lib/etl/freshness-policy.ts).
      // `continue` — a reciterdb hiccup leaves last week's tables in place and
      // must never abort the weekly chain.
      {
        id: "MentoringBridgeWeekly",
        npmScript: "etl:mentoring:refresh",
        external: true,
        tier: "continue",
      },
      // Journal Impact Factor lookup, mirrored from reciterdb's
      // `journal_impact_alternative` (Web-of-Science journal-level metrics;
      // 21,800 rows as of 2026-08-12) for `/edit/reports/3` ("Publications").
      // Direct read (external:true, needs the same EtlSecretReciter as
      // DataSharingWeekly above -- no bridge, #2337 already proved in-VPC
      // reciterdb reachability for a direct step). `continue` -- this is
      // enrichment data for a review report, not on the critical path any
      // other step depends on; a reciterdb hiccup here must not abort the
      // weekly chain. Full-replace every run (a JCR-release snapshot, not an
      // accreted history); its own volume guard (floor 15,000) aborts the
      // step itself rather than truncating the table on a bad read.
      {
        id: "JournalImpactFactorWeekly",
        npmScript: "etl:journal-impact-factor",
        external: true,
        tier: "continue",
      },
      // CTL available technologies. Reads innovation.weill.cornell.edu — a PUBLIC
      // site over NAT egress with no credential, so `external: false` (an NSF/Gates
      // twin, not a ReciterDB/WCM-network source). Weekly, not nightly: CTL's
      // portfolio changes a few times a year, and the entrypoint short-circuits to
      // a no-op write when the scrape matches the table. `continue` — a CTL outage
      // or markup change must never abort the chain; its volume guard aborts the
      // step itself rather than blanking the section.
      { id: "TechnologyWeekly", npmScript: "etl:technologies", external: false, tier: "continue" },
      // Research Dean funding digest — submits new digest links to the ReciterAI
      // SUBMISSION queue (etl/opportunities/funding-digest.ts); ReciterAI's daily
      // drain scores them. Prod submits; staging is a logged dry run (the queue
      // table is shared). external:false (S3 + DynamoDB), continue-tier.
      { id: "FundingDigestWeekly", npmScript: "etl:funding-digest", external: false, tier: "continue" },
      // Fundable work (etl/fundable-work) — OpenAlex WCM conference abstracts + preprints,
      // Sonnet 5.5-scored for private-funding potential -> fundable_work. Public API + Bedrock,
      // plus reciterdb for author attribution, so external:true (the Reciter secret);
      // continue-tier (a miss only delays new scores a week).
      { id: "FundableWorkWeekly", npmScript: "etl:fundable-work", external: true, tier: "continue" },
      // Guideline and policy citations (etl/policy-citations) — which guidelines,
      // consensus statements, systematic reviews and health-authority documents cite
      // our publications. Reads citation links from reciterdb, so external:true (the
      // Reciter secret), plus public NCBI E-utilities over NAT egress. Its Bookshelf
      // lookup works through the corpus on a 30-minute budget (BOOKSHELF_BUDGET_MIN in
      // etl/policy-citations/index.ts), so the step runs about 40 minutes every week by design.
      // `continue` — writes only add rows, so a miss just delays new citations a week.
      { id: "PolicyCitationsWeekly", npmScript: "etl:policy-citations", external: true, tier: "continue" },
      // Clinical citations (etl/clinical-citations) — the clinical articles (iCite's
      // flag) citing our publications. Reads the links from reciterdb, so external:true
      // (the Reciter secret), plus PubMed ESummary over NAT egress for citing articles
      // not stored yet, on a 30-minute budget (FETCH_BUDGET_MIN in
      // etl/clinical-citations/index.ts). After PolicyCitationsWeekly: the two share
      // PubMed documents, and an article that step stores as a guideline or review is
      // not stored again as clinical. `continue` — writes only add rows, so a miss just
      // delays new citations a week.
      { id: "ClinicalCitationsWeekly", npmScript: "etl:clinical-citations", external: true, tier: "continue" },
      // Patent citations (etl/patent-citations/refresh.ts) — rebuilds the Reliance on
      // Science extract against this env's publication list and loads it, pruning links a
      // new release drops (behind the 20% guards). Zenodo + the USPTO portal (key below)
      // + OpenAlex over NAT egress, source files cached under scratch-input/patent-
      // citations/ in the curation-backup bucket (read: scratch-input/*, write: grantPut).
      // About 4.5 GB of files on the task's disk and 4.5 GB of memory; a few minutes
      // after the first run's downloads. `continue` — a miss leaves last week's links.
      { id: "PatentCitationsWeekly", npmScript: "etl:patent-citations:refresh", external: false, tier: "continue" },
      // Citation links (etl/citation-links) — which Scholars publications cite which,
      // into publication_citation. Reads analysis_nih_cites from reciterdb, so
      // external:true (the Reciter secret); no other egress. `continue` — writes only
      // add rows, so a miss just delays new links a week.
      { id: "CitationLinksWeekly", npmScript: "etl:citation-links", external: true, tier: "continue" },
      { id: "SearchIndexWeekly", npmScript: "search:index", external: false, tier: "abort" },
      { id: "RevalidateWeekly", npmScript: "etl:revalidate", external: false, tier: "continue" },
      // Terminal volume gate — see IntegrityNightly above.
      { id: "IntegrityWeekly", npmScript: "etl:integrity", external: false, tier: "abort" },
    ];
    const annualSteps: ReadonlyArray<StepSpec> = [
      { id: "Hierarchy", npmScript: "etl:hierarchy", external: true },
    ];

    // Annual machine appends a manual-approval gate after the hierarchy
    // step. The gate is an SnsPublish with waitForTaskToken: an operator
    // monitors `etl-failures-${env}` (or the topic forwarded to PagerDuty
    // by B23) and runs `aws stepfunctions send-task-success --task-token
    // <t>` from the runbook before the state machine continues.
    const approvalGate = new tasks.SnsPublish(this, "AnnualApprovalGate", {
      topic: this.failureTopic,
      integrationPattern: sfn.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      subject: `SPS annual ETL ${env} -- manual approval required`,
      message: sfn.TaskInput.fromObject({
        env,
        action: "approve-annual-hierarchy",
        taskToken: sfn.JsonPath.taskToken,
        runbook: "docs/PRODUCTION_ADDENDUM.md § EtlStack annual approval",
      }),
      // 7 day cap on the approval window -- if no one approves in a week
      // the execution fails and pages.
      taskTimeout: sfn.Timeout.duration(Duration.days(7)),
      // #2191 -- same reason as buildStep/buildNotify: this state sits between
      // the steps and the Outcome check, so letting the operator's
      // send-task-success payload replace `$` would erase `$.error`. Inert
      // today (annualSteps is a single legacy-tier step, which stops at its own
      // Fail), but it would silently un-fix this bug the day a continue-tier
      // step is added to the annual chain.
      resultPath: sfn.JsonPath.DISCARD,
    });
    approvalGate.addCatch(
      new tasks.SnsPublish(this, "NotifyAnnualApprovalGate", {
        topic: this.failureTopic,
        subject: `SPS annual ETL ${env} -- approval gate failed/timed out`,
        message: sfn.TaskInput.fromObject({ env, step: "AnnualApprovalGate" }),
        // Inert -- this one runs straight into a Fail. Discarding anyway keeps
        // #2191's rule free of exceptions: no Task state overwrites `$`.
        resultPath: sfn.JsonPath.DISCARD,
      }).next(new sfn.Fail(this, "FailAnnualApprovalGate", { cause: "approval gate failed" })),
      { errors: ["States.ALL"], resultPath: "$.error" },
    );

    this.nightlyStateMachine = buildStateMachine("NightlyStateMachine", "nightly", nightlySteps);
    this.weeklyStateMachine = buildStateMachine("WeeklyStateMachine", "weekly", weeklySteps);
    this.annualStateMachine = buildStateMachine(
      "AnnualStateMachine",
      "annual",
      annualSteps,
      approvalGate,
      // #2303 -- the default 24h machine timeout would TIMED_OUT (no Catch
      // runs) long before AnnualApprovalGate's own 7-day taskTimeout and its
      // working Catch/notify ever got a chance to fire. Worst case here is the
      // Hierarchy step's retry budget (buildStep: 3 attempts x 4h taskTimeout
      // plus 2 backoff intervals =~ 12h) THEN up to 7 more days waiting on
      // approval -- ~7.5 days. 9 days clears that with margin while still
      // being a real backstop, not effectively infinite.
      Duration.days(9),
    );

    // #595 — data-freshness heartbeat. A single step (`etl:freshness`) reads
    // the `etl_run` audit table and exits non-zero when any tracked source's
    // last SUCCESS is older than its cadence SLA. Runs on its OWN schedule
    // (independent of the cadence machines) so it detects "green-but-stale":
    // an execution that reported success while a source's data did not refresh,
    // or a source quietly dropped from the cadence — neither of which the
    // ExecutionsFailed/ExecutionsStarted alarms below can see. A non-zero exit
    // surfaces via the existing per-machine status alarm (added to `cadences`
    // below) -> failureTopic -> on-call relay. external: false — it reads only
    // the in-VPC Aurora (DATABASE_URL), no WCM source, so it stays green even
    // when the WCM-dependent cadence steps cannot reach their sources.
    const freshnessSteps: ReadonlyArray<StepSpec> = [
      { id: "Freshness", npmScript: "etl:freshness", external: false },
    ];
    this.heartbeatStateMachine = buildStateMachine(
      "HeartbeatStateMachine",
      "heartbeat",
      freshnessSteps,
    );
    // #538 — weekly feedback digest. One step (`etl:feedback-digest`) reads the
    // new `feedback_submission` rows since its last successful run and emails
    // the aggregates + verbatims to FEEDBACK_DIGEST_RECIPIENT (SES grant +
    // env above). A send failure exits non-zero -> the status alarm below.
    // external: false — Aurora + SES only, no WCM source.
    const feedbackDigestMachine = buildStateMachine(
      "FeedbackDigestStateMachine",
      "feedback-digest",
      [{ id: "FeedbackDigest", npmScript: "etl:feedback-digest", external: false }],
    );
    // #2196 -- an override naming no graded step would ack nothing while the
    // test (or operator) believed it did. Every graded machine is built above.
    const unusedAckOverrides = Object.keys(ackOverrides).filter((id) => !ackOverridesUsed.has(id));
    if (unusedAckOverrides.length > 0) {
      throw new Error(
        `#2196: stepAckOverrides names unknown step(s): ${unusedAckOverrides.join(", ")}`,
      );
    }

    // ------------------------------------------------------------------
    // EventBridge schedules (D7). Per-env `etlSchedulesEnabled` flips the
    // rule's `Enabled` flag at deploy time -- staging ships enabled, prod
    // ships disabled so the first deploy never auto-starts an execution
    // before the runbook is reviewed.
    // ------------------------------------------------------------------
    const buildSchedule = (
      ruleId: string,
      cadenceName: string,
      cron: events.Schedule,
      stateMachine: sfn.StateMachine,
    ): events.Rule => {
      const rule = new events.Rule(this, ruleId, {
        ruleName: `sps-etl-${cadenceName}-${env}`,
        description: `SPS ETL ${cadenceName} cadence (${env}). D7.`,
        schedule: cron,
        enabled: envConfig.etlSchedulesEnabled,
      });
      rule.addTarget(
        new eventsTargets.SfnStateMachine(stateMachine, {
          // Empty input -> the isPresent-guarded Choice (buildStateMachine)
          // falls through to step[0]. The guard is load-bearing: without it
          // Step Functions raises `Invalid path '$.startFrom'` on this `{}`.
          input: events.RuleTargetInput.fromObject({}),
        }),
      );
      return rule;
    };

    buildSchedule(
      "NightlyScheduleRule",
      "nightly",
      // Staging starts 45 min after prod so the two InfoEd steps (~30 min into
      // each run, ~5-8 min long) never query the same InfoEd server at once
      // (#2906). Still >4h clear of the Sunday 12:00 weekly (see below).
      events.Schedule.expression(
        envConfig.envName === "staging" ? "cron(45 7 * * ? *)" : "cron(0 7 * * ? *)",
      ),
      this.nightlyStateMachine,
    );
    buildSchedule(
      "WeeklyScheduleRule",
      "weekly",
      // PR-7 — moved 08:00 -> 12:00 UTC. With the per-attempt task timeout cut
      // to 4h, this 5h gap after the 07:00 nightly makes a nightly/weekly
      // collision (both rebuild the same tables) impossible without a wait-loop.
      events.Schedule.expression("cron(0 12 ? * SUN *)"),
      this.weeklyStateMachine,
    );
    buildSchedule(
      "AnnualScheduleRule",
      "annual",
      events.Schedule.expression("cron(0 9 1 7 ? *)"),
      this.annualStateMachine,
    );
    // #595 — heartbeat runs daily at 13:00 UTC, ~6h after the nightly window
    // (07:00) and after the Sunday weekly (12:00), so a failed or missed
    // overnight cadence shows up as staleness the same day. Gated on the same
    // `etlSchedulesEnabled` flag as the cadences: where cadences are disabled
    // (prod pre-launch) there is no fresh data to expect, so the heartbeat
    // would only false-alarm; it activates with the cadences at launch.
    buildSchedule(
      "HeartbeatScheduleRule",
      "heartbeat",
      events.Schedule.expression("cron(0 13 * * ? *)"),
      this.heartbeatStateMachine,
    );
    // #538 — Mondays 14:00 UTC = 09:00 EST / 10:00 EDT (EventBridge rules are
    // UTC-only). Same `etlSchedulesEnabled` gate as everything above.
    buildSchedule(
      "FeedbackDigestScheduleRule",
      "feedback-digest",
      events.Schedule.expression("cron(0 14 ? * MON *)"),
      feedbackDigestMachine,
    );

    // ------------------------------------------------------------------
    // CloudWatch alarms (D4). One status alarm per state machine (5: nightly,
    // weekly, annual, heartbeat, feedback-digest) plus a cadence alarm for the
    // sub-annual machines (nightly + weekly + heartbeat + feedback-digest = 4),
    // nine total. (#595 added the heartbeat machine + its two alarms; #538 the
    // feedback-digest machine + its two.)
    //
    // - **Status alarm** -- unsuccessful terminations, sum > 0 over one period
    //   at the cadence interval. Catches every failed execution including
    //   ones that crash before the per-step Catch block runs. Created for
    //   all three machines. "Unsuccessful" is ExecutionsFailed PLUS
    //   ExecutionsTimedOut PLUS ExecutionsAborted -- see `unsuccessfulMetric`
    //   below for why the first of those three is not enough on its own.
    // - **Cadence alarm** -- ExecutionsStarted sum < 1 over `cadenceWindow`.
    //   Catches EventBridge-rule disable / IAM gap / etc.
    //   `treatMissingData: BREACHING` so a total absence of metric data
    //   alarms (rather than the AWS default of NotBreaching which would
    //   silently miss this).
    //
    //   **Deploy-only constraint (CloudWatch):** for alarms whose period is
    //   >= 1h, `EvaluationPeriods * Period` must be <= 604800s (one week).
    //   `cdk synth` and the cdk-assertions snapshots do NOT catch this --
    //   only the CloudFormation create does (it rolled back staging once).
    //   So the weekly window is capped at exactly 7 days, and the **annual
    //   machine gets no cadence alarm**: a yearly "no execution started"
    //   window can't be expressed, and a 7-day window would false-alarm ~51
    //   weeks a year. The annual run is operator-triggered behind a manual
    //   approval gate, so a missed cadence is caught by the calendar/runbook;
    //   its status alarm still covers execution failures. A synth-time guard
    //   in the tests asserts the <=604800 product for every alarm.
    // ------------------------------------------------------------------
    const alarmAction = new cloudwatchActions.SnsAction(this.failureTopic);
    /**
     * Every way a state machine can end WITHOUT succeeding, as one metric:
     * ExecutionsFailed + ExecutionsTimedOut + ExecutionsAborted.
     *
     * ExecutionsFailed alone -- what every status alarm here used to watch --
     * covers only one of the three unsuccessful terminal states, and it is the
     * one that already notifies by another route (a Catch publishes to
     * etl-failures before the Fail state runs). The other two are silent:
     *
     * - TIMED_OUT. A machine that hits its own `timeout:` is terminated by
     *   Step Functions; NO Catch runs, so nothing publishes to etl-failures
     *   and ExecutionsFailed stays at zero. The run vanishes. This is not
     *   hypothetical on the short-lived machines: a per-task retry budget
     *   that exceeds the machine timeout converts a failure that would have
     *   notified into one that does not -- #2286 fixed exactly that on
     *   reconcile/cdn-reconcile, which now cap it at 2 attempts x 4 min =
     *   510s worst case, under the 900s/15 min cap.
     * - ABORTED. An operator StopExecution, and the "did someone stop the
     *   nightly and forget?" question is exactly the one worth asking.
     *
     * Summing with `+` rather than one alarm per metric keeps the alarm count
     * (and the notification count for a single bad run) unchanged. The
     * arithmetic is safe on these sparse metrics: CloudWatch metric math
     * treats a MISSING value in a time series as 0 for the arithmetic
     * operators, so a period in which only ExecutionsTimedOut reported still
     * sums to that value. A period in which none of the three reported stays
     * empty, and `treatMissingData` decides -- same as today.
     */
    const unsuccessfulMetric = (
      dimensionsMap: Record<string, string>,
      period: Duration,
    ): cloudwatch.IMetric => {
      const outcome = (metricName: string): cloudwatch.Metric =>
        new cloudwatch.Metric({
          namespace: "AWS/States",
          metricName,
          statistic: cloudwatch.Stats.SUM,
          period,
          dimensionsMap,
        });
      return new cloudwatch.MathExpression({
        expression: "failed + timedOut + aborted",
        usingMetrics: {
          failed: outcome("ExecutionsFailed"),
          timedOut: outcome("ExecutionsTimedOut"),
          aborted: outcome("ExecutionsAborted"),
        },
        period,
      });
    };
    interface CadenceArgs {
      readonly id: string;
      readonly cadenceLabel: string;
      readonly stateMachine: sfn.StateMachine;
      /**
       * Trailing window for the cadence alarm (ExecutionsStarted Sum < 1 over
       * this window => cadence missed). Must keep `1 * window <= 604800s` per
       * the CloudWatch constraint above. Omitted => no cadence alarm.
       */
      readonly cadenceWindow?: Duration;
      /**
       * Period for the ExecutionsFailed status alarm. Defaults to 1h, which
       * suits a machine that runs many times a day. A machine that runs ONCE a
       * day needs its period widened to the run interval — otherwise the alarm
       * clears a few hours after each fire and re-fires on the next run, turning
       * one continuous condition into one notification per day. Must keep
       * `evaluationPeriods * period <= 604800s` per the constraint above.
       */
      readonly statusPeriod?: Duration;
      /**
       * Override for the shared status-alarm description below. The shared
       * string is written for a CADENCE machine: it talks about a multi-step
       * run that failed part-way, tells the reader to find the step marked red,
       * and reassures them the site keeps serving the last good data.
       *
       * The #595 heartbeat is none of those things. It is a SINGLE-step monitor
       * (`freshnessSteps` is one entry), it goes red because `etl:freshness`
       * exited 1 -- a data source is past its SLA -- not because a run failed to
       * finish, and telling the reader to re-run it by hand invites re-running a
       * check that will report exactly the same thing. Omitted => shared string.
       */
      readonly statusDescription?: string;
      /**
       * #2190 -- ceiling on how long one execution may take. A step can creep
       * from healthy to its own timeout with nothing watching: prod InfoEd went
       * ~500s -> 2,400,000ms ETIMEOUT and the only signal was the failure
       * itself, a day late (#2189/#2191).
       *
       * `ExecutionTime` is a whole-run proxy, deliberately: it needs no new
       * instrumentation and it would have caught the real incident (the nightly
       * ran 3.28h against a 1.27h median). It will NOT catch one step creeping
       * inside an otherwise stable total -- that needs per-step durations off
       * the ETL logs, which is the rest of #2190.
       *
       * Thresholds are set from 120 days of prod `ExecutionTime`, at roughly
       * 2x median / well clear of p90, so ordinary variation stays quiet.
       * Omitted => no duration alarm.
       */
      readonly maxDuration?: Duration;
    }
    const cadences: ReadonlyArray<CadenceArgs> = [
      {
        id: "Nightly",
        cadenceLabel: "nightly",
        // 25 % grace on top of 24h; 108000s <= 604800s.
        cadenceWindow: Duration.hours(30),
        // prod 120d: median 1.27h, p90 1.55h. The 2026-08-05 InfoEd run took
        // 3.28h (3 x ~2427s ETIMEOUT inside a continue-tier step).
        maxDuration: Duration.minutes(150),
        stateMachine: this.nightlyStateMachine,
      },
      {
        id: "Weekly",
        cadenceLabel: "weekly",
        // Capped at the CloudWatch max (7d = 604800s); the 7-day cadence
        // leaves no room for grace within the limit.
        cadenceWindow: Duration.days(7),
        // The five prod runs to 2026-11-22 took 4.9h to 5.3h (2.6h to 3.1h
        // before 2026-10-25). PolicyCitationsWeekly adds about 2h on top: its
        // Bookshelf pass covers every paper each run (BOOKSHELF_BUDGET_MIN).
        // ClinicalCitationsWeekly adds at most its 30-minute PubMed budget
        // (FETCH_BUDGET_MIN) plus the link read. CitationLinksWeekly is one more
        // read of the same links plus inserts that skip what is stored.
        maxDuration: Duration.hours(8),
        stateMachine: this.weeklyStateMachine,
      },
      {
        id: "Annual",
        cadenceLabel: "annual",
        // No cadence alarm -- see the deploy-only-constraint note above.
        // No DURATION alarm either, and not by omission: the annual machine
        // sits on a WAIT_FOR_TASK_TOKEN approval gate with a 7-day timeout, so
        // its ExecutionTime measures how fast a human answered, not how long
        // the work took. The one recorded run is 6.86h for that reason.
        // Alarming on it would page for a slow approver.
        stateMachine: this.annualStateMachine,
      },
      {
        // #595 heartbeat. Status alarm: a non-zero `etl:freshness` exit
        // (>=1 stale source) trips it -> failureTopic -> relay -> Teams.
        // Cadence alarm: 30h window (daily + 25% grace, 108000s <= 604800s)
        // catches the heartbeat itself going dark so the monitor can't fail
        // silently.
        id: "Heartbeat",
        cadenceLabel: "heartbeat",
        cadenceWindow: Duration.hours(30),
        // The heartbeat emits ExecutionsFailed once a day, so the default 1h
        // status period made the alarm clear ~3h after every fire and re-fire
        // the next morning: ONE continuous stale-source condition produced 8
        // OK->ALARM transitions per env over 14 days (16 across both envs).
        // A 24h period holds ALARM across consecutive failing days and collapses
        // those 8 notifications into 1. 1 * 86400 <= 604800, so the deploy-only
        // constraint above still holds. Cost is detection latency, which is
        // irrelevant here — a daily job cannot fail faster than daily, and the
        // cadence alarm (30h) still owns "the heartbeat itself went dark".
        statusPeriod: Duration.days(1),
        // The shared status description below is wrong in every clause for this
        // machine -- see `statusDescription` on CadenceArgs. This one names the
        // real symptom (a source past its SLA), points at the log lines that
        // identify it, and says plainly that re-running the check fixes nothing.
        statusDescription: `SPS ETL freshness check (${env}) -- one or more data sources have not refreshed within their deadline. Nothing crashed: this is the monitor that watches the other jobs. Next: open the latest execution of scholars-heartbeat-${env} and read its log. The line starting "[freshness] FAIL" lists every stale source with its age and its deadline, and the "[freshness] STALE" lines above it give the per-source detail. The fix belongs to the ETL step that feeds the named source; re-running this check changes nothing, it will just report the same sources again.`,
        // prod 120d: median 0.09h (~5.4 min), max 0.10h. A freshness check that
        // suddenly takes 30 min is wedged on the DB, not slow.
        maxDuration: Duration.minutes(30),
        stateMachine: this.heartbeatStateMachine,
      },
      {
        // #538 weekly feedback digest, treated like the heartbeat: a failed
        // send pages (status), and the job going dark pages (cadence). Weekly,
        // so the status period is the run interval (one notification per
        // failing week, not one that clears and re-fires) and the cadence
        // window is the CloudWatch max; both 1 * 604800 <= 604800. No duration
        // alarm: it is one SELECT and one email.
        id: "FeedbackDigest",
        cadenceLabel: "feedback-digest",
        cadenceWindow: Duration.days(7),
        statusPeriod: Duration.days(7),
        statusDescription: `SPS weekly feedback digest (${env}) -- the email was not sent. Nothing else is affected: feedback is still being collected, and the next successful run covers every submission since the last digest that went out, so no week is lost. Next: open the latest execution of scholars-feedback-digest-${env} and read the "[feedback-digest]" log lines (an SES rejection usually means the sender identity or the SES sandbox; a rejected address means fixing /sps/${env}/etl/feedback-digest-recipient and redeploying Sps-Etl-${env}).`,
        stateMachine: feedbackDigestMachine,
      },
    ];
    for (const c of cadences) {
      const dimensions = {
        StateMachineArn: c.stateMachine.stateMachineArn,
      };
      const statusAlarm = new cloudwatch.Alarm(this, `${c.id}StatusAlarm`, {
        alarmName: `sps-etl-${c.cadenceLabel}-status-${env}`,
        alarmDescription:
          c.statusDescription ??
          `SPS ETL ${c.cadenceLabel} (${env}) -- the run did not finish successfully: it failed, ran out of time, or was stopped. Next: open the Step Functions execution for scholars-${c.cadenceLabel}-${env}, find the step marked red, and read that step's logs. The website stays up and keeps showing the data from the last good run; it just stops getting newer. Nothing retries on its own before the next scheduled ${c.cadenceLabel} run, so a run that must not wait has to be started by hand.`,
        metric: unsuccessfulMetric(dimensions, c.statusPeriod ?? Duration.hours(1)),
        evaluationPeriods: 1,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      statusAlarm.addAlarmAction(alarmAction);
      // #2190 -- margin alarm. The status alarm only speaks once a step has
      // already failed; this one speaks while there is still headroom.
      if (c.maxDuration !== undefined) {
        const durationMetric = new cloudwatch.Metric({
          namespace: "AWS/States",
          // NOTE: ExecutionTime is MILLISECONDS, so the threshold is too.
          metricName: "ExecutionTime",
          // MAXIMUM, not Average: one slow run inside a period is the whole
          // point, and averaging it against fast runs would hide it.
          statistic: cloudwatch.Stats.MAXIMUM,
          // 1h regardless of statusPeriod. The metric is emitted once, when an
          // execution ends, so a short period + NOT_BREACHING yields exactly
          // one notification per slow run rather than a sticky alarm. 1 * 3600
          // <= 604800, so the deploy-only constraint above holds.
          period: Duration.hours(1),
          dimensionsMap: dimensions,
        });
        const durationAlarm = new cloudwatch.Alarm(this, `${c.id}DurationAlarm`, {
          alarmName: `sps-etl-${c.cadenceLabel}-duration-${env}`,
          alarmDescription: `SPS ETL ${c.cadenceLabel} (${env}) -- execution ran longer than ${c.maxDuration.toHumanString()}. Next: compare per-step elapsed in the ETL logs against the previous run; a step approaching its own timeout fails hard and silently once it crosses (#2189). Nothing is broken yet -- this is the margin warning.`,
          metric: durationMetric,
          evaluationPeriods: 1,
          threshold: c.maxDuration.toMilliseconds(),
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        });
        durationAlarm.addAlarmAction(alarmAction);
      }
      if (c.cadenceWindow !== undefined) {
        const startedMetric = new cloudwatch.Metric({
          namespace: "AWS/States",
          metricName: "ExecutionsStarted",
          statistic: cloudwatch.Stats.SUM,
          period: c.cadenceWindow,
          dimensionsMap: dimensions,
        });
        const cadenceAlarm = new cloudwatch.Alarm(this, `${c.id}CadenceAlarm`, {
          alarmName: `sps-etl-${c.cadenceLabel}-cadence-${env}`,
          alarmDescription: `SPS ETL ${c.cadenceLabel} (${env}) -- cadence missed (no execution started in period). Next: confirm the EventBridge schedule is enabled and the state-machine IAM is intact; the job never started.`,
          metric: startedMetric,
          evaluationPeriods: 1,
          threshold: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.BREACHING,
        });
        cadenceAlarm.addAlarmAction(alarmAction);
      }
    }

    // ------------------------------------------------------------------
    // Phase 0a -- opportunity corpus freshness (upstream data-liveness, not
    // run health). Every alarm above watches whether a RUN succeeded; none of
    // them can see a corpus that froze UPSTREAM: nightly Block 7 re-upserts
    // whatever the GRANT# store holds and "succeeds" even when nothing new
    // has been ingested for weeks (observed: 6+ weeks frozen, zero alarms).
    // etl:dynamodb now emits `SPS/ETL` / `OpportunityCorpusIngestAgeDays`
    // (dims {Env}) after the projection -- corpus-wide age in days of the
    // newest `ingested_at` across all sources (the per-{Env,Source} series is
    // for dashboards only; no alarm per source). >=21 days means three weeks
    // with no new opportunity anywhere: upstream producer is stuck.
    //
    // NOTE: this alarm is expected to be BORN RED on first deploy -- the
    // corpus is already >21d stale, which is exactly the incident it exists
    // to surface, not a misconfiguration.
    //
    // TreatMissingData NOT_BREACHING on purpose: if the nightly stops running
    // (so no datapoints arrive), the nightly status/cadence alarms above
    // already page -- missing data here must not double-page the same outage.
    // 1 * 86400s <= 604800s, so the deploy-only evaluation-window constraint
    // above holds.
    // ------------------------------------------------------------------
    const opportunityFreshnessAlarm = new cloudwatch.Alarm(this, "OpportunityFreshnessAlarm", {
      alarmName: `sps-etl-opportunity-freshness-${env}`,
      alarmDescription: `SPS opportunity corpus (${env}) -- no source has ingested a new funding opportunity in >=21 days. Nothing crashed: the nightly ETL is still projecting the GRANT# store, but the store itself has stopped receiving fresh opportunities upstream. Next: check the upstream pipeline_grants producer and its sources; re-running the SPS ETL changes nothing, it will re-project the same frozen corpus. The per-source series (SPS/ETL OpportunityCorpusIngestAgeDays, dims Env+Source) shows which sources are stale.`,
      metric: new cloudwatch.Metric({
        namespace: "SPS/ETL",
        metricName: "OpportunityCorpusIngestAgeDays",
        statistic: cloudwatch.Stats.MAXIMUM,
        period: Duration.days(1),
        dimensionsMap: { Env: env },
      }),
      evaluationPeriods: 1,
      threshold: 21,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    opportunityFreshnessAlarm.addAlarmAction(alarmAction);

    // ------------------------------------------------------------------
    // ADR-005 layer-3 reconcilers (#393 search index, #353 CDN) run as
    // always-on single-task ECS services, not a rate(5 min) Step Functions
    // RunTask each (#3248 follow-up). Every RunTask created and deleted an ENI,
    // which AWS Config recorded along with its subnet / SG / VPC: ~1,150
    // short-lived tasks a day across both envs were most of the account's
    // Config bill. A service keeps one ENI for its lifetime.
    //
    // The container wraps the unchanged one-shot worker in a shell loop, so
    // each pass is still its own process (withEtlRun / processStartedAt
    // semantics hold) and its exit code still means pass/fail. As under Step
    // Functions, each attempt is capped at 4 min (`timeout 240`, so a hung
    // worker can't stall the loop for good) and a failed attempt is retried
    // once after 30s before the pass counts as failed. Sleeping 240s
    // after a pass keeps the start-to-start gap under the ADR-005 v1 5 min lag
    // contract. The trap + backgrounded sleep let SIGTERM end the loop between
    // passes; a pass in flight finishes first (stopTimeout below).
    //
    // Alarms come from metric filters on the JSON pass line, same names and
    // semantics as the Step Functions alarms they replace: cadence = no pass
    // logged in 15 min (missing data breaches); status = a failed pass in two
    // consecutive 15 min windows.
    const reconcileLoopCommand = (job: string, npmScript: string): string[] => [
      "sh",
      "-c",
      `trap 'exit 0' TERM; while :; do ` +
        `timeout 240 npm run --silent ${npmScript} || ` +
        `{ sleep 30; timeout 240 npm run --silent ${npmScript}; }; ` +
        `echo "{\\"event\\":\\"reconcile_pass\\",\\"job\\":\\"${job}\\",\\"exitCode\\":$?}"; ` +
        `sleep 240 & wait $!; done`,
    ];
    const reconcileNamespace = `SPS/Reconcile/${env}`;
    const wireReconcileService = (o: {
      id: string;
      job: string;
      label: string;
      serviceName: string;
      enabled: boolean;
      taskDefinition: ecs.FargateTaskDefinition;
      logGroup: logs.ILogGroup;
      statusAlarmName: string;
      cadenceAlarmName: string;
      statusAlarmDescription: string;
    }): ecs.FargateService => {
      const service = new ecs.FargateService(this, `${o.id}Service`, {
        serviceName: o.serviceName,
        cluster: ecsCluster,
        taskDefinition: o.taskDefinition,
        desiredCount: o.enabled ? 1 : 0,
        // Never two loops at once during a deploy (overlap is harmless, the
        // workers are idempotent, but pointless).
        minHealthyPercent: 0,
        maxHealthyPercent: 100,
        vpcSubnets: etlTaskSubnets,
        securityGroups: [etlSecurityGroup],
        assignPublicIp: false,
        platformVersion: ecs.FargatePlatformVersion.LATEST,
        circuitBreaker: { rollback: true },
      });
      const passMetric = (suffix: string, pattern: string): cloudwatch.Metric =>
        new logs.MetricFilter(this, `${o.id}${suffix}Filter`, {
          logGroup: o.logGroup,
          metricNamespace: reconcileNamespace,
          metricName: `${o.job}${suffix}`,
          filterPattern: logs.FilterPattern.literal(pattern),
          metricValue: "1",
        }).metric({ statistic: cloudwatch.Stats.SUM, period: Duration.minutes(15) });
      const passes = passMetric("Passes", '{ $.event = "reconcile_pass" }');
      const failures = passMetric(
        "Failures",
        '{ $.event = "reconcile_pass" && $.exitCode != 0 }',
      );
      const statusAlarm = new cloudwatch.Alarm(this, `${o.id}StatusAlarm`, {
        alarmName: o.statusAlarmName,
        alarmDescription: o.statusAlarmDescription,
        metric: failures,
        // ~30 min of sustained failure (2 consecutive 15 min windows): a
        // single failed pass self-heals on the next one.
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        // No failed pass in a window is not a failure; the cadence alarm owns absence.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      statusAlarm.addAlarmAction(alarmAction);
      const cadenceAlarm = new cloudwatch.Alarm(this, `${o.id}CadenceAlarm`, {
        alarmName: o.cadenceAlarmName,
        alarmDescription: `${o.label} (${env}) -- cadence missed (no pass logged in 15 min, ~3 missed passes). Next: check the ${o.serviceName} ECS service has a running task and read its logs.`,
        metric: passes,
        evaluationPeriods: 1,
        threshold: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        // Total metric absence => the loop is dead => breach.
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      });
      cadenceAlarm.addAlarmAction(alarmAction);
      return service;
    };

    // ------------------------------------------------------------------
    // #393 PR-2 -- suppression search-index reconciler (ADR-005 layer 3).
    //
    // PR-1 (#580) shipped the worker: `npm run search:reconcile` ->
    // `tsx etl/search-reconcile/index.ts`, exit 0 = every stale row reflected
    // (or none were stale), exit 1 = >=1 row failed to reflect again. This
    // wires the continuous ~5 min cadence + alarms that drive it.
    //
    // Compute: a dedicated LEAN Fargate task def (256/512) on the SAME ETL
    // image, run by a minimal single-step STANDARD state machine -- the same
    // EcsRunTask `.sync` + retry/catch + AWS/States alarm shape the cadence
    // machines use (ETL D1 "no Lambda"; #353 also targets the ECS task role,
    // not a Lambda). Lean on CPU/RAM/secrets, not on image (same fat image,
    // so the cold start is unchanged ~30-60s -- fine for a background backstop
    // on a 5 min cadence).
    //
    // Least-privilege: the worker reads the suppression/scholar/pub rows
    // (db.read), stamps the sentinel (db.write -> single DATABASE_URL, no RO
    // split in-container), and talks to OpenSearch (searchClient: OPENSEARCH_NODE
    // env + OPENSEARCH_USER/PASS). So its exec role lists EXACTLY 2 secret ARNs
    // (db/etl + opensearch/etl) vs the ETL task's 8 -- no per-source SCHOLARS_*
    // secrets, no revalidate token, no IAM-source bucket config, and no
    // NODE_OPTIONS heap cap (it never loads the 178k-pub corpus; its memory is
    // bounded by the worker's `take: batchSize`=200).
    //
    // Backstop, not propagation path: ADR-005 layer 1 is the synchronous
    // fast-path the suppress/revoke routes call inline post-commit (<1s p95).
    // This layer-3 reconciler only recovers fast-path writes lost to a crash /
    // outage / `bulk` partial-failure; the ~5 min SLA is that recovery floor,
    // not everyday hide latency.
    //
    // #353 (durable CloudFront invalidation) shares this schedule/alarm shape
    // but is blocked on the #502 WAF-topology decision and uses a
    // non-recomputable invalidation outbox rather than this recomputable
    // sentinel, so it is NOT combined here -- it can graft on later.
    // ------------------------------------------------------------------
    const reconcileLogGroup = new logs.LogGroup(this, "ReconcileLogGroup", {
      logGroupName: `/aws/ecs/sps-reconcile-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const reconcileExecutionRole = new iam.Role(this, "ReconcileTaskExecutionRole", {
      roleName: `sps-reconcile-task-exec-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS reconciler ECS task-execution role (${env}). Pulls the ETL image, injects the db/etl + opensearch/etl secrets, writes logs.`,
    });
    reconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    reconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ],
        resources: [etlEcrRepository.repositoryArn],
      }),
    );
    // Exactly the two secrets the reconcile worker reads -- never the 8 the
    // ETL task carries (asserted in the tests).
    reconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["secretsmanager:GetSecretValue"],
        resources: [dbEtlSecret.secretArn, opensearchEtlSecret.secretArn],
      }),
    );
    reconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [reconcileLogGroup.logGroupArn, `${reconcileLogGroup.logGroupArn}:*`],
      }),
    );

    const reconcileTaskRole = new iam.Role(this, "ReconcileTaskRole", {
      roleName: `sps-reconcile-task-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS reconciler ECS task role (${env}). Runtime identity; zero AWS API permissions (reads everything via injected env).`,
    });

    const reconcileTaskDefinition = new ecs.FargateTaskDefinition(this, "ReconcileTaskDefinition", {
      family: `sps-reconcile-${env}`,
      // Lean: the worker processes <=200 rows, not the corpus. 256/512 with
      // wide headroom; ~16x cheaper than reusing the 8 GB ETL task def at a
      // 5 min cadence.
      cpu: 256,
      memoryLimitMiB: 512,
      executionRole: reconcileExecutionRole,
      taskRole: reconcileTaskRole,
    });
    reconcileTaskDefinition.addContainer("reconcile", {
      image: ecs.ContainerImage.fromEcrRepository(etlEcrRepository, "latest"),
      // Container name `reconcile` (not `etl`) keeps the two task defs'
      // containers unambiguous for the tests.
      containerName: "reconcile",
      essential: true,
      command: reconcileLoopCommand("search", "search:reconcile"),
      // Let an in-flight pass finish on stop (Fargate max).
      stopTimeout: Duration.seconds(120),
      logging: ecs.LogDriver.awsLogs({
        logGroup: reconcileLogGroup,
        streamPrefix: "reconcile",
      }),
      environment: {
        NODE_ENV: "production",
        // Verified TLS to Aurora (see `dbTls` above).
        DB_TLS: dbTls,
        // searchClient() reads OPENSEARCH_NODE; OPENSEARCH_USER/PASS arrive
        // as secrets below. Same de-coupling as the ETL container (§8.4):
        // export-baked env by default, secret `node` key when flag on.
        ...(envConfig.openSearchNodeFromSecret
          ? {}
          : {
              OPENSEARCH_NODE: `https://${Fn.importValue(
                `Sps-Data-${env}-OpenSearchDomainEndpoint`,
              )}`,
            }),
      },
      secrets: {
        // db.read + db.write collapse onto this single DSN (no
        // DATABASE_URL_RO in-container), exactly as the search:index step
        // runs.
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbEtlSecret),
        ...(envConfig.openSearchNodeFromSecret
          ? {
              OPENSEARCH_NODE: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "node"),
            }
          : {}),
        OPENSEARCH_USER: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "username"),
        OPENSEARCH_PASS: ecs.Secret.fromSecretsManager(opensearchEtlSecret, "password"),
      },
    });


    const reconcileService = wireReconcileService({
      id: "Reconcile",
      job: "Search",
      label: "SPS reconciler",
      serviceName: `sps-reconcile-${env}`,
      enabled: envConfig.reconcileScheduleEnabled,
      taskDefinition: reconcileTaskDefinition,
      logGroup: reconcileLogGroup,
      statusAlarmName: `sps-reconcile-status-${env}`,
      cadenceAlarmName: `sps-reconcile-cadence-${env}`,
      statusAlarmDescription: `SPS reconciler (${env}) -- passes have failed for ~30 min, so >=1 hidden scholar or publication may still be showing in search results. Next: read the failing pass in /aws/ecs/sps-reconcile-${env}. It self-heals once the underlying write succeeds; if it does not clear within an hour, the hidden record needs a manual re-save.`,
    });

    // ------------------------------------------------------------------
    // #353 PR-2 -- durable CloudFront-invalidation reconciler (ADR-005 layer 3).
    //
    // PR-1 (#823) shipped the worker: `npm run cdn:reconcile` ->
    // `tsx etl/cdn-reconcile/index.ts`, exit 0 = every pending edge purge
    // replayed (or none were pending), exit 1 = >=1 row failed to invalidate
    // again. This wires the continuous ~5 min cadence + alarms that drive it,
    // mirroring the #393 search-index reconciler above 1:1.
    //
    // Compute: a dedicated LEAN Fargate task def (256/512) on the SAME ETL
    // image, run by a minimal single-step STANDARD state machine -- the same
    // EcsRunTask `.sync` + retry/catch + AWS/States alarm shape the #393
    // reconciler and the cadence machines use. Lean on CPU/RAM/secrets, not on
    // image (same fat image, so the cold start is unchanged ~30-60s -- fine for
    // a background backstop on a 5 min cadence).
    //
    // Least-privilege, and TIGHTER than #393: the worker reads the
    // `cdn_invalidation` outbox (db.read), stamps the sentinel (db.write ->
    // single DATABASE_URL), and replays the remembered paths via
    // `cloudfront:CreateInvalidation`. It never touches OpenSearch, so its
    // exec role lists EXACTLY 1 secret ARN (db/etl) -- NOT the opensearch/etl
    // secret the #393 reconciler also carries. The TASK role -- the one thing
    // #393 lacked -- carries the single `cloudfront:CreateInvalidation` grant
    // (the synchronous fast-path in `lib/edit/revalidation.ts` runs on the web
    // task, granted in AppStack; this background replay runs here).
    //
    // Backstop, not propagation path: ADR-005 layer 1 is the synchronous
    // `CreateInvalidation` the suppress/rename routes issue inline post-commit.
    // This layer-3 reconciler only recovers fast-path purges lost to a crash /
    // outage / SDK error; the ~5 min SLA is that recovery floor, not everyday
    // edge-cache purge latency.
    //
    // #353 enabled: the task injects SCHOLARS_CLOUDFRONT_DISTRIBUTION_ID from
    // envConfig.cloudFrontDistributionId so the reconciler drains the
    // cdn_invalidation outbox against the EdgeStack distribution. Empty-queue-
    // safe, so it stays a no-op whenever the outbox is empty. Enable lands with
    // the #502 prod edge cutover (CloudFront stays as CDN); deploy via
    // `cdk deploy Sps-Etl-<env>` (the env var needs CDK, not just an image roll).
    // ------------------------------------------------------------------
    const cdnReconcileLogGroup = new logs.LogGroup(this, "CdnReconcileLogGroup", {
      logGroupName: `/aws/ecs/sps-cdn-reconcile-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const cdnReconcileExecutionRole = new iam.Role(this, "CdnReconcileTaskExecutionRole", {
      roleName: `sps-cdn-reconcile-task-exec-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS CloudFront-invalidation reconciler ECS task-execution role (${env}). Pulls the ETL image, injects the db/etl secret, writes logs.`,
    });
    cdnReconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecr:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    cdnReconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "ecr:BatchCheckLayerAvailability",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchGetImage",
        ],
        resources: [etlEcrRepository.repositoryArn],
      }),
    );
    // Exactly the ONE secret the cdn-reconcile worker reads (db/etl); never the
    // opensearch/etl secret the #393 reconciler carries, and never the 8 the ETL
    // task carries (asserted in the tests).
    cdnReconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["secretsmanager:GetSecretValue"],
        resources: [dbEtlSecret.secretArn],
      }),
    );
    cdnReconcileExecutionRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [cdnReconcileLogGroup.logGroupArn, `${cdnReconcileLogGroup.logGroupArn}:*`],
      }),
    );

    const cdnReconcileTaskRole = new iam.Role(this, "CdnReconcileTaskRole", {
      roleName: `sps-cdn-reconcile-task-${env}`,
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
      description: `SPS CloudFront-invalidation reconciler ECS task role (${env}). Runtime identity; cloudfront:CreateInvalidation only (scoped to a distribution ARN).`,
    });
    // The one grant #393 lacked: replay the remembered paths via
    // CreateInvalidation. Scoped to a distribution ARN (CloudFront is global, so
    // there is no region segment), NEVER a bare `*`. No other permission.
    cdnReconcileTaskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["cloudfront:CreateInvalidation"],
        resources: [`arn:aws:cloudfront::${this.account}:distribution/*`],
      }),
    );

    const cdnReconcileTaskDefinition = new ecs.FargateTaskDefinition(
      this,
      "CdnReconcileTaskDefinition",
      {
        family: `sps-cdn-reconcile-${env}`,
        // Lean: the worker processes <=200 rows, not the corpus. 256/512 with
        // wide headroom; same lean sizing as the #393 reconciler.
        cpu: 256,
        memoryLimitMiB: 512,
        executionRole: cdnReconcileExecutionRole,
        taskRole: cdnReconcileTaskRole,
      },
    );
    cdnReconcileTaskDefinition.addContainer("cdn-reconcile", {
      image: ecs.ContainerImage.fromEcrRepository(etlEcrRepository, "latest"),
      // Container name `cdn-reconcile` (not `etl` / `reconcile`) keeps the
      // three task defs' containers unambiguous for the tests.
      containerName: "cdn-reconcile",
      essential: true,
      command: reconcileLoopCommand("cdn", "cdn:reconcile"),
      // Let an in-flight pass finish on stop (Fargate max).
      stopTimeout: Duration.seconds(120),
      logging: ecs.LogDriver.awsLogs({
        logGroup: cdnReconcileLogGroup,
        streamPrefix: "cdn-reconcile",
      }),
      environment: {
        NODE_ENV: "production",
        // Verified TLS to Aurora (see `dbTls` above).
        DB_TLS: dbTls,
        // #353 enable -- wire the EdgeStack distribution id so the reconciler
        // drains the cdn_invalidation outbox. envConfig.cloudFrontDistributionId
        // is populated in both envs; this was omitted while the path was
        // dormant. No OPENSEARCH_* (this worker never reads it).
        SCHOLARS_CLOUDFRONT_DISTRIBUTION_ID: envConfig.cloudFrontDistributionId,
      },
      secrets: {
        // db.read + db.write collapse onto this single DSN (no
        // DATABASE_URL_RO in-container), exactly as the #393 reconciler runs.
        DATABASE_URL: ecs.Secret.fromSecretsManager(dbEtlSecret),
      },
    });

    const cdnReconcileService = wireReconcileService({
      id: "CdnReconcile",
      job: "Cdn",
      label: "SPS CloudFront-invalidation reconciler",
      serviceName: `sps-cdn-reconcile-${env}`,
      enabled: envConfig.cdnReconcileScheduleEnabled,
      taskDefinition: cdnReconcileTaskDefinition,
      logGroup: cdnReconcileLogGroup,
      statusAlarmName: `sps-cdn-reconcile-status-${env}`,
      cadenceAlarmName: `sps-cdn-reconcile-cadence-${env}`,
      statusAlarmDescription: `SPS CloudFront-invalidation reconciler (${env}) -- passes have failed for ~30 min, so >=1 edited page may still be serving its old cached version to the public. Next: read the failing pass in /aws/ecs/sps-cdn-reconcile-${env}. It replays on the next run once CloudFront accepts it.`,
    });


    // ------------------------------------------------------------------
    // Curated-tables logical backup schedule (#1032).
    //
    // A daily EventBridge cron fires a one-shot `backup:curated` run on the
    // shared ETL task def (which already carries CURATION_BACKUP_BUCKET, the
    // DATABASE_URL secret, and the S3 PutObject grant). Wrapped in a minimal
    // state machine -- like the reconcilers -- so a failed run Catches to the
    // ETL failure topic instead of dying silently; a silent backup is worse than
    // no backup. Reuses the 8 GB ETL task def rather than a lean one: the run is
    // daily (not 5 min) so the cost is negligible and a second task def +
    // execution/task roles would be pure overhead.
    //
    // Unlike the cadence/reconciler rules (which prod ships present-but-disabled
    // for an out-of-band `aws events enable-rule`), the WHOLE block is gated on
    // `curationBackupScheduleEnabled`: a new env's first run must be verified by
    // hand before a schedule is trusted, so an env creates no schedule at all
    // until the flag flips (prod flipped 2026-11-09). See
    // docs/curation-backup-runbook.md § Status by environment.
    // ------------------------------------------------------------------
    if (envConfig.curationBackupScheduleEnabled) {
      const backupUnit = taskUnitFor("backup:curated"); // base (no source creds)
      const backupTask = new tasks.EcsRunTask(this, "TaskCurationBackup", {
        integrationPattern: sfn.IntegrationPattern.RUN_JOB,
        cluster: ecsCluster,
        taskDefinition: backupUnit.taskDefinition,
        launchTarget: new tasks.EcsFargateLaunchTarget({
          platformVersion: ecs.FargatePlatformVersion.LATEST,
        }),
        assignPublicIp: false,
        subnets: etlTaskSubnets,
        securityGroups: [etlSecurityGroup],
        containerOverrides: [
          {
            containerDefinition: backupUnit.container,
            command: ["npm", "run", "backup:curated"],
          },
        ],
        // The dump is seconds of work; 30 min is generous over cold start +
        // connect, and well under the daily cadence so a wedged run can't stack
        // on the next fire.
        taskTimeout: sfn.Timeout.duration(Duration.minutes(30)),
      });
      backupTask.addRetry({
        errors: ["States.TaskFailed", "States.Timeout"],
        maxAttempts: 1,
        backoffRate: 2,
        interval: Duration.minutes(1),
      });
      backupTask.addCatch(
        new tasks.SnsPublish(this, "NotifyCurationBackup", {
          topic: this.failureTopic,
          subject: `SPS curated-tables backup ${env} -- run failed`,
          message: sfn.TaskInput.fromObject({
            env,
            step: "CurationBackup",
            stateMachine: sfn.JsonPath.stateMachineName,
            execution: sfn.JsonPath.executionName,
            error: sfn.JsonPath.stringAt("$.error"),
          }),
        }).next(
          new sfn.Fail(this, "FailCurationBackup", {
            cause: "curated-tables backup run failed",
          }),
        ),
        { errors: ["States.ALL"], resultPath: "$.error" },
      );

      const backupSmLogGroup = new logs.LogGroup(this, "CurationBackupSmLogGroup", {
        logGroupName: `/aws/states/curation-backup-${env}`,
        retention: logRetention,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const curationBackupStateMachine = new sfn.StateMachine(this, "CurationBackupStateMachine", {
        stateMachineName: `scholars-curation-backup-${env}`,
        stateMachineType: sfn.StateMachineType.STANDARD,
        definitionBody: sfn.DefinitionBody.fromChainable(backupTask),
        // #2286 -- 70 min, not 35: the task's own retry (30 min timeout x 2
        // attempts + 1 min interval = 61 min worst case) exceeded the old 35
        // min machine timeout, so a hung backup hit TIMED_OUT before its
        // retry could exhaust -- and TIMED_OUT runs no Catch, so the failure
        // that should have paged never did. Unlike the 5 min reconcilers
        // above, the next backup is a day away, so widening this (still
        // trivial next to the 24h cadence) beats shrinking the retry that
        // buys a real day of coverage.
        timeout: Duration.minutes(70),
        logs: {
          destination: backupSmLogGroup,
          level: sfn.LogLevel.ERROR,
          includeExecutionData: false,
        },
        tracingEnabled: true,
      });

      // Daily at 06:00 UTC -- ahead of the 07:00 nightly ETL, so the snapshot
      // reflects the curated state as last hand-edited, before any nightly churn.
      const backupRule = new events.Rule(this, "CurationBackupScheduleRule", {
        ruleName: `sps-curation-backup-${env}`,
        description: `SPS curated-tables logical backup -- daily 06:00 UTC (${env}). #1032.`,
        schedule: events.Schedule.cron({ minute: "0", hour: "6" }),
        enabled: true,
      });
      backupRule.addTarget(
        new eventsTargets.SfnStateMachine(curationBackupStateMachine, {
          input: events.RuleTargetInput.fromObject({}),
          retryAttempts: 0,
        }),
      );

      // Cadence alarm -- the load-bearing signal for a backup: silent schedule
      // death (rule disabled, IAM gap) is discovered only when you go to restore.
      // Alarm if no execution started across two consecutive 1-day windows (~2
      // missed daily fires). The Catch above already notifies on a failed run;
      // this owns absence.
      const curationBackupCadenceAlarm = new cloudwatch.Alarm(this, "CurationBackupCadenceAlarm", {
        alarmName: `sps-curation-backup-cadence-${env}`,
        alarmDescription: `SPS curated-tables backup (${env}) -- cadence missed (no execution started in ~2 days). Next: confirm the daily rule is enabled and the state-machine IAM is intact; run 'npm run backup:curated' via run-task to bridge the gap.`,
        metric: new cloudwatch.Metric({
          namespace: "AWS/States",
          metricName: "ExecutionsStarted",
          statistic: cloudwatch.Stats.SUM,
          period: Duration.days(1),
          dimensionsMap: {
            StateMachineArn: curationBackupStateMachine.stateMachineArn,
          },
        }),
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        threshold: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      });
      curationBackupCadenceAlarm.addAlarmAction(alarmAction);

      // Status alarm -- the cadence alarm above CANNOT stand in for this one.
      // A TIMED_OUT execution STARTED, so ExecutionsStarted is 1 and the cadence
      // alarm stays green; and a machine killed at its own `timeout:` runs no
      // Catch, so the SnsPublish above never fires either. That is a fully
      // silent backup failure, and it is reachable here rather than theoretical:
      // the task allows 2 attempts x 30 min plus a 1 min interval = 61 min of
      // retry budget under a 35 min machine timeout, so a hung task lands on the
      // machine timeout every time. Same expression as the cadence machines
      // (failed + timedOut + aborted) via the shared helper.
      const curationBackupStatusAlarm = new cloudwatch.Alarm(this, "CurationBackupStatusAlarm", {
        alarmName: `sps-curation-backup-status-${env}`,
        alarmDescription: `SPS curated-tables backup (${env}) -- a run did not finish successfully: it failed, ran out of time, or was stopped. The last good snapshot is still in S3; this one did not land, so the restore window is a day older than it looks. Next: open the Step Functions execution for scholars-curation-backup-${env} and read the task's logs. Nothing retries before tomorrow's 06:00 UTC fire -- run 'npm run backup:curated' via run-task to close the gap.`,
        // 1 day, matching the daily cadence: a 1h period would clear a few hours
        // after each fire and re-alarm on the next run, turning one continuous
        // condition into a notification per day (the #595 heartbeat lesson).
        // 1 * 86400 <= 604800, so the deploy-only evaluation-window cap holds.
        metric: unsuccessfulMetric(
          { StateMachineArn: curationBackupStateMachine.stateMachineArn },
          Duration.days(1),
        ),
        evaluationPeriods: 1,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        // A day with no execution is absence, which the cadence alarm owns.
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      curationBackupStatusAlarm.addAlarmAction(alarmAction);
    }

    // ------------------------------------------------------------------
    // Honors-list scraper -- `scholars-honors-<env>`.
    //
    // A one-shot `etl:honors` run (etl/honors/scrape-lists.ts) on the base ETL
    // task def: it reads the public honor rosters in lib/honors/lists.ts and
    // proposes each new Weill Cornell match as a PENDING honor for the curator
    // queue. Nothing it writes can reach a profile without a human approving it.
    //
    // Its OWN machine rather than a WeeklyStateMachine step, because the console
    // starts it too: the honors queue's Run now (POST /api/edit/honor/sources/run,
    // behind HONORS_RUN_NOW) calls states:StartExecution on exactly this machine,
    // and the app task role's grant is scoped to it by NAME
    // (TaskRoleHonorsRunNowPolicy in app-stack.ts builds the same ARN). Granting
    // StartExecution on the weekly machine instead would let the app start the
    // whole weekly chain.
    //
    // Input -> container env: { "lists": "all" | "<id>[,<id>]",
    // "trigger": "schedule" | "manual", "runId"?: "<honor_list_run.id>" }.
    // `lists` and `trigger` are REQUIRED (JsonPath fails on a missing one).
    // `runId` is optional: the HonorsHasRunId Choice defaults it to "" so the
    // weekly rule and an operator's hand-typed StartExecution need not send it.
    // Run now sends one list plus the id of the queued row it wrote, which the
    // job claims (HONORS_RUN_ID); a run without one inserts its own row and
    // never takes over a Run now's row (lib/honors/run-lock.ts).
    //
    // ETL code ships on the ECR push, so a parser fix needs no cdk deploy; this
    // block (the machine, rule and alarm) does, once.
    //
    // No task retry: a failed list is recorded on its honor_list_run row and the
    // next weekly run (or a Run now) is the retry. The run is idempotent (an
    // existing honor row is never re-proposed) but re-fetching every roster on a
    // transient failure is not worth the load on sites we do not own.
    // ------------------------------------------------------------------
    const honorsUnit = taskUnitFor("etl:honors"); // base (no source creds)
    const honorsTask = new tasks.EcsRunTask(this, "TaskHonorsLists", {
      integrationPattern: sfn.IntegrationPattern.RUN_JOB,
      cluster: ecsCluster,
      taskDefinition: honorsUnit.taskDefinition,
      launchTarget: new tasks.EcsFargateLaunchTarget({
        platformVersion: ecs.FargatePlatformVersion.LATEST,
      }),
      assignPublicIp: false,
      subnets: etlTaskSubnets,
      securityGroups: [etlSecurityGroup],
      containerOverrides: [
        {
          containerDefinition: honorsUnit.container,
          command: ["npm", "run", "etl:honors"],
          environment: [
            { name: "HONORS_LISTS", value: sfn.JsonPath.stringAt("$.lists") },
            { name: "HONORS_TRIGGER", value: sfn.JsonPath.stringAt("$.trigger") },
            { name: "HONORS_RUN_ID", value: sfn.JsonPath.stringAt("$.runId") },
          ],
        },
      ],
      // A few roster pages per list; 45 min is ample over cold start and well
      // inside the app's 3h "did not finish" window (HONOR_LIST_RUN_STALE_MS).
      taskTimeout: sfn.Timeout.duration(Duration.minutes(45)),
    });
    honorsTask.addCatch(
      new tasks.SnsPublish(this, "NotifyHonorsLists", {
        topic: this.failureTopic,
        subject: `SPS honors-list scrape ${env} -- run failed`,
        message: sfn.TaskInput.fromObject({
          env,
          step: "HonorsLists",
          stateMachine: sfn.JsonPath.stateMachineName,
          execution: sfn.JsonPath.executionName,
          error: sfn.JsonPath.stringAt("$.error"),
        }),
      }).next(new sfn.Fail(this, "FailHonorsLists", { cause: "honors-list scrape failed" })),
      { errors: ["States.ALL"], resultPath: "$.error" },
    );

    const honorsSmLogGroup = new logs.LogGroup(this, "HonorsSmLogGroup", {
      logGroupName: `/aws/states/honors-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.honorsStateMachine = new sfn.StateMachine(this, "HonorsStateMachine", {
      stateMachineName: `scholars-honors-${env}`,
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(
        new sfn.Choice(this, "HonorsHasRunId")
          .when(sfn.Condition.isPresent("$.runId"), honorsTask)
          .otherwise(
            new sfn.Pass(this, "HonorsDefaultRunId", {
              result: sfn.Result.fromString(""),
              resultPath: "$.runId",
            }).next(honorsTask),
          ),
      ),
      // Over the 45 min task timeout so the task's own timeout (which the Catch
      // sees and pages on) always fires first; a machine TIMED_OUT runs no Catch.
      timeout: Duration.minutes(60),
      logs: {
        destination: honorsSmLogGroup,
        level: sfn.LogLevel.ERROR,
        includeExecutionData: false,
      },
      tracingEnabled: true,
    });

    // Weekly, Monday 10:00 UTC: clear of the Sunday 12:00 weekly chain and the
    // 07:00 nightly.
    //
    // DISABLED in both envs on first deploy. The machine deploys and can be
    // started by hand (or by Run now) either way; only the schedule waits. The
    // first run in each env is a supervised manual StartExecution, checked for
    // candidates that duplicate the seed import (a scraped honor name that
    // differs from the seed's would re-propose already-decided honors). Once
    // staging's first run is clean, flip staging's branch to `true`, then
    // prod's, each with a snapshot update and a `cdk deploy Sps-Etl-<env>`.
    // Staging: first run 2026-09-25 was clean (8 matches, all already
    // published from the seed under the same strings; 0 duplicates) -> on.
    // Prod: on 2026-09-29. The prod machine did not exist yet, so the deploy
    // that ships this creates it; the supervised manual first run follows that
    // deploy, before the first scheduled Monday tick.
    const honorsScheduleEnabled = true;
    const honorsRule = new events.Rule(this, "HonorsScheduleRule", {
      ruleName: `sps-honors-${env}`,
      description: `SPS honors-list scrape -- weekly Mon 10:00 UTC (${env}).`,
      schedule: events.Schedule.cron({ minute: "0", hour: "10", weekDay: "MON" }),
      enabled: honorsScheduleEnabled,
    });
    honorsRule.addTarget(
      new eventsTargets.SfnStateMachine(this.honorsStateMachine, {
        input: events.RuleTargetInput.fromObject({ lists: "all", trigger: "schedule" }),
        retryAttempts: 0,
      }),
    );

    // Status alarm: failed, timed out or aborted. Absence (the schedule dying)
    // is the freshness heartbeat's job -- TRACKED.HonorsLists (weekly) in
    // lib/etl/freshness-policy.ts -- rather than a 7-day cadence alarm sitting
    // exactly on CloudWatch's 604800s evaluation ceiling.
    const honorsStatusAlarm = new cloudwatch.Alarm(this, "HonorsStatusAlarm", {
      alarmName: `sps-honors-status-${env}`,
      alarmDescription: `SPS honors-list scrape (${env}) -- a run did not finish successfully: every requested list failed, it ran out of time, or it was stopped. Candidates already in the queue are unaffected; no new ones arrived. Next: open the Step Functions execution for scholars-honors-${env}, read the task log, and check each list's error on the honors queue's Sources tab. A roster that changed layout needs a parser fix in etl/honors/lists/.`,
      metric: unsuccessfulMetric(
        { StateMachineArn: this.honorsStateMachine.stateMachineArn },
        Duration.days(1),
      ),
      evaluationPeriods: 1,
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    honorsStatusAlarm.addAlarmAction(alarmAction);

    // ------------------------------------------------------------------
    // Funding digest on arrival. SES writes each funding@ message to the
    // inbound mail bucket under funding/ (inbound-mail-stack.ts, which sends
    // the bucket's Object Created events to EventBridge). This rule starts the
    // same `etl:funding-digest` step as soon as one lands, instead of leaving a
    // Monday digest for the next Sunday weekly run. FundingDigestWeekly stays in
    // the weekly chain as a backstop; the step skips any link already in the
    // corpus or the queue, so a second read of the same email submits nothing.
    // Staging's run is a dry run (only prod submits; see the step's header).
    // ------------------------------------------------------------------
    const fundingDigestUnit = taskUnitFor("etl:funding-digest");
    const fundingDigestTask = new tasks.EcsRunTask(this, "TaskFundingDigestOnArrival", {
      integrationPattern: sfn.IntegrationPattern.RUN_JOB,
      cluster: ecsCluster,
      taskDefinition: fundingDigestUnit.taskDefinition,
      launchTarget: new tasks.EcsFargateLaunchTarget({
        platformVersion: ecs.FargatePlatformVersion.LATEST,
      }),
      assignPublicIp: false,
      subnets: etlTaskSubnets,
      securityGroups: [etlSecurityGroup],
      containerOverrides: [
        {
          containerDefinition: fundingDigestUnit.container,
          command: ["npm", "run", "etl:funding-digest"],
        },
      ],
      // A run reads a few emails and checks ~200 links; minutes, not tens.
      taskTimeout: sfn.Timeout.duration(Duration.minutes(30)),
    });
    fundingDigestTask.addCatch(
      new tasks.SnsPublish(this, "NotifyFundingDigestOnArrival", {
        topic: this.failureTopic,
        subject: `SPS funding digest import ${env} -- run failed`,
        message: sfn.TaskInput.fromObject({
          env,
          step: "FundingDigestOnArrival",
          stateMachine: sfn.JsonPath.stateMachineName,
          execution: sfn.JsonPath.executionName,
          error: sfn.JsonPath.stringAt("$.error"),
        }),
      }).next(
        new sfn.Fail(this, "FailFundingDigestOnArrival", { cause: "funding digest import failed" }),
      ),
      { errors: ["States.ALL"], resultPath: "$.error" },
    );

    const fundingDigestSmLogGroup = new logs.LogGroup(this, "FundingDigestSmLogGroup", {
      logGroupName: `/aws/states/funding-digest-${env}`,
      retention: logRetention,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.fundingDigestStateMachine = new sfn.StateMachine(this, "FundingDigestStateMachine", {
      stateMachineName: `scholars-funding-digest-${env}`,
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(fundingDigestTask),
      // Over the 30 min task timeout so the task's own timeout (which the Catch
      // sees and pages on) always fires first; a machine TIMED_OUT runs no Catch.
      timeout: Duration.minutes(45),
      logs: {
        destination: fundingDigestSmLogGroup,
        level: sfn.LogLevel.ERROR,
        includeExecutionData: false,
      },
      tracingEnabled: true,
    });

    const fundingDigestRule = new events.Rule(this, "FundingDigestArrivalRule", {
      ruleName: `sps-funding-digest-${env}`,
      description: `SPS funding digest import -- on each email SES writes under ${FUNDING_PREFIX} (${env}).`,
      eventPattern: {
        source: ["aws.s3"],
        detailType: ["Object Created"],
        detail: {
          bucket: { name: [inboundMailBucketName(this.account)] },
          object: { key: [{ prefix: FUNDING_PREFIX }] },
        },
      },
    });
    fundingDigestRule.addTarget(
      new eventsTargets.SfnStateMachine(this.fundingDigestStateMachine, {
        input: events.RuleTargetInput.fromObject({}),
        retryAttempts: 2,
      }),
    );

    const fundingDigestStatusAlarm = new cloudwatch.Alarm(this, "FundingDigestStatusAlarm", {
      alarmName: `sps-funding-digest-status-${env}`,
      alarmDescription: `SPS funding digest import (${env}) -- a run started by a digest email did not finish successfully. That digest's links were not submitted; the Sunday weekly run retries them. Next: open the Step Functions execution for scholars-funding-digest-${env} and read the task log (event funding_digest_complete or the error).`,
      metric: unsuccessfulMetric(
        { StateMachineArn: this.fundingDigestStateMachine.stateMachineArn },
        Duration.days(1),
      ),
      evaluationPeriods: 1,
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    fundingDigestStatusAlarm.addAlarmAction(alarmAction);

    // ------------------------------------------------------------------
    // Grants bulk-export schedule -- nightly all-scholars `export:grants-bulk`
    // NDJSON dump (see GrantsExportBucket above) for the Research Informatics
    // cross-account consumer. Structurally mirrors the curated-tables backup
    // block above: a one-shot EcsRunTask wrapped in a minimal state machine so
    // a failed run Catches to the ETL failure topic, plus cadence + status
    // alarms. Reuses the shared ETL task def (base unit -- no source creds
    // needed, just DATABASE_URL + GRANTS_EXPORT_BUCKET, both already on it).
    //
    // Daily at 05:30 UTC -- ahead of the curated-tables backup (06:00) and the
    // 07:00 nightly ETL, so none of the three collide on the shared task def.
    //
    // The WHOLE block -- schedule AND the cross-account bucket policy below --
    // is gated on `grantsExportScheduleEnabled`. Unlike the curated-tables
    // backup flag, this one guards a REAL prod deploy hazard, not just an
    // unwanted schedule: the bucket policy resolves the consumer role ARN from
    // an SSM param (`/scholars/<env>/grants-export/consumer-role-arn`) that
    // does not exist in prod SSM yet -- an unconditional reference would fail
    // the next `cdk deploy Sps-Etl-prod` outright. See the flag's JSDoc
    // (cdk/lib/config.ts) for the full rollout story.
    // ------------------------------------------------------------------
    if (envConfig.grantsExportScheduleEnabled) {
      // Cross-account read grant -- GetObject on exactly the one persistent
      // object key, never the whole bucket. Principal is the external
      // consumer's role ARN, resolved from SSM at deploy time (a CFN dynamic
      // reference -- never hardcoded; this repo is public).
      grantsExportBucket.addToResourcePolicy(
        new iam.PolicyStatement({
          principals: [
            new iam.ArnPrincipal(
              ssm.StringParameter.valueForStringParameter(
                this,
                `/scholars/${env}/grants-export/consumer-role-arn`,
              ),
            ),
          ],
          actions: ["s3:GetObject"],
          resources: [grantsExportBucket.arnForObjects("grants.ndjson")],
        }),
      );

      const grantsExportUnit = taskUnitFor("export:grants-bulk"); // base (no source creds)
      const grantsExportTask = new tasks.EcsRunTask(this, "TaskGrantsExport", {
        integrationPattern: sfn.IntegrationPattern.RUN_JOB,
        cluster: ecsCluster,
        taskDefinition: grantsExportUnit.taskDefinition,
        launchTarget: new tasks.EcsFargateLaunchTarget({
          platformVersion: ecs.FargatePlatformVersion.LATEST,
        }),
        assignPublicIp: false,
        subnets: etlTaskSubnets,
        securityGroups: [etlSecurityGroup],
        containerOverrides: [
          {
            containerDefinition: grantsExportUnit.container,
            command: ["npm", "run", "export:grants-bulk"],
          },
        ],
        // A select + NDJSON-serialize + single PutObject over the whole
        // cohort; 30 min is generous over cold start + connect, same budget
        // as the curated-tables backup.
        taskTimeout: sfn.Timeout.duration(Duration.minutes(30)),
      });
      grantsExportTask.addRetry({
        errors: ["States.TaskFailed", "States.Timeout"],
        maxAttempts: 1,
        backoffRate: 2,
        interval: Duration.minutes(1),
      });
      grantsExportTask.addCatch(
        new tasks.SnsPublish(this, "NotifyGrantsExport", {
          topic: this.failureTopic,
          subject: `SPS grants bulk export ${env} -- run failed`,
          message: sfn.TaskInput.fromObject({
            env,
            step: "GrantsExport",
            stateMachine: sfn.JsonPath.stateMachineName,
            execution: sfn.JsonPath.executionName,
            error: sfn.JsonPath.stringAt("$.error"),
          }),
        }).next(
          new sfn.Fail(this, "FailGrantsExport", {
            cause: "grants bulk export run failed",
          }),
        ),
        { errors: ["States.ALL"], resultPath: "$.error" },
      );

      const grantsExportSmLogGroup = new logs.LogGroup(this, "GrantsExportSmLogGroup", {
        logGroupName: `/aws/states/grants-export-${env}`,
        retention: logRetention,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const grantsExportStateMachine = new sfn.StateMachine(this, "GrantsExportStateMachine", {
        stateMachineName: `scholars-grants-export-${env}`,
        stateMachineType: sfn.StateMachineType.STANDARD,
        definitionBody: sfn.DefinitionBody.fromChainable(grantsExportTask),
        // Same 70 min reasoning as the curated-tables backup machine: the
        // task's own retry (30 min timeout x 2 attempts + 1 min interval = 61
        // min worst case) must fit under the machine timeout, or a hung run
        // hits TIMED_OUT before its retry exhausts -- and TIMED_OUT runs no
        // Catch, so the failure that should page never would.
        timeout: Duration.minutes(70),
        logs: {
          destination: grantsExportSmLogGroup,
          level: sfn.LogLevel.ERROR,
          includeExecutionData: false,
        },
        tracingEnabled: true,
      });

      const grantsExportRule = new events.Rule(this, "GrantsExportScheduleRule", {
        ruleName: `sps-grants-export-${env}`,
        description: `SPS grants bulk export -- daily 05:30 UTC (${env}).`,
        schedule: events.Schedule.cron({ minute: "30", hour: "5" }),
        enabled: true,
      });
      grantsExportRule.addTarget(
        new eventsTargets.SfnStateMachine(grantsExportStateMachine, {
          input: events.RuleTargetInput.fromObject({}),
          retryAttempts: 0,
        }),
      );

      // Cadence alarm -- absence of any execution across two consecutive
      // 1-day windows (~2 missed daily fires). Same shape as the curated-
      // tables backup's cadence alarm.
      const grantsExportCadenceAlarm = new cloudwatch.Alarm(this, "GrantsExportCadenceAlarm", {
        alarmName: `sps-grants-export-cadence-${env}`,
        alarmDescription: `SPS grants bulk export (${env}) -- cadence missed (no execution started in ~2 days). Next: confirm the daily rule is enabled and the state-machine IAM is intact; run 'npm run export:grants-bulk' via run-task to bridge the gap.`,
        metric: new cloudwatch.Metric({
          namespace: "AWS/States",
          metricName: "ExecutionsStarted",
          statistic: cloudwatch.Stats.SUM,
          period: Duration.days(1),
          dimensionsMap: {
            StateMachineArn: grantsExportStateMachine.stateMachineArn,
          },
        }),
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        threshold: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.BREACHING,
      });
      grantsExportCadenceAlarm.addAlarmAction(alarmAction);

      // Status alarm -- same reasoning as the curated-tables backup's status
      // alarm: a TIMED_OUT execution started (cadence alarm stays green) and
      // runs no Catch (the SnsPublish above never fires), so this is the only
      // signal for that failure mode.
      const grantsExportStatusAlarm = new cloudwatch.Alarm(this, "GrantsExportStatusAlarm", {
        alarmName: `sps-grants-export-status-${env}`,
        alarmDescription: `SPS grants bulk export (${env}) -- a run did not finish successfully: it failed, ran out of time, or was stopped. The consumer's last-good object in S3 is unchanged; this run's data did not land, so it is a day older than it looks. Next: open the Step Functions execution for scholars-grants-export-${env} and read the task's logs. Nothing retries before tomorrow's 05:30 UTC fire -- run 'npm run export:grants-bulk' via run-task to close the gap.`,
        metric: unsuccessfulMetric(
          { StateMachineArn: grantsExportStateMachine.stateMachineArn },
          Duration.days(1),
        ),
        evaluationPeriods: 1,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      grantsExportStatusAlarm.addAlarmAction(alarmAction);
    }

    // ------------------------------------------------------------------
    // Standalone DynamoDB projection schedule — daily `etl:dynamodb` (#1218).
    //
    // `etl:dynamodb` mirrors ReciterAI's `reciterai` DynamoDB table into the
    // `opportunity` + scholar tables. It is already a NIGHTLY step, but it sits
    // after `etl:ed`, which the on-prem-routing gap (#443) blocks — so the nightly
    // aborts before reaching it and newly-published opportunities 404 until an
    // operator re-projects by hand (OPERATIONS-RUNBOOK § Run a one-off ETL task). This standalone
    // daily schedule runs just that one step so the funding-matcher corpus stays
    // fresh independent of the blocked nightly. Idempotent upsert, so a double-run
    // with the nightly (once #443 lands) is harmless; retire the stopgap then.
    //
    // Like the curated-tables backup above, the WHOLE block is creation-gated on
    // `opportunityProjectionScheduleEnabled` (prod ships nothing until the prod
    // corpus is published), not just the rule's Enabled flag. Reuses the 8 GB ETL
    // task def + SG + private-egress subnets (same placement as the nightly step).
    // ------------------------------------------------------------------
    if (envConfig.opportunityProjectionScheduleEnabled) {
      const projectionUnit = taskUnitFor("etl:dynamodb"); // base (IAM scan, no creds)
      const projectionTask = new tasks.EcsRunTask(this, "TaskOpportunityProjection", {
        integrationPattern: sfn.IntegrationPattern.RUN_JOB,
        cluster: ecsCluster,
        taskDefinition: projectionUnit.taskDefinition,
        launchTarget: new tasks.EcsFargateLaunchTarget({
          platformVersion: ecs.FargatePlatformVersion.LATEST,
        }),
        assignPublicIp: false,
        subnets: etlTaskSubnets,
        securityGroups: [etlSecurityGroup],
        containerOverrides: [
          {
            containerDefinition: projectionUnit.container,
            command: ["npm", "run", "etl:dynamodb"],
          },
        ],
        // A full reciterai scan + upsert; 1h is generous over cold start + the
        // 10k-scholar/opportunity projection, and well under the daily cadence so
        // a wedged run can't stack on the next fire.
        taskTimeout: sfn.Timeout.duration(Duration.hours(1)),
      });
      projectionTask.addRetry({
        errors: ["States.TaskFailed", "States.Timeout"],
        maxAttempts: 1,
        backoffRate: 2,
        interval: Duration.minutes(1),
      });
      projectionTask.addCatch(
        new tasks.SnsPublish(this, "NotifyOpportunityProjection", {
          topic: this.failureTopic,
          subject: `SPS opportunity projection ${env} -- run failed`,
          message: sfn.TaskInput.fromObject({
            env,
            step: "OpportunityProjection",
            stateMachine: sfn.JsonPath.stateMachineName,
            execution: sfn.JsonPath.executionName,
            error: sfn.JsonPath.stringAt("$.error"),
          }),
        }).next(
          new sfn.Fail(this, "FailOpportunityProjection", {
            cause: "opportunity projection run failed",
          }),
        ),
        { errors: ["States.ALL"], resultPath: "$.error" },
      );

      const projectionSmLogGroup = new logs.LogGroup(this, "OpportunityProjectionSmLogGroup", {
        logGroupName: `/aws/states/opportunity-projection-${env}`,
        retention: logRetention,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const opportunityProjectionStateMachine = new sfn.StateMachine(
        this,
        "OpportunityProjectionStateMachine",
        {
          stateMachineName: `scholars-opportunity-projection-${env}`,
          stateMachineType: sfn.StateMachineType.STANDARD,
          definitionBody: sfn.DefinitionBody.fromChainable(projectionTask),
          // #2286 -- 135 min, not 65: the task's own retry (1h timeout x 2
          // attempts + 1 min interval = 121 min worst case) exceeded the old
          // 65 min machine timeout, so a hung projection hit TIMED_OUT
          // before its retry could exhaust -- and TIMED_OUT runs no Catch,
          // so the failure that should have paged never did. Next run is a
          // day away, so widening this (still trivial next to the 24h
          // cadence) beats shrinking a retry that buys a real day of
          // coverage on a step whose own comment says it can genuinely take
          // most of an hour.
          timeout: Duration.minutes(135),
          logs: {
            destination: projectionSmLogGroup,
            level: sfn.LogLevel.ERROR,
            includeExecutionData: false,
          },
          tracingEnabled: true,
        },
      );

      // Daily at 06:30 UTC -- after the curated-tables backup (06:00), before the
      // nightly window (07:00); refreshes the corpus ahead of the workday.
      const projectionRule = new events.Rule(this, "OpportunityProjectionScheduleRule", {
        ruleName: `sps-opportunity-projection-${env}`,
        description: `SPS opportunity projection (etl:dynamodb) -- daily 06:30 UTC (${env}). #1218.`,
        schedule: events.Schedule.cron({ minute: "30", hour: "6" }),
        enabled: true,
      });
      projectionRule.addTarget(
        new eventsTargets.SfnStateMachine(opportunityProjectionStateMachine, {
          input: events.RuleTargetInput.fromObject({}),
          retryAttempts: 0,
        }),
      );

      // Cadence alarm -- silent schedule death (rule disabled, IAM gap) would let
      // the corpus go stale unnoticed. Alarm if no execution started across two
      // consecutive 1-day windows (~2 missed daily fires); the Catch above owns
      // failed runs, this owns absence.
      const projectionCadenceAlarm = new cloudwatch.Alarm(
        this,
        "OpportunityProjectionCadenceAlarm",
        {
          alarmName: `sps-opportunity-projection-cadence-${env}`,
          alarmDescription: `SPS opportunity projection (${env}) -- cadence missed (no execution started in ~2 days). Next: confirm the daily rule is enabled and the state-machine IAM is intact; run 'npm run etl:dynamodb' via run-task to bridge the gap.`,
          metric: new cloudwatch.Metric({
            namespace: "AWS/States",
            metricName: "ExecutionsStarted",
            statistic: cloudwatch.Stats.SUM,
            period: Duration.days(1),
            dimensionsMap: {
              StateMachineArn: opportunityProjectionStateMachine.stateMachineArn,
            },
          }),
          evaluationPeriods: 2,
          datapointsToAlarm: 2,
          threshold: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.BREACHING,
        },
      );
      projectionCadenceAlarm.addAlarmAction(alarmAction);

      // Status alarm -- see the note on CurationBackupStatusAlarm above. The
      // retry budget overruns the machine timeout by even more here: 2 attempts
      // x 1h plus a 1 min interval = 121 min under a 65 min cap, so a wedged
      // reciterai scan is killed as TIMED_OUT with no Catch and no publish. The
      // cadence alarm cannot see it, because the execution did start.
      const projectionStatusAlarm = new cloudwatch.Alarm(this, "OpportunityProjectionStatusAlarm", {
        alarmName: `sps-opportunity-projection-status-${env}`,
        alarmDescription: `SPS opportunity projection (${env}) -- a run did not finish successfully: it failed, ran out of time, or was stopped. The funding-matcher corpus keeps serving the last good projection; newly-published opportunities will 404 until this lands. Next: open the Step Functions execution for scholars-opportunity-projection-${env} and read the task's logs. Nothing retries before tomorrow's 06:30 UTC fire -- run 'npm run etl:dynamodb' via run-task to close the gap.`,
        // Daily cadence => 1 day period; 1 * 86400 <= 604800.
        metric: unsuccessfulMetric(
          { StateMachineArn: opportunityProjectionStateMachine.stateMachineArn },
          Duration.days(1),
        ),
        evaluationPeriods: 1,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      projectionStatusAlarm.addAlarmAction(alarmAction);
    }

    // ------------------------------------------------------------------
    // ED email-visibility bridge — on-prem LDAP → S3 → RDS (#443).
    //
    // `etl:ed:export-email-visibility` reads the WCM Enterprise Directory
    // release codes over LDAPS (`edprovider.weill.cornell.edu:636`) and writes
    // `{cwid,emailVisibility}` NDJSON to
    // s3://wcmc-reciterai-artifacts/ed/email-visibility/bridge.ndjson;
    // `etl:ed:import-email-visibility` reads that object and writes
    // Scholar.emailVisibility in Aurora. Historically the export ran WCM-side
    // (an operator laptop on the WCM network) because the old Sps app VPC had no
    // on-prem route — the #443 blocker. The export then ran in the TGW-attached
    // scholars-dev VPC; since the move to the shared its-reciter-vpc01 (which is
    // TGW-attached, and where TaskEd binds the same LDAP host nightly) both
    // steps run in the ETL subnets (#3171):
    //   export  (needs LDAP + S3, NOT the DB)
    //     → import (needs S3 + the in-VPC Aurora, NOT LDAP).
    //
    // Both steps reuse the shared ETL task def (same image, same injected
    // SCHOLARS_LDAP_* + DATABASE_URL secrets); per-step differentiation is the
    // command override (and the task unit: the export routes to the LDAP def). The
    // export writes via the task role's IAM credentials, so the role gains a
    // narrow PutObject grant on the ed/* prefix below (it already had GetObject
    // for the import). Creation-gated on `edEmailVisibilityBridgeEnabled` (like
    // the curated backup): staging builds + schedules it; prod creates nothing
    // until the flag flips. See
    // docs/onprem-ed-export-runbook.md.
    // ------------------------------------------------------------------
    if (envConfig.edEmailVisibilityBridgeEnabled) {
      // The export writes the NDJSON via the task role's IAM credentials, so the
      // role needs PutObject on exactly the ed/* prefix (it already has
      // GetObject for the import). Scoped to ed/*; the rest of the shared
      // artifacts bucket stays read-only to this role.
      taskRole.addToPolicy(
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["s3:PutObject"],
          resources: ["arn:aws:s3:::wcmc-reciterai-artifacts/ed/*"],
        }),
      );

      // One bridge step: an EcsRunTask `.sync` with the same retry + SNS-catch
      // shape as the cadence steps, but with caller-supplied network placement.
      const buildBridgeStep = (
        idSuffix: string,
        npmScript: string,
        subnets: ec2.SubnetSelection,
        securityGroups: ec2.ISecurityGroup[],
      ): tasks.EcsRunTask => {
        // #1508 — the export leg reads LDAP (ldap def); the import leg is
        // base (S3 + Aurora). taskUnitFor routes by script.
        const unit = taskUnitFor(npmScript);
        const task = new tasks.EcsRunTask(this, `Task${idSuffix}`, {
          integrationPattern: sfn.IntegrationPattern.RUN_JOB,
          cluster: ecsCluster,
          taskDefinition: unit.taskDefinition,
          launchTarget: new tasks.EcsFargateLaunchTarget({
            platformVersion: ecs.FargatePlatformVersion.LATEST,
          }),
          assignPublicIp: false,
          subnets,
          securityGroups,
          containerOverrides: [
            {
              containerDefinition: unit.container,
              command: ["npm", "run", npmScript],
            },
          ],
          // LDAP bind + a few-thousand-row search + S3 put (or S3 get + DB
          // upsert) is seconds of work; 30 min is generous over cold start and
          // well under the weekly cadence so a wedged run can't stack.
          taskTimeout: sfn.Timeout.duration(Duration.minutes(30)),
        });
        task.addRetry({
          errors: ["States.TaskFailed", "States.Timeout"],
          maxAttempts: 1,
          backoffRate: 2,
          interval: Duration.minutes(1),
        });
        task.addCatch(
          new tasks.SnsPublish(this, `Notify${idSuffix}`, {
            topic: this.failureTopic,
            subject: `SPS ED email-visibility bridge ${env} -- ${idSuffix} failed`,
            message: sfn.TaskInput.fromObject({
              env,
              step: idSuffix,
              stateMachine: sfn.JsonPath.stateMachineName,
              execution: sfn.JsonPath.executionName,
              error: sfn.JsonPath.stringAt("$.error"),
            }),
          }).next(new sfn.Fail(this, `Fail${idSuffix}`, { cause: `${idSuffix} failed` })),
          { errors: ["States.ALL"], resultPath: "$.error" },
        );
        return task;
      };

      // Step 1: export (LDAP + S3, no DB). Same placement as TaskEd, which binds
      // the same on-prem LDAP host from the shared VPC every night.
      const edExportTask = buildBridgeStep(
        "EdEmailVisibilityExport",
        "etl:ed:export-email-visibility",
        etlTaskSubnets,
        [etlSecurityGroup],
      );
      // Step 2: import (S3 + in-VPC Aurora, no LDAP). A failed
      // export Catches to a Fail above, so the import only runs on a fresh file.
      const edImportTask = buildBridgeStep(
        "EdEmailVisibilityImport",
        "etl:ed:import-email-visibility",
        etlTaskSubnets,
        [etlSecurityGroup],
      );
      edExportTask.next(edImportTask);

      const edBridgeLogGroup = new logs.LogGroup(this, "EdEmailVisibilityBridgeSmLogGroup", {
        logGroupName: `/aws/states/ed-email-visibility-${env}`,
        retention: logRetention,
        removalPolicy: RemovalPolicy.RETAIN,
      });
      const edBridgeStateMachine = new sfn.StateMachine(
        this,
        "EdEmailVisibilityBridgeStateMachine",
        {
          stateMachineName: `scholars-ed-email-visibility-${env}`,
          stateMachineType: sfn.StateMachineType.STANDARD,
          definitionBody: sfn.DefinitionBody.fromChainable(edExportTask),
          // #2286 -- 135 min, not 60: TWO sequential steps each share the
          // same buildBridgeStep retry shape (30 min timeout x 2 attempts +
          // 1 min interval = 61 min worst case EACH), so the combined
          // worst case is ~122 min -- already past the old 60 min machine
          // timeout on the FIRST step alone. A hung export or import hit
          // TIMED_OUT before its retry could exhaust, and TIMED_OUT runs no
          // Catch, so the failure that should have paged never did. Next
          // run is a week away, so widening this (still trivial next to the
          // weekly cadence) beats shrinking a retry on the leg that talks to
          // the flaky on-prem LDAP path (#443).
          timeout: Duration.minutes(135),
          logs: {
            destination: edBridgeLogGroup,
            level: sfn.LogLevel.ERROR,
            includeExecutionData: false,
          },
          tracingEnabled: true,
        },
      );

      // Weekly, Sunday 05:00 UTC — a quiet slot ahead of the 06:00 curated
      // backup / 07:00 nightly / 12:00 weekly cadences. Email-visibility release
      // codes change slowly, so weekly is ample. enabled:true — the whole block
      // is already creation-gated on the flag, so reaching here means this env
      // should run it.
      const edBridgeRule = new events.Rule(this, "EdEmailVisibilityBridgeScheduleRule", {
        ruleName: `sps-ed-email-visibility-${env}`,
        description: `SPS ED email-visibility bridge -- weekly Sun 05:00 UTC (${env}). #443.`,
        schedule: events.Schedule.cron({
          minute: "0",
          hour: "5",
          weekDay: "SUN",
        }),
        enabled: true,
      });
      edBridgeRule.addTarget(
        new eventsTargets.SfnStateMachine(edBridgeStateMachine, {
          input: events.RuleTargetInput.fromObject({}),
          retryAttempts: 0,
        }),
      );

      // Cadence alarm — absence is the load-bearing signal (a silently disabled
      // rule or IAM gap means emailVisibility quietly goes stale). No execution
      // started across a trailing 7-day window => alarm. 1 * 7d = 604800s, at the
      // CloudWatch <=604800 ceiling (same shape as the weekly cadence alarm). The
      // per-step Catch above already notifies on a failed run; this owns absence.
      const edBridgeCadenceAlarm = new cloudwatch.Alarm(
        this,
        "EdEmailVisibilityBridgeCadenceAlarm",
        {
          alarmName: `sps-ed-email-visibility-cadence-${env}`,
          alarmDescription: `SPS ED email-visibility bridge (${env}) -- cadence missed (no execution started in ~1 week). Next: confirm the weekly rule is enabled + the on-prem TGW path is up; run the bridge via run-task to bridge the gap. See docs/onprem-ed-export-runbook.md.`,
          metric: new cloudwatch.Metric({
            namespace: "AWS/States",
            metricName: "ExecutionsStarted",
            statistic: cloudwatch.Stats.SUM,
            period: Duration.days(7),
            dimensionsMap: {
              StateMachineArn: edBridgeStateMachine.stateMachineArn,
            },
          }),
          evaluationPeriods: 1,
          threshold: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.BREACHING,
        },
      );
      edBridgeCadenceAlarm.addAlarmAction(alarmAction);

      // Status alarm -- see the note on CurationBackupStatusAlarm above. The
      // export half alone allows 2 attempts x 30 min plus a 1 min interval = 61
      // min against the machine's 1h timeout, so an LDAP bind that hangs takes
      // the machine over its cap and it dies as TIMED_OUT: no Catch, no publish,
      // and the cadence alarm stays green because the execution did start.
      const edBridgeStatusAlarm = new cloudwatch.Alarm(this, "EdEmailVisibilityBridgeStatusAlarm", {
        alarmName: `sps-ed-email-visibility-status-${env}`,
        alarmDescription: `SPS ED email-visibility bridge (${env}) -- a run did not finish successfully: it failed, ran out of time, or was stopped. Scholar email visibility keeps the values from the last good run; new release-code changes are not applied. Next: open the Step Functions execution for scholars-ed-email-visibility-${env}, see which half (export or import) is red, and read its logs -- an export failure usually means the on-prem LDAP path is down. Nothing retries before next Sunday 05:00 UTC.`,
        // Weekly cadence => 7 day period, the same shape (and the same
        // ceiling) as the cadence alarm above: 1 * 604800 <= 604800.
        metric: unsuccessfulMetric(
          { StateMachineArn: edBridgeStateMachine.stateMachineArn },
          Duration.days(7),
        ),
        evaluationPeriods: 1,
        threshold: 0,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      edBridgeStatusAlarm.addAlarmAction(alarmAction);

      new CfnOutput(this, "EdEmailVisibilityBridgeStateMachineArn", {
        value: edBridgeStateMachine.stateMachineArn,
        description:
          "SPS ED email-visibility bridge state machine ARN (#443; export → import, both in the ETL subnets).",
      });
    }

    // ------------------------------------------------------------------
    // Outputs. Surface the SNS topic ARN (B23 subscribes PagerDuty),
    // each state-machine ARN (operator runbook uses them in
    // start-execution / describe-execution calls), and the ETL task
    // family for parity with AppStack's similar outputs.
    // ------------------------------------------------------------------
    new CfnOutput(this, "EtlFailureTopicArn", {
      value: this.failureTopic.topicArn,
      description: "SPS ETL failure SNS topic ARN (B23 subscribes PagerDuty).",
    });
    new CfnOutput(this, "EtlPageTopicArn", {
      value: this.pageTopic.topicArn,
      description: "SPS ETL P1 page SNS topic ARN (abort-tier step failures; PR-7).",
    });
    new CfnOutput(this, "EtlTaskFamily", {
      value: this.etlTaskDefinition.family,
      description: "SPS ETL Fargate task family.",
    });
    new CfnOutput(this, "BulkDataRuleTaskFamily", {
      value: this.bulkDataRuleTaskDefinition.family,
      description:
        "SPS bulk-data-rule pipeline Fargate task family — manually triggered via run-task, no cadence step launches it.",
    });
    new CfnOutput(this, "CurationBackupBucketName", {
      value: curationBackupBucket.bucketName,
      description: "SPS curated-tables logical-backup bucket (backup:curated uploads here).",
    });
    new CfnOutput(this, "GrantsExportBucketName", {
      value: grantsExportBucket.bucketName,
      description:
        "SPS grants bulk-export bucket (export:grants-bulk uploads grants.ndjson here).",
    });
    new CfnOutput(this, "NightlyStateMachineArn", {
      value: this.nightlyStateMachine.stateMachineArn,
      description: "SPS nightly ETL state machine ARN.",
    });
    new CfnOutput(this, "HonorsStateMachineArn", {
      value: this.honorsStateMachine.stateMachineArn,
      description: "SPS honors-list scrape state machine ARN (weekly + honors Run now).",
    });
    new CfnOutput(this, "WeeklyStateMachineArn", {
      value: this.weeklyStateMachine.stateMachineArn,
      description: "SPS weekly ETL state machine ARN.",
    });
    new CfnOutput(this, "AnnualStateMachineArn", {
      value: this.annualStateMachine.stateMachineArn,
      description: "SPS annual ETL state machine ARN.",
    });
    new CfnOutput(this, "HeartbeatStateMachineArn", {
      value: this.heartbeatStateMachine.stateMachineArn,
      description: "SPS data-freshness heartbeat state machine ARN (#595).",
    });
    new CfnOutput(this, "ReconcileServiceName", {
      value: reconcileService.serviceName,
      description: "SPS suppression search-index reconciler ECS service (#393).",
    });
    new CfnOutput(this, "CdnReconcileServiceName", {
      value: cdnReconcileService.serviceName,
      description: "SPS CloudFront-invalidation reconciler ECS service (#353).",
    });
  }
}
