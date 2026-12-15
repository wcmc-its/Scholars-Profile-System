/**
 * `/edit/coi` — the COI (conflict-of-interest) dashboard, only when
 * `EDIT_DATA_QUALITY_DASHBOARD` is on. Scope is always `{ all: true }`, so
 * there's nothing to resolve via `loadDataQualityScope`.
 *
 * Six tabs (`?tab=`, `lib/edit/coi-office-params.ts`):
 *  - Overview: aggregates only (counts by tier, outcome, department, age).
 *  - Suggestions: one row per (scholar, company) with the papers as evidence.
 *  - Scholars: the prominence-sorted roster of pending COI-review counts.
 *  - Companies: one row per company, who discloses it and who is named
 *    without disclosing it.
 *  - Follow-through: ignored, later disclosed and reopened suggestions.
 *  - Data quality: checks on the WRG disclosures (`coi_activity`). Open to
 *    every viewer (disclosures are public data); scholar names link to the
 *    scholar view only for item-level viewers.
 *
 * Suggestions, Companies and Follow-through are ITEM-LEVEL
 * (`COI_ITEM_LEVEL_TABS`): only for `canViewCoiItemLevel` (superuser, or
 * `coi_office` with `COI_OFFICE_ITEM_LEVEL` on). Anyone else gets a 404 for
 * the tab, and its data is never loaded; the tab is not shown to them either.
 *
 * COI is public data (decision 2026-10-01): superusers, observers, content
 * editors and `coi_office` see the page by birthright, anyone else by an ad
 * hoc Reporting grant (`canViewDashboard`, `lib/edit/dashboard-access.ts`).
 * Every tab is read-only. Two things stay superuser-only: students & alumni
 * (no public profile) and the roster CSV export (a bulk scholar export). See
 * `gap` sanitization below and in the export route.
 *
 * Suggestions, Companies, Follow-through and Data quality carry a "Download
 * .xlsx" button (the tab under its current filters) for superusers and
 * `coi_office` only (`canExportCoiTab`); the route checks the same gate.
 *
 * `force-dynamic` + `noindex`, mirroring the rest of `/edit/*`.
 */
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { ConsoleShell } from "@/components/edit/console-shell";
import { CoiRoster } from "@/components/edit/coi-roster";
import { CoiCompanies } from "@/components/edit/coi-office/coi-companies";
import { CoiDataQualityView } from "@/components/edit/coi-office/coi-data-quality";
import { CoiExportLink } from "@/components/edit/coi-office/coi-export-link";
import { CoiHeader } from "@/components/edit/coi-office/coi-header";
import { CoiFollowThroughView } from "@/components/edit/coi-office/coi-follow-through";
import { CoiOverviewView } from "@/components/edit/coi-office/coi-overview";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import { CoiTabs } from "@/components/edit/coi-office/coi-tabs";
import { loadCoiOverview, loadCoiSuggestions } from "@/lib/api/coi-office";
import { loadCoiCompanies } from "@/lib/api/coi-office-companies";
import { loadCoiDataQuality } from "@/lib/api/coi-office-data-quality";
import { loadCoiFollowThrough } from "@/lib/api/coi-office-followthrough";
import { loadDataQualityFacets, loadDataQualityRoster, parseDataQualityParams } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canExportCoiTab, canViewCoiItemLevel, canViewDashboard } from "@/lib/edit/dashboard-access";
import { db } from "@/lib/db";
import {
  COI_ITEM_LEVEL_TABS,
  COI_TABS,
  coiExportHref,
  companiesHref,
  dataQualityHref,
  followThroughHref,
  suggestionsHref,
  parseCoiCompanyParams,
  parseCoiDataQualityParams,
  parseCoiFollowThroughParams,
  parseCoiSuggestionParams,
  parseCoiAllDepartments,
  parseCoiTab,
  type CoiTab,
} from "@/lib/edit/coi-office-params";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "COI — Scholars Console",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 100;

const TAB_NOTE: Record<Exclude<CoiTab, "scholars">, string> = {
  overview:
    "Suggested conflicts of interest across Weill Cornell Medicine: companies named in scholars' publication COI statements that don't match their disclosures. Students and alumni are not counted.",
  suggestions:
    "One row per scholar and company, with the papers that name the company as evidence. Read-only: the scholar responds from their own profile.",
  companies:
    "One row per company: scholars who disclose it in WRG (Self disclosures, matched by the same rule as the suggestions) beside scholars whose papers name it without a matching disclosure. Students and alumni are not counted.",
  followthrough:
    'What happened after a suggestion surfaced. A "will disclose" response is not counted as follow-through; only a matching disclosure in WRG is. Students and alumni are not counted.',
  dataquality:
    "Checks on the disclosures in WRG, so they can be fixed at the source. Students and alumni are not counted.",
};

