/**
 * ETL freshness POLICY — the pure half of the #595 heartbeat: which sources are
 * expected to run, how long each cadence may go without a successful run, and
 * how an acknowledgement suppresses a staleness we already know about.
 *
 * Extracted from `etl/freshness/index.ts` so it has TWO consumers: that script
 * (which still owns the DB reads and the report), and `lib/api/etl-status.ts`
 * behind the `/edit/etl-status` console page. The extraction is not stylistic —
 * `etl/freshness/index.ts` calls `main()` at module scope and `$disconnect()`s
 * BOTH app Prisma clients in its `finally`, so importing it from a server
 * component would run a heartbeat pass on every cold start and tear down the
 * running app's connection pools.
 *
 * 🔴 This module imports NOTHING, deliberately. Keep it that way: the moment it
 * grows a `@/lib/db` edge (directly or through a helper) the page has to fork
 * the source table again, and a forked TRACKED is a source that is monitored in
 * one place and invisible in the other.
 */

export type Cadence =
  "nightly" | "nightly-mirrored" | "weekly" | "weekly-mirrored" | "monthly" | "annual";

export const HOUR_MS = 60 * 60 * 1000;

/**
 * Per-cadence freshness SLA in hours. Set slightly above the cadence interval
 * so a single late/slow run does not flap: nightly gets a 30h ceiling (24h +
 * 25% grace, matching the EtlStack nightly cadence-alarm window); weekly gets
 * 8 days (7d + 1d grace); monthly gets 40 days; annual gets ~13 months
 * (operator-triggered behind a manual approval gate, so this is a backstop, not
 * a tight SLA).
 *
 * `monthly` exists for sources whose PRODUCER is monthly. Deriving it needs BOTH
 * intervals, because the age we measure is the artifact's, but the moment we
 * re-read it is our loader's:
 *
 *   31d  worst-case gap between two on-time monthly publishes (a 31-day month)
 * +  7d  worst-case lag before OUR weekly loader picks the new artifact up
 *        (Spotlight is a weekly EtlStack step, cron(0 12 ? * SUN *)), during
 *        which freshness still reports the PREVIOUS artifact's age
 * +  2d  grace
 * = 40d
 *
 * The load lag is the easy term to forget: because freshnessAnchor() anchors on
 * the producer's `manifestGeneratedAt` rather than our row's `completedAt`, a
 * perfectly healthy monthly producer still reads as 38 days old just before our
 * loader next runs. An SLA at or below 38 would false-alarm every long month.
 *
 * `nightly-mirrored` is that same derivation for a DAILY producer we sample
 * daily, and it exists because #2618 forgot to do it and shipped four rows that
 * read Late every day:
 *
 *   24h  gap between two on-time daily producer runs
 * + 24h  worst-case lag before OUR nightly mirrors the newest run
 * +  6h  grace
 * = 54h
 *
 * The middle term is not hypothetical, it is the common case. The SPS nightly
 * runs cron(0 7 * * ? *); ReciterAI's daily jobs run at 11:00, 13:00, 14:00 and
 * 15:00 UTC -- all AFTER it. So every one of those is mirrored the FOLLOWING
 * night, arriving 16-20h old and ageing to 40-44h before the next mirror
 * replaces it. Against `nightly`'s 30h ceiling that is a permanent false Late.
 *
 * Use `nightly` only when the producer runs BEFORE 07:00 UTC (as
 * reciterai-grants-daily at 03:00 did, ceiling 28h -- and even that is 2h of
 * headroom, which is why it moved here too). If you are tempted to widen
 * `nightly` instead, don't: it also covers ~25 steps THIS repo runs inside the
 * nightly chain, where a 30h ceiling is correct and 54h would hide a real outage
 * for an extra day.
 *
 * `weekly-mirrored` is the weekly SLA plus the same one-night mirror lag, for a
 * WEEKLY producer we sample nightly:
 *
 *   7d  gap between two on-time weekly producer runs
 * + 1d  worst-case lag before OUR nightly mirrors the newest run
 * + 1d  grace (the same day of grace `weekly` carries)
 * = 9d  (216h)
 *
 * It exists for ReciterAI's tools maintain run, cron(30 3 ? * TUE *). On a
 * normal week that lands 3.5h before the 07:00 UTC nightly reads it, which
 * `weekly`'s day of grace would absorb. But the run has no Fargate timeout (the
 * 2026-11-11 catch-up took 77 minutes), so a slow week can finish after 07:00
 * and be read the following night, ~27h late, which `weekly` would grade Late
 * on a healthy producer.
 */
export const SLA_HOURS: Readonly<Record<Cadence, number>> = {
  nightly: 30,
  "nightly-mirrored": 54,
  weekly: 8 * 24,
  "weekly-mirrored": 9 * 24,
  monthly: 40 * 24,
  annual: 400 * 24,
};

/**
 * Known, ACCEPTED staleness — with a mandatory expiry.
 *
 * The failure this exists to prevent is not a missing alarm, it is a permanent
 * one. `scholars-heartbeat-prod` failed EVERY day from at least 2026-07-30
 * through 2026-08-05 on a single source (Spotlight, whose producer is not
 * deployed and whose age climbs 1.0d/day forever). Three runs a night, each
 * paging, each identical. When the prod InfoEd import then died on 08-04, its
 * staleness would have been one more line in a message that had already cried
 * wolf ~60 times — so the signal existed and was worthless.
 *
 * An ack keeps the source TRACKED and REPORTED (printed as `ACK`, never
 * hidden) but stops it failing the check, so the heartbeat can sit green and a
 * NEW stale source is a state change rather than noise.
 *
 * `until` is mandatory and enforced: past that date the ack stops applying and
 * the source fails normally. An ack that could not expire would be exactly the
 * permanent blind spot this is meant to remove. An unparseable `until` is
 * treated as NO ack (fail closed) and warned about.
 */
