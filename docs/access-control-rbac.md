# Access control, RBAC & break-glass

**Audience.** Operators and ITS colleagues answering *"who can edit a profile / a unit /
prod data? who can deploy? how do we get in during an incident?"*

SPS has **three independent authorization layers**. Confusing them is the most common
mistake, so this doc separates them explicitly:

1. **Application RBAC** — who can read/edit *content* (profiles, units). SAML + Enterprise
   Directory + per-unit roles. *This is the layer most "who can change this?" questions are about.*
2. **AWS IAM** — what the *infrastructure principals* (ECS tasks, the deploy pipeline) can do.
3. **Database roles** — what each *DB connection* can do (read vs write vs audit-insert).

Plus **break-glass** — the emergency-access and kill-switch procedures.

> Sources: [`lib/edit/authz.ts`](../lib/edit/authz.ts) (the application predicates),
> [`lib/auth/`](../lib/auth/) (session + superuser), [`ADR-005` Amendment 1](./ADR-005-manual-override-layer.md)
> (unit RBAC), [`PRODUCTION_ADDENDUM.md`](./PRODUCTION_ADDENDUM.md) (IAM + secrets),
> [`DEPLOY-RUNBOOK.md`](./DEPLOY-RUNBOOK.md) (deploy gate + kill switch),
> [`saml-sp.md`](./saml-sp.md) (SSO).

---

## Layer 1 — Application RBAC (who can edit content)

### Identity (authentication)

- **Public read** requires **no login** — all `/scholars`, `/topics`, `/departments`,
  `/centers`, `/search` pages are anonymous.
- **Editing** requires **WCM SSO via SAML 2.0** (`login-proxy.weill.cornell.edu`). The
  session cookie is HttpOnly, Secure, SameSite=Lax, scoped to the host. There is never a
  token in a URL. `proxy.ts` gates `/edit/*` and `/api/edit/*`; an unauthenticated hit
  redirects to SSO. Session ≈ 8 h. See [`saml-sp.md`](./saml-sp.md).

### The roles

The in-app reference is `/edit/administrators` → **All roles** (superusers, observers,
content editors), built from [`lib/edit/role-catalog.ts`](../lib/edit/role-catalog.ts). Keep
that list and this table in step when a role's reach changes.

