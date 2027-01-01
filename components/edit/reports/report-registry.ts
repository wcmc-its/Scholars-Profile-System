/**
 * The report registry — what `app/edit/reports/[report]/page.tsx` (the ONE
 * dynamic report page) dispatches on. Before this (2026-09-20), the seven
 * numbered reports were seven pages (`app/edit/reports/{1..7}/page.tsx`,
 * 81–371 lines each) that repeated the same frame around a different body:
 * session → SSO redirect → the gate → the console tab counts → `ConsoleShell`
 * → "← All reports" → `ReportHeader` → the report. Only the last step was the
 * report. Now the frame lives once in the page, and each report is a registry
 * ENTRY (this file) plus a BODY (`components/edit/reports/<slug>-body.tsx`).
 *
 * An entry is `{ n, gate, render }` (+ `accessKey` for a person gate):
 *   - `n` — the `report_meta.report_key` ("1".."7", `ReportKey`); the stable
 *     identity a slug rename never touches.
 *   - `gate` — how the page authorizes BEFORE the body runs. `"unit"`: the
 *     unit Owner/Curator gate reports 1–6 share (`resolveNumberedReportCenterCode`
 *     + `loadReportsContext`, `lib/edit/cancer-center-reports.ts`); a denied
 *     actor gets the visible 403. `"person"`: a `report_access` row
 *     (`getReportScopes(session, accessKey)`, `lib/edit/report-access.ts`);
 *     an empty scope set reads as an unbuilt route (`notFound()`).
 *   - `render` — the body: an async function of the gate's props that returns
 *     `{ subtitle, main }`. The page renders `subtitle` as `ReportHeader`'s
 *     children (the h1 → subtitle → "About this report" order every page had)
 *     and `main` after the header — the split exists ONLY so the header can
 *     sit between the two halves the body owns. A body owns nothing but the
 *     report: no shell, no back link, no header, no gate.
 *
 * Which unit kinds a unit-gated report serves is NOT restated here:
 * `unitKindsFor` reads `REPORT_NUMBERS_BY_KIND` (`cancer-center-reports.ts`,
 * still the single source of truth the index's catalog and liveness key off),
 * so a report widened to a new kind there is widened here for free.
 *
 * To add report 8: one entry below (`"8": { n: "8", gate, render }`), one body
 * file exporting its `render…Report`, one `REPORT_KEYS` / `REPORT_META_DEFAULTS`
 * entry in `report-meta.ts` (name, summary, slug) and, for a unit report, its
 * number in `REPORT_NUMBERS_BY_KIND`. The page needs no change.
 *
 * Adding a report — checklist. [enforced: <test>] = a failing test catches a
 * miss (text-level; each test's header states its ceiling); [review] = not
 * mechanically checked. Tests: report-filter-guard =
 * `tests/unit/report-filter-guard.test.ts`, person-filter-parity =
 * `tests/unit/person-filter-parity.test.ts`.
 *   - Reserved params, same meaning everywhere: `type` (raw roleCategory,
 *     repeated), `unit` (`dept:` / `div:` / `center:` / `inst:` + CODE,
 *     repeated, OR'd; `div:` includes a manual division's hand-added members),
 *     `list` (a stored CWID list's id, `lib/edit/cwid-list.ts`, resolved by the
 *     caller and passed to the builders as `listCwids`), `from` / `to` (year
 *     window), `q` (name / CWID search).
 *     [enforced for `type` / `unit` reads: report-filter-guard; the rest review]
 *   - Who-filters: `parsePersonFilter` + `personFilterSql` (or
 *     `personFilterWhere`) from `lib/edit/person-filter.ts`, the rail from
 *     `loadDataQualityFacets` rendered with `RosterFacet`. Never re-read
 *     `type` / `unit` yourself, never hand-write an IN list on a who-column
 *     (`role_category`, `deptCode`, …). Units given but none decode match nothing
 *     (the builders do this). [enforced: report-filter-guard (reads + who-column
 *     allowlist; scans every module under `lib/edit` + `lib/api` at any depth,
 *     plus report bodies, report routes and `/edit` pages/routes — a report
 *     module elsewhere is not scanned), person-filter-parity (builders agree)]
 *   - The page body and the download route call ONE `parse…Params` and ONE
 *     query loader. [enforced for the parser: report-filter-guard; loader review]
 *   - The export carries a Criteria sheet / block stating every filter, "All"
 *     when unset; the who-filter rows come from `personFilterCriteria`.
 *     [enforced for exports built on parsePersonFilter: report-filter-guard;
 *     the non-who rows review]
 *   - Scholar / email lists: `SCHOLAR_EXPORT_CAP` (50, `lib/api/export-scholars.ts`).
 *     Above it, no download; never truncate to fit. [enforced for an export
 *     with an "email" header literal: report-filter-guard; truncation review]
 *   - A person's name in a table: wrap it in `ScholarHoverCard cwid={…}`
 *     (`components/edit/scholar-hover-card.tsx`) — headshot, email, titles,
 *     overview, fetched on hover. Don't hand-roll a per-report card. [review]
 *   - If it writes: register the action / entity in `lib/edit/audit.ts` AND
 *     all four ENUM sites in `scripts/sql/audit-log.sql`. [review]
 *   - No `@/lib/db`, `@/lib/edit/person-filter` or the Prisma client as a VALUE
 *     import in a `"use client"` file under `components/edit` (type-only is
 *     fine). [enforced, direct + one hop: report-filter-guard; deeper chains:
 *     the Next build]
 *
 * Server-only: this module imports the bodies, which import loaders that reach
 * `@/lib/db`. Never import it from a `"use client"` file (the
 * `manageable-units.ts` trap in CLAUDE.md).
 */
