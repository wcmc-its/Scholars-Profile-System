import { AdminSubnav, ownSubnavTabs, type AdminSubnavActive } from "@/components/edit/admin-subnav";
import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { db } from "@/lib/db";
import { loadConsoleTabs, loadOwnConsoleTabs } from "@/lib/edit/console-tabs.server";
import {
  countPendingNews,
  isMediaHighlightsQueueEnabled,
  isNewsQueueEnabled,
} from "@/lib/edit/news-queue";
import { countTitlesNeedingReview } from "@/lib/edit/titles-queue";
import { countPendingGrantAttribution } from "@/lib/edit/grant-attribution-queue.server";
import { countOrcidQueueUnassigned } from "@/lib/edit/orcid-queue.server";
import type { EditSession } from "@/lib/auth/superuser";

/**
 * The shared chrome for every `/edit` CONSOLE page — the list / queue / dashboard
 * surfaces, NOT the master-detail editor (that keeps `EditShell`). Renders the
 * warm page background, a skip link, the shared `ConsoleTopBar`, the role-gated
 * `AdminSubnav`, and the standard max-width `<main>`. Children own their
 * content — the `<h1>`, the prose, the tables/cards and their fills — so this
 * owns ONLY the chrome the ~14 hand-rolled copies kept getting wrong
 * (`docs/2026-07-20-console-shell-migration-plan.md`).
 *
 * `loadConsoleTabs` migration (`docs/edit-console-ia-spec.md` Part B §2,
 * `2026-08-14-edit-console-ia-handoff.md` decision 3) — this used to call
 * `deriveConsoleTabs(session)` (session-only) and then merge in per-page
 * grant-derived overrides (`profilesTab`/`dataQualityTab`/`administratorsTab`/
 * `usageTab`), three different ways (OR / replace / no-baseline-at-all). That
 * three-layer merge is exactly how Gaps 1/1b/2/3/4/4b happened — four
 * different pages violated the same "OR your own grant signal onto the
 * baseline" contract four different ways. `loadConsoleTabs` computes the
 * FULL, correct, grant-inclusive answer for every tab from `session` alone
 * (it runs the same four grant reads internally, `cache()`'d per request) —
 * so there is no baseline left to override. `unitsTab`/`reportsTab` remain as
 * pure OR-in escape hatches, not because they're grant-derived overrides (the
 * loader already gets those right) but because a handful of pages want to
 * force their OWN tab on while a viewer is literally standing on it even
 * where the page's own authz is broader than the tab predicate
 * (`/edit/units` has no unit-admin gate of its own; the six `/edit/reports/*`
 * pages force `reportsTab` unconditionally, already audited as safe —
 * `docs/edit-console-ia-spec.md` Part B3). An OR-only escape hatch can only
 * ADD visibility, so it can't reintroduce a Gap-3/4b-shaped bug (I3).
 *
 * The nav renders INSIDE the top bar (one dark row, not two), and the bar owns
 * the self-fetching `AccountMenu context="console"` — so no actor scholar row
 * threads through the page.
 */