| Role | Source of truth | Re-checked | Can do |
|---|---|---|---|
| **Self** | `session.cwid == target.cwid` | per request | Edit *own* `overview`; hide *own* scholar / grant / education / appointment; hide *self* as a contributor on a publication; revoke a suppression *they* created. |
| **Superuser** | Enterprise Directory group `ITS:Library:Scholars/superuser-role` (LDAPS lookup of the group's `member` list, keyed on session CWID) | **every `/edit/*` GET and `/api/edit/*` POST** — never cached in the session | Everything: edit any field incl. `slug`, suppress/revoke anything (incl. whole-publication takedown), grant/revoke any unit role, view suppressed data on the superuser GET pages. |
| **Unit Owner** | a `unit_admin` row (`role=owner`) for the unit | per POST | Edit the unit (`description`, leadership, roster) **and manage access** (grant/revoke `owner`/`curator`) within the owned subtree; proxy-edit scholars whose LDAP-primary unit is in scope. |
| **Unit Curator** | a `unit_admin` row (`role=curator`) | per POST | Edit the unit **only**. Cannot delegate (cannot grant any role) — the load-bearing line that stops a curator self-escalating. |
| **comms_steward** | Enterprise Directory group, resolved via `isCommsSteward(cwid)`; whole role dark unless `COMMS_STEWARD_ENABLED=on` | per `/edit/*` GET / `/api/edit/*` POST, same as Superuser | Near-superuser profile parity across **all** scholars (bio, highlights, visibility, publication suppression) minus `slug` and unit create/delete. Edits any *existing* unit's content at curator parity. **2026-08-26 widening:** ALSO full access-management parity on every unit (department/division/center/core) — grant/revoke `owner`/`curator` rows anywhere, with no `unit_admin` row of their own — and full curator-parity on cores (content, leaders/roster, the claim queue). Still excluded: the `/edit/administrators` roster page, unit create/delete, and `slug`. See [`comms-steward-profile-editing-spec.md`](./comms-steward-profile-editing-spec.md) §3b/§11. |
| **Proxy editor** | a `scholar_proxy` row `(scholarCwid, proxyCwid)` — the scholar's explicit designee (#779, ADR-005 Amendment 3); the proxy holds **no other role** (not Self/Superuser/Unit role), enforced at grant **and** re-checked at every edit | per request, keyed on the **real** cwid | Edit *the granted scholar's* `overview`, profile links and section visibility, and hide *that scholar's* own misattributed publications — the `authorizeOverviewWrite` scope, on exactly that one scholar. Cannot edit `slug`/upstream fields; cannot manage the proxy list. Distinct from a Unit Owner/Curator's unit-scoped proxy edit. |
| **Observer** | Enterprise Directory group `ITS:Library:Scholars/observer-role`, resolved via `isObserver(cwid)` ([`lib/auth/observer.ts`](../lib/auth/observer.ts)); whole role dark unless `OBSERVER_ENABLED=on` | per `/edit/*` GET / `/api/edit/*` POST, same as Superuser | **Read-only** view of the whole console at `comms_steward` parity: every profile, unit, queue and report (incl. report downloads, 50-scholar export cap unchanged). May start **"View as"**, always read-only. Grants **no** write: every write authorizes against the person's *own* roles only, so a faculty member or unit curator who is also an observer keeps exactly their own edit rights. Not: Matcha (`development`), `/edit/etl-status`, or the `/edit/administrators` rosters (it sees only the read-only **All roles** tab there). |
| **Content editor** | Enterprise Directory group `ITS:Library:Scholars/content-editor-role`, resolved via `isContentEditor(cwid)` ([`lib/auth/content-editor.ts`](../lib/auth/content-editor.ts)); whole role dark unless `CONTENT_EDITOR_ENABLED=on` (on in both envs since 2026-10-01) | per `/edit/*` GET / `/api/edit/*` POST, same as Superuser | **Reads** what an observer reads, plus every report except Mentors and mentees (own grants only) and Usage/ORCID coverage; read-only "View as". **Writes** only what a predicate names `isContentEditor` for (fail-closed allowlist): any profile's bio, Highlights, mentees, appointments, honors, news mentions, ORCID, overview generation, a title *request*, per-item hides and **whole-section hides** (decision 2026-10-01), undoing a staff hide; any unit/center/core's content; news and media queues; Method Families. **Never:** grant access, functional roles, unit create, title *pin*, Titles decisions, takedowns, whole-profile hide, mentee/dataset hides, undoing ETL holds / ReCiter rejects / a scholar's or proxy's own hide, role vocabulary, slugs. A verdict table (`tests/unit/content-editor-role.test.ts`) names every mutating `/api/edit` route, so a new route fails CI until someone decides. Applied *before* the observer view, so a member of both edits. |
| **Narrow roles** | Enterprise Directory groups `honors-curator-role`, `data-sharing-viewer-role`, `research-security-viewer-role`, `program-roster-editor-role`, `coi-office-role`, `development-role` (each `ITS:Library:Scholars/…`) | per request | One surface each: the Honors queue; the data-sharing dashboard; the research security dashboard (sensitive: superusers and this role only, never stewards or observers, and under "View as" only when a superuser started it: an observer's or content editor's overlay never opens it, and it cannot be granted ad hoc: a `dash:research-security` Reporting scope is not offered and is ignored if present; such a viewer is not told who holds the role); the internal program roster (`EDIT_PROGRAM_ROSTER`, on in both envs, at `/edit/center/meyer_cancer_center/program-roster`: trainee records, so superusers and this role only, read and write, with the same View-as rule and no write at all under View as); the COI dashboard `/edit/coi` for `coi_office` (`COI_OFFICE_ENABLED`, on in staging, off in prod: read-only, a `coi` dashboard birthright and nothing else, never the scholar editor or the coi-gap dismiss / restore / feedback routes; individual suggestions only while `COI_OFFICE_ITEM_LEVEL=on`, see `canViewCoiItemLevel`; the same View-as rule, and the role itself is never granted ad hoc); prospect-research tools (Matcha) and, for `development`, the Funding Opportunities dashboard `/edit/funding-insights` without use by name or "Pipeline health". (The same page opens to anyone with a role on a department, division, center or institution, as administrator or leader, including a center's associate directors and program leaders, limited to AI matches for their own units' full-time faculty. They can download those matches with their reasons, over the 50-scholar cap by exception; a superuser can download the whole school's. Each download is audited, holds no email address, and is refused under "View as" unless a superuser started it: `/api/edit/funding-insights/export`. A core has no people, so its roles don't open it: `loadFundingUnits`, `lib/funding/unit-scope.ts`. Leading a unit opens no other dashboard, and the page stays closed to them while no grant has been compared with the faculty.) (The `cv_generator` role was removed 2026-10-02: its members moved to Observer, which also downloads CVs, and its ED group was deleted.) None edits profiles. `development` and `comms_steward` can also come from an External Affairs functional role (Development / Communications) while `FUNCTIONAL_ROLES_AUTHZ=on`. |
| **Reporting grant (ad hoc)** | a manual `functional_role_grant` row (`role=reporting`), assigned by a superuser on `/edit/administrators` → Functional roles; read only while `FUNCTIONAL_ROLES_AUTHZ=on` | per `/edit/*` GET / route | Adds access on top of every other role, never removes it. Scopes: `*` (every person-grantable report), a report key, `reportKey:scope`, or `dash:<dashboard>` — one `/edit` dashboard each: `coi`, `usage`, `orcid-coverage`, `etl-status`, `activity`, `data-sharing`. `*` admits **no** dashboard (decision 2026-10-01). One gate for tab, page and route: `canViewDashboard` ([`lib/edit/dashboard-access.ts`](../lib/edit/dashboard-access.ts)). COI is public data: superuser, observer, content editor and `coi_office` see it by birthright; for everyone but a superuser it shows the public set only, with no CSV export. |

Key properties:

- **Superuser is an SSO group; unit roles are data-derived `unit_admin` rows, not SSO
  groups.** Both are re-evaluated on every request, never cached into the session.
- **Fail-closed:** a directory error *denies*, never grants. So an Enterprise Directory
  outage blocks all editing rather than risking privilege escalation (`superuser_check_failed`
  is logged). Losing the superuser group takes effect on the user's *next* `/edit/*` request.
- **Observer is a read grant, stripped on write.** For an observer who is not already a
  superuser/steward, the READ session carries a synthetic `isCommsSteward: true` flagged
  `isObserver: true` (`withObserverView`, [`lib/auth/observer-view.ts`](../lib/auth/observer-view.ts)),
  so every console surface renders with no per-page wiring. Every write resolves identity
  through `resolveEditIdentityForWrite` ([`lib/edit/request.ts`](../lib/edit/request.ts),
  called by `readEditRequest`), which strips that grant and refuses any write under a
  "View as" overlay started by a non-superuser (`impersonation_readonly`). A new mutating
  `/api/edit/*` route must go through one of the two; the observer gate test fails otherwise.
- **`owner` subsumes `curator`** (an owner needs no separate curator row).

### Unit RBAC scope rules (ADR-005 Amendment 1 § A1.2)

The per-unit predicates live in [`lib/edit/authz.ts`](../lib/edit/authz.ts):

- **Cascade:** a **department**-level grant cascades to that department's **divisions**; a
  division-level grant does **not** cascade upward. (`getEffectiveUnitRole` resolves the
  effective role by checking the unit *and* its parent department in one query.)
- **Authority ≤ own role:** you can only grant a role you hold. `canGrant` distinguishes two
  denials for triage — `scope_violation` (no role on the target subtree at all) vs
  `authority_violation` (in scope but only a curator, so cannot delegate). Owner→owner is a
  deliberately permitted widening.
- **Manage-access requires Owner (or Superuser, or comms_steward):** `canManageAccess` —
  granting/revoking a `unit_admin` row needs Owner, Superuser, or (2026-08-26 policy
  widening) comms_steward — uniformly across every unit kind including cores, with no
  `unit_admin` row of the steward's own required. A Curator can edit but never delegate.
- **Proxy edit (T3):** an Owner/Curator may proxy-edit a scholar's `overview` (and per-author
  publication hide) **iff the scholar's LDAP-primary `deptCode`/`divCode` is in the actor's
  subtree** — read from the LDAP-authoritative `Scholar` columns, never `field_override`-able.
  **Roster membership never confers profile-edit rights** (`canProxyEdit` → `proxy_target_not_in_unit`
  otherwise). This prevents adding someone to a roster as a backdoor to editing their profile.