import type * as React from "react";

import { renderArticleCountReport } from "@/components/edit/reports/article-count-body";
import { renderCancerClinicalTrialsReport } from "@/components/edit/reports/cancer-clinical-trials-body";
import { renderClinicalTrialsReport } from "@/components/edit/reports/clinical-trials-body";
import { renderYearInReviewReport } from "@/components/edit/reports/year-in-review-body";
import { renderCoreGrantsReport } from "@/components/edit/reports/core-grants-body";
import { renderCoreOutputReport } from "@/components/edit/reports/core-output-over-time-body";
import { renderCoreUsersReport } from "@/components/edit/reports/core-users-body";
import { renderDownstreamReachReport } from "@/components/edit/reports/downstream-reach-body";
import { renderGrantAttributionReport } from "@/components/edit/reports/grant-attribution-body";
import { renderNihBiosketchesReport } from "@/components/edit/reports/nih-biosketches-body";
import { renderMyncbiDiscrepanciesReport } from "@/components/edit/reports/myncbi-discrepancies-body";
import { renderIdentityLinksReport } from "@/components/edit/reports/identity-links-body";
import { renderViceChairsReport } from "@/components/edit/reports/vice-chairs-body";
import { renderGrantsReport } from "@/components/edit/reports/grants-body";
import { renderHighImpactPublicationsReport } from "@/components/edit/reports/high-impact-publications-body";
import { renderMentoredPublicationsReport } from "@/components/edit/reports/mentored-publications-body";
import { renderCollabPubMatrixReport } from "@/components/edit/reports/collab-pub-matrix-body";
import { renderNciTable2aReport } from "@/components/edit/reports/nci-table-2a-body";
import { renderNihFundedPubsReport } from "@/components/edit/reports/nih-funded-pubs-body";
import { renderOptimizeMembershipReport } from "@/components/edit/reports/optimize-membership-body";
import { renderPublicationsReport } from "@/components/edit/reports/publications-body";
import { renderPubCitationReport } from "@/components/edit/reports/pub-citation-body";
import { renderPatentCitationsReport } from "@/components/edit/reports/patent-citations-body";
import { renderTranslationalPortfolioReport } from "@/components/edit/reports/translational-portfolio-body";
import { renderPolicyCitationsReport } from "@/components/edit/reports/policy-citations-body";
import { renderPubRelevanceReport } from "@/components/edit/reports/pub-relevance-body";
import { renderSharedResourceUsageReport } from "@/components/edit/reports/shared-resource-usage-body";
import { renderFkAwardsReport } from "@/components/edit/reports/fk-awards-body";
import { renderHIndexReport } from "@/components/edit/reports/h-index-body";
import type { EditSession } from "@/lib/auth/superuser";
import {
  REPORT_NUMBERS_BY_KIND,
  type ReportableUnitKind,
  type ReportsContext,
} from "@/lib/edit/cancer-center-reports";
import {
  GRANT_ATTRIBUTION_REPORT,
  HIGH_IMPACT_PUBS_REPORT,
  MENTORED_PUBS_REPORT,
} from "@/lib/edit/report-access";
import { canViewDownstreamReachReport, reachLanding } from "@/lib/edit/downstream-reach-report";
import { canViewHIndexReport } from "@/lib/edit/h-index-report";
import { EVERYONE_RULE } from "@/lib/edit/report-audience";
import { canViewPatentCitationsReport, patentCitationLanding } from "@/lib/edit/patent-citations-report";
import { canViewTranslationalPortfolioReport, portfolioLanding } from "@/lib/edit/translational-portfolio-report";
import { portfolioCwidRedirect } from "@/lib/edit/translational-portfolio-scholar";
import {
  canViewPolicyCitationsReport,
  POLICY_CITATIONS_ACCESS_RULE,
  policyCitationLanding,
} from "@/lib/edit/policy-citations-report";
import type { ReportKey } from "@/lib/edit/report-meta";

