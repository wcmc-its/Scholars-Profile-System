# Data dictionary

**Audience.** Operators, ITS colleagues, and analysts answering *"what does this field
mean, and where does it come from?"*

**Authoritative source.** The schema itself — [`prisma/schema.prisma`](../prisma/schema.prisma)
— is the source of truth for shape (columns, types, indexes, FKs) and carries inline `///`
docs on most fields. This dictionary is the human-readable companion: it groups the tables
by domain and, crucially, records each table's **source of record (SOR)** — the upstream
system that owns the data — because that's what determines who to ask when a value looks wrong.

> The single most important fact for triage: **almost every table is ETL-managed** (rebuilt
> from an upstream source) **except the manual-override layer**, which is human-entered and
> ETL-immune. If a value is wrong, the first question is always: *is this an ETL table
> (fix the source / re-run ETL) or a manual-override table (a person set it)?*

---

## Source-of-record legend

| SOR | System | Connector / ETL | Refresh |
|---|---|---|---|
| **ED** | WCM Enterprise Directory (LDAPS) | [`lib/sources/ldap.ts`](../lib/sources/ldap.ts), `etl/ed` | nightly |
| **ASMS** | ASMS (MS SQL) | [`lib/sources/mssql-asms.ts`](../lib/sources/mssql-asms.ts) | nightly |
| **InfoEd** | InfoEd grants (MS SQL) | [`lib/sources/mssql-infoed.ts`](../lib/sources/mssql-infoed.ts) | nightly |
| **COI** | COI + FRT SQL Server | [`lib/sources/mssql-coi-frt.ts`](../lib/sources/mssql-coi-frt.ts) | nightly |
| **Jenzabar** | Graduate School (MS SQL) | [`lib/sources/mssql-jenzabar.ts`](../lib/sources/mssql-jenzabar.ts) | per spec |
| **ReCiter** | ReciterDB (MariaDB) — publications | [`lib/sources/reciterdb.ts`](../lib/sources/reciterdb.ts) | weekly |
| **ReciterAI** | DynamoDB + S3 — topics/scores/spotlight | `etl/dynamodb`, `etl/spotlight`, `etl/hierarchy` | weekly / annual |
| **RePORTER/NSF** | NIH RePORTER + NSF APIs | `etl/reporter`, `etl/nsf`, `etl/nih-profile` | nightly/weekly |
| **NLM** | NLM MeSH XML release | `etl/mesh-descriptors` | annual |
| **CTSC** | Clinical & Translational Science Center investigators-and-trainees feed (HTTPS JSON; roster only, not publications) | `etl/ctsc-roster` | nightly |
| **Manual** | Human-entered (manual-override layer / curation) | `/api/edit/*`, seeds | on edit |
| **Internal** | Computed/coordination by SPS itself | various ETL | per job |

Conventions across nearly every table: `source` column records the SOR string;
`lastRefreshedAt` / `refreshedAt` records the last ETL touch; `@map` gives the snake_case
DB column name. FKs reference `scholar.cwid` (CWID-canonical). Soft delete is
`scholar.deleted_at` (60-day retention before hard delete).

---

## 1. Core identity & profile