- **Grant provenance:** `unit_admin.grantedBy` records the actor whose role + scope made the
  grant legal; grants are inserted, revokes **hard-delete** the row — both audited in B03.
- **Institution (flat kind):** `unit_admin(entityType=institution, entityId=<ED primary-organization
  code>)` — e.g. `HMC`, `WCMC-Q` — proxy-edits every scholar whose `Scholar.primaryOrgCode`
  (ED `weillCornellEduPrimaryOrganization`, ED-authoritative, not roster-editable) matches.
  No table and no cascade: the code→name catalog is [`lib/institutions.ts`](../lib/institutions.ts)
  (`WCMC` itself is deliberately absent — institution-wide editing is `comms_steward`). Granted on
  `/edit/administrators` like a core; the same bounded proxy surface as a department admin.

### Field-level rules worth memorizing

| Action | Who |
|---|---|
| Edit `overview` (bio) | Self, Superuser, comms_steward, content editor, an in-scope unit Owner/Curator via proxy, or the scholar's designated **proxy editor** (#779). Section visibility and profile links ride the same predicate (`authorizeOverviewWrite`). |
| Edit `slug` (vanity URL) | **Superuser only.** A scholar *requests* a slug ([`slug-personalization-spec.md`](./slug-personalization-spec.md)); a superuser approves/sets it. |
| Hide whole publication (retraction/takedown) | **Superuser only.** (Not comms_steward, not content editor.) |
| Pin a display title | Superuser or comms_steward. A content editor may only *request* a title change. |
| Hide self as a contributor | The contributor themselves. |
| Grant/revoke a unit role | Owner (within subtree), Superuser, or comms_steward (any unit, incl. cores). |