/** The page's `searchParams`, awaited — Next's shape (a repeated key is an array). */
export type ReportSearchParams = Record<string, string | string[] | undefined>;

/** What a unit-gated body (reports 1–6) is handed once the gate has passed:
 *  the resolved unit (`code` + `kind`, from `resolveNumberedReportCenterCode`)
 *  and its context (`ctx`, from `loadReportsContext` — never null here). */
export type UnitReportProps = {
  n: ReportKey;
  code: string;
  kind: ReportableUnitKind;
  ctx: ReportsContext;
  session: EditSession;
  searchParams: ReportSearchParams;
  /** The canonical `/edit/reports/<slug>` — for the body's OWN links (a
   *  filter form's `action`, a tab href), never a literal path. */
  basePath: string;
};

/** What a person-gated body (report 7) is handed once the gate has passed:
 *  the non-empty scope set `getReportScopes` resolved for the session. */
export type PersonReportProps = {
  n: ReportKey;
  scopes: ReadonlySet<string>;
  session: EditSession;
  searchParams: ReportSearchParams;
  /** See `UnitReportProps.basePath`. */
  basePath: string;
};

/** What an administrator-gated body (report 8) is handed: the gate is
 *  `canViewArticleCountReport` (any unit administrator), nothing to scope. */
export type AdminReportProps = {
  n: ReportKey;
  session: EditSession;
  searchParams: ReportSearchParams;
  /** See `UnitReportProps.basePath`. */
  basePath: string;
};

/** What a superuser-gated body (reports 15, 16, 22) is handed: the gate is
 *  `session.isSuperuser` alone (not comms stewards), nothing to scope. */
export type SuperuserReportProps = AdminReportProps;

/** What a body returns. `subtitle` becomes `ReportHeader`'s children (the
 *  page's dynamic `<p>` between the h1 and the "About this report"
 *  disclosure — reports 3–7 have one, 1–2 none); `main` renders after the
 *  header. */
export type ReportRender = {
  /** The header's definition line: one static sentence on what the report
   *  counts, never the filters. Omitted: the `report_meta` summary. */
  subtitle?: React.ReactNode;
  /** The header's right-hand side: the download (`ReportDownload`). */
  aside?: React.ReactNode;
  /** A drill-down page's own header (report 26's unit and research-area
   *  pages): `title` replaces the report's name in the `<h1>`, the eyebrow
   *  then names the report, and `below` sits under the definition. */
  heading?: { title: React.ReactNode; below?: React.ReactNode };
  /** Beside the "All reports" link (reports 24 and 25 name each other). */
  related?: React.ReactNode;
  /** The body's own definitions, in the About drawer after the description
   *  (`AboutEntries`). */
  about?: React.ReactNode;
  /** When the data was last refreshed, shown as "Data as of ..." beside
   *  "About this report": a date, not a sentence. */
  asOf?: React.ReactNode;
  main: React.ReactNode;
};