export type FreshnessAck = {
  /** ISO date. After this instant the ack no longer applies. */
  readonly until: string;
  /** Why this staleness is accepted, and what would end it. */
  readonly reason: string;
};

export type TrackedSpec = {
  readonly cadence: Cadence;
  /** Envs this source is expected in. Omitted = every env. */
  readonly envs?: readonly string[];
  readonly ack?: FreshnessAck;
  /**
   * `etl_run.status` values that count as a live run for freshness. Omitted =
   * `success` only. A dirty-check gate whose correct outcome is often `skipped`
   * is alive when it skips; anchoring it on `success` alone makes every quiet
   * month read as a dead producer.
   */
  readonly liveStatuses?: readonly string[];
  /**
   * Grade on when OUR loader last succeeded (`completedAt`) rather than the
   * producer's `manifestGeneratedAt`. For an artifact whose age is unbounded by
   * design, with producer liveness graded on its own row.
   */
  readonly anchorOnRun?: boolean;
};

/** The `etl_run.status` filter for "the newest run that proves this source is alive". */
export function liveStatusWhere(spec: TrackedSpec): string | { in: string[] } {
  return spec.liveStatuses ? { in: [...spec.liveStatuses] } : "success";
}

/**
 * `etl_run.source` string -> cadence. The source strings are the exact values
 * the ETLs write (verified against the per-source `etlRun.create` calls under
 * etl/), NOT the StepSpec ids in etl-stack.ts (e.g. step "Ed" writes source
 * "ED", step "Dynamodb" writes "ReCiterAI-projection").
 */
