/**
 * Self-edit v1 / B03 — the append-only audit write (#102, #354;
 * `docs/b03-audit-log.md`).
 *
 * Every successful `/api/edit/*` write — a field override, a suppression
 * create, or a suppression revoke — appends exactly one row to
 * `scholars_audit.manual_edit_audit`, inside the **same transaction** as the
 * manual-layer write it audits. The table is deliberately not a Prisma model:
 * keeping it out of the ORM means `UPDATE` / `DELETE` against an audit row are
 * not expressible in application code at all. The insert is a parameterized
 * `$executeRaw` against the fully-qualified name; the application role is
 * granted `INSERT` and nothing else (`scripts/sql/audit-log.sql`).
 *
 * `row_hash` is row-level tamper-evidence (#102): a SHA-256 over a **canonical**
 * JSON serialization of the row (`docs/b03-audit-log.md` § row_hash) — a
 * positional array whose nested objects have their keys sorted recursively, so
 * the digest is independent of object-key order. That matters because MySQL
 * `JSON` columns re-sort object keys on storage: hashing insertion-order JSON
 * would leave a row un-verifiable from its own stored columns. `id` is excluded
 * — the DB assigns it after the hash.
 */
import { createHash } from "node:crypto";

import type { PrismaClient } from "@/lib/generated/prisma/client";