/** One registry entry — see the module comment for the two gates. */
export type ReportDef =
  | {
      n: ReportKey;
      gate: "unit";
      render: (props: UnitReportProps) => Promise<ReportRender>;
    }
  | {
      n: ReportKey;
      gate: "person";
      /** The `report_access.report_key` the gate reads (`getReportScopes`). */
      accessKey: string;
      render: (props: PersonReportProps) => Promise<ReportRender>;
    }
  | {
      n: ReportKey;
      /** Any unit administrator (`canViewArticleCountReport`); a denied actor
       *  gets `notFound()`, like the person gate. */
      gate: "admin";
      /** A narrower test than `canViewArticleCountReport` (report 24: only
       *  someone with a unit to see, and no `article-count` grant rows), with
       *  the access badge's rule line. Set together. */
      canView?: (session: EditSession) => Promise<boolean>;
      accessRule?: string;
      /** A URL this report hands off to instead of rendering (report 26's
       *  `?cwid=` → the scholar's own page), or null. Asked before the gate:
       *  the target runs its own, and the URL only echoes the request. */
      redirectTo?: (sp: URLSearchParams) => string | null;
      /** Where a bare first visit lands (reports 24 to 27: open to every
       *  unit, landing on the viewer's own): the query string of the report
       *  filtered to the units the viewer administers, or null to render the
       *  bare URL as it is. Asked through `reportLandingHref`, after the
       *  gate, and only for a URL with no query string at all. */
      landing?: (session: EditSession) => Promise<string | null>;
      render: (props: AdminReportProps) => Promise<ReportRender>;
    }
  | {
      n: ReportKey;
      /** `session.isSuperuser`; anyone else gets `notFound()`. No grants. */
      gate: "superuser";
      render: (props: SuperuserReportProps) => Promise<ReportRender>;
    };

/** Every report, by `report_meta.report_key`. Reports 1–6 are unit-gated;
 *  reports 7 (Mentored publications) and 9 (Top clinical and high-impact
 *  journal publications) are person-gated on their `report_access` keys.
 *  Report 10 (Display titles) is retired: it is the Titles queue now
 *  (`/edit/titles-queue`), and its number is not reused. Reports 11–13 (Core
 *  users, Output over time, Grants citing the core) are unit-gated and serve
 *  cores only. */
export const REPORTS: Record<ReportKey, ReportDef> = {
  "1": { n: "1", gate: "unit", render: renderOptimizeMembershipReport },
  "2": { n: "2", gate: "unit", render: renderNciTable2aReport },
  "3": { n: "3", gate: "unit", render: renderPublicationsReport },
  "4": { n: "4", gate: "unit", render: renderGrantsReport },
  "5": { n: "5", gate: "unit", render: renderClinicalTrialsReport },
  "6": { n: "6", gate: "unit", render: renderNihFundedPubsReport },
  "7": {
    n: "7",
    gate: "person",
    accessKey: MENTORED_PUBS_REPORT,
    render: renderMentoredPublicationsReport,
  },
  "8": { n: "8", gate: "admin", render: renderArticleCountReport },
  "9": {
    n: "9",
    gate: "person",
    accessKey: HIGH_IMPACT_PUBS_REPORT,
    render: renderHighImpactPublicationsReport,
  },
  // Core-only (`REPORT_NUMBERS_BY_KIND.core`), the unit gate's core branch.
  "11": { n: "11", gate: "unit", render: renderCoreUsersReport },
  "12": { n: "12", gate: "unit", render: renderCoreOutputReport },
  "13": { n: "13", gate: "unit", render: renderCoreGrantsReport },
  // #3071 — 404s while GRANT_ATTRIBUTION_QUEUE is off (the body checks).
  "14": {
    n: "14",
    gate: "person",
    accessKey: GRANT_ATTRIBUTION_REPORT,
    render: renderGrantAttributionReport,
  },
  // NIH biosketches harvested from InfoEd (etl/infoed-biosketch). Superusers only.
  "15": { n: "15", gate: "superuser", render: renderNihBiosketchesReport },
  // MyNCBI bibliographies vs confirmed publications (etl/myncbi). Superusers only.
  "16": { n: "16", gate: "superuser", render: renderMyncbiDiscrepanciesReport },
  // Center-only: the cancer-relevance review queue (etl/center-pub-relevance).
  "17": { n: "17", gate: "unit", render: renderPubRelevanceReport },
  // Center-only: EVAL's publication export over report 17's answers.
  "18": { n: "18", gate: "unit", render: renderPubCitationReport },
  // Center-only: EVAL's collaborative publication matrix over 17's decisions.
  "19": { n: "19", gate: "unit", render: renderCollabPubMatrixReport },
  // Center-only: iLab core charges (etl/ilab) by shared resource and program.
  "20": { n: "20", gate: "unit", render: renderSharedResourceUsageReport },
  // Center-only: F and K awards to members and their trainees (mentor tables).
  "21": { n: "21", gate: "unit", render: renderFkAwardsReport },
  // WCM scholars also holding a Cornell Ithaca NetID (etl/identity-links). Superusers only.
  "22": { n: "22", gate: "superuser", render: renderIdentityLinksReport },
  // Vice Chair roles across departments (`unit_leadership_role`). Superusers only.
  "23": { n: "23", gate: "superuser", render: renderViceChairsReport },
  // Guideline and policy citations (etl/policy-citations). Unit administrators,
  // superusers and comms stewards; every unit, landing on the viewer's own.
  "24": {
    n: "24",
    gate: "admin",
    canView: canViewPolicyCitationsReport,
    accessRule: POLICY_CITATIONS_ACCESS_RULE,
    landing: policyCitationLanding,
    render: renderPolicyCitationsReport,
  },
  // Patent citations (etl/patent-citations). Report 24's access rule; 404s
  // while PATENT_CITATIONS_REPORT is off (`canView` checks).
  "25": {
    n: "25",
    gate: "admin",
    canView: canViewPatentCitationsReport,
    accessRule: POLICY_CITATIONS_ACCESS_RULE,
    landing: patentCitationLanding,
    render: renderPatentCitationsReport,
  },
  // Translational stage across publications (step 1). Report 8's audience;
  // 404s while REPORT_TRANSLATIONAL_PORTFOLIO (or the stage facet) is off.
  "26": {
    n: "26",
    gate: "admin",
    canView: canViewTranslationalPortfolioReport,
    redirectTo: portfolioCwidRedirect,
    landing: portfolioLanding,
    render: renderTranslationalPortfolioReport,
  },
  // Downstream reach (clinical studies, trials, guidelines and policy,
  // systematic reviews, patents citing a paper). Report 24's access rule; 404s while
  // DOWNSTREAM_REACH_REPORT is off (`canView` checks, before any read).
  "27": {
    n: "27",
    gate: "admin",
    canView: canViewDownstreamReachReport,
    accessRule: POLICY_CITATIONS_ACCESS_RULE,
    landing: reachLanding,
    render: renderDownstreamReachReport,
  },
  // h-index per scholar (`scholar.h_index`). Everyone with a console role;
  // a bare URL opens on the viewer's units in the body, as report 8 does.
  "28": {
    n: "28",
    gate: "admin",
    canView: canViewHIndexReport,
    accessRule: EVERYONE_RULE,
    render: renderHIndexReport,
  },
  "29": { n: "29", gate: "unit", render: renderYearInReviewReport },
  // Cancer clinical trials. The unit gate; the body 404s while
  // REPORT_CANCER_TRIALS is off, and for a "View as" a non-superuser started.
  "30": { n: "30", gate: "unit", render: renderCancerClinicalTrialsReport },
};