### Defense in depth (beyond the role check)

Every `/api/edit/*` POST must additionally be **`application/json` AND same-origin**
(`verifyRequestOrigin` — `Sec-Fetch-Site` primary, `Origin`/`Host` fallback). A cross-site
HTML form can't satisfy both, so this is CSRF defense on top of SameSite=Lax. Every 403
emits one `edit_authz_denied` line → the `sps-edit-authz-denied-${env}` alarm fires on
sustained denials (a predicate regression or probing). See [`logging-reference.md`](./logging-reference.md).

### Where edits land (and the audit)

Edits write to the **manual-override layer** (`field_override`, `suppression`, `unit_admin`
— [`ADR-005`](./ADR-005-manual-override-layer.md)), which the ETL never touches. Every
successful write appends a tamper-evident row, **in the same transaction**, to the separate
`scholars_audit` database — "who changed what, when, before/after" — see
[`b03-audit-log.md`](./b03-audit-log.md).

## Layer 2 — AWS IAM (infrastructure principals)

The ECS service runs under **two roles**, split so an app-process compromise gains nothing
extra (`PRODUCTION_ADDENDUM.md § Role split`, [`ADR-008` threat model](./ADR-008-infrastructure-as-code.md)):

| Role | Assumed by | Permissions |
|---|---|---|
| **`sps-task-exec-${env}`** (task-execution) | ECS itself, at task start | Pull the image (ECR, scoped to the SPS repo), inject the **exactly-enumerated** secret ARNs (`secretsmanager:GetSecretValue`), write the two log groups. No `*` resource on any non-auth statement. |
| **`sps-task-${env}`** (task role) | the running app code | **Zero attached permissions** (plus the narrow `xray:PutTraceSegments`/`PutTelemetryRecords` for tracing). App code calls no AWS API; it sees secrets only as env vars injected by the *execution* role. A test asserts zero `secretsmanager:*` on this role. |