export default async function EditCoiPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect("/api/auth/saml/login?return=/edit/coi");
  }
  // Flag + `canViewDashboard` (superuser, observer, content editor, coi_office,
  // or an ad hoc grant) — anyone else 404s, never revealing that the route exists.
  if (!(await canViewDashboard(session, "coi"))) {
    notFound();
  }

  const raw = (await searchParams) ?? {};
  const tab = parseCoiTab(raw);
  const itemLevel = canViewCoiItemLevel(session);
  // Item-level data: refused, not just hidden. Nothing below loads it.
  if (COI_ITEM_LEVEL_TABS.includes(tab) && !itemLevel) {
    notFound();
  }
  const tabs: CoiTab[] = itemLevel
    ? [...COI_TABS]
    : COI_TABS.filter((t) => !COI_ITEM_LEVEL_TABS.includes(t));
  const nav = <CoiTabs active={tab} tabs={tabs} />;

  const pendingSlugRequests =
    session.isSuperuser && isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
  const pendingHonors = isHonorsQueueTabVisible(session) ? await countPendingHonors(db.read) : null;

  let body;
  if (tab === "scholars") {
    body = await scholarsTab(raw, session.isSuperuser, nav);
  } else {
    let content;
    // The tab's own URL (current filters) for the Excel export, when allowed.
    let tabUrl: string | null = null;
    if (tab === "suggestions") {
      const requested = parseCoiSuggestionParams(raw);
      // Students & alumni: superuser only, as on the roster.
      const params = { ...requested, includeStudents: session.isSuperuser && requested.includeStudents };
      tabUrl = suggestionsHref(params);
      const [result, facets] = await Promise.all([
        loadCoiSuggestions(db.read, params),
        loadDataQualityFacets(db.read),
      ]);
      content = (
        <CoiSuggestions
          params={{ ...params, page: result.page }}
          result={result}
          facets={facets}
          canIncludeStudents={session.isSuperuser}
        />
      );
    } else if (tab === "companies") {
      const params = parseCoiCompanyParams(raw);
      tabUrl = companiesHref(params);
      const result = await loadCoiCompanies(db.read, params);
      content = <CoiCompanies params={{ ...params, page: result.page }} result={result} />;
    } else if (tab === "followthrough") {
      const params = parseCoiFollowThroughParams(raw);
      tabUrl = followThroughHref({ days: params.days });
      const data = await loadCoiFollowThrough(db.read, params);
      content = <CoiFollowThroughView params={params} data={data} />;
    } else if (tab === "dataquality") {
      tabUrl = dataQualityHref();
      const params = parseCoiDataQualityParams(raw);
      const data = await loadCoiDataQuality(db.read, params);
      content = (
        <CoiDataQualityView
          params={{ pages: { blanktype: data.blanktype.page, lawfirm: data.lawfirm.page } }}
          data={data}
          itemLevel={itemLevel}
        />
      );
    } else {
      const allDepartments = parseCoiAllDepartments(raw);
      content = (
        <CoiOverviewView
          overview={await loadCoiOverview(db.read, new Date(), allDepartments)}
          itemLevel={itemLevel}
          allDepartments={allDepartments}
        />
      );
    }
    body = (
      <div data-slot="coi-office">
        <CoiHeader
          nav={nav}
          note={TAB_NOTE[tab]}
          aside={
            <CoiExportLink
              href={tabUrl && canExportCoiTab(session, tab) ? coiExportHref(tabUrl) : null}
            />
          }
        />
        {content}
      </div>
    );
  }

  return (
    <ConsoleShell active="coi" session={session} pendingSlugRequests={pendingSlugRequests} pendingHonors={pendingHonors}>
      {body}
    </ConsoleShell>
  );
}

/** The Scholars tab: today's roster, unchanged. */
async function scholarsTab(
  raw: Record<string, string | string[] | undefined>,
  isSuperuser: boolean,
  nav: ReactNode,
) {
  const params = parseDataQualityParams(raw);
  // Strip "no-headshot"/"no-overview" — those are Profiles-only dimensions
  // this page never renders (module doc comment on `lib/api/data-quality.ts`).
  const gap = params.gap === "has-coi" ? "has-coi" : "all";
  // Students & alumni have no public profile: only a superuser can include
  // them. Everyone else gets the public set (COI is public data, 2026-10-01).
  const includeHidden = isSuperuser && params.includeHidden;

  const [roster, facets] = await Promise.all([
    loadDataQualityRoster(
      {
        scope: { all: true },
        query: params.q,
        roleCategories: params.roleCategories,
        unitValues: params.unitValues,
        gap,
        includeHidden,
        limit: PAGE_SIZE,
        offset: params.page * PAGE_SIZE,
      },
      db.read,
    ),
    loadDataQualityFacets(db.read, {
      selection: { types: params.roleCategories, unitValues: params.unitValues },
    }),
  ]);

  return (
    <CoiRoster
      entries={roster.entries}
      total={roster.total}
      counts={roster.counts}
      facets={facets}
      roleCategories={params.roleCategories}
      units={params.unitValues}
      q={params.q}
      gap={gap}
      includeHidden={includeHidden}
      page={params.page}
      pageSize={PAGE_SIZE}
      fullAccess={isSuperuser}
      nav={nav}
    />
  );
}