/** The longest landing query string a viewer is redirected to. The edge
 *  refuses a query string over 2,048 bytes (`SizeRestrictions_QUERYSTRING`,
 *  cdk/lib/edge-stack.ts), which a viewer with a great many units would
 *  otherwise be sent into on every bare visit. */
export const MAX_LANDING_QUERY_LENGTH = 1800;

/**
 * The URL a first visit is sent to, or null to render the request as it is.
 * Only a truly bare URL lands: any query string at all (a link from another
 * page, a filter the viewer chose, "Reset to defaults", which carries an
 * explicit `view`) is taken as it is, so getting back to every unit sticks.
 * The page calls this after the gate has passed.
 *
 * A viewer with so many units that the landing would pass
 * `MAX_LANDING_QUERY_LENGTH` gets the bare URL, every unit.
 */

export async function reportLandingHref(
  def: ReportDef,
  basePath: string,
  sp: URLSearchParams,
  session: EditSession,
): Promise<string | null> {
  if (def.gate !== "admin" || !def.landing || [...sp.keys()].length > 0) return null;
  const qs = await def.landing(session);
  return qs && qs.length <= MAX_LANDING_QUERY_LENGTH ? `${basePath}?${qs}` : null;
}

/** The unit kinds a unit-gated report serves — the `allowedKinds` the page
 *  hands `resolveNumberedReportCenterCode` — derived from
 *  `REPORT_NUMBERS_BY_KIND` (the kinds whose list includes `Number(n)`), in
 *  that record's key order (`center` first, so reports 1/2/4/5 yield exactly
 *  `["center"]`, the resolver's own default). Empty for a report no kind
 *  lists (report 7, which is not unit-gated at all). */
export function unitKindsFor(n: ReportKey): readonly ReportableUnitKind[] {
  const number = Number(n);
  return (Object.keys(REPORT_NUMBERS_BY_KIND) as ReportableUnitKind[]).filter((kind) =>
    (REPORT_NUMBERS_BY_KIND[kind] as readonly number[]).includes(number),
  );
}