| Pipeline principal | Trust / scope |
|---|---|
| **`sps-deploy-${env}`** (GitHub Actions OIDC) | No long-lived keys. Trust pinned by OIDC sub-claim: **prod admits only `refs/heads/master`**; staging admits any ref in the repo. Permissions scoped to AppStack resources: ECR push, `ecs:RunTask` on the migration/bootstrap task families, `ecs:UpdateService`/`DescribeServices` on the SPS service, `iam:PassRole` on the two task roles (conditioned to `ecs-tasks.amazonaws.com`). |
| **`sps-migrate-${env}`** task | Runs `prisma migrate deploy` with the writer DSN; one-shot per deploy. |
| **`sps-db-bootstrap`** task (#493) | Runs as the least-priv `sps_bootstrap` DB user (never master) to provision + verify the `scholars_audit` schema and the app role's INSERT-only grant, *before* migrate, fail-closed. |

**Human AWS access:** `cdk deploy`, `cdk diff`, secret-value provisioning, and account
operations are owned by the **account holder** and run with their AWS credentials (live in
the operator's shell env from `~/.zshrc`); `cdk deploy` is never run autonomously. The
prod-deploy human gate is in Layer 2.5 below.

### 2.5 — The deploy gate (who can ship to prod)

- **Push to `master` auto-deploys staging only.** Prod is **`workflow_dispatch`-only** —
  someone manually runs `Actions → Deploy` with `env=prod`, `branch=master`. (Consequence:
  prod can silently lag master — the "old UI" trap; diagnose via prod ECR `:latest` vs
  master HEAD.)
- The prod run then **pauses for required-reviewer approval** — the `prod` GitHub
  Environment has a required reviewer (`paulalbert1`); the run sits in *Awaiting approval*
  until they click *Approve and deploy*. The OIDC sub-claim (master-only) is the AWS-side
  belt to that braces. See [`DEPLOY-RUNBOOK.md § Normal path`](./DEPLOY-RUNBOOK.md).
- ⚠️ The `gh api -X PUT .../environments/<name>` call **full-replaces** the environment
  config — always re-send `deployment_branch_policy` or it wipes the master-only branch
  policy.

## Layer 3 — Database roles

Distinct DSN secrets enforce least privilege at the connection level
(`PRODUCTION_ADDENDUM.md § Secrets`):

| Secret / role | Used by | Privilege |
|---|---|---|
| `scholars/db/app-ro` | App reads (`db.read`, server components, most routes) | read-only (reader endpoint) |
| `scholars/db/app-rw` | `/api/edit*` writes + the migration task | read/write (writer endpoint) + INSERT-only on `scholars_audit.manual_edit_audit` |
| `scholars/db/etl` | ETL task family | read/write (writer) for ETL-managed tables |
| `scholars/db/bootstrap` (`sps_bootstrap`) | the db-bootstrap task only | least-priv: create the audit schema + grant, nothing else |

`npm run audit:db-writes` (CI-gated) proves no write path uses the read client. The
**audit DB is separate** with an **INSERT-only** grant for the app role (no UPDATE/DELETE) —
that separation is load-bearing for #102 tamper-evidence; a missing grant fails the deploy
loud-and-early rather than breaking edits at runtime (the #493 class). DB credentials rotate
via the Secrets Manager RDS rotation Lambda; OpenSearch + revalidate-token rotate quarterly
on a calendar.

## Break-glass & emergency access

| Situation | Action | Doc |
|---|---|---|
| **Active data damage** (runaway ETL, exploited credential) | **Kill switch:** `aws ecs update-service --cluster sps-cluster-${env} --service sps-app-${env} --desired-count 0` — drains in ~30 s; site returns CloudFront 503. Restore by setting count back to 1 (staging) / 2 (prod). Killing prod is a P0; notify active operators first. | [`DEPLOY-RUNBOOK.md § Kill switch`](./DEPLOY-RUNBOOK.md) |
| **Bad image, 5xx, circuit-breaker didn't catch it** | **Operator-driven rollback:** `ecs update-service --task-definition <FAMILY>:<PREVIOUS_REVISION>` — a real, distinct, digest-pinned revision (#2121). Do **not** re-run the workflow from an old commit (re-runs migrations). | [`DEPLOY-RUNBOOK.md § Emergency procedures`](./DEPLOY-RUNBOOK.md) |
| **Deploy pipeline broken, must ship out-of-band** | Operator runs the deploy pipeline manually with their AWS creds — db-bootstrap + verify-grants + migration tasks **must** each exit 0 before the service rolls (ordering is load-bearing). | [`DEPLOY-RUNBOOK.md § The deploy pipeline contract`](./DEPLOY-RUNBOOK.md) |
| **Bad migration** | No rollback — fix forward with an additive migration. Never `prisma migrate resolve --rolled-back` against live traffic. | [`DEPLOY-RUNBOOK.md`](./DEPLOY-RUNBOOK.md), [`PRODUCTION_ADDENDUM.md § Rollback`](./PRODUCTION_ADDENDUM.md) |
| **Annual ETL stuck at the approval gate** | `aws stepfunctions send-task-success --task-token <token> --task-output '{}'` to release; 7-day cap auto-fails. | [`PRODUCTION_ADDENDUM.md § Manual-approval gate`](./PRODUCTION_ADDENDUM.md) |
| **Lost editing access during an incident** | There is **no application-layer break-glass that bypasses SSO/Enterprise Directory** — recovery is to restore directory/SAML reachability (fail-closed by design). Grant emergency superuser by adding the CWID to `ITS:Library:Scholars/superuser-role` in Enterprise Directory. | [`saml-sp.md`](./saml-sp.md), [`ed-superuser-group`](./PRODUCTION_ADDENDUM.md) |

**Local dev access** (for reproducing an edit-flow bug off-prod): there is no built-in
dev-login; recreate the uncommitted `app/api/auth/dev-login` route + `.env.local`. Procedure
in the operator's notes (project memory `project_sps_local_edit_dev_login`); never ship a
dev-login route to a deployed environment.

## Quick-reference: "Can X do Y?"

| Question | Answer |
|---|---|
| Can a logged-in scholar edit their own bio? | Yes (self). |
| Can they change their own URL slug? | No — they *request* it; a superuser sets it. |
| Can a department Owner edit a faculty member's bio? | Only if that faculty member's **LDAP-primary** dept/division is in the Owner's subtree (proxy edit), not just because they're on a roster. |
| Can a Curator add another Curator? | No — only Owners (or Superusers) grant roles. |
| Can a content editor hide a whole section of someone's profile? | Yes (decision 2026-10-01). Not the whole profile, and not a takedown. |
| Who is in an ED-group role? | `/edit/administrators` → All roles lists each ED group's members (name and CWID), read from the group's `memberURL` values. Membership itself is managed in MARIA. |
| Can the running app code read a Secrets Manager secret it wasn't started with? | No — the task role has zero secret access. |
| Can a feature branch deploy to prod? | No — prod OIDC admits only `refs/heads/master`, and a human must approve. |
| What happens to editing if Enterprise Directory is down? | All editing is denied (fail-closed); public reads are unaffected. |

## Known gaps

- **No formal access-recertification cadence** for the superuser group / unit_admin grants
  is documented yet (review who holds `unit_admin` rows and superuser-group membership on a
  schedule — candidate follow-on).
- **No standing emergency superuser** — emergency elevation is via the Enterprise Directory
  group, which depends on directory reachability.
- **Break-glass is intentionally minimal** — by design there is no SSO-bypass path; this is
  a security property, not a gap, but operators should know it before an incident.
