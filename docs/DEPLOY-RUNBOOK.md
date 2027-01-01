# Deploy runbook

This is the operator reference for shipping a build of the Scholars Profile System to staging or production. It pairs with `.github/workflows/deploy.yml`, which automates the same deploy pipeline. Read this end-to-end once; thereafter, use it as the lookup for emergencies and the prod pre-deploy checklist.

Closes the documentation half of [#108](https://github.com/wcmc-its/Scholars-Profile-System/issues/108) (B09 deploy-workflow) and [#111](https://github.com/wcmc-its/Scholars-Profile-System/issues/111) (B12 deploy strategy + rollback). Companion to [`docs/PRODUCTION_ADDENDUM.md` § AppStack](./PRODUCTION_ADDENDUM.md#appstack), [`docs/PRODUCTION_ADDENDUM.md` § Schema migration policy](./PRODUCTION_ADDENDUM.md#schema-migration-policy), [`docs/STAGING.md`](./STAGING.md), and [`ADR-004` Deploy strategy](./ADR-004-deploy-strategy.md).

## Normal path

A typical end-to-end deploy looks like this:

| Step | Owner | Duration | What happens |
|---|---|---|---|
| 1 | Developer | — | PR merges to `master`. |
| 2 | `deploy.yml` | ~30 s | OIDC handshake; assume `sps-deploy-staging`; query `Sps-App-staging` outputs. |
| 3 | `deploy.yml` | ~3 min | `docker build` of the Next.js standalone image. |
| 4 | `deploy.yml` | ~30 s | Push to `scholars-app-staging:${sha}` + `:latest`. |
| 5 | `deploy.yml` | ~30 s (no-op typical) | Run `sps-migrate-staging` Fargate task; wait for stopped; assert `exitCode == 0`. |
| 6 | `deploy.yml` | ~3 min | `ecs update-service --task-definition sps-app-staging:<new-pinned-revision>` triggers rolling replacement (#2121). |
| 7 | `deploy.yml` | ~5 min worst-case | `ecs wait services-stable` polls every 15 s until `runningCount == desiredCount` and the older deployment count drops to zero. |
| 8 | `deploy.yml` | ~10 s | Curl `/api/health` against the public ALB DNS; retry up to 5 times with 5 s gap. |

Total wall-clock for a staging deploy with no pending migrations: ~7-9 minutes. A migration adds whatever Prisma needs to apply it. The 3-minute rolling-replacement step is the constant cost of zero-downtime for ECS Fargate.

> ⚠️ **A branch→staging deploy reverts master-only ETL fixes.** `gh workflow run deploy.yml --ref staging/<name> -f env=staging` is permitted (the `staging` Environment admits only `master` and `staging/*` branches, so push a feature branch as `staging/<name>` first; the "refuse non-master" guard fires only for prod) and rebuilds **both** `scholars-app-staging:latest` **and** `scholars-etl-staging:latest` from that branch. The run also pins the staging ETL task families to that branch's ETL image (#2144), so deploying a feature branch silently rolls staging ETL back to that branch's last master merge-base until master is redeployed. Before/after a branch deploy: `git merge-base --is-ancestor <fixSHA> <deployed-sha-tag>` on the ECR image tag, and redeploy master when done. (Bit us 2026-07-04: a feature-branch deploy reverted merged revalidate fixes #1473/#1474.)

To promote a tested build to **production**:

1. Open `Actions -> Deploy` in the GitHub UI.
2. Click `Run workflow`. Pick **branch `master`** (the OIDC sub-claim enforces this) and **env `prod`**.
3. Click the green `Run workflow` button. The job lands in `Awaiting approval` state.
4. The `prod` GitHub Environment's required reviewer (you) gets the approval prompt; click `Approve and deploy`.
5. The same deploy pipeline runs against `Sps-App-prod`, the prod ECR repo, and the prod ECS service.

The CLI equivalent of step 2 is `gh workflow run deploy.yml --ref master -f env=prod`. Approval still gates the run.

## Why rolling, not blue/green

The deploy is rolling: ECS replaces old tasks one (or two) at a time, with `minHealthy=100% / maxHealthy=200%`. We deliberately did not implement blue/green via `aws ecs create-deployment` with a CodeDeploy traffic shift. Four reasons:

1. **Small fleet.** Staging runs 1 task, prod runs 2. The "extra task during deploy" cost (1 -> 2 briefly; 2 -> 3 briefly) is trivial. A blue/green pattern needs a second, idle task-set that doubles steady-state cost for no operational benefit at this scale.
2. **Additive-only migrations.** Per `CONTRIBUTING.md` § "No rollback. Fix forward.", every migration is backwards-compatible with the previous app version. The previous version reads the old shape; the new column is unused until the next deploy makes it active. That property is what makes a rolling deploy safe: at any moment during the rolling window, both versions are running against a schema they can both read.
3. **Circuit-breaker covers the failure mode, including a bad image.** `cdk/lib/app-stack.ts` sets `circuitBreaker: { rollback: true }` on the service. If new tasks fail health-checks during the rolling window, ECS reverts to the previous task-set without operator intervention. The deploy workflow registers a new, digest-pinned task-definition revision every deploy (#2121) — the previous task-set is a genuinely distinct, immutable image, so the breaker is a real recovery, not a rollback→re-pull→fail loop against the same mutable tag. The remaining gap is behavioral regressions that pass health checks but degrade real traffic; for that case the operator path is the revision-based rollback in [`rollback-runbook.md`](./rollback-runbook.md), and § "Bad image" below.
4. **Operational simplicity.** Rolling = one workflow file, one IAM role, no CodeDeploy hook Lambdas, no traffic-shift policies to maintain.

Revisit the decision when **any** of:

- Steady-state fleet exceeds 4 tasks per env (the "extra task" cost stops being trivial).
- Sustained traffic exceeds 100 RPS to the public ALB (so a 3-minute rolling window has user-visible impact on a few tens of thousands of requests).
- p99 latency budget tightens below 200 ms (a draining task's in-flight requests have a longer tail than 200 ms; rolling replacement starts showing up in p99).
- An external compliance requirement mandates atomic traffic shifts.
- A multi-AZ failure-isolation requirement appears (blue/green can pin task-sets to specific AZs).

None of these are true today. If two become true, open a workstream to implement CodeDeploy blue/green; the AppStack outputs are already shaped to feed it.

## The deploy pipeline contract

Lifted from `docs/PRODUCTION_ADDENDUM.md` § "Where migrations run" and codified in `.github/workflows/deploy.yml`. Steps 3 and 4 self-skip (with a warning) until their task families are deployed; once present they are fail-closed gates that run **before** migrate and the service roll:

```
1. build image
2. push to ECR (app image + ETL batch image)
2a. pin task-definition revisions (#2121)
     clone each family's (sps-app / sps-migrate / sps-db-bootstrap /
     sps-verify-grants) current active revision, repoint only the `image`
     field to this deploy's immutable `<repo>@sha256:...` digest, register
     as a new revision; every step below targets that exact revision, never
     a bare family name -- falls back to the bare family name when a family
     isn't provisioned yet, same self-skip posture as steps 3-4
2b. sync static assets to S3 (#700)
     docker cp .next/static out of the just-pushed image, then `aws s3 sync`
     (additive, NO --delete) to the EdgeStack static-asset bucket so old
     content-hashed chunks survive a deploy and never 404; non-fatal, self-
     skips until `cdk deploy Sps-Edge-<env>` has created the bucket + output
3. db-bootstrap task (#493)
     provisions scholars_audit + the app-rw INSERT grant, as the least-priv
     sps_bootstrap user; idempotent
     exit 0 -> continue; non-zero -> fail the deploy, do not roll the service
4. verify-grants task (ADR-009)
     asserts every managed DB role's live grants == its pinned golden list;
     read-only; fails closed on ANY drift (excess or missing)
     exit 0 -> continue; non-zero -> fail the deploy, do not roll the service
5. run migration task
     image:   same image as the new app version
     command: prisma migrate deploy
     secret:  scholars/{env}/db/app-rw (writer DSN, injected via task-execution role)
     exit 0 -> continue; non-zero -> fail the deploy, do not roll the service
6. update ECS service -> rolling deploy of the new image
7. wait for stability + smoke test
```

This order is load-bearing. db-bootstrap runs first so the audit schema + grant exist; verify-grants then confirms the whole DB role model is intact before any credential is used to migrate; the migration runs **before** the service updates because the schema must be ready when the new app version starts; the previous app version is still serving traffic throughout (additive-only rule makes this safe). If any gate (3, 4, 5) fails, step 6 never fires and the previous app version continues serving against the unchanged schema.

Any out-of-band deploy (e.g. an operator running `aws ecs update-service` manually because the workflow is broken) MUST follow the same order: db-bootstrap and verify-grants MUST exit 0, then the migration task MUST exit 0, before the service is rolled. Skipping the migration step risks shipping a new app version against an old schema; skipping verify-grants risks rolling on a drifted/over-privileged DB role model; skipping the ordering risks shipping a new schema before the app that needs it.

## Manual `cdk deploy Sps-App-<env>` keeps the digest pin (#2343)

Flags and task env live in the task definition, so lighting one is a manual `cdk deploy Sps-App-<env>`. Until #2343 that deploy re-registered `sps-app-<env>` and `sps-migrate-<env>` on mutable `:latest`, discarding the pin from step 2a: any task started under that revision (scale-out, crash restart, AZ rebalance) pulled whatever `:latest` pointed at in that moment. Pass the digest the service is already running and the CDK-registered revision stays pinned to that image. The deploy then changes env only, never the image:

```sh
cd cdk
digest=$(../scripts/release/running-app-digest.sh prod)   # read-only aws ecs describe/list
npx cdk diff   --exclusively Sps-App-prod -c env=prod -c appImageDigest="$digest"
npx cdk deploy --exclusively Sps-App-prod -c env=prod -c appImageDigest="$digest"
```

- **Prod is gated.** A synth, diff or deploy that selects `Sps-App-prod` without `-c appImageDigest` fails with a `#2343` validation error. This includes deploying another prod stack without `--exclusively`, because that deploy pulls `Sps-App-prod` in as an upstream dependency. `cdk deploy --exclusively Sps-Edge-prod` (or `Sps-Etl-prod`, and so on) is unaffected.
- **Escape hatch.** Pass `-c allowLatestAppImage=true` to synthesize on `:latest` on purpose. Use it for the bootstrap two-step (ECR empty, nothing running) and for CI's `Synth (prod)` step. The next `deploy.yml` run re-pins either way.
- **Staging is not gated.** Every push to master re-pins it through `deploy.yml`. It honours `-c appImageDigest` too: `digest=$(../scripts/release/running-app-digest.sh staging)`.
- **What the script reads.** It takes the digest from the service's current task definition when that revision is pinned. If an unpinned revision is live, it takes the `imageDigest` ECS recorded on the RUNNING app containers, but only when every task agrees. It never reads ECR `:latest`, because that is what the service would pull next, not what it is running. It exits non-zero instead of guessing, for example mid-rollout.
- **Scope.** The pin applies to the app image families (`sps-app`, `sps-migrate`). The ETL-image families in the same stack (`sps-db-bootstrap`, `sps-verify-grants`, `sps-search-eval-canary`) stay on `:latest`: nothing long-running uses them, and `deploy.yml` registers a pinned revision of each right before it runs them.
- **`Sps-Etl-<env>` families are pinned per `deploy.yml` run (#2144).** The Step Functions state machines reference each ETL family by bare name, so a step launches the family's newest ACTIVE revision. The `deploy.yml` pin step registers a revision of each of the seven families (`sps-etl`, `sps-etl-sources`, `sps-etl-ldap`, `sps-etl-reciter-api`, `sps-etl-ctsc`, `sps-reconcile`, `sps-cdn-reconcile`, all `-<env>`) pinned to that run's `scholars-etl-<env>@sha256:...` digest. ETL code still ships on the `deploy.yml` run with no `cdk deploy`, but a bare `docker push :latest` no longer changes what runs. `sps-bulk-data-rule-<env>` uses its own repo and stays on `:latest`. Check a family's image (expect `@sha256:`):

  ```bash
  aws ecs describe-task-definition --task-definition sps-etl-<env> \
    --query "taskDefinition.containerDefinitions[?name=='etl'].image" --output text
  ```
- **Caveat: `cdk deploy Sps-Etl-<env>` unpins.** When that deploy changes a task definition, CloudFormation registers a new revision on `:latest`. It becomes the newest ACTIVE revision, so that family runs `:latest` until the next `deploy.yml` run. Re-run `deploy.yml` for the env after any `Sps-Etl` deploy that touches a task definition.
- **ETL rollback.** Deregistering the newest revision of a family hands the next step launch to revision N-1. That is a rollback **only if N-1 is itself a pinned `@sha256:` clone** from an earlier `deploy.yml` run. If N-1 is on `:latest`, deregistering N runs `:latest`, and `:latest` now points at the bad build, because the bad run pushed it. N-1 is on `:latest` on the first `deploy.yml` run after #2144 lands, and after any `cdk deploy Sps-Etl-<env>` that touched that family. Rules:
  - Only touch families the bad run actually pinned (its newest revision's image is the bad digest). A family the run skipped, or that a later `cdk deploy` re-registered, is not the bad revision.
  - Only deregister when N-1 is `@sha256:` and not the bad digest. Never deregister a family's last ACTIVE revision.
  - Otherwise, re-pin a known-good build: `gh run rerun <run-id-of-last-good-deploy>` (a re-run keeps that run's original commit, so it passes the prod master-only guard; `workflow_dispatch --ref` takes only a branch or tag, not a SHA), or land a revert on master and deploy that. Either path also rolls back the **app** image and re-runs bootstrap/migrate, so first check that the DB has no forward-only migrations newer than that build.

  The loop below prints the newest two revisions per family and deregisters N only when the first two rules hold. Run it with `dry=1` first:

  ```bash
  env=staging                       # or prod
  bad=sha256:<bad-etl-image-digest> # from the bad run's pin step or ECR
  dry=1                             # set dry=0 to deregister
  for f in sps-etl sps-etl-sources sps-etl-ldap sps-etl-reciter-api sps-etl-ctsc sps-reconcile sps-cdn-reconcile; do
    case "$f" in sps-reconcile) c=reconcile ;; sps-cdn-reconcile) c=cdn-reconcile ;; *) c=etl ;; esac
    read -r newest prev <<<"$(aws ecs list-task-definitions --family-prefix "$f-$env" --status ACTIVE --sort DESC \
      --query 'taskDefinitionArns[0:2]' --output text)"
    img() { aws ecs describe-task-definition --task-definition "$1" \
      --query "taskDefinition.containerDefinitions[?name=='$c'].image | [0]" --output text; }
    n_img=$(img "$newest"); p_img=${prev:+$(img "$prev")}
    echo "$f-$env  N=$n_img  N-1=${p_img:-<none>}"
    if [[ "$n_img" != *"@$bad" ]]; then echo "  skip: newest is not the bad build"; continue; fi
    if [[ -z "$prev" || "$p_img" != *@sha256:* || "$p_img" == *"@$bad" ]]; then
      echo "  skip: N-1 is missing, on :latest, or also bad; re-run the last good deploy (gh run rerun) or deploy a revert"; continue
    fi
    if [[ "$dry" == 0 ]]; then
      aws ecs deregister-task-definition --task-definition "$newest" --query 'taskDefinition.taskDefinitionArn' --output text
    else echo "  would deregister $newest"; fi
  done
  ```

## EdgeStack (CloudFront) — MANUAL deploy, not in CI

`Sps-Edge-${env}` (the CloudFront distribution) is **deliberately not in `deploy.yml`**. Pushing to `master` deploys only AppStack's app image (staging); the distribution is changed by a human running `cdk deploy` from the repo. The app deploy and the EdgeStack deploy are **two separate mechanisms** — a change touching both (e.g. the #700 static-asset split) is rolled out as: merge → `cdk deploy` the stacks → app deploy populates anything CI-side.

Emergency origin backout (NetScaler VIP down, move CloudFront back onto the ALB): see [`network-security-topology.md` § Origin backout](./network-security-topology.md#origin-backout-netscaler-vip-to-alb-1936). It is a `config.ts` change, then an `--exclusively Sps-App-<env>` deploy (which reopens ALB :80), then an `--exclusively Sps-Edge-<env>` deploy, and it lands `http-only` on ALB :80. Deploying Edge first takes the dynamic site down.

### Alias + cert are committed; the WAF sources its CIDRs from SSM (#1506)

The bare-deploy footgun (alias/cert/WAF stripped when the `-c` flags were omitted) is **fixed**:

- `edgeCustomDomain` + `edgeCertArn` are now committed to `SpsEnvConfig` (`config.ts`), so a bare deploy keeps the alias and viewer cert. A `-c edgeCustomDomain=/-c edgeCertArn=` flag still overrides if ever needed.
- The #461 WCM-only WAF is now **always built**. Its allowlist CIDRs (internal WCM/Qatar/NYP ranges, kept out of this public repo) are read at deploy time from an SSM StringList: `/sps/<env>/edge/allowed-cidrs`.

**One-time prerequisite — seed the SSM param before the first bare deploy.** If the param is absent, CloudFormation cannot resolve `AWS::SSM::Parameter::Value<List<String>>` and the deploy rolls back. Seed it with the **currently-live** IPSet contents so the deploy makes no access change (source of record for the full set is #876):

```
# read the live set first (guarantees no one loses access on cutover):
aws cloudfront get-distribution-config --id <dist-id> \
  --query 'DistributionConfig.WebACLId'   # -> then read that WebACL's IPSet
# seed (comma-separated, StringList):
aws ssm put-parameter --name /sps/<env>/edge/allowed-cidrs --type StringList \
  --value "<WCM-campus-CIDRs>" --overwrite   # actual ranges kept out of source
```

Then deploy — no per-flag context needed:

```
npx cdk diff --strict --exclusively Sps-Edge-<env> -c env=<env>
# verify: only [+] the SSM Parameter and [~] IPSet Addresses (literal -> Ref);
# NO destroy/Removed of WebACL/IPSet/Aliases/ViewerCertificate, then:
npx cdk deploy --require-approval never --exclusively Sps-Edge-<env> -c env=<env>
```

Pre-seed escape hatch: pass `-c edgeAllowedCidrs=<WCM-campus-CIDRs>` to both commands to supply the CIDRs inline instead of via SSM. CloudFront updates take ~5–15 min; background the deploy. `--exclusively` is mandatory (avoids touching sibling stacks).

### Ordering: AppStack BEFORE EdgeStack when a cross-stack ref is added

EdgeStack consumes AppStack exports (the public ALB, and — since #700 — the `sps-deploy-<env>` role ARN for the static-asset bucket policy). When a **new** cross-stack reference is added, the producing stack must be deployed first or EdgeStack rolls back with:

```
No export named Sps-App-<env>:ExportsOutput...DeployRole...Arn found
```

So deploy **`Sps-App-<env>` first** (publishes the export + the new `cloudformation:DescribeStacks`-on-Edge grant the CI sync needs), then `Sps-Edge-<env>`. Note `Sps-App-<env>` is otherwise manual too, and **prod lags master** (push-to-master deploys staging only) — so a prod AppStack deploy may carry unrelated accumulated drift; `cdk diff Sps-App-prod` first and confirm the delta is acceptable before deploying.

### Static-asset S3 origin (#700) activation order

1. `cdk deploy Sps-App-<env>` (export + DescribeStacks grant).
2. `cdk deploy Sps-Edge-<env>` (creates the bucket; `/_next/static/*` becomes an S3-primary / ALB-fallback origin group — assets still serve via the ALB fallback while the bucket is empty).
3. An app deploy then runs the **2b sync** step, populating S3. Until then the sync self-skips and the fallback serves assets — never a hard failure.

### HTML edge TTL + the one-time `/about` flush

The default behavior caps HTML at a 60 s edge TTL (so a force-static page's `s-maxage=1y` can't pin year-stale HTML referencing rotated-out chunks — the original /about "client-side exception"). The clamp governs only **new** cache fills; any object cached under the *old* policy keeps its long TTL until it expires. So **once, right after deploying the clamp to an env**, invalidate the affected long-cached HTML to force a re-fill under the new policy:

```
aws cloudfront create-invalidation --distribution-id <dist-id> --paths "/about" "/about/*"
```

This is the **only** invalidation the design needs — after it, the 60 s clamp + the S3 origin self-heal, and no deploy-time invalidation is ever required again.

## Media highlights inbound mail (Sps-InboundMail) — MANUAL, one time

`Sps-InboundMail` (`cdk/lib/inbound-mail-stack.ts`) receives the External Affairs "WCM in the News" digest at `clips@scholars-mail.weill.cornell.edu` and stores each message in S3 for the nightly `ClipsNightly` step (`etl/news/clips.ts`). It is an account-wide singleton: SES allows one active receipt rule set per account and region, so only the prod app declares it.

1. Deploy from `origin/master`: `cd cdk && npx cdk deploy -c env=prod Sps-InboundMail`.
2. Send ITS the `NameServers` stack output and ask them to delegate `scholars-mail.weill.cornell.edu` to those four NS records (same arrangement as `cviche.weill.cornell.edu`). Confirm with `dig +short NS scholars-mail.weill.cornell.edu`.
3. Activate the rule set. CloudFormation cannot do this. Only one rule set can be active per account, so first confirm nothing else is active (`aws ses describe-active-receipt-rule-set` should print nothing). Then run `aws ses set-active-receipt-rule-set --rule-set-name sps-inbound-mail`.
4. Once SES shows the domain as verified, ask External Affairs to add the address to their clips list.
5. After the first digest arrives (`aws s3 ls s3://sps-inbound-mail-<account>/clips/`), run `ClipsNightly` or wait for the nightly. Then check `/edit/media-highlights-queue` for the pending clips (clips have their own queue since #2756; `/edit/news-queue` is newsroom only). `ClipsNightly` exists in an env only after `cdk deploy Sps-Etl-<env>` (prod: 2026-09-23).

Stopgap before step 4: load a forwarded `.eml` by hand on the ETL task family with `npm run etl:news-clips -- <file.eml>`. The profile section is behind `MEDIA_HIGHLIGHTS_SECTION` (on in both envs; prod since 2026-09-24, #2757).

The same stack receives the Research Dean's weekly funding digest at `funding@scholars-mail.weill.cornell.edu` (prefix `funding/`), read by the weekly `FundingDigestWeekly` step (`etl/opportunities/funding-digest.ts`). Adding a receipt rule is a redeploy of `Sps-InboundMail`; the rule set stays active. Ask the Research Dean's office to subscribe the address to their funding-announcements list, not ALLPROTOCOLS. The step submits new digest links to ReciterAI's `SUBMISSION` queue in **prod only**, because that table is shared with staging; staging logs a dry run. ReciterAI's daily `reciterai-grants-daily` drain then scores them. To preview a digest by hand, run `npm run etl:funding-digest -- <file.eml>` without `SCHOLARS_ENV=prod`.

The same stack also receives CVs for CViche's email intake at `cv@scholars-mail.weill.cornell.edu` (rule `cviche-cv`, spam and virus scanning on, because CViche refuses any message whose `X-SES-Virus-Verdict` is not `PASS`). Those messages go to CViche's own bucket under `cviche/inbound/`, not to this stack's bucket. They hold CV attachments, so they follow CViche's retention. This is a stopgap: the plan is to move this stack into shared infrastructure. The bucket name is read at deploy time from the SSM String parameter `/cviche/inbound-mail-bucket` (`CVICHE_INBOUND_BUCKET_PARAM`), so it never appears in this public repo, and a deploy needs no extra flag. The bucket is imported, so this stack can't grant SES on it. CViche applies these **before the first deploy** of the rule, because SES test-writes when it creates the rule and the deploy fails without them:

- the SSM parameter `/cviche/inbound-mail-bucket` (String, value = the bucket name);
- a bucket-policy statement allowing `ses.amazonaws.com` to `s3:PutObject` on `cviche/inbound/*`, with condition `aws:SourceAccount` = this account;
- a statement in the bucket's KMS key policy (default encryption is SSE-KMS with a customer key) allowing `ses.amazonaws.com` `kms:Decrypt` and `kms:GenerateDataKey*`, with conditions `aws:SourceAccount` = this account and `aws:SourceArn` = `arn:aws:ses:us-east-1:<account>:receipt-rule-set/sps-inbound-mail:receipt-rule/cviche-cv`;
- a 30-day lifecycle expiry on `cviche/inbound/`.

The rule's S3 action deliberately passes no `kmsKey`. That would make SES encrypt client-side, which CViche's reader can't decrypt; the bucket's default SSE-KMS applies instead. Run `cd cdk && npx cdk diff --exclusively Sps-InboundMail -c env=prod` before deploying.

## Bootstrap two-step (first deploy of an env)

On the first deploy of `Sps-App-${env}`, ECR is empty and the ECS service can't pull an image. The first workflow run will fail at step "Build image" or "Push image" if the repo doesn't exist yet, or at step "Wait for service to stabilize" if ECR is empty. This is one-time setup per env, manual:

```sh
# 1. Deploy AppStack with desiredCount=0 so the service doesn't loop on
#    failed pulls.
cd cdk
#    allowLatestAppImage: nothing is running yet, so there is no digest to
#    pin (#2343). Required for prod; harmless for staging.
npx cdk deploy --exclusively Sps-App-${env} -c env=${env} -c appDesiredCount=0 -c allowLatestAppImage=true

# 2. Build + push a bootstrap image so :latest exists in the ECR repo.
ecr_uri=$(aws cloudformation describe-stacks \
  --stack-name Sps-App-${env} \
  --query 'Stacks[0].Outputs[?OutputKey==`EcrRepoUri`].OutputValue' --output text)

aws ecr get-login-password --region us-east-1 \
  | docker login --username AWS --password-stdin "$ecr_uri"

cd ..  # repo root
docker build --tag "$ecr_uri:bootstrap" --tag "$ecr_uri:latest" .
docker push "$ecr_uri:bootstrap"
docker push "$ecr_uri:latest"

# 3. Optionally run the migration task once to prove the wiring.
cluster=$(aws cloudformation describe-stacks --stack-name Sps-App-${env} \
  --query 'Stacks[0].Outputs[?OutputKey==`EcsClusterName`].OutputValue' --output text)
service=$(aws cloudformation describe-stacks --stack-name Sps-App-${env} \
  --query 'Stacks[0].Outputs[?OutputKey==`EcsServiceName`].OutputValue' --output text)
mig_family=$(aws cloudformation describe-stacks --stack-name Sps-App-${env} \
  --query 'Stacks[0].Outputs[?OutputKey==`EcsMigrationTaskFamily`].OutputValue' --output text)
netcfg=$(aws ecs describe-services --cluster "$cluster" --services "$service" \
  --query 'services[0].networkConfiguration' --output json)
aws ecs run-task --cluster "$cluster" \
  --task-definition "$mig_family" \
  --launch-type FARGATE \
  --network-configuration "$netcfg"

# 4. Re-deploy with desiredCount back to env default. Still no running task to
#    read a digest from, so :latest once more; the first deploy.yml run pins it.
cd cdk
npx cdk deploy --exclusively Sps-App-${env} -c env=${env} -c allowLatestAppImage=true
```

After step 4, the workflow can succeed on subsequent runs. Repeat the two-step for each env on its very first AppStack deploy. Subsequent CDK deploys (config changes, etc.) do not need it.

## One-time GitHub Environment setup

Before the workflow can enforce the prod approval gate, the `prod` GitHub Environment must exist with at least one required reviewer. This is a repo-settings UI action, not a workflow-file action:

1. Repository `Settings -> Environments -> New environment`.
2. Name: `prod` (must match the `inputs.env` choice exactly).
3. Configure `Required reviewers`: add at least one reviewer (the account owner).
4. Optional: configure `Deployment branches and tags -> Selected branches -> master` (defense-in-depth alongside the OIDC sub-claim).
5. Save.
6. Repeat for `staging` with no required reviewer (still useful so the Environment shows in the Actions UI alongside `prod`).

Until this is done, a `workflow_dispatch env=prod` run will execute without approval. The OIDC sub-claim still pins prod to `refs/heads/master`, so the deploy can only originate from master; but the explicit human click is the additional in-band safeguard this runbook expects.

## Emergency procedures

### Bad image, app returning 5xx

First check the ECS service event log:

```sh
aws ecs describe-services --cluster sps-cluster-${env} --services sps-app-${env} \
  --query 'services[0].events[:5]' --output table
```

If the circuit-breaker has already rolled back, you'll see `service ... rolled back to deployment ...` events. Investigate the failed image at leisure; production is back on the previous version.

If the new tasks are running but returning 5xx (e.g. a config bug that doesn't surface in the health-check path), the rollback is **operator-driven**. Every deploy registers a new, digest-pinned task-definition revision (#2121), so a previous revision is a genuinely distinct, immutable image:

```sh
# 1. Identify the previous known-good revision.
aws ecs list-task-definitions --family-prefix sps-app-${env} --sort DESC --max-items 5
aws ecs describe-task-definition --task-definition sps-app-${env}:<REVISION> \
  --query 'taskDefinition.containerDefinitions[?name==`app`].image' --output text

# 2. Point the service at that revision.
aws ecs update-service --cluster sps-cluster-${env} \
  --service sps-app-${env} --task-definition sps-app-${env}:<PREVIOUS_REVISION>
```

Do NOT trigger the workflow from a prior commit as your rollback path: that re-runs the migration step, and if the bad commit included a migration, you'll re-run an already-applied migration (no-op, slow) or attempt a downgrade-via-expand pattern that doesn't fit a hot rollback.

### Bad migration, schema is now in a bad state

There is no migration rollback. See `CONTRIBUTING.md` § "No rollback. Fix forward." for the policy. Operationally:

1. **Stop the bleeding.** If the app is still running against the old schema (migration succeeded but the new app code crashes on it), see "Bad image" above to roll the app back. The schema stays as the new shape; that's fine because migrations are additive — the previous app version reads the columns it already knew about and ignores the new ones.
2. **If the migration itself failed mid-way.** Prisma's `_prisma_migrations` table records partial applies. Check its `finished_at` and `applied_steps_count`. Do NOT run `prisma migrate resolve --rolled-back` against live traffic — it'll desync `_prisma_migrations` from the actual schema. Open a fix-forward PR that adds a new expand migration repairing whatever the partial migration broke; ship it through the normal pipeline.
3. **If the migration succeeded but caused a data integrity problem.** Backfill via a `scripts/backfills/` script (see below). Backfills are not migrations; they read and write rows under app-level invariants.

### Kill switch

When data damage is actively in progress (e.g. a runaway ETL writing bad rows, a leaked credential being exploited), drop the app to zero tasks:

```sh
aws ecs update-service --cluster sps-cluster-${env} \
  --service sps-app-${env} --desired-count 0
```

This drains all tasks within ~30 seconds (drain timeout). The app is now offline. Restore by setting `--desired-count` back to the env default (1 staging, 2 prod) once the root cause is contained.

Kill-switching prod is a P0 action. Notify any active operators before doing it; the user-visible symptom is a CloudFront `503 Service Unavailable` for every request.

## Backfill task invocation

Backfills are one-shot data jobs that run AFTER a successful deploy of the expand migration that created the column they populate. They are not migrations and they don't gate deploys. Per `scripts/backfills/README.md`:

**Run them on the ETL task family, not the app family.** A backfill is a `.ts` file executed with `tsx`, and the app image ships neither: the `runtime` stage is Next standalone (`.next/standalone` + the Prisma CLI closure), so `scripts/`, `etl/`, `lib/` and `tsx` are all absent and the task dies at start with `Error: Cannot find module 'tsx/cjs'`. The `etl` stage exists precisely for this — full dependency tree including `tsx`, whole source subset, Prisma client regenerated in-image (#454, see the stage comments in `Dockerfile`). Pick the ETL family the same way a manual `etl:*` run does — by credential group, per [`./OPERATIONS-RUNBOOK.md`](./OPERATIONS-RUNBOOK.md) §4; a backfill that only touches Aurora belongs on the base `sps-etl-${env}`.

```sh
# Build + push an image containing the backfill script (normal deploy
# pipeline does this -- the ETL image is a separate ECR repo, scholars-etl-*).

# Resolve the live ETL network config for $ENV. NEVER hardcode subnet/SG ids --
# see data-population-runbook.md section 3 for this snippet and why.
read ETL_SUBNETS ETL_SG < <(aws stepfunctions describe-state-machine \
  --state-machine-arn "$(aws stepfunctions list-state-machines \
     --query "stateMachines[?contains(name,'scholars-nightly-$ENV')].stateMachineArn|[0]" --output text)" \
  --query definition --output text \
  | python3 -c 'import sys,re
t=sys.stdin.read()
m=re.search(r"\"Subnets\"\s*:\s*\[([^\]]*)\].*?\"SecurityGroups\"\s*:\s*\[([^\]]*)\]", t, re.S)
print(",".join(s.strip().strip("\"") for s in m.group(1).split(",")), m.group(2).strip().strip("\""))')

backfill_script="2026-05-21-populate-author-orcid.ts"

aws ecs run-task --cluster sps-cluster-$ENV \
  --task-definition sps-etl-$ENV \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$ETL_SUBNETS],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --overrides "$(jq -nc \
    --arg script "$backfill_script" \
    '{containerOverrides:[{name:"etl",command:["npx","tsx",("scripts/backfills/"+$script),"--dry-run"]}]}')"
```

Run with `--dry-run` first. Inspect logs at `/aws/ecs/sps-etl-${env}` — the stream is `etl/etl/<task-id>`, so `aws logs get-log-events --log-stream-name "etl/etl/${task_arn##*/}"` reads back exactly the run you launched rather than whatever else the group is carrying. Re-run without `--dry-run` once satisfied. Re-runnability of the script (idempotent `WHERE` predicates, row-limit flag) is the script's responsibility, per the convention in `scripts/backfills/README.md`.

The container name is `etl`, not `app` — a `containerOverrides` entry naming a container the task definition does not have is rejected at task-start, not ignored.

⚠️ A backfill that imports `@/lib/db` must close its pools with the exported `disconnect()` — **not** `db.write.$disconnect()`, which leaves `db.read`'s second mariadb pool holding the event loop open whenever `DATABASE_URL_RO` is set. The task then sits in `RUNNING` long after printing its summary, holding 15 Aurora connections: the leak behind [`./OPERATIONS-RUNBOOK.md`](./OPERATIONS-RUNBOOK.md) §4 #14. Wrapping the container command in `timeout 600` is the belt-and-braces version.

## Pre-deploy checklist (production)

Before clicking `Approve and deploy` on a prod run:

- [ ] `cdk diff --exclusively Sps-App-prod -c env=prod -c appImageDigest=$(../scripts/release/running-app-digest.sh prod)` (from `cdk/`) is clean against the currently-deployed state, OR the diff has been reviewed and approved separately. (Unintended infra drift surfaces as a diff; the deploy workflow does NOT run `cdk diff`.)
- [ ] Same commit SHA has successfully deployed to staging within the last 72 hours. The "staging-mirrors-prod" rule (`docs/STAGING.md` § Smoke-test target) means a stale staging deploy is no warranty for prod.
- [ ] No Prisma migrations in the diff that haven't been previewed against staging. If there are migrations, the [Schema migration checklist](../.github/PULL_REQUEST_TEMPLATE.md) was completed on the originating PR.
- [ ] On-call coverage confirmed for the next 30 minutes. Rolling deploy is ~5 minutes; circuit-breaker rollback is automatic but post-incident root-cause is faster with a human paying attention.
- [ ] You can reach the AWS Console + the CloudWatch log groups (`/aws/ecs/sps-app-prod`, `/aws/ecs/sps-migrate-prod`) without re-auth. A blocked-on-MFA-renewal moment during a bad deploy is avoidable.

If any box is unchecked, fix it before clicking `Approve and deploy`.

## Reference

### AWS resources consumed

Read from `Sps-App-${env}` CloudFormation outputs (see [`docs/PRODUCTION_ADDENDUM.md` § Outputs surfaced for downstream stacks](./PRODUCTION_ADDENDUM.md#outputs-surfaced-for-downstream-stacks)):

| Output | Used by deploy.yml step | What it carries |
|---|---|---|
| `EcrRepoUri` | Build, Push | `docker push` destination |
| `EcsClusterName` | Migrate, Update, Wait | `aws ecs` cluster arg |
| `EcsServiceName` | Update, Wait | `aws ecs update-service` target |
| `EcsMigrationTaskFamily` | Migrate | `aws ecs run-task --task-definition` |
| `PublicAlbDns` | Origin backout only | CloudFront `HTTP_ONLY` origin while `edgeOriginHostname` is empty. The ALB has no :80 otherwise; smoke-test through the site or the origin hostname over HTTPS |

### OIDC trust shape

See [`docs/PRODUCTION_ADDENDUM.md` § GitHub Actions OIDC role](./PRODUCTION_ADDENDUM.md#github-actions-oidc-role-provisioned-unused-until-b09b12) for the trust policy. Summary: prod admits `repo:wcmc-its/Scholars-Profile-System:ref:refs/heads/master` only; staging admits any ref in the repo. Audience pinned to `sts.amazonaws.com`. The workflow's `Refuse prod from non-master ref` step is defense-in-depth on top of this AWS-side check.

### IAM permissions assumed (sps-deploy-${env})

ECR push on the SPS repo only; `ecs:RunTask` on the migration task family ARN; `ecs:UpdateService` + `DescribeServices` on the SPS service ARN; `ecs:DescribeTasks` + `ListTasks` on `cluster/sps-cluster-${env}/*`; `iam:PassRole` on the two task-side roles (conditioned to `iam:PassedToService=ecs-tasks.amazonaws.com`); `ecr:GetAuthorizationToken` (account-scoped — the one exception to the "no `*` Resource" rule). Asserted by `cdk/test/app-stack.test.ts`.

### Things to check if a deploy is wedged

1. **AssumeRole fails** (step "Configure AWS credentials"). Most often: prod from a non-master branch (the OIDC sub-claim refuses). Check `github.ref` in the failure log. Less often: the OIDC provider was removed or recreated; reconcile by re-deploying AppStack.
2. **Discover AppStack outputs returns nothing** (step "Discover AppStack outputs", `jq -e` exits non-zero). AppStack hasn't been deployed to that env yet. Run the bootstrap two-step.
3. **Build hangs > 10 min.** Check actions runner storage; if the Next.js build OOM'd, it usually exits not hangs. Re-run the workflow.
4. **Migration task hangs at `wait tasks-stopped`.** The task is stuck in `PROVISIONING` or `PENDING`. Likely missing subnet/SG config; check that `aws ecs describe-services --query services[0].networkConfiguration` returns non-empty.
5. **`wait services-stable` times out.** Either new tasks aren't passing health checks (check `/aws/ecs/sps-app-${env}` logs) or the circuit-breaker fired. `describe-services` event log will say which.
6. **Smoke test fails with HTTP 000.** Public ALB DNS not resolving, or curl can't reach :80. Usually: AppStack's public-ALB SG ingress is missing `0.0.0.0/0:80`; verify with `aws ec2 describe-security-groups --filters Name=group-name,Values=*public*`.
7. **Smoke test fails with HTTP 503.** New tasks haven't registered with the target group yet; the workflow may have raced ahead. Re-run; not a real defect.
8. **`verify-grants` task exits 1** (step "Run verify-grants task"; service NOT rolled). A managed DB role's live grants no longer equal its golden list (ADR-009). Read `/aws/ecs/sps-verify-grants-${env}` — the failure names the role and the EXCESS / MISSING grant tokens. EXCESS (e.g. `scholars.* ALL PRIVILEGES`) = a role was widened out-of-band; `REVOKE` the extra and re-run. MISSING = a grant was dropped, or a deliberate change to the role model wasn't reflected in the golden list (`scripts/verify-db-grants.ts` `ROLES`) — reconcile, then re-run. This gate is **not** retryable by re-running alone; the underlying grant drift must be fixed first.