/** The action discriminator (#354). */
export type AuditAction =
  | "field_override"
  | "field_override_clear"
  | "suppression_create"
  | "suppression_revoke"
  /** a "Request a change" email routed to the owning office (#160 Phase 2) */
  | "request_change"
  /** a scholar filed a slug request (#497 PR-3) */
  | "slug_request"
  /** a superuser approved a slug request — writes the override + reconciles (#497 PR-3) */
  | "slug_request_approved"
  /** a superuser rejected a slug request (#497 PR-3) */
  | "slug_request_rejected"
  /** a scholar withdrew their own pending slug request (#497 PR-3) */
  | "slug_request_withdrawn"
  /** a manually-owned center or manually-created division was created (#540 Phase 1) */
  | "unit_create"
  /** a CenterMembership / DivisionMembership row was added or removed (#540 Phase 1) */
  | "roster_change"
  /** a reviewer confirmed or rejected a `CancerCenterDiseaseAssignment` row on
   *  /edit; `targetEntityType='scholar'`, `targetEntityId` is the cwid;
   *  before/after carry the `CancerCenterDiseaseDecision` snapshot
   *  (score/confidence at decision time). Requires the `scholars_audit`
   *  action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "disease_assignment_decision"
  /** a curator turned a center's "Auto-publish high-confidence inferences"
   *  switch on or off (`POST /api/edit/center/[code]/disease-auto-publish`,
   *  `Center.diseaseAutoPublish`); `targetEntityType='center'`,
   *  `targetEntityId` is the center code; before/after carry
   *  `{ diseaseAutoPublish: boolean }`. Requires the `scholars_audit` action
   *  ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "disease_auto_publish_set"
  /** a UnitAdmin row was inserted or hard-deleted (#540 Phase 1) */
  | "grant_change"
  /** a superuser began a "View as" impersonation session (#637 R5 — enter) */
  | "impersonation_start"
  /** a superuser ended (or expired out of) a "View as" session (#637 R5 — exit) */
  | "impersonation_end"
  /** Identifiers & Profiles — the scholar (or an authorized editor) set the
   *  ORCID iD. `targetEntityType='scholar'`, `targetEntityId` is the cwid;
   *  before/after carry the old and new iD and, when the value came from the
   *  "Confirm your ORCID iD" suggestion, `confirmed_suggestion: true`. */
  | "orcid_set"
  /** a superuser removed a former-URL redirect (a `slug_history` row) from the
   *  Profile URLs registry (`POST /api/edit/slug-redirect`); the old URL stops
   *  redirecting and 404s. `targetEntityType='scholar'`, `targetEntityId` is
   *  the cwid the old URL forwarded to; `beforeValues` carries
   *  `{ oldSlug, currentSlug, recordedAt }`, `afterValues` is `null`. Requires
   *  the `scholars_audit` action ENUM be extended — see
   *  `scripts/sql/audit-log.sql`. */
  | "slug_redirect_remove"
  /** a scholar rejected a publication as not theirs via /edit → ReCiter gold
   *  standard (#746); `targetEntityId` is the pmid, `afterValues` carries the
   *  suppression + pending-refresh ids and the rejected contributor cwid */
  | "publication_reject"
  /** a scholar dismissed ("Not relevant") a publication-derived COI-gap
   *  candidate on the self-only "From your publications" panel
   *  (`SELF_EDIT_COI_GAP_HINT`); `targetEntityId` is the candidate id,
   *  before/after carry the status transition. Self-scoped, never a
   *  compliance trail — the only thing logged is the scholar's own action. */
  | "coi_gap_dismiss"
  /** a scholar UNDID COI-gap feedback ("Undo") — the inverse of
   *  `coi_gap_feedback`/`coi_gap_dismiss`, restoring the suggestion to their
   *  advisory view and clearing the recorded reason. Same self-scoped,
   *  non-compliance posture. */
  | "coi_gap_restore"
  /** a scholar (or a superuser on their behalf) recorded a 3-way response on a
   *  publication-derived COI-gap suggestion — `will_disclose` (→ status
   *  acknowledged) | `historical` | `invalid` (→ dismissed). Supersedes the
   *  binary `coi_gap_dismiss`; `targetEntityId` is the candidate id, before/after
   *  carry the status+feedbackReason transition. Self-scoped, never a compliance
   *  trail — see `docs/coi-gap-feedback-spec.md`. */
  | "coi_gap_feedback"
  /** a scholar (or a superuser on their behalf) assigned a proxy editor
   *  (scholar-proxy-spec.md / #779). `targetEntityType='scholar'`,
   *  `targetEntityId` is the granted scholar's cwid; `afterValues` carries the
   *  `{ proxy_cwid, granted_by }` of the new grant. Never an impersonated action
   *  (`impersonatedCwid` is always null — the grant endpoint blocks while
   *  impersonating). */
  | "proxy_grant"
  /** a scholar (or a superuser on their behalf) revoked a proxy editor
   *  (scholar-proxy-spec.md / #779). `beforeValues` carries the revoked grant's
   *  `{ proxy_cwid, granted_by }`. */
  | "proxy_revoke"
  /** a comms-steward set a Method-Family's tier (public/suppressed/sensitive)
   *  via the /edit/methods surface (`docs/comms-steward-methods-visibility-spec.md`
   *  §5/§7). `targetEntityType='method_family'`, `targetEntityId` is the
   *  `supercategory:familyLabel` pair; before/after carry the tier transition. */
  | "family_tier_set"
  /** a comms-steward cleared a Method-Family's review nag without changing its
   *  tier (sets `reviewedAt`/`reviewedByCwid` on `family_review_flag`).
   *  `targetEntityType='method_family'`. */
  | "family_review"
  /** a core owner claimed/rejected a (publication, core) usage candidate (cores
   *  inference); `targetEntityType='core'`, `targetEntityId` is the
   *  `"{coreId}:{pmid}"` pair, before/after carry the claim status transition. */
  | "core_claim"
  /** a core owner (or Superuser/comms_steward) added a CWID to a core's
   *  "Known clients" list on `/edit/core/[coreId]/review` (ReciterAI #383 /
   *  SPS #2607, CWID-only pass); `targetEntityType='core'`, `targetEntityId`
   *  is the `"{coreId}:{cwid}"` pair; before/after carry `{ active: boolean }`.
   *  Requires the `scholars_audit` action ENUM be extended — see
   *  `scripts/sql/audit-log.sql`. */
  | "core_client_add"
  /** the inverse of `core_client_add` — a known-client CWID soft-removed from
   *  a core's list. Same `targetEntityType`/`targetEntityId` shape; before/
   *  after carry `{ active: boolean }`. Requires the `scholars_audit` action
   *  ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "core_client_remove"
  /** #2634 — a mentor (or a superuser on their behalf) dismissed a
   *  co-authorship-derived mentee suggestion on /edit "Mentees › From your
   *  publications"; `targetEntityId` is the `"{mentorCwid}:{menteeCwid}"` pair,
   *  after carries `{ reason }` (colleague | never_worked | private). Requires
   *  the `scholars_audit` action ENUM be extended — see scripts/sql/audit-log.sql. */
  | "mentee_suggestion_dismiss"
  /** #2634 — reverses `mentee_suggestion_dismiss`. */
  | "mentee_suggestion_restore"
  /** a scholar (or a genuine superuser on their behalf) confirmed a RePORTER
   *  PMID-overlap "Is this you?" match (`REPORTER_MATCH_V2`); writes the
   *  `person_nih_profile` row whose grants materialize next nightly.
   *  `targetEntityType='reporter_profile_candidate'`, `targetEntityId` is the
   *  candidate id; before/after carry the status transition. */
  | "reporter_profile_confirm"
  /** a scholar (or a genuine superuser) declined a RePORTER match with an
   *  enum reason (`not_me`/`name_only`/`cant_tell`) — terminal, feeds matcher QA;
   *  `afterValues` carries the status + rejectReason. */
  | "reporter_profile_reject"
  /** a scholar (or a genuine superuser) revoked a confirmed RePORTER match —
   *  deletes the `person_nih_profile` row (grants reconcile out next run);
   *  before/after carry the status transition. */
  | "reporter_profile_revoke"
  /** a development-role member (or superuser) queued a funding-opportunity URL
   *  for the ReciterAI pipeline (`docs/opportunity-url-intake-spec.md`);
   *  `targetEntityType='opportunity_submission'`, `targetEntityId` the queue
   *  item's sort key, `afterValues` carries `{ url, note }`. */
  | "opportunity_submission"
  /** a curator / comms_steward (or a superuser) set a historical
   *  (`source = "ED-HISTORICAL"`) appointment's public visibility via /edit
   *  (#1323); `targetEntityType='appointment'`, `targetEntityId` is the
   *  appointment `externalId`, `afterValues` carries `show_on_profile` (+ the
   *  superuser's `reason` on a hide, + the conferring unit on a unit-admin
   *  reveal). Requires the `scholars_audit`
   *  action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "appointment_visibility_set"
  /** a scholar (or a curator on their behalf) added / edited / removed a
   *  self-asserted `profile_appointment` row on /edit (#1568) — an internal WCM
   *  role the ED feed omits, or a current/historical external appointment.
   *  `targetEntityType='profile_appointment'`, `targetEntityId` is the row `id`;
   *  before/after carry the row snapshot. Its own store → its own audit action,
   *  never `field_override`. Requires the `scholars_audit` action ENUM be
   *  extended — see `scripts/sql/audit-log.sql`. */
  | "profile_appointment_create"
  | "profile_appointment_update"
  | "profile_appointment_delete"
  /** a development-role member (or superuser) DELETED an accidental
   *  funding-opportunity submission the pipeline had not consumed (status
   *  pending/rejected — Submissions sub-tab cleanup); DynamoDB DeleteItem on
   *  the SUBMISSION item. `targetEntityType='opportunity_submission'`,
   *  `targetEntityId` the queue item's sort key, `beforeValues` the deleted
   *  row's `{ url, status, note, submitted_by }`. Requires the `scholars_audit`
   *  action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "opportunity_submission_delete"
  /** a development-role member (or superuser) SUPPRESSED a processed
   *  submission — `status='suppressed'` on the SUBMISSION item; ReciterAI's
   *  drain companion then removes the produced `GRANT#` items. before/after
   *  carry the status transition (+ `produced_opportunity_ids`). Same ENUM
   *  note as `opportunity_submission_delete`. */
  | "opportunity_submission_suppress"
  /** a scholar / curator (or superuser) added / edited / removed an `honor` row
   *  on /edit (#1760) — an academy membership, investigatorship, or prize.
   *  `targetEntityType='honor'`, `targetEntityId` is the row `id`; before/after
   *  carry the row snapshot. Its own store → its own audit action, never
   *  `field_override`. Requires the `scholars_audit` action ENUM be extended —
   *  see `scripts/sql/audit-log.sql`. */
  | "honor_create"
  | "honor_update"
  | "honor_delete"
  /** a scholar / curator / comms_steward (or superuser) changed a news mention's
   *  review status or profile visibility on /edit — approve/reject in
   *  /edit/news-queue, or hide / "not me" on the owning profile
   *  (docs/2026-07-18-news-mentions-plan.md). `targetEntityType='news_mention'`,
   *  `targetEntityId` is the row `id`; before/after carry the
   *  status/showOnProfile transition. The etl/news ingest writes directly and is
   *  NOT audited (like every ETL). Requires the `scholars_audit` action ENUM be
   *  extended — see `scripts/sql/audit-log.sql`. */
  | "news_mention_update"
  /** a scholar / curator / proxy / unit-admin pruned one biosketch generation
   *  run from the /edit "Earlier biosketches" history (#1992). The run is
   *  HARD-deleted, so this row is the only surviving trace — the policy is in
   *  `app/api/edit/biosketch/generations/route.ts`.
   *  `targetEntityType='biosketch_generation'`, `targetEntityId` is the row
   *  `id`; `beforeValues` identifies the run (`generatedAsCwid` is the overlay
   *  the GENERATION ran under, not this delete's) and never its prose. Requires
   *  the `scholars_audit` action ENUM be extended — see
   *  `scripts/sql/audit-log.sql`. */
  | "biosketch_generation_delete"
  /** a superuser/comms-steward overrode a `CancerCenterFundingAward` row's
   *  LLM-proposed `cancerRelevantPercent` and/or replaced its
   *  `CancerCenterProgramAllocation` set, on the Meyer Cancer Center NCI
   *  Table 2A report (`/edit/reports/2`). `targetEntityType=
   *  'cancer_funding_award'`, `targetEntityId` is the award `id`; before/after
   *  carry whichever of {cancerRelevantPercent, allocations} changed. Marks the
   *  touched field(s) `source: "human"` — a later cycle re-import must never
   *  overwrite them. Requires the `scholars_audit` action ENUM be extended —
   *  see `scripts/sql/audit-log.sql`. */
  | "cancer_funding_override"
  /** a superuser/comms-steward created a new `OrgUnitRole` vocabulary entry
   *  via the steward-owned role-vocabulary editor (#2542 Phase 3);
   *  `targetEntityType='org_unit_role'`, `targetEntityId` is the
   *  `entityType:key` pair; `afterValues` carries the created row. Requires the
   *  `scholars_audit` action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "role_vocabulary_create"
  /** a superuser/comms-steward edited an existing `OrgUnitRole` entry's
   *  `label` / `sortOrder` / `profileTitle` (#2542 Phase 3) — never `key`,
   *  which NCI reporting predicates match on. `targetEntityType=
   *  'org_unit_role'`, `targetEntityId` is the `entityType:key` pair;
   *  before/after carry whichever of the three fields changed. Requires the
   *  `scholars_audit` action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "role_vocabulary_update"
  /** a superuser/comms-steward deleted a `manual`, zero-holder `OrgUnitRole`
   *  entry via the steward-owned role-vocabulary editor (a `seed` entry, or
   *  one with a live `OrgUnitRoleAssignment` / `CenterMembership` holder,
   *  refuses instead — see `app/api/edit/roles/route.ts`'s DELETE docblock).
   *  `targetEntityType='org_unit_role'`, `targetEntityId` is the
   *  `entityType:key` pair; `beforeValues` carries the deleted row's
   *  label/roleGroup/scope plus the count of `OrgUnitRoleScope` allowlist
   *  rows removed with it; `afterValues` is `null`. Requires the
   *  `scholars_audit` action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "role_vocabulary_delete"
  /** a superuser/comms-steward granted a named CWID access to a program
   *  report (`report_access` row created — Mentored publications,
   *  `/edit/reports/7`); `targetEntityType='report_access'`, `targetEntityId`
   *  is the `"{reportKey}:{scopeKey}:{cwid}"` triple; `afterValues` carries
   *  the row. Requires the `scholars_audit` action ENUM be extended — see
   *  `scripts/sql/audit-log.sql`. */
  | "report_access_grant"
  /** the matching revoke (`report_access` row deleted); same target shape,
   *  `beforeValues` carries the deleted row. */
  | "report_access_revoke"
  /** a superuser recorded a functional role assignment on
   *  `/edit/administrators` (`functional_role_grant` row created, source
   *  `manual`), or the functional-roles import added an imported row
   *  (`afterValues.via = "import"`). `targetEntityType='functional_role'`,
   *  `targetEntityId` is `"{role}:{cwid}:{source}"`. Requires the
   *  `scholars_audit` action ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "functional_role_grant"
  /** a functional role assignment's scopes replaced ("Edit scope", or the
   *  import re-scoping an imported row); before/after carry `{ scopes }`. */
  | "functional_role_scope_set"
  /** the functional-roles import refreshed an imported row's provenance
   *  (`granted_by` / `granted_at` / `grantee_name`) with its scopes unchanged,
   *  e.g. after the earliest `report_access` grant it mirrored was revoked;
   *  `fieldsChanged` names the fields, before/after carry them plus
   *  `via: "import"`. Appended LAST to the ENUM. */
  | "functional_role_update"
  /** a functional role assignment deleted (a manual revoke, or the import
   *  dropping an imported row its source no longer lists); `beforeValues`
   *  carries the deleted row. */
  | "functional_role_revoke"
  /** an honors curator (or superuser) pressed Run now on the honors queue's
   *  Sources tab (`POST /api/edit/honor/sources/run`, `HONORS_RUN_NOW`), which
   *  queued a scrape of one public honor list. `targetEntityType='honor_list'`,
   *  `targetEntityId` is the list id (`lib/honors/lists.ts`); `afterValues`
   *  carries `{ runId, listId, status: "queued", trigger }`. The scrape itself
   *  is machine-run and NOT audited (same posture as every ETL ingest); what it
   *  proposes lands as `pending`, and each curator decision on it is audited as
   *  `honor_update`. Requires the `scholars_audit` ENUMs be extended — see
   *  `scripts/sql/audit-log.sql`. */
  | "honor_list_run"
  /** a core owner (or Superuser/comms_steward) sent a PMID to the core's review
   *  queue by hand ("Add PMIDs → Send to review", Core Review Queue v2 PR B;
   *  `POST /api/edit/core-queue-add`), writing a `core_queue_add` row. One row
   *  per PMID. `targetEntityType='core'`, `targetEntityId` is the
   *  `"{coreId}:{pmid}"` pair (the `core_claim` shape); before is null, after
   *  carries `{ queued: true }`. Requires the `scholars_audit` action ENUM be
   *  extended — see `scripts/sql/audit-log.sql`. */
  | "core_queue_add"
  /** A mentor (or a genuine superuser) dismissed / restored a Faculty Review
   *  Tool mentee suggestion, or set its CWID (`frt_mentee.mentee_cwid`, null =
   *  "no WCM person"). `targetEntityId` is the `frt_mentee` id. Requires the
   *  `scholars_audit` action ENUM be extended — see scripts/sql/audit-log.sql. */
  | "frt_mentee_dismiss"
  | "frt_mentee_restore"
  | "frt_mentee_assign_cwid"
  /** #1609 — a scholar (or a genuine superuser on their behalf) Saved, marked
   *  Not relevant, or cleared a "Grants for me" recommendation
   *  (`POST /api/edit/grant-recs/feedback`, `grant_rec_feedback`).
   *  `targetEntityType='scholar'`, `targetEntityId` the cwid; before/after carry
   *  `{ opportunityId, status, reason }` (status null = no feedback). Requires
   *  the `scholars_audit` action ENUM be extended — see scripts/sql/audit-log.sql. */
  | "grant_rec_feedback"
  /** #3071 — a curator decided a queued RePORTER award on
   *  `/edit/grant-attribution-queue` (`POST /api/edit/grant-attribution/decision`):
   *  confirmed it as the scholar's (revokes the system hide), marked it "Not
   *  this person" (a curator-owned suppression), or undid either.
   *  `targetEntityType='grant'`, `targetEntityId` the grant externalId;
   *  before/after carry `{ review_id, status, score, band, effects }`. Requires
   *  the `scholars_audit` action ENUM be extended — see scripts/sql/audit-log.sql. */
  | "grant_attribution_confirm"
  | "grant_attribution_reject"
  | "grant_attribution_undo"
  /** #3071 — a curator sent an award the weekly check settled on its own
   *  (shown or hidden) back to the review queue. `targetEntityType='grant'`,
   *  `targetEntityId` the grant externalId; before/after carry `{ band,
   *  review_status, created }`. ENUM extended in scripts/sql/audit-log.sql. */
  | "grant_attribution_requeue"
  /** ORCID librarian queue (`/edit/orcid-queue`, `POST /api/edit/orcid-queue/decide`
   *  and `.../bulk-confirm`): a superuser librarian confirmed a candidate iD
   *  (`scholar.orcid`, method `librarian`) or marked it "Not this person" (an
   *  `orcid_dismissal` row; on an email auto-confirmed iD this is the Undo and
   *  also clears `scholar.orcid`). `targetEntityType='scholar'`, `targetEntityId`
   *  the cwid; before/after carry `{ orcid, method, band, sample_id }`. ENUM
   *  extended in scripts/sql/audit-log.sql. */
  | "orcid_librarian_confirm"
  | "orcid_librarian_dismiss"
  /** A librarian undid their own queue confirm or Not this person within
   *  `ORCID_UNDO_WINDOW_MS` (`POST /api/edit/orcid-queue/undo`): the iD they
   *  confirmed is cleared and the dismissals they wrote are deleted.
   *  `targetEntityType='scholar'`, `targetEntityId` the cwid; after carries
   *  `{ orcid, unconfirmed?, undismissed?, unqueued? }`. Also the Undo of a
   *  Still correct or Remove made on the On file tab (`ORCID_COMPARE_VIEW`):
   *  after carries `undid: "still_correct" | "remove"` and what was put back.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "orcid_librarian_undo"
  /** ORCID queue, Confirmed view (`POST /api/edit/orcid-queue/recheck`): a
   *  librarian or unit administrator looked at the iD on file again and marked it
   *  "Still correct". Stamps `scholar.orcid_rechecked_at` / `_by`; the iD is not
   *  changed. `targetEntityType='scholar'`, `targetEntityId` the cwid;
   *  before/after carry `{ orcid, method, band, rechecked_at / still_correct }`.
   *  (Remove from that view is the editor's own Remove: an `orcid_set` row with
   *  `removed` and `recheck_remove`.) With `ORCID_COMPARE_VIEW` both rows also
   *  keep what their Undo puts back, and `decided_at`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "orcid_librarian_recheck"
  /** ORCID iDs page, look-up (`POST /api/edit/orcid-queue/decide`, decision
   *  `queue`): a librarian or unit administrator sent an ORCID record they
   *  checked on the person card to the To review queue. Writes an
   *  `orcid_candidate` row (source `librarian_lookup`) and the first-look
   *  evidence row; `scholar.orcid` is not changed. `targetEntityType='scholar'`,
   *  `targetEntityId` the cwid; after carries `{ orcid, queued, source, band,
   *  first_look, evidence }`. Its Undo is an `orcid_librarian_undo` row with
   *  `unqueued`. ENUM extended in scripts/sql/audit-log.sql. */
  | "orcid_librarian_queue_add"
  /** ORCID iDs page, Flag for the library (`POST /api/edit/orcid-queue/decide`,
   *  decision `flag`): a unit administrator asked the librarians to look at an
   *  iD tied to someone outside their units. Writes an `orcid_candidate` row
   *  (source `unit_admin_flag`) for the in-unit person only.
   *  `targetEntityType='scholar'`, `targetEntityId` the in-unit cwid; after
   *  carries `{ orcid, flagged, note }`. Its Undo is an `orcid_librarian_undo`
   *  row with `unflagged`. ENUM extended in scripts/sql/audit-log.sql. */
  | "orcid_unit_admin_flag"
  /** Report 22 (`POST /api/edit/identity-links`): a superuser marked a WCM CWID
   *  and a Cornell NetID "Not the same person" (an `identity_link_dismissal`
   *  row), or undid it. `targetEntityType='scholar'`, `targetEntityId` the cwid;
   *  before/after carry `{ netid, band, note }`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "identity_link_dismiss"
  | "identity_link_restore"
  /** A scholar / curator added or removed a scholar-entered postgraduate
   *  training row on /edit (`/api/edit/training`). `targetEntityType='training'`,
   *  `targetEntityId` the row `externalId`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "training_create"
  | "training_delete"
  /** One "Confirm remaining N" on a band whose review sample passed; each
   *  scholar it confirmed also gets an `orcid_librarian_confirm` row.
   *  `targetEntityType='orcid_queue_sample'`, `targetEntityId` the sample id;
   *  after carries `{ band, confirmed, skipped }`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "orcid_bulk_confirm"
  /** etl/orcid-evidence confirmed an iD whose record lists the scholar's
   *  email as VERIFIED (`ORCID_EMAIL_AUTOCONFIRM`). Actor `"ETL"`,
   *  `targetEntityType='scholar'`, `targetEntityId` the cwid; before/after
   *  carry `{ orcid }`. ENUM extended in scripts/sql/audit-log.sql. */
  | "orcid_email_autoconfirm"
  /** A core owner (or Superuser/comms_steward, on their OWN roles) copied the
   *  email addresses of report 11's filtered core users for an Outlook Bcc
   *  (`POST /api/edit/reports/core-users/contacts`, decision of 2026-10-29).
   *  `targetEntityType='core'`, `targetEntityId` the core id; before is null,
   *  after carries `{ recipients, filters }` — never an address. Requires the
   *  `scholars_audit` action ENUM be extended — see scripts/sql/audit-log.sql. */
  | "core_users_contact_copy"
  /** A reviewer confirmed or flipped a publication's cancer relevance, or
   *  edited its note, on the center's publication relevance report.
   *  `targetEntityType='center_publication_relevance'`, `targetEntityId`
   *  `"{centerCode}:{pmid}"`; before/after carry `{ relevant, reason, source }`.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "pub_relevance_review"
  /** A core owner (or Superuser / comms_steward / core_director) added a CWID
   *  to a core's curated staff list in the Staff section of
   *  `/edit/core/[coreId]`. `targetEntityType='core'`, `targetEntityId` the
   *  `"{coreId}:{cwid}"` pair; before/after carry `{ active: boolean }`.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "core_staff_add"
  /** The inverse of `core_staff_add`: a CWID removed from a core's curated
   *  staff list. Same target shape. ENUM extended in scripts/sql/audit-log.sql. */
  | "core_staff_remove"
  /** Matcha Phase 3: briefs drafted for PIs on one ask (`/api/edit/matcha/brief` POST).
   *  `targetEntityType='matcha_ask'`, `targetEntityId` = the paste's `descriptionHash`;
   *  `afterValues` = `{ cwids, drafted, failed, model }`. Edits are not audited.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "matcha_brief_generate"
  /** An allowlisted superuser downloaded the raw feedback CSV
   *  (`GET /api/edit/feedback/export`, docs/feedback-badge-spec.md § CSV export).
   *  `targetEntityType='feedback_submission'`, `targetEntityId='export'`;
   *  `afterValues` = `{ from, to, pageRoute, rows }`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "feedback_export"
  /** a program roster editor created / edited / retired or deleted a program
   *  (`roster_program`); `targetEntityId` its id; before null = created, after
   *  null = deleted. ENUM extended in scripts/sql/audit-log.sql. */
  | "roster_program_change"
  /** a program roster editor added / edited or removed one person's entry
   *  (`roster_entry` + its mentors); `targetEntityId` its id. before/after carry
   *  CWIDs, never names. ENUM extended in scripts/sql/audit-log.sql. */
  | "roster_entry_change"
  /** someone downloaded the funding matches of their own units' people, or a
   *  superuser the whole school's (`GET /api/edit/funding-insights/export`).
   *  `targetEntityType='funding_match'`, `targetEntityId='export'`;
   *  `afterValues` = `{ units, rows }`, never who is in the file. ENUM extended
   *  in scripts/sql/audit-log.sql. */
  | "funding_match_export"
  /** a superuser downloaded the answers on the funding matches
   *  (`GET /api/edit/funding-insights/feedback/export`). Same target;
   *  `afterValues` = `{ rows }`. ENUM extended in scripts/sql/audit-log.sql. */
  | "funding_feedback_export";