export async function ConsoleShell({
  active,
  session,
  pendingSlugRequests,
  pendingHonors,
  pendingTitles,
  pendingGrantAttribution,
  unitsTab,
  reportsTab,
  children,
}: {
  active: AdminSubnavActive;
  session: EditSession;
  /** DB counts — a read per request, so the page resolves them, not this shell. */
  pendingSlugRequests: number | null;
  pendingHonors: number | null;
  /** The Titles queue pill ("Needs review" count). Omitted, the shell reads
   *  it itself for a viewer who has the tab (`countTitlesNeedingReview`:
   *  memoized, fail-soft to null = no pill), so every console page shows
   *  the same pill with no per-page wiring. `/edit/titles-queue` passes the
   *  exact count it just computed. */
  pendingTitles?: number | null;
  /** #3071 — the Grants queue pill. Omitted, the shell counts it for a viewer
   *  who has the tab (fail-soft to null = no pill). */
  pendingGrantAttribution?: number | null;
  /** OR-in escape hatch for `/edit/units`, which has no unit-admin gate of its
   *  own (any signed-in viewer can land there) — see the module doc comment. */
  unitsTab?: boolean;
  /** OR-in escape hatch for the `/edit/reports/*` family, which forces the tab
   *  on unconditionally for whoever's already standing on one of those pages
   *  (Part B3 audited this as safe — every page's own authz already implies
   *  the tab would show). */
  reportsTab?: boolean;
  children: React.ReactNode;
}) {
  const [tabs, ownTabs] = await Promise.all([
    loadConsoleTabs(session, db.read),
    loadOwnConsoleTabs(session, db.read),
  ]);
  const titlesPill = !tabs.titles
    ? null
    : pendingTitles !== undefined
      ? pendingTitles
      : await countTitlesNeedingReview(db.read);
  const grantsPill = !tabs.grantAttribution
    ? null
    : pendingGrantAttribution !== undefined
      ? pendingGrantAttribution
      : await countPendingGrantAttribution(db.read).catch(() => null);
  const [newsPill, clipsPill, orcidPill] = await Promise.all([
    tabs.news && isNewsQueueEnabled() ? countPendingNews(db.read, "newsroom") : null,
    tabs.news && isMediaHighlightsQueueEnabled() ? countPendingNews(db.read, "clips") : null,
    // The memoized count is site-wide: a unit administrator's tab has no pill.
    tabs.orcidQueue && session.isSuperuser ? countOrcidQueueUnassigned(db.read) : null,
  ]);
  return (
    <div className="bg-apollo-page min-h-screen">
      {/* Skip link — first focusable element, jumps past the bar's tabs to the page. */}
      <a
        href="#console-main"
        className="bg-apollo-maroon text-apollo-maroon-foreground sr-only z-50 rounded-md px-3 py-2 text-sm focus:not-sr-only focus:absolute focus:top-2 focus:left-2 print:hidden"
      >
        Skip to content
      </a>
      {/* Console chrome never prints (report 26's PDF is the page printed).
          `contents`: the wrapper adds no box, so the bar's `sticky` still sticks. */}
      <div className="contents print:hidden">
        <ConsoleTopBar variant="console">
          <AdminSubnav
            active={active}
            ownTabs={ownSubnavTabs(ownTabs)}
            pendingSlugRequests={pendingSlugRequests}
            pendingHonors={pendingHonors}
            titlesTab={tabs.titles}
            pendingTitles={titlesPill}
            grantAttributionTab={tabs.grantAttribution}
            pendingGrantAttribution={grantsPill}
            superuserSurfaces={session.isSuperuser}
            profilesTab={tabs.profiles}
            unitsTab={tabs.units || unitsTab}
            administratorsTab={tabs.administrators ? 0 : null}
            methodsTab={tabs.methods ? 0 : null}
            roleVocabularyTab={tabs.roleVocabulary ? 0 : null}
            dataSharingTab={tabs.dataSharing ? 0 : null}
            researchSecurityTab={tabs.researchSecurity}
            reportsTab={tabs.reports || reportsTab}
            newsTab={tabs.news}
            pendingNews={newsPill}
            pendingClips={clipsPill}
            coresTab={tabs.cores}
            slugsTab={tabs.slugs}
            usageTab={tabs.usage}
            orcidCoverageTab={tabs.orcidCoverage}
            orcidQueueTab={tabs.orcidQueue}
            pendingOrcidQueue={orcidPill}
            coiTab={tabs.coi}
            activityTab={tabs.activity}
            etlStatusTab={tabs.etlStatus}
            viewerCanUseMatcha={session.isDeveloper === true || session.isObserver === true}
            matchaTab={tabs.matcha}
          />
        </ConsoleTopBar>
      </div>
      <main
        id="console-main"
        tabIndex={-1}
        className="mx-auto max-w-[var(--max-content)] px-6 py-8 print:max-w-none print:p-0"
      >
        {session.isObserver ? (
          <p
            role="note"
            data-testid="observer-banner"
            className="border-border bg-muted text-muted-foreground mb-6 rounded-md border px-4 py-2 text-sm"
          >
            <strong className="text-foreground">View only.</strong> You can see everything here.
            Only changes your own roles allow will save.
          </p>
        ) : null}
        {children}
      </main>
    </div>
  );
}