export const TRACKED: Readonly<Record<string, TrackedSpec>> = {
  // Nightly cadence (cron 0 7 * * ? *)
  ED: { cadence: "nightly" },
  // Deployed nightly step (cdk/lib/etl-stack.ts EdAdmins, tier:"continue") that
  // writes source "ED-Admins" (etl/ed-admins/index.ts) — a continue-tier failure
  // is invisible to the ExecutionsFailed alarm, so freshness is its only net.
  "ED-Admins": { cadence: "nightly" },
  // Deployed nightly step CtscRoster (tier:"continue") — freshness is its only net.
  "CTSC-Roster": { cadence: "nightly" },
  ReCiter: { cadence: "nightly" },
  // PubMed competing-interest statements backfill — runs right after ReCiter.
  "ReCiter-COI-Statements": { cadence: "nightly" },
  ASMS: { cadence: "nightly" },
  // Both envs since #2906 (staging was excluded 2026-06-22 → 2026-09-29).
  InfoEd: { cadence: "nightly" },
  COI: { cadence: "nightly" },
  // Moved from nightly to weekly (Paul, 2026-08-16) — it only computes
  // against whatever COI/statement data is already in SPS-DB (see the
  // CoiGapWeekly comment in cdk/lib/etl-stack.ts), so same-night freshness
  // was never load-bearing.
  "COI-Gap": { cadence: "weekly" },
  // #608 — moved from the weekly machine to nightly (mentoring chips).
  Jenzabar: { cadence: "nightly" },
  // Faculty Review Tool mentees (etl/frt); annual source, read weekly.
  FRT: { cadence: "weekly" },
  "ReCiterAI-projection": { cadence: "nightly" },
  // #918 — Scholar.orcid from the WCM Identity table.
  "Identity-orcid": { cadence: "nightly" },
  // RPM ORCID candidates (inferred + admin-entered) mirrored from reciterdb → orcid_candidate.
  "RPM-orcid-candidates": { cadence: "nightly" },
  // Nightly step (cdk/lib/etl-stack.ts OrcidAuthorshipImpact, tier:"continue") that writes
  // source "ORCID-authorship-impact" (etl/orcid-authorship-impact/index.ts withEtlRun).
  // A night it skips (byline_orcid absent or not granted) still records a run, so
  // staleness here means the step stopped running or refused an empty read.
  "ORCID-authorship-impact": { cadence: "nightly" },
  // Active scholars → reciterdb scholar_active (Publication Manager's ORCID gate); prod writes, staging dry-runs.
  "Scholar-active-export": { cadence: "nightly" },
  // Public ORCID registry sweep → orcid_candidate (orcid_email / orcid_works / orcid_crossref / orcid_doi_search / orcid_name); weekly step.
  "ORCID-registry": { cadence: "weekly" },
  // ORCID candidate evidence (etl/orcid-evidence) → orcid_candidate_evidence, the
  // librarian queue's bands, plus the flag-gated email auto-confirm; weekly, after the registry.
  "ORCID-evidence": { cadence: "weekly" },
  // scholar.orcid → WCM Identity via the ReCiter API (etl/orcid-push), the nightly
  // OrcidPush step right BEFORE Identity in BOTH envs (push-then-pull, so the pull
  // never reads our own last push as a conflict; the reciter-api secret is seeded
  // in each). Staging runs it GET-only (ORCID_PUSH_DRY_RUN): both envs share one
  // ReCiter, so one Identity table, and only prod writes it. Compare-then-write,
  // so a healthy night is mostly `equal`; the step throws on a dead API rather than grade green, which is why
  // its freshness row means something.
  "ORCID-push": { cadence: "nightly" },
  // #794 — A2 tools taxonomy → scholar_tool. Our import runs every nightly
  // (a 0-row success when the artifact is unchanged; both envs run
  // SCHOLAR_TOOL_SOURCE=s3 since the 2026-07-06 cutover).
  //
  // Graded on OUR import's run (`anchorOnRun`), the Spotlight pattern below:
  // etl/tools/index.ts stores the manifest's `generated_at`, but a week with
  // nothing to publish (maintain writes `skipped`, or `complete` with no
  // upload) leaves it frozen, and grading that would paint a healthy producer
  // Late. Kept `nightly` so the import's liveness and the #2190 retry check
  // (RETRY_WINDOW_HOURS has no mirrored cadences) still cover this step.
  //
  // Producer liveness is graded separately on `ReciterAI-tools` below, from
  // the STAGE#tools_maintain#GLOBAL ledger row (EventBridge rule
  // reciterai-tools-weekly, Tuesdays 03:30 UTC; ReciterAI #502/#503). The ack
  // that used to sit here ("a scheduled weekly refresh is being built") is gone:
  // that refresh is live.
  Tools: { cadence: "nightly", anchorOnRun: true },
  // #2051 part B — deployed nightly steps (cdk/lib/etl-stack.ts
  // FamilySensitivityNightly / FamilySuppressionNightly, both tier:"continue",
  // both envs, no env split) writing sources "FamilySensitivity" /
  // "FamilySuppression". Freshness is their ONLY detector, on both counts:
  // continue-tier means a failure never reaches the status alarm, and the
  // etl:integrity volume guard cannot see them either — each records
  // `rowsProcessed` = the line count of a curated CSV checked into this repo
  // (33 and 8 rows), which is below the guard's minPreviousRows=100 floor AND
  // constant between two runs of the same image, so its drop ratio is 0 by
  // construction. Lowering that floor would add nothing; see the note above
  // findVolumeRegressions in etl/integrity/index.ts.
  //
  // SCOPE — what an entry here does and does not catch. `evaluate()` grades a
  // source on the recency of its most recent `status:'success'` row and never
  // reads `rowsProcessed`. So this catches the step DYING (a failed run writes
  // no success row, so the age keeps growing past the SLA), the step being
  // dropped from the nightly step list, and the step never being deployed to an
  // env. It does NOT catch a run that succeeds having done nothing: a zero-row
  // success is indistinguishable from a full one here. That case is closed at
  // the source instead — both loaders now refuse a curated CSV that parses to
  // zero rows (readCurated), so the wipe path records status='failed', which is
  // a state this entry does detect.
  FamilySensitivity: { cadence: "nightly" },
  FamilySuppression: { cadence: "nightly" },
  MeshCoverage: { cadence: "nightly" },
  // #2596 — cdk RosterProminenceNightly. A guard refusal records status=failed,
  // so a stuck sort order surfaces here as Late rather than silently.
  RosterProminence: { cadence: "nightly" },
  // #1258/#2016 — both envs. The `envs: ["staging"]` restriction is retired with
  // the nightlySteps env split it mirrored. Tracking prod is the POINT of this
  // half of the change: prod's anchors sat at a uniform 2026-06-02 refreshed_at
  // for eight weeks while the nightly reported success every night, and nothing
  // alarmed precisely because prod was excluded here. A promoted step that is not
  // freshness-tracked would re-accumulate that staleness silently.
  MeshAnchor: { cadence: "nightly" },
  // Deployed nightly step (cdk/lib/etl-stack.ts MeshAliasNightly,
  // tier:"continue", both envs) writing source "MeshAlias". Added to the same
  // curated-MeSH block as MeshAnchor directly above, in the same style, one
  // after the other — and only MeshAnchor was tracked, which was an oversight
  // rather than a decision. Same two-way blind spot as the family overlays:
  // continue-tier hides it from the status alarm, and its 77-row curated CSV
  // is both under the volume guard's 100-row floor and constant run to run.
  // Same scope note as the family overlays above: this detects the step dying,
  // being dropped from the nightly list, or never being deployed — not a
  // success that processed nothing. The loader's own zero-row guard covers that
  // half, turning a truncate-to-empty into a failed run this entry can see.
  MeshAlias: { cadence: "nightly" },
  PubMedRetractions: { cadence: "nightly" },
  // Terminal steps — run in BOTH cadences; the nightly SLA is the binding one.
  SearchIndex: { cadence: "nightly" },
  Revalidate: { cadence: "nightly" },
  // PR-7 — terminal Integrity validator; self-records via withEtlRun("Integrity").
  Integrity: { cadence: "nightly" },
  // Weekly cadence (cron 0 12 ? * SUN *)
  Completeness: { cadence: "weekly" },
  Headshot: { cadence: "weekly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts CancerCenterCollabReport,
  // tier:"continue") that writes source "CancerCenterCollabReport"
  // (etl/cancer-center-collab-report/index.ts) via withEtlRun — same
  // COMPUTED-step precedent as SearchIndex below: a source with no `etl_run`
  // row is how `/edit/etl-status` tells "never deployed" from "step aborted".
  CancerCenterCollabReport: { cadence: "weekly" },
  Reporter: { cadence: "weekly" },
  NSF: { cadence: "weekly" },
  Gates: { cadence: "weekly" },
  NihProfile: { cadence: "weekly" },
  // PR-7 — three newly-cadenced weekly sources. Their entrypoints record an
  // etl_run row via withEtlRun ("ReporterGrants"/"ClinicalTrials") or inline
  // ("POPS"); all three run in BOTH envs' weekly cadence (not env-scoped).
  POPS: { cadence: "weekly" },
  ReporterGrants: { cadence: "weekly" },
  ClinicalTrials: { cadence: "weekly" },
  // #2337 — deployed weekly step (cdk/lib/etl-stack.ts DataSharingWeekly,
  // tier:"continue") that writes source "DataSharing" (etl/data-sharing/index.ts's
  // withEtlRun("DataSharing", main) call). Continue-tier, so freshness is the only
  // detector of a silently-dead schedule.
  DataSharing: { cadence: "weekly" },
  // #3348 — the five bridge importers run by MentoringBridgeWeekly
  // (cdk/lib/etl-stack.ts, tier:"continue", etl/mentoring/refresh.ts). Each
  // writes its own etl_run row; continue-tier, so freshness is the only
  // detector of a dead schedule or a stalled export.
  "Mentee-Copubs-Import": { cadence: "weekly" },
  "AOC-Mentee-Import": { cadence: "weekly" },
  "Mentee-Copub-List-Import": { cadence: "weekly" },
  "Learner-Pubs-Import": { cadence: "weekly" },
  "Publication-Citing-Import": { cadence: "weekly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts InfoedBiosketchWeekly, tier:"continue")
  // that writes source "InfoEd-Biosketch" (etl/infoed-biosketch/index.ts withEtlRun).
  "InfoEd-Biosketch": { cadence: "weekly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts MyncbiWeekly, tier:"continue") that
  // writes source "MyNCBI" (etl/myncbi/index.ts withEtlRun).
  MyNCBI: { cadence: "weekly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts IdentityLinksWeekly, tier:"continue")
  // that writes source "Identity-Links" (etl/identity-links/index.ts withEtlRun).
  "Identity-Links": { cadence: "weekly" },
  // Nightly step (cdk/lib/etl-stack.ts IthacaRoster, tier:"continue") that writes
  // source "Ithaca-Roster" (etl/ithaca-roster/index.ts withEtlRun).
  "Ithaca-Roster": { cadence: "nightly" },
  // Nightly step (cdk/lib/etl-stack.ts ResearchSecurity, tier:"continue") that writes
  // source "Research-Security" (etl/research-security/index.ts withEtlRun). A night
  // with RESEARCH_SECURITY_ETL off still records a run, so staleness here means the
  // step stopped running or its source guard refused the replace.
  "Research-Security": { cadence: "nightly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts TechnologyWeekly, tier:"continue")
  // that writes source "Technology" (etl/technologies/index.ts) — continue-tier, so
  // freshness is the only detector of a silent no-op or a dropped schedule.
  Technology: { cadence: "weekly" },
  // #2200 — deployed step (cdk/lib/etl-stack.ts NewsNightly, tier:"continue"; was
  // NewsWeekly) that writes source "News" (etl/news/index.ts). Cadence stays
  // "weekly" on purpose: the app ships on merge but the nightly schedule only
  // after a manual Sps-Etl deploy, and "weekly" still catches a dead step.
  // This entry is load-bearing for the #2038/#2188 volume-guard fix: that fix
  // stops the nightly grading a weekly source once its sample goes stale, and justifies the skip by delegating
  // "a source stopped running entirely" to THIS guard (see the comment above
  // MAX_SAMPLE_AGE_HOURS in etl/integrity/index.ts). News was absent here, so
  // that delegate did not exist and a silent News death alarmed nobody.
  News: { cadence: "weekly" },
  // Deployed nightly step (cdk/lib/etl-stack.ts ClipsNightly, tier:"continue")
  // that writes source "NewsClips" (etl/news/clips.ts). A run with no new digest
  // still succeeds, so staleness here means the step itself stopped running.
  NewsClips: { cadence: "nightly" },
  // Deployed weekly step (cdk/lib/etl-stack.ts FundingDigestWeekly, tier:"continue")
  // that writes source "FundingDigest" (etl/opportunities/funding-digest.ts).
  FundingDigest: { cadence: "weekly" },
  // Deployed nightly step (cdk/lib/etl-stack.ts AreaSignalInputs, tier:"continue",
  // plus AreaSignalInputsWeekly after ClinicalTrialsWeekly) that writes source
  // "AreaSignal-inputs" (etl/area-signal-inputs). A run that queues nothing new
  // still succeeds, so staleness here means the step stopped running.
  "AreaSignal-inputs": { cadence: "nightly" },
  // Honors-list scraper (etl/honors/scrape-lists.ts), its own weekly machine
  // `scholars-honors-<env>` (cdk/lib/etl-stack.ts HonorsStateMachine), both envs.
  // Writes source "HonorsLists" on an ALL-lists run only (the schedule); a
  // single-list Run now does not refresh it. A run where some lists fail still
  // succeeds (each list's failure is on its honor_list_run row and the queue's
  // Sources tab), so this detects the schedule dying or every list failing,
  // not one list quietly failing.
  HonorsLists: { cadence: "weekly" },
  // Deployed steps that wrote etl_run rows but were never registered here, so
  // /edit/etl-status (TRACKED x etl_run) never showed them. All continue-tier
  // (or, for FeedbackDigest, their own machine), so freshness is their net.
  CenterPubRelevance: { cadence: "nightly" }, // CenterPubRelevanceNightly
  // TranslationalPortfolioNightly. Acked because the registration ships in the
  // image before the step's first run: until a hand run or the first nightly in
  // an env (each needs its `cdk deploy Sps-Etl-<env>`), there is no row and this
  // would read never-ran. Remove the ack once both envs have a successful run.
  TranslationalPortfolio: {
    cadence: "nightly",
    ack: {
      until: "2026-12-12",
      reason:
        "etl:translational-portfolio is new: no run on record until its step is deployed and has run in each env; remove once both envs have a successful run",
    },
  },
  HeadshotMissing: { cadence: "nightly" }, // HeadshotMissingNightly
  // Nci2aGrantDiseaseNightly. Acked until its step is deployed (cdk deploy
  // Sps-Etl-<env>) and has run in each env; remove the ack after that.
  Nci2aGrantDisease: {
    cadence: "nightly",
    ack: {
      until: "2026-12-29",
      reason:
        "etl:nci2a-grant-disease is new: no run on record until its step is deployed and has run in each env; remove once both envs have a successful run",
    },
  },
  CancerCenterDiseaseAssignment: { cadence: "weekly" }, // CancerCenterDiseaseAssignmentsWeekly
  // CancerTaxonomyWeekly. A short-circuit run still records success, so a
  // failure here is a ruleset row MeSH no longer resolves.
  CancerTaxonomy: { cadence: "weekly" },
  JournalImpactFactor: { cadence: "weekly" }, // JournalImpactFactorWeekly
  FundableWork: { cadence: "weekly" }, // FundableWorkWeekly
  PolicyCitations: { cadence: "weekly" }, // PolicyCitationsWeekly
  // ClinicalCitationsWeekly. Acked because the registration ships in the image
  // before the source has a run: until the first load in an env (a hand run,
  // see etl/clinical-citations/index.ts) or the first Sunday step, there is no
  // row and this would read never-ran. Remove the ack once both envs have one.
  ClinicalCitations: {
    cadence: "weekly",
    ack: {
      until: "2026-12-14",
      reason:
        "etl:clinical-citations is new: no run on record until the first load in each env; remove once both envs have a successful run",
    },
  },
  // CitationLinksWeekly. Acked for the same reason as ClinicalCitations: no
  // run on record in an env until its first load (a hand run, see
  // etl/citation-links/index.ts) or the first Sunday step. Remove the ack once
  // both envs have one.
  CitationLinks: {
    cadence: "weekly",
    ack: {
      until: "2026-12-21",
      reason:
        "etl:citation-links is new: no run on record until the first load in each env; remove once both envs have a successful run",
    },
  },
  PubMedSystematicReviews: { cadence: "weekly" }, // PubMedSystematicReviewsWeekly
  // PatentCitationsWeekly (etl:patent-citations:refresh): rebuilds the extract
  // and loads it every Sunday. The hand-run etl:patent-citations:import still
  // writes `PatentCitations-Import`, untracked: it is the fallback, not a cadence.
  PatentCitations: {
    cadence: "weekly",
    ack: {
      until: "2026-12-21",
      reason:
        "etl:patent-citations:refresh is new: no run on record until the first Sunday in each env; remove once both envs have a successful run",
    },
  },
  FeedbackDigest: { cadence: "weekly" }, // scholars-feedback-digest-<env>, Mondays
  // OrcidCampaignWeekly (etl/orcid-campaign/index.ts withEtlRun). Acked because
  // the registration ships before the step's first run in either env (each needs
  // its `cdk deploy Sps-Etl-<env>`). Remove the ack once both envs have a
  // successful run.
  OrcidCampaign: {
    cadence: "weekly",
    ack: {
      until: "2027-01-15",
      reason:
        "etl:orcid-campaign is new: no run on record until the first weekly run in each env; remove once both envs have a successful run",
    },
  },
  // ED email-visibility bridge (export -> S3 -> import). Only the import writes a
  // row; built only where edEmailVisibilityBridgeEnabled (staging today).
  "ED-EmailVisibility-Import": { cadence: "weekly", envs: ["staging"] },
  // Monthly cadence. Spotlight is the one source whose producer is OUTSIDE this
  // repo: ReciterAI publishes the artifact and SPS only loads what it finds, so
  // the SLA here has to track the PRODUCER's schedule, not our loader's. That
  // producer is declared monthly — `reciterai-spotlight-monthly`, cron(0 13 1 *
  // ? *) in ReciterAI infra/eventbridge.json — so the 8-day weekly SLA this
  // source used to carry could never be met and reported stale by construction.
  //
  // Caveat for whoever reads a Spotlight staleness alert next -- UPDATED
  // 2026-09-07, and the update reverses the old one. That rule is now DEPLOYED
  // and firing: `aws events list-rules` shows reciterai-spotlight-monthly
  // ENABLED against the ECS task `reciterai-spotlight`, and it ticked on
  // 2026-09-01. The previous note here ("declared in IaC but not deployed", as
  // of 2026-07-20) is therefore stale, and so is the inference that every
  // artifact is hand-published.
  //
  // What replaces it is a subtler failure mode. The rule targets
  // `pipeline_spotlight/orchestrator.py`, a CHEAP DIRTY GATE that shells out to
  // the real publish only when thresholds trip -- so a healthy monthly tick can
  // legitimately end in `skipped`, leaving the artifact untouched. The 09-01
  // tick did exactly that. A stale Spotlight artifact is consequently NOT
  // evidence of a dead producer, and a fresh one is not evidence of a live one.
  // Read the producer's own stage ledger before concluding either: it is now
  // mirrored into etl_run as `ReciterAI-spotlight-gate` (see
  // etl/dynamodb/producer-run-mapper.ts), which is the row that distinguishes
  // "the gate ran and declined" from "the gate stopped running". See SPS #1813.
  //
  // RESOLVED 2026-09-29 — the ack that used to sit here is gone for good. With the
  // producer deployed and gating, artifact age is unbounded BY DESIGN (the same
  // reason producer-run-mapper excludes `spotlight_publish`), so no SLA on it can
  // be both quiet and honest. Liveness is split across two rows instead:
  //   - `ReciterAI-spotlight-gate` (below): did the PRODUCER's monthly gate run;
  //     `skipped` counts, a `failed` attempt paints it red.
  //   - `Spotlight` (here): did OUR weekly loader run — anchored on completedAt,
  //     not manifestGeneratedAt, so an unchanged artifact is not an alarm.
  Spotlight: { cadence: "weekly", anchorOnRun: true },
  // #2293 — durable reconcilers (ADR-005 layer 3), each an always-on ECS
  // service looping every <=5 min outside the nightly/weekly chains (state
  // machines until the ENI-churn fix), not deployed steps within them. Both got a CDK status + cadence alarm at 15 min resolution when they
  // shipped (#353/#393) -- THAT is what catches a wedged run or a disabled
  // schedule in real time. This entry adds none of that; it exists so the two
  // show up on `/edit/etl-status` at all (TRACKED x etl_run is what the page
  // reads) now that #2297 makes them write a row per run. `nightly`'s 30h SLA
  // is a slow backstop behind the 15 min alarms, not a replacement for them --
  // a source running every 5 min has to go dark for six hours before this adds
  // anything the CDK alarms had not already caught. Both run unconditionally in
  // BOTH envs (`reconcileScheduleEnabled` / `cdnReconcileScheduleEnabled` are
  // true in both staging and prod, cdk/lib/config.ts), so no `envs` restriction.
  SearchReconcile: { cadence: "nightly" },
  CdnReconcile: { cadence: "nightly" },
  // Annual cadence (cron 0 9 1 7 ? *)
  Hierarchy: { cadence: "annual" },
  // ---------------------------------------------------------------------
  // ReciterAI PRODUCER liveness (not SPS imports).
  //
  // Every entry above grades a step THIS repo runs. These four grade steps
  // ReciterAI runs, mirrored into `etl_run` from the engine's own stage ledger
  // by etl/dynamodb/producer-run-mapper.ts -- which is where the stage names,
  // the cron expressions they correspond to, and the reasoning for tracking
  // exactly these four all live. They exist because a ReciterAI-sourced import
  // reads green whenever OUR loader ran, whatever the producer did or did not
  // publish, so an upstream stop is invisible from the rows above.
  //
  // Cadence mirrors the producer's EventBridge schedule, not our loader's: the
  // thing being graded is the producer's tick. No `envs` restriction -- staging
  // and prod scan the SAME `reciterai` table, so both see the same producer runs.
  //
  // No ack on any of them: all four were completing on schedule when this
  // landed (2026-09-07), so each starts green and a red one is real news. If one
  // goes red for a reason we accept, ack it deliberately with an expiry, the way
  // Spotlight above does -- do not widen the cadence to hide it.
  // `nightly-mirrored`, not `nightly`: these producers run at 11:00 and 13:00
  // UTC, AFTER the 07:00 UTC nightly that mirrors them, so each is 18-20h old
  // the moment it lands and ages to ~44h before the next mirror. See SLA_HOURS.
  "ReciterAI-enrichment": { cadence: "nightly-mirrored" },
  "ReciterAI-hot-path": { cadence: "weekly" },
  // The gate is the liveness signal for Spotlight, and `skipped` is its normal
  // outcome (nothing crossed the regenerate threshold). Artifact age is graded
  // separately on the `Spotlight` row.
  "ReciterAI-spotlight-gate": { cadence: "monthly", liveStatuses: ["success", "skipped"] },
  "ReciterAI-onboarding-detector": { cadence: "nightly-mirrored" },
  // The two daily drift Lambdas. They write a findings row per day rather than a
  // ledger entry, so the row's existence is the liveness signal -- see
  // buildDriftRunWrites. Their `severity` is NOT graded here: DRIFT#evaluation
  // has reported WARN every day of its life because it is describing the DATA,
  // and Teams alerting already carries that. A red row here means the Lambda
  // stopped running, which is a different and currently undetected event.
  // 14:00 and 15:00 UTC, so the same mirror lag applies -- these two were the
  // pair the eyeball caught reading Late on an entirely healthy Lambda.
  "ReciterAI-drift": { cadence: "nightly-mirrored" },
  "ReciterAI-taxonomy-drift": { cadence: "nightly-mirrored" },
  // The last two ReciterAI jobs, and the only ones graded on the age of their
  // OUTPUT rather than on a record of the run. Read that difference before
  // reacting to a red row here: it means DATA STOPPED ARRIVING, which a stopped
  // job causes but so does a job that ran and correctly had nothing to write.
  //
  // Grants publishes `grants/latest/manifest.json` every day without a break
  // (verified 2026-08-25 through 2026-09-07), so `nightly` is honest for it.
  //
  // Cores is graded WEEKLY against a NIGHTLY schedule (reciterai-cores-daily,
  // cron(0 5 * * ? *)) ON PURPOSE, and the mismatch is the point. Its anchor is
  // the newest `scored_at` on the PUB#/CORE# rows, which only advances when the
  // run finds new publications to score -- so a nightly SLA would go red on the
  // first quiet night and teach everyone to ignore this row. 8 days is a
  // backstop behind `reciterai-cores-run-errors`, which is what catches a
  // crashing run in real time. Do NOT "fix" this to nightly to match the cron.
  // grants runs 03:00 UTC, BEFORE the mirror, so it lands ~4h old and its true
  // ceiling is 28h -- inside `nightly`'s 30h, but by two hours, which one slow
  // run erases. Same cadence as its siblings rather than a permanent coin flip.
  //
  // That "do NOT fix it" holds while cores is anchored on OUTPUT AGE, which is
  // no longer unconditional: SPS now maps ReciterAI's `STAGE#cores_run#GLOBAL`
  // ledger row and PREFERS it over the output-age guess when one arrives (see
  // PRODUCER_STAGES in etl/dynamodb/producer-run-mapper.ts and Block 8 in
  // etl/dynamodb/index.ts). Once those rows are actually landing, the anchor is
  // a record of the RUN and a quiet night stops looking dead — and THAT is the
  // one condition under which tightening this toward the cron becomes correct.
  // It is a follow-up, deliberately not bundled with the mapping: tightening
  // before real ledger rows exist and can be judged would put a nightly SLA on
  // an anchor that is still the age of the output.
  "ReciterAI-grants": { cadence: "nightly-mirrored" },
  "ReciterAI-cores": { cadence: "weekly" },
  // ReciterAI `pipeline_tools.maintain` (STAGE#tools_maintain#GLOBAL), weekly,
  // Tuesdays 03:30 UTC. `weekly-mirrored` for the reason set out at SLA_HOURS:
  // the run has no timeout, so a slow week is mirrored a night late. `skipped`
  // (no new PMIDs that week) is a healthy outcome, so it counts as live, the
  // same rule as the spotlight gate. No ack: the 2026-11-11 catch-up run is
  // already in the ledger as `complete`, so this starts green.
  "ReciterAI-tools": { cadence: "weekly-mirrored", liveStatuses: ["success", "skipped"] },
  // ReciterAI `pipeline_area_signals` (STAGE#area_signals#GLOBAL), daily after
  // the SPS nightly (09:00 UTC), so mirrored the following night like its
  // siblings. No ack: it has run daily since 2026-10-14.
  "ReciterAI-area-signals": { cadence: "nightly-mirrored" },
  // The ReCiter-side cluster jobs, mirrored from `reciterdb.job_run` by
  // etl/reciter (job-run-mapper.ts). `-mirrored` because we sample them once a
  // night: the 14:30 UTC nightly is ~11.5 h old when our 07:00 run copies it.
  // `partial` is live for the nightly: only a non-blocking step failed, and the
  // core data did refresh (the failed step names show on the page). `skipped`
  // is live for the weekly and monthly jobs, same rule as the spotlight gate.
  // Each carries an ack because no row exists until the ReCiterDB side has
  // deployed and run; remove each ack once its first run is mirrored.
  // `ReCiter-batch` is the institutional client: a 13-16 h run that ends around
  // 14:00 UTC, so it is ~17 h old when copied and ~41 h old just before the
  // next copy, inside the 54 h allowance. `partial` (over 1% of its
  // feature-generator calls failed) is live: the run still reached the end.
  "ReCiter-batch": {
    cadence: "nightly-mirrored",
    liveStatuses: ["success", "partial"],
  },
  "ReCiterDB-nightly": {
    cadence: "nightly-mirrored",
    liveStatuses: ["success", "partial"],
  },
  "ReCiterDB-identity": {
    cadence: "nightly-mirrored",
  },
  "ReCiterDB-web-seeds": {
    cadence: "weekly-mirrored",
    liveStatuses: ["success", "skipped"],
    ack: {
      until: "2026-12-14",
      reason:
        "reciterdb job_run ledger is new: no run on record until the first Sunday crawl after the ReCiterDB change deploys; remove once the first run is mirrored",
    },
  },
  "ReCiterDB-cornell-sync": {
    cadence: "monthly",
    liveStatuses: ["success", "skipped"],
    ack: {
      until: "2026-12-10",
      reason:
        "reciterdb job_run ledger is new: the monthly Cornell sync next runs on 2026-12-08; remove once that run is mirrored",
    },
  },
};

/**
 * `etl_run` sources that are deliberately NOT in TRACKED: hand-run imports and
 * one-offs with no schedule, so there is no cadence to be late against.
 * `/edit/etl-status` lists any source seen recently that is in neither table as
 * "not registered", and tests/unit/etl-status-tracked-guard.test.ts fails a
 * deployed step whose source is in neither. Each entry says why.
 */
export const UNSCHEDULED: Readonly<Record<string, string>> = {
  "ClinicalTrials-Import": "hand-run bridge import (etl:clinical-trials:import)",
  "DataSharing-Import": "hand-run bridge import (etl:data-sharing:import)",
  "PatentCitations-Import": "hand-run fallback of the tracked PatentCitations refresh (etl:patent-citations:import)",
  "ED-StewardNames-Import": "hand-run (etl:ed:import-steward-names)",
  "ED-Student-Programs": "hand-run (etl:ed:student-programs)",
  "InfoEd-Biosketch-backfill": "hand-run --backfill of the tracked InfoEd-Biosketch step",
  "Jenzabar-GS-Faculty": "hand-run (etl:jenzabar:import-gs-faculty)",
  "COI-Statements-Import": "hand-run (etl:reciter:import-coi-statements)",
  "HonorsSeed-Import": "hand-run seed (etl:honors:import-seed)",
  MeSH: "hand-run descriptor load (etl:mesh)",
  "iLab-Import": "hand-run quarterly import (etl:ilab:import)",
  "CancerTrials-Import": "hand-run load of the cancer center's trial files (etl:cancer-trials:import)",
  "RCR-Import": "hand-run bridge import (etl:reciter-rcr:import)",
  ReciterRefresh: "operator-run scanner; see etl/reciter-refresh/index.ts",
  FamilyReview: "hand-run (etl:family-review)",
  GrantReadings: "hand-run until the first full read is checked (etl:grant-readings)",
  GrantRosterRead: "hand-run until the first full read is checked (etl:grant-roster-read)",
  GrantPersonRead: "hand-run until the first full read is checked (etl:grant-person-read)",
  GrantTopicSearch: "hand-run until the first full read is checked (etl:grant-topic-search)",
  GrantWhy: "hand-run until the first full read is checked (etl:grant-why)",
};

/**
 * Logged by etl:freshness once per unregistered source (see findUnregistered in
 * lib/api/etl-status.ts). 🔴 MIRRORED in cdk/lib/observability-stack.ts
 * ETL_HEARTBEAT_WARNS, whose metric filter counts it into sps-warn-<env>;
 * tests/unit/etl-status-tracked-guard.test.ts fails if the two drift.
 */
export const UNREGISTERED_WARN_MARKER = "WARN unregistered";

export interface SourceStatus {
  readonly source: string;
  readonly cadence: Cadence;
  readonly lastSuccessAt: Date | null;
  readonly ageHours: number | null;
  readonly slaHours: number;
  readonly stale: boolean;
  /** Stale, but covered by an ack that has not expired — reported, not failed. */
  readonly acknowledged: boolean;
  /** The ack on record, whether or not it still applies. */
  readonly ack?: FreshnessAck;
  /** An ack exists but its `until` has passed — this source fails again now. */
  readonly ackExpired: boolean;
}

/**
 * Whether an ack applies right now. Pure so the expiry rule is testable without
 * a database — the expiry IS the safety property, so it needs real coverage.
 *
 * Fails CLOSED on a malformed `until`: an unparseable date grades the source
 * normally rather than silencing it. A typo that suppressed a source forever
 * would be strictly worse than the noise this feature exists to remove.
 */
export function ackState(
  ack: FreshnessAck | undefined,
  now: number,
): "none" | "active" | "expired" | "invalid" {
  if (ack === undefined) return "none";
  const until = Date.parse(ack.until);
  if (Number.isNaN(until)) return "invalid";
  return now < until ? "active" : "expired";
}

/**
 * Whether this env is responsible for a source. A cadence can differ per env
 * (none do today; InfoEd was staging-excluded until #2906), and when the env is UNSET — local runs, pre-SCHOLARS_ENV deploys —
 * an env-scoped source is skipped rather than reported missing. Reporting it
 * would tell a superuser on staging that a prod-only import "never ran".
 */
export function isTrackedInEnv(spec: TrackedSpec, env: string | undefined): boolean {
  return spec.envs === undefined || (env !== undefined && spec.envs.includes(env));
}

/**
 * Grade one source from its freshness anchor. Pure: the caller does the read and
 * resolves the anchor (`manifestGeneratedAt ?? completedAt`, via
 * `lib/etl/freshness-anchor.ts`), this decides stale/acknowledged/expired.
 *
 * An ack suppresses the FAILURE, never the staleness itself: `stale` is computed
 * untouched so every report still tells the truth.
 */
export function gradeSource(
  source: string,
  spec: TrackedSpec,
  lastSuccessAt: Date | null,
  now: number,
): SourceStatus {
  const ageHours = lastSuccessAt === null ? null : (now - lastSuccessAt.getTime()) / HOUR_MS;
  const slaHours = SLA_HOURS[spec.cadence];
  // No success on record OR older than the SLA => stale.
  const stale = ageHours === null || ageHours > slaHours;
  const state = ackState(spec.ack, now);
  return {
    source,
    cadence: spec.cadence,
    lastSuccessAt,
    ageHours,
    slaHours,
    stale,
    acknowledged: stale && state === "active",
    ack: spec.ack,
    ackExpired: state === "expired",
  };
}