/** The target type — mirrors the table ENUM. */
export type AuditEntityType =
  | "scholar"
  | "publication"
  | "grant"
  | "education"
  | "appointment"
  /** org-unit targets (#540 Phase 1); `targetEntityId` is the unit `code` */
  | "department"
  | "division"
  | "center"
  /** a derived mentee a mentor hid (#160 follow-up); `targetEntityId` is
   *  `"{mentorCwid}:{menteeCwid}"` */
  | "mentee"
  /** a publication-derived COI-gap candidate the scholar dismissed
   *  (`SELF_EDIT_COI_GAP_HINT`); `targetEntityId` is the `coi_gap_candidate.id` */
  | "coi_gap_candidate"
  /** a method family targeted by a comms-steward tier/review action
   *  (`COMMS_STEWARD_ENABLED`); `targetEntityId` is the
   *  `supercategory:familyLabel` pair. */
  | "method_family"
  /** a (publication, core-facility) usage claim/rejection by a core owner
   *  (cores inference); `targetEntityId` is the `"{coreId}:{pmid}"` pair. */
  | "core"
  /** a RePORTER PMID-overlap match candidate confirmed/rejected/revoked in /edit
   *  (`REPORTER_MATCH_V2`); `targetEntityId` is the
   *  `reporter_profile_candidate.id`. */
  | "reporter_profile_candidate"
  /** a funding-opportunity URL submission queue item in the shared `reciterai`
   *  DynamoDB table (`OPPORTUNITY_URL_INTAKE`); `targetEntityId` is the item's
   *  time-ordered sort key (`<ISO ts>#<uuid8>`). */
  | "opportunity_submission"
  /** a self-asserted `profile_appointment` row edited on /edit (#1568);
   *  `targetEntityId` is the `profile_appointment.id`. */
  | "profile_appointment"
  /** an honor / distinction row curated on /edit (#1760); `targetEntityId` is
   *  the `honor.id`. */
  | "honor"
  /** a news mention curated on /edit (docs/2026-07-18-news-mentions-plan.md) —
   *  approve/reject in the queue, or hide / "not me" on the profile;
   *  `targetEntityId` is the `news_mention.id`. */
  | "news_mention"
  /** one biosketch generation run erased from the /edit history (#1992);
   *  `targetEntityId` is the (already deleted) `biosketch_generation.id`, so it
   *  names WHAT was erased rather than something to look up. */
  | "biosketch_generation"
  /** an NCI Table 2A funding row overridden on `/edit/reports/2`
   *  (`cancer_funding_override`); `targetEntityId` is the
   *  `cancer_center_funding_award.id`. The cycle IMPORT that produces the row is
   *  machine-run (`scripts/backfills/*-cancer-center-nci-2a-import.ts`) and is
   *  NOT audited — same posture as every ETL ingest (e.g. news mentions). */
  | "cancer_funding_award"
  /** a data-sharing suppression (Phase 2, S-Index spec) — per-contributor hide
   *  or superuser whole-entity takedown of a `dataset_deposit` row via
   *  `/api/edit/suppress`; `targetEntityId` is the `dataset_deposit.id`. */
  | "dataset_deposit"
  /** a corpus `opportunity` row suppressed / restored via
   *  `/api/edit/opportunity-admin` (matcha-admin Phase 1b) or the intake
   *  suppress cascade; `targetEntityId` is the `opportunity.opportunityId`.
   *  Reuses `suppression_create` / `suppression_revoke` (the `dataset_deposit`
   *  precedent) — no new action value. Requires the `scholars_audit`
   *  target_entity_type ENUM be extended — see `scripts/sql/audit-log.sql`. */
  | "opportunity"
  /** an `OrgUnitRole` vocabulary entry created or edited on the steward-owned
   *  role-vocabulary editor (#2542 Phase 3); `targetEntityId` is the
   *  `entityType:key` pair. */
  | "org_unit_role"
  /** a Meyer Cancer Center program leadership/description target (#2558) —
   *  `/api/edit/center-program` writes `OrgUnitRoleAssignment` rows
   *  (`entityType: "center_program"`) and in-row `CenterProgram.description`
   *  updates; `targetEntityId` is the `"{centerCode}:{programCode}"` pair.
   *  Requires the `scholars_audit` target_entity_type ENUM be extended, see
   *  `scripts/sql/audit-log.sql`. */
  | "center_program"
  /** #2634 — a `mentee_suggestion` queue row; `targetEntityId` is the
   *  `"{mentorCwid}:{menteeCwid}"` pair. Requires the `scholars_audit`
   *  target_entity_type ENUM be extended, see `scripts/sql/audit-log.sql`. */
  | "mentee_suggestion"
  /** a per-report access grant row (`report_access`, Mentored publications
   *  report); `targetEntityId` is the `"{reportKey}:{scopeKey}:{cwid}"`
   *  triple. Requires the `scholars_audit` target_entity_type ENUM be
   *  extended, see `scripts/sql/audit-log.sql`. */
  | "report_access"
  /** a `unit_admin` grant/revoke on an institution (an ED primary-organization
   *  code, lib/institutions.ts); `targetEntityId` is the code. Requires the
   *  `scholars_audit` target_entity_type ENUM be extended, see
   *  `scripts/sql/audit-log.sql`. */
  | "institution"
  /** a `functional_role_grant` row (Administrators → Functional roles);
   *  `targetEntityId` is `"{role}:{cwid}:{source}"`. Requires the
   *  `scholars_audit` target_entity_type ENUM be extended, see
   *  `scripts/sql/audit-log.sql`. */
  | "functional_role"
  /** a public honor list the honors-list scraper reads (`lib/honors/lists.ts`);
   *  `targetEntityId` is the list id. Only `honor_list_run` uses it. */
  | "honor_list"
  /** a Faculty Review Tool mentee row (`frt_mentee`); `targetEntityId` is its
   *  id. Requires the `scholars_audit` target_entity_type ENUM be extended,
   *  see `scripts/sql/audit-log.sql`. */
  | "frt_mentee"
  /** an ORCID librarian queue review sample (`orcid_queue_sample`);
   *  `targetEntityId` is the sample id. Only `orcid_bulk_confirm` uses it.
   *  Requires the `scholars_audit` target_entity_type ENUM be extended, see
   *  `scripts/sql/audit-log.sql`. */
  | "orcid_queue_sample"
  /** one center's `center_publication_relevance` row; `targetEntityId` is
   *  `"{centerCode}:{pmid}"`. Only `pub_relevance_review` uses it. Requires the
   *  `scholars_audit` target_entity_type ENUM be extended, see
   *  `scripts/sql/audit-log.sql`. */
  | "center_publication_relevance"
  /** one Matcha ask (a pasted description); `targetEntityId` is its `descriptionHash`.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "matcha_ask"
  /** the `feedback_submission` table as a whole; `targetEntityId` is `export`.
   *  Only `feedback_export` uses it. ENUM extended in scripts/sql/audit-log.sql. */
  | "feedback_submission"
  /** a scholar-entered `training` row; `targetEntityId` is its `externalId`.
   *  ENUM extended in scripts/sql/audit-log.sql. */
  | "training"
  /** a program on the internal roster; `targetEntityId` is `roster_program.id`.
   *  Both roster types are left out of /edit/activity
   *  (lib/api/edit-activity.ts). ENUM extended in scripts/sql/audit-log.sql. */
  | "roster_program"
  /** one person's entry on it; `targetEntityId` is `roster_entry.id`. ENUM
   *  extended in scripts/sql/audit-log.sql. */
  | "roster_entry"
  /** a person with no scholar row on the ORCID Not in Scholars list
   *  (`person_orcid`, `person_orcid_dismissal`); `targetEntityId` is their cwid.
   *  Used by `orcid_librarian_confirm` / `_dismiss` / `_undo`. ENUM extended in
   *  scripts/sql/audit-log.sql. */
  | "person_orcid"
  /** a `unit_admin` grant/revoke on a Cornell college; `targetEntityId` is the
   *  college code (`CORNELL_COLLEGES`). Requires `college` in the scholars_audit
   *  target_entity_type ENUM (scripts/sql/audit-log.sql, both sites). */
  | "college"
  /** the AI funding matches as a whole; `targetEntityId` is `export`. Only
   *  `funding_match_export` uses it. ENUM extended in scripts/sql/audit-log.sql. */
  | "funding_match";

