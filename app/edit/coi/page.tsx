/**
 * `/edit/coi` — the COI (conflict-of-interest) dashboard, only when
 * `EDIT_DATA_QUALITY_DASHBOARD` is on. Scope is always `{ all: true }`, so
 * there's nothing to resolve via `loadDataQualityScope`.
 *
 * Three tabs (`?tab=`, `lib/edit/coi-office-params.ts`):
 *  - Overview: aggregates only (counts by tier, outcome, department, age).
 *  - Suggestions: one row per (scholar, company) with the papers as evidence.
 *    ITEM-LEVEL: only for `canViewCoiItemLevel` (superuser, or `coi_office`
 *    with `COI_OFFICE_ITEM_LEVEL` on). Anyone else gets a 404 for the tab, and
 *    its data is never loaded; the tab is not shown to them either.
 *  - Scholars: the prominence-sorted roster of pending COI-review counts.
 *
 * COI is public data (decision 2026-10-01): superusers, observers, content
 * editors and `coi_office` see the page by birthright, anyone else by an ad
 * hoc Reporting grant (`canViewDashboard`, `lib/edit/dashboard-access.ts`).
 * Every tab is read-only. Two things stay superuser-only: students & alumni
 * (no public profile) and the roster CSV export (a bulk scholar export). See
 * `gap` sanitization below and in the export route.
 *
 * `force-dynamic` + `noindex`, mirroring the rest of `/edit/*`.
 */
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { ConsoleShell } from "@/components/edit/console-shell";
import { CoiRoster } from "@/components/edit/coi-roster";
import { CoiOverviewView } from "@/components/edit/coi-office/coi-overview";
import { CoiSuggestions } from "@/components/edit/coi-office/coi-suggestions";
import { CoiTabs } from "@/components/edit/coi-office/coi-tabs";
import { loadCoiOverview, loadCoiSuggestions } from "@/lib/api/coi-office";
import { loadDataQualityFacets, loadDataQualityRoster, parseDataQualityParams } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewCoiItemLevel, canViewDashboard } from "@/lib/edit/dashboard-access";
import { db } from "@/lib/db";
import { parseCoiSuggestionParams, parseCoiTab, type CoiTab } from "@/lib/edit/coi-office-params";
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
  if (tab === "suggestions" && !itemLevel) {
    notFound();
  }
  const tabs: CoiTab[] = itemLevel ? ["overview", "suggestions", "scholars"] : ["overview", "scholars"];
  const nav = <CoiTabs active={tab} tabs={tabs} />;

  const pendingSlugRequests =
    session.isSuperuser && isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
  const pendingHonors = isHonorsQueueTabVisible(session) ? await countPendingHonors(db.read) : null;

  let body;
  if (tab === "scholars") {
    body = await scholarsTab(raw, session.isSuperuser, nav);
  } else {
    let content;
    if (tab === "suggestions") {
      const requested = parseCoiSuggestionParams(raw);
      // Students & alumni: superuser only, as on the roster.
      const params = { ...requested, includeStudents: session.isSuperuser && requested.includeStudents };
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
    } else {
      content = <CoiOverviewView overview={await loadCoiOverview(db.read)} itemLevel={itemLevel} />;
    }
    body = (
      <div data-slot="coi-office">
        <h1 className="mb-1 text-xl font-bold">COI</h1>
        <p className="text-muted-foreground mb-6 max-w-[86ch] text-sm">{TAB_NOTE[tab]}</p>
        {nav}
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
    loadDataQualityFacets(db.read),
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