| Table | SOR | Purpose & key fields |
|---|---|---|
| **`scholar`** (`Scholar`) | ED (+ Manual for `overview`/`slug`) | One row per actively-affiliated WCM scholar; **PK = `cwid`**. `preferredName`, `fullName`, `postnominal` (degree string), `primaryTitle`, `primaryDepartment`, `email`, `headshotUrl`, `overview` (manual-editable bio), `slug` (unique URL key), `status` (`active`/`suppressed`), `roleCategory` (eligibility carve), `deptCode`/`divCode` (org-unit FKs), `hasClinicalProfile`/`clinicalProfileUrl` (weillcornell.org link), `professorialRank` (`Assistant Professor`/`Associate Professor`/`Professor`; ASMS-authoritative, derived by `lib/faculty-rank.ts`'s `deriveProfessorialRank`; drives the People-search "Professorial rank" facet), `primaryOrgCode` (ED `weillCornellEduPrimaryOrganization` code: `WCMC`, `HSS`, `MSKCC`, `NYP`, ...; NULL where ED carries no faculty-tagged value; drives the `institution` unit-admin axis and the People-search "Institution" facet, labelled via `lib/institutions.ts`'s `institutionDisplayName`), `postdoctoralMentorCwid`, `orcid`, `deletedAt` (soft delete). |
| **`appointment`** (`Appointment`) | ED | Titles/affiliations; `isPrimary`, `isInterim`, `startDate`/`endDate` (NULL end = current). `externalId` = ED appointment ID (#352 reconcile key). |
| **`education`** (`Education`) | ASMS | Degrees: `degree`, `institution`, `year`, `field`. |
| **`training`** (`Training`) | ASMS `fc_doctoral_training` | Postgraduate training (Residency, Fellowship, Internship, Postdoctoral; not "Other"/untyped): `type`, `institution`, `specialty`, `year_from`, `year_to`. Shown under Education and in CV section C. |
| **`person_nih_profile`** (`PersonNihProfile`) | RePORTER | Maps a scholar to NIH RePORTER PI `nihProfileId` for the "View NIH portfolio" link. Composite PK `(cwid, nihProfileId)`; one `isPreferred` row per scholar; `resolutionSource` ∈ `grant_join_contact` / `grant_join_pi` / `name_match` / `name_query` (the `pi_names` subaward probe). A row exists **only when a RePORTER PI profile resolves** — scholars who appear on NIH grants solely as Co-I / Key Personnel / subaward have no RePORTER PI profile and correctly get no row (no link). |
| **`cwid_alias`** (`CwidAlias`) | ED (replacement_cwid) | Old→current CWID redirects; auto-populated when ED reports a replacement. |
| **`slug_history`** (`SlugHistory`) | Internal | Every former slug → current scholar, for 301 redirects. |

## 2. Mentoring (disjoint populations, unioned at read time)

| Table | SOR | Purpose |
|---|---|---|
| **`phd_mentor_relationship`** (`PhdMentorRelationship`) | Jenzabar | PhD thesis advisor↔advisee (ADVISOR_TYPE='MAJSP'). Truncate-and-rebuild; **no FK to Scholar** (mentees may be alumni). |
| **`postdoc_mentor_relationship`** (`PostdocMentorRelationship`) | ED (SOR role records) | Postdoc↔reporting-manager edges, incl. expired; date-ranged chips. No FK to Scholar. |
| **`student_phd_program`** (`StudentPhdProgram`) | ED | One PhD-program record per CWID (`program`, `programCode`, `expectedGradYear`, `status`, `exitReason`), expired rows included. `firstName` / `lastName` come from the `ou=people` entry (the role record has no name) and are null when `ou=people` no longer lists the CWID. They are filled by a hand-run of `npm run etl:ed:student-programs`, which is in no scheduled state machine; the nightly `etl:orcid-candidates` then fills the ones still null from ReCiterDB `identity`. The name fill is not behind `ORCID_REGISTRY_KEEP`. A failed `ou=people` lookup keeps the names already stored. |

## 3. Publications

| Table | SOR | Purpose & notable fields |
|---|---|---|
| **`publication`** (`Publication`) | ReCiter (+ ReciterAI for impact/topic/synopsis) | Global, **PK = `pmid`**. `title`, `authorsString` (pre-rendered, truncated) / `fullAuthorsString` (Word export), `journal`/`journalAbbrev`, `year`, `doi`/`pmcid`, `citationCount`, `meshTerms` (JSON), `abstract`. ReciterAI-sourced: `synopsis` (plain-language), `impactScore` (0–100 global), `impactJustification`, `topTopicId`, `translationalStage` (`T0` / `T1` / `T2` / `T3-4` / `NA`, from the ReciterAI `IMPACT#` item, independent of `impactScore`) and `translationalStageConfidence` (`high` / `medium` / `low`). Display rule in `lib/translational-stage.ts`: `NA` and low-confidence stages are not shown. |
| **`publication_author`** (`PublicationAuthor`) | ReCiter | Scholar↔publication join; `cwid` **nullable** (non-WCM authors render as plain text). `position`, `isFirst`/`isLast`/`isPenultimate`, `isConfirmed`. |
| **`publication_topic`** (`PublicationTopic`) | ReciterAI | Per (`pmid`, `cwid`, `parentTopicId`) triple from DynamoDB TOPIC# rows. `score` (parent-topic relevance — **internal-only, never surfaced**), `primarySubtopicId`/`subtopicIds` (embedded JSON, no FK), `rationale`, `authorPosition`. |
| **`publication_score`** (`PublicationScore`) | ReciterAI | Per (`cwid`, `pmid`) score projection. |
| **`grant_publication`** (`GrantPublication`) | RePORTER + ReCiter | Materialized grant↔publication join; `sourceReporter`/`sourceReciterdb` confidence flags. |

## 4. Funding

| Table | SOR | Purpose & notable fields |
|---|---|---|
| **`grant`** (`Grant`) | InfoEd (+ RePORTER/NSF enrichment) | `title`, `role` (PI/Co-I/…), `startDate`/`endDate`, `awardNumber`. Structured sponsor fields (`primeSponsor`/`directSponsor` + `*Raw`, `isSubaward`), NIH-derived `mechanism`/`nihIc`. Enrichment: `abstract`+`abstractSource`, `keywords`+`meshDescriptorUis` (search signals), `applId` (RePORTER deep-link). |

## 5. Topics & taxonomy

| Table | SOR | Purpose |
|---|---|---|
| **`topic`** (`Topic`) | ReciterAI | Parent topic catalog (~67 rows), 1:1 from `TAXONOMY#`. `label`, `description`, `displayThreshold` (tiering on /topics). |
| **`subtopic`** (`Subtopic`) | ReciterAI (hierarchy.json on S3) | Subtopic catalog. **IDs are NOT stable across annual recomputes** — never persist as a FK elsewhere (D-06). `displayName`/`shortDescription` are LOCKED UI-only fields. |
| **`topic_assignment`** (`TopicAssignment`) | ReciterAI | Per (`cwid`, `topic`) assignment + `score`. |
| **`mesh_descriptor`** (`MeshDescriptor`) | NLM | MeSH catalog, PK = `descriptorUi`. `entryTerms`/`treeNumbers` (JSON), `scopeNote`, `localPubCoverage` (computed daily). |
| **`mesh_curated_topic_anchor`** (`MeshCuratedTopicAnchor`) | Manual + Internal | Anchors a MeSH descriptor to ReciterAI parent topics; `confidence` = `curated` (hand-authored CSV) / `derived` (ETL). |
| **`spotlight`** (`Spotlight`) | ReciterAI (spotlight.json on S3) | Home-page "Selected research" cards; full-replacement per publish. `papers` JSON, LOCKED UI fields. See [`spotlight-runbook.md`](./spotlight-runbook.md). |

## 6. Org units

| Table | SOR | Purpose |
|---|---|---|
| **`department`** (`Department`) | ED (+ Manual `category`) | PK = `code` (stable LDAP org-unit code). `name`, `slug`, `category` (browse bucket, hand-curated, ETL-preserved), `scholarCount`. Leadership (chair) is `org_unit_role_assignment`, not a column — #2542 contract A retired `chairCwid`. |
| **`division`** (`Division`) | ED (+ Manual) | PK = `code`; `deptCode` FK. `slug` (disambiguated by deptCode). Leadership (chief) is `org_unit_role_assignment` — #2542 contract A retired `chiefCwid`. |
| **`center`** (`Center`) | Manual / seed | Cross-disciplinary centers & institutes. PK = `code`. `centerType` (center/institute badge), `sortOrder`. Manually owned — no ETL writes it. Leadership (director) + the `interim` qualifier are `org_unit_role_assignment` — #2542 contract A retired `directorCwid`/`leaderInterim`. |
| **`center_membership`** (`CenterMembership`) | Manual (+ CTSC feed for the `ctsc` center) | Per-scholar center membership; composite PK `(centerCode, cwid)`. `source`: `manual` / `manual-ui` (curated), `cornell-ithaca` (a Cornell Ithaca member; `cwid` holds an `external_member.cuid`), `ctsc-feed` (a profiled scholar mirrored nightly from the CTSC feed by `etl/ctsc-roster`), `ctsc-feed-external` (a CTSC feed person with no SPS profile; `cwid` holds an `external_member.cuid`). The CTSC sync deletes only its own two sources and never overwrites a manual row; /edit Remove on a feed-owned row returns `409`. |
| **`external_member`** (`ExternalMember`) | Cornell directory / CTSC feed | A center member with no `Scholar` row, rendered as a plain (or externally linked) name. PK `cuid`: a Cornell NetID (`source='cornell-ithaca'`) or `ctsc:<feed PrimaryKey>` (`source='ctsc-feed'`, written by `etl/ctsc-roster`; `affiliation` carries the feed's institution for the roster badge). |
| **`ctsc_feed_issue`** (`CtscFeedIssue`) | Internal (CTSC feed vs ED) | One CTSC feed record whose CWID CTSC should fix at the source. PK `primaryKey` (feed PrimaryKey); `name`, `institution`, `feedCwid`, `reason` (`blank-resolved`, `not-in-ed`, `retired-cwid`, `cwid-email-conflict`, `email-match-name-differs`, `email-ambiguous`, `duplicate-record`, `wcm-email-unknown`), `suggestedCwid` / `suggestedName` / `matchedEmail` (what ED resolved from the record's emails, null when nothing resolved unambiguously), `syncedAt`. Full-replaced nightly by `etl/ctsc-roster`; shown as "Feed CWID issues" on the CTSC center's /edit page. |
| **`division_membership`** (`DivisionMembership`) | Manual | Roster for *manually-created* divisions (`Division.source='manual'`); LDAP division membership stays on `Scholar.divCode`. |
| **`org_unit_role`** (`OrgUnitRole`) | Manual (superuser/comms_steward) | The org-unit role vocabulary, one list per unit kind (`entityType`). PK `(entityType, key)`. `label` (editable), `roleGroup` (`leadership`/`membership`), `singleHolder`, `profileTitle`. |
| **`org_unit_role_assignment`** (`OrgUnitRoleAssignment`) | ED (dept/div leadership) + Manual (center leadership, program leadership) | The sole leadership store for department/division/center (#2542). Composite key `(entityType, entityId, cwid, roleKey)`; `interim` qualifier rides with the row. No FK on `entityId` — polymorphic, like `UnitAdmin`. |

## 7. Manual-override layer (ADR-005) — ETL-immune

The human-entered layer. The ETL **never** writes these; they merge into responses at read
time, so edits survive every rebuild. Change history lives in the separate B03 audit log,
not in these tables. See [`ADR-005`](./ADR-005-manual-override-layer.md) and
[`access-control-rbac.md`](./access-control-rbac.md).

| Table | Purpose |
|---|---|
| **`field_override`** (`FieldOverride`) | Per (`entityType`, `entityId`, `fieldName`) scalar override (e.g. `overview`, `slug`). DB-enforced slug uniqueness via a `slug_guard` generated column. |
| **`suppression`** (`Suppression`) | Hides an entity, or one contributor on a record. Revocable, never deleted (`revokedAt IS NULL` = active). No FK (can outlive a hard-deleted target). |
| **`unit_admin`** (`UnitAdmin`) | Per-unit RBAC grant: (`entityType`, `entityId`, `cwid`, `role`). `role` = `owner`/`curator`; `grantedBy` = actor. Inserted on grant, **hard-deleted** on revoke (B03 audits both). |
| **`slug_request`** (`SlugRequest`) | Approval queue for personalized slugs (#497). `status` = pending/approved/rejected/superseded/withdrawn. |
| **`request_change_rate_limit`** (`RequestChangeRateLimit`) | Per-(cwid, UTC hour) fixed-window counter for "Request a change" abuse control. |

> The B03 audit log (`scholars_audit.manual_edit_audit`) is deliberately **not** a Prisma
> model — it lives in a separate database with an INSERT-only grant. See
> [`b03-audit-log.md`](./b03-audit-log.md).

## 8. Disclosures, feedback, and operational tables

| Table | SOR | Purpose |
|---|---|---|
| **`coi_activity`** (`CoiActivity`) | COI | Conflict-of-interest disclosures (`entity`, `activityType`, `value`, `activityGroup`). |
| **`feedback_submission`** (`FeedbackSubmission`) | Manual (site visitors) | General-feedback badge submissions (#538). Anonymous-by-default; `mode` (contextual/generic) is load-bearing for analysis — segment by it before aggregating. See [`feedback-badge-spec.md`](./feedback-badge-spec.md). |
| **`etl_run`** (`EtlRun`) | Internal | Per-source run log: `source`, `startedAt`/`completedAt`, `status`, `rowsProcessed`, `errorMessage`. The data-freshness audit table — query it to answer "when did X last refresh?" |
| **`etl_state`** (`EtlState`) | Internal | Single-row cross-ETL coordination; `lastTopicRebuildAt` drives the reciter→dynamodb "topics updating" placeholder. |
| **`completeness_snapshot`** (`CompletenessSnapshot`) | Internal | Weekly profile-completeness snapshot; `belowThreshold` wires to a health alarm. |
| **`orcid_registry_record`** (`OrcidRegistryRecord`) | ORCID public registry (`etl:orcid-registry`, weekly) | One row per ORCID record the sweep has seen naming the institution, matched to a scholar or not; **PK = `orcid`**. `givenNames`, `familyNames`, `creditName`, `otherNames` (JSON), `institutionNames` (JSON, as expanded-search returns them), `hasPublicEmail` (the address is never stored), `firstSeenAt`, `lastSeenAt`. Upserted per run, never deleted. Written only when `ORCID_REGISTRY_KEEP` is on. |
| **`person_orcid_candidate`** (`PersonOrcidCandidate`) | Internal (`etl:orcid-registry`) | iD suggestions for people with **no active scholar row** (alumni, former scholars), whom `orcid_candidate` cannot hold; **PK = (`cwid`, `orcid`)**, no FK. `personKind` (`phd_alumnus` / `postdoc_alumnus` / `md_alumnus` / `former_scholar`), `source` (`registry_name` / `registry_tie` / `rpm_proposal`), `givenAgrees` (`full` / `initial`), `mentorCopubs`, `computedAt`. Full replace per run per source. Former people include everyone whose `wcm_appointment` rows have all ended. Read by the ORCID queue; never public. |
| **`person_orcid_evidence`** (`PersonOrcidEvidence`) | Internal (`etl:orcid-evidence`) | How strong each `person_orcid_candidate` or `person_orcid_tie` pair is; **PK = (`cwid`, `orcid`)**, no FK. `band` (`strong` / `moderate` / `weak`), `shared` (accepted papers the record also lists), `detail` (those papers, the matching WCM line, what held the pair back), `computedAt`. Replaced whole per run. Never public. |
| **`person_orcid_tie`** (`PersonOrcidTie`) | Internal (`etl:orcid-registry`) | Pairs whose ORCID name fits several people with no active scholar row; **PK = (`cwid`, `orcid`)**, no FK. `personKind`, `givenAgrees`, `computedAt`. No screen reads it: `etl:orcid-evidence` copies a pair to `person_orcid_candidate` (source `registry_tie`) when exactly one person rates strong. Replaced whole per run. |
| **`orcid_doi_searched`** (`OrcidDoiSearched`) | Internal (`etl:orcid-registry`) | When each scholar's DOIs were last searched for in the ORCID registry (the `orcid_doi_search` step); **PK = `cwid`**, no FK. `searchedAt`. The step searches a capped number of people per run, least recently searched first. Written only when `ORCID_DOI_SEARCH` is on. |
| **`former_faculty_publication`** (`FormerFacultyPublication`) | ReCiterDB (`etl:reciter`, nightly) | Accepted papers, 2020 on, of people who held a full-time or part-time faculty appointment (`wcm_appointment`) and have no active profile; **PK = (`cwid`, `pmid`)**, no FK, `pmid` keyed as in `publication`. `year`, `title`, `journal`, `journalAbbrev`, `publicationType`. Replaced whole per run. Read by report 29 only ("Faculty at the time"); never public, which is why it is not in `publication_author`. |
| **`former_faculty_grant`** (`FormerFacultyGrant`) | InfoEd (`etl:infoed`, nightly) | Awards led (PI, subaward PI, co-PI) by the same people that ran into 2020 or later; **PK = `external_id`**, `grant`'s key, so a hide on the award still holds. `cwid`, `role`, `title`, `awardNumber`, `sponsor`, `startDate`, `endDate`. Leaves out awards InfoEd has no dates for and titles that read as a confidentiality agreement. Replaced whole per run. Read by report 29 and `etl:reporter-grants`; never public. |
| **`former_faculty_nih_profile`** (`FormerFacultyNihProfile`) | NIH RePORTER (`etl:reporter-grants`, weekly) | The same people's RePORTER profile ids, matched by name among the investigators of the awards in `former_faculty_grant`; **PK = (`cwid`, `nihProfileId`)**, no FK. Replaced whole per run. Read by report 29 only; never public. |

## Enums

| Enum | Values |
|---|---|
| `EntityType` | `scholar`, `publication`, `grant`, `education`, `appointment`, `department`, `division`, `center` |
| `UnitRole` | `owner`, `curator` |
| `SlugRequestStatus` | `pending`, `approved`, `rejected`, `superseded`, `withdrawn` |
| `FeedbackMode` | `contextual`, `generic` |
| `FeedbackPurpose` | `lookup_person`, `lookup_topic`, `browse_unit`, `research_story`, `evaluate_scholars`, `other` |
| `FeedbackTaskSuccess` | `yes_completely`, `mostly`, `partially`, `no`, `not_looking` |
| `FeedbackRole` | `wcm_faculty`, `wcm_trainee`, `wcm_staff`, `external_researcher`, `journalist`, `patient_or_public`, `prefer_not_say`, `other` |

## Notes & gotchas

- **`PublicationTopic.score` is internal-only** — per-topic relevance for ranking math;
  never surface it as a "Topic: NN" display. Only `Publication.impactScore` renders inline.
- **Subtopic / spotlight IDs are not stable across annual recomputes** — never persist as a
  cross-table FK (D-06).
- **`@db.Text` JSON fields** (`meshTerms`, `keywords`, `subtopicIds`, `papers`, …) are
  JSON-typed MariaDB columns; treat as opaque arrays/objects per the inline schema docs.
- **Profile URLs (slugs)** — a scholar's slug is `Scholar.slug`; the *canonical* public URL is
  governed by `PROFILE_CANONICAL` (#671, [`lib/profile-url.ts`](../lib/profile-url.ts)): default
  `scholars` → `/scholars/<slug>` canonical with the root `/<slug>` 308-aliasing to it; `root` →
  `/<slug>` canonical with `/scholars/<slug>` 308-ing to it (mid-migration to the shorter root
  form). On-page links always use the root form (`profilePath`); `canonicalProfilePath` drives
  rel=canonical / OG / JSON-LD / sitemap / redirect targets. The slug itself is **auto-derived**
  from ED `preferredName` (`deriveSlug`, [`lib/slug.ts`](../lib/slug.ts)); a collision takes a
  numeric suffix (`-2`, `-3`) in CWID-creation order and the incumbent is never renamed. The four
  tables interlock: a **`field_override(slug)`** row is the *pin* — a superuser override (or an
  approved `slug_request`) writes it, and on write `reconcileScholarSlug` updates `Scholar.slug`
  and records the prior value in **`slug_history`** so the old URL keeps permanent-redirecting.
  Routing reads only `Scholar.slug` + `slug_history`, never the override row (single source of
  truth). The ED ETL skips re-minting any cwid carrying a `field_override(slug)` (#497 §5.2), so a
  name change can't clobber a curated URL. Scholar self-serve requests (the **`slug_request`**
  queue, reviewed at `/edit/slug-requests`) are gated behind `SELF_EDIT_SLUG_REQUEST` (off at
  launch); the superuser direct override is always available. Reserved single-segment words
  (`RESERVED_SLUGS`) can't be taken. Custom slugs are **policy-constrained to be name-based** (a
  variant of the scholar's own name), enforced by **review only** — `validateRequestedSlug` checks
  format/length/reserved/numeric/profanity/collision but **not** name-derivation; custom-slug
  requests arrive as ServiceNow tickets and are actualized via the superuser override. Full design:
  [`ADR-005`](./ADR-005-manual-override-layer.md), [`slug-personalization-spec.md`](./slug-personalization-spec.md).
- **`esiEligible` (Early Stage Investigator) is index-only, not a Prisma column** — computed
  at OpenSearch people-index build time (`etl/search-index/index.ts`), never persisted to
  Aurora. It backs the People-search "Early Stage Investigator" facet
  (`SEARCH_PEOPLE_ESI_FACET`). Derivation logic lives entirely in
  [`deriveGrantSignals`](../lib/api/match-researchers.ts) (~line 180) — see that function for
  the exact rule, not restated here.
- **`wcmAuthorInstitutions` (publications index) and `institution` (funding index) are
  index-only** — derived from `Scholar.primaryOrgCode` at OpenSearch build time. The pub field is
  the union across the displayable WCM authors (same author set as `wcmAuthorDepartments`,
  `buildPublicationDoc`); the funding field is the lead PI's code (same lead-PI rule as
  `department`, `lib/funding-projection.ts`). Both back the "Institution" facet on their tab
  (`SEARCH_PUB_INSTITUTION_FACET` / `SEARCH_FUNDING_INSTITUTION_FACET`), labelled via
  `institutionDisplayName`.
- This dictionary covers the **public/runtime model** (Aurora). The B03 audit schema is
  documented separately; upstream source schemas (ReciterDB, InfoEd, etc.) are owned by
  those systems.

---

*Generated from `prisma/schema.prisma` (1,304 lines, 35 models + 7 enums) on 2026-05-28.
When the schema changes, update the affected row here; the schema's inline `///` docs
remain the field-level source of truth.*