/** One audit row, before the DB assigns its `id`. */
export interface AuditRow {
  /** the signed-in actor (B01 SSO session subject) */
  actorCwid: string;
  targetEntityType: AuditEntityType;
  /** `scholar.cwid`, `publication.pmid`, or unit `code` (department/division/center) */
  targetEntityId: string;
  action: AuditAction;
  /** field names for a `field_override` (e.g. `["overview"]`); `null` for a suppression */
  fieldsChanged: string[] | null;
  /** pre-state — `null` where there is none (a `suppression_create` `before`) */
  beforeValues: Record<string, unknown> | null;
  /** post-state */
  afterValues: Record<string, unknown> | null;
  /** write-path-set; it is hashed, so it is fixed before the INSERT */
  ts: Date;
  /** request-correlation id; ties the row to its `edit_authz_denied` / `self_suppression` lines */
  requestId: string | null;
  /**
   * The target CWID this write happened *on behalf of*, when the actor was in a
   * "View as" impersonation session (#637 §3/R3); `null` for an ordinary,
   * non-impersonated write. `actorCwid` is **always** the real human — never the
   * target — so `actorCwid` + `impersonatedCwid` together make an impersonated
   * edit non-repudiable and unforgeable as the target (#637 T2). REQUIRED so
   * tsc forces every call site to decide a value (no silent attribution gaps);
   * inside `row_hash` recipe v2 so the attribution is tamper-evident.
   */
  impersonatedCwid: string | null;
}

/**
 * Recursively sort object keys so a JSON serialization is independent of key
 * order. MySQL `JSON` columns normalize (re-sort) object keys on storage, so a
 * digest taken over insertion-order JSON could not be reproduced from the
 * stored row; canonicalizing the value on both the write-time hash and the
 * verify-time recompute keeps `row_hash` storage-engine-independent. Array
 * element order is preserved.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * The B03 `row_hash` (`docs/b03-audit-log.md` § row_hash recipe): SHA-256 hex
 * over a canonical JSON serialization of the row — a positional array with all
 * nested object keys sorted recursively (`canonicalize`), so the digest does
 * not depend on key order. `ts` enters the hash as its ISO-8601 string with
 * milliseconds. To verify a stored row, rebuild the array from its columns (the
 * `ts` column reconstructed as ISO-8601) and recompute with `canonicalize`.
 *
 * RECIPE VERSIONS (#637 §10).
 *   v1 — 9 elements, ending at `requestId`; rows written **before** the
 *        `impersonated_cwid` migration (`scripts/sql/impersonation-audit-migration.sql`).
 *   v2 — 10 elements; appends `impersonatedCwid` as the **last** positional
 *        element, after `requestId`; rows written **on or after** the migration.
 * A verifier recomputes with the recipe in effect **at write time**, delimited
 * by the migration timestamp (`ts <` migration ⇒ v1, else v2): a v2 recompute
 * of a v1 row, or vice versa, will not match. This function emits v2; the v1
 * variant is `[…, requestId]` with the final element dropped.
 */
export function computeRowHash(row: AuditRow): string {
  const canonical = JSON.stringify(
    canonicalize([
      row.actorCwid,
      row.targetEntityType,
      row.targetEntityId,
      row.action,
      row.fieldsChanged,
      row.beforeValues,
      row.afterValues,
      row.ts.toISOString(),
      row.requestId,
      // recipe v2 (#637): the impersonation target, or null for a normal write.
      row.impersonatedCwid,
    ]),
  );
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** A `JSON` column receives a `JSON.stringify`'d string, or SQL `NULL`. */
function jsonOrNull(value: unknown): string | null {
  return value === null ? null : JSON.stringify(value);
}

/**
 * Append exactly one audit row.
 *
 * `tx` MUST be the interactive-transaction client of the **same** `$transaction`
 * as the manual-layer write, so the two commit atomically
 * (`docs/b03-audit-log.md` § write contract): if this INSERT throws, the whole
 * transaction rolls back — no manual-layer row, no `Scholar.status` change, and
 * no orphan audit row (`self-edit-spec.md` edge case 14).
 */
export async function appendAuditRow(
  tx: Pick<PrismaClient, "$executeRaw">,
  row: AuditRow,
): Promise<void> {
  const rowHash = computeRowHash(row);
  // `manual_edit_audit.ts` is DATETIME(3) — no timezone. Store the UTC
  // wall-clock so a verifier can reconstruct the exact ISO-8601 string
  // `row_hash` was computed over (`computeRowHash` hashes `ts.toISOString()`).
  const tsUtc = row.ts.toISOString().replace("T", " ").replace("Z", "");

  // Bound-value order matches the `computeRowHash` v2 positional array (#637 §10):
  // actor_cwid, target_entity_type, target_entity_id, action, fields_changed,
  // before_values, after_values, row_hash, ts, request_id, impersonated_cwid —
  // `impersonated_cwid` appended LAST, mirroring the v2 hash recipe (it is the
  // physical column placed AFTER actor_cwid by the migration, but the INSERT
  // column list is explicit, so the bound order need not match the table layout).
  const inserted = await tx.$executeRaw`
    INSERT INTO scholars_audit.manual_edit_audit
      (actor_cwid, target_entity_type, target_entity_id, action,
       fields_changed, before_values, after_values, row_hash, ts, request_id,
       impersonated_cwid)
    VALUES (
      ${row.actorCwid}, ${row.targetEntityType}, ${row.targetEntityId}, ${row.action},
      ${jsonOrNull(row.fieldsChanged)}, ${jsonOrNull(row.beforeValues)},
      ${jsonOrNull(row.afterValues)}, ${rowHash}, ${tsUtc}, ${row.requestId},
      ${row.impersonatedCwid}
    )`;

  // A single-row INSERT affects exactly one row or throws; anything else is a
  // corrupt state — fail the transaction rather than commit a doubtful audit.
  if (inserted !== 1) {
    throw new Error(`audit insert affected ${inserted} rows, expected 1`);
  }
}
