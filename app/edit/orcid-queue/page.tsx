/**
 * `/edit/orcid-queue` — the ORCID confirmation queue
 * (docs/orcid-librarian-queue-spec.md). People rarely confirm their own iD, so
 * librarians (every scholar) and org-unit administrators (the scholars their
 * units cover) confirm candidate iDs on the evidence etl/orcid-evidence gathers
 * from each public ORCID record: a verified institutional email, an
 * institution in the record's affiliations, papers shared with the scholar's
 * publications, name agreement, and competing scholars or iDs.
 *
 * v3 (Roadmap/orcid-queue-v3-redesign-plan.md, PR A): master–detail. The
 * server loads every scholar in the queue as a list summary; the client
 * scores, searches, filters and sorts them, and fetches the selected
 * scholar's card from `GET /api/edit/orcid-queue/scholar`. The band tabs, the
 * sample gate and bulk confirm are gone.
 *
 * `type` / `unit` / `source` (the server half of the filter bar) narrow the
 * list. The filter-bar facets load beside the queue; when they fail the queue
 * still renders (the URL's filter still applies) and the bar offers the source
 * filter only.
 *
 * v2.1: each new work's Publication Manager link uses `PUBLICATION_MANAGER_URL`
 * (cdk/lib/app-stack.ts, per env; https only, else the SPS-wide default).
 *
 * Order of checks, every GET: session, then the flag (`ORCID_LIBRARIAN_QUEUE`
 * off ⇒ 404 for everyone), then `isOrcidQueueTabVisible` (the tab's own
 * predicate): a superuser, or an Owner / Curator of a department, division,
 * center or institution. One page with a scope, not two: a unit administrator
 * gets the same list cut to their units (`OrcidQueueScope`), their own units
 * in the filter bar, and no Bulk review. A View-as session reads the queue with every
 * control off: the routes refuse impersonated decisions. `force-dynamic` +
 * `noindex` like every `/edit` page.
 *
 * A viewer who can open ORCID coverage (`canViewDashboard`) also gets a "See
 * ORCID coverage for these people" link under the intro, carrying the URL's
 * `type` / `unit` (and campus) filters, units cut to the viewer's coverage scope.
 *
 * With `ORCID_CONFIRMED_VIEW` on the client also offers a "Confirmed" mode (iDs
 * already on file, for rechecking), which loads its own list from
 * `GET /api/edit/orcid-queue/confirmed` when opened: nothing is loaded here.
 *
 * With `ORCID_NOT_IN_SCHOLARS_VIEW` on an unscoped viewer (never a unit
 * administrator) is also offered the "Former and alumni" mode: only its
 * count of open matches is read here; the rows load from
 * `GET /api/edit/orcid-queue/not-in-scholars` when the mode is opened.
 *
 * With `ORCID_IDS_TABS` on the page is titled "ORCID iDs" and the client groups
 * the same modes into three tabs (To review, On file, Former and alumni). Nothing
 * else is read here and no view changes.
 *
 * With `ORCID_LOOKUP` on as well, the client gets a look-up box beside the title
 * (`GET /api/edit/orcid-queue/lookup`); nothing more is read here. With
 * `ORCID_LOOKUP_SEARCH` on too, its In Scholars rows open a person card that
 * searches ORCID (`GET /api/edit/orcid-queue/lookup/person`), read-only.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { OrcidQueueGuide } from "@/components/edit/queue-guides";
import { QueueIntro } from "@/components/edit/queue-intro";
import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import { getEffectiveEditSession, impersonationActive } from "@/lib/auth/effective-identity";
import { nowSeconds } from "@/lib/auth/session";
import { getSession } from "@/lib/auth/session-server";
import { db } from "@/lib/db";
import { requireSuperuserGet } from "@/lib/edit/authz";
import { canViewDashboard, loadOrcidCoverageScope } from "@/lib/edit/dashboard-access";
import { orcidCoverageHrefFromQueue } from "@/lib/edit/orcid-coverage";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import {
  adminsPeopleUnit,
  facetSummary,
  isOrcidCompareViewEnabled,
  isOrcidUnitAdminFlagEnabled,
  isOrcidIdsTabsEnabled,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
  narrowQueueFacets,
  ORCID_QUEUE_FACET_GROUPS,
  type OrcidQueueData,
  orcidScopeLine,
  parseOrcidQueueFilter,
  publicationManagerBaseUrl,
  withoutFacet,
} from "@/lib/edit/orcid-queue";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { isOrcidLookupEnabled, isOrcidLookupSearchEnabled } from "@/lib/edit/orcid-lookup";
import {
  isOrcidNotInScholarsDecideEnabled,
  isOrcidNotInScholarsUnitEnabled,
  isOrcidNotInScholarsViewEnabled,
  isOrcidRpmProposalEnabled,
  RECITER_PERSON_KIND,
} from "@/lib/edit/orcid-not-in-scholars";
import { notInScholarsScopedCwids } from "@/lib/edit/orcid-not-in-scholars-scope.server";
import { loadOrcidQueue, orcidQueueScope } from "@/lib/edit/orcid-queue.server";
import { ORCID_TAB_URL } from "@/lib/edit/request-a-change";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return {
    title: `${isOrcidIdsTabsEnabled() ? "ORCID iDs" : "ORCID queue"} — Scholars Console`,
    robots: { index: false, follow: false },
  };
}

const BASE_PATH = "/edit/orcid-queue";

/** The coverage page under this filter, or null when the viewer cannot open it. */
async function coverageLink(
  session: NonNullable<Awaited<ReturnType<typeof getEffectiveEditSession>>>,
  filter: ReturnType<typeof parseOrcidQueueFilter>,
): Promise<string | null> {
  try {
    if (!(await canViewDashboard(session, "orcid-coverage"))) return null;
    return orcidCoverageHrefFromQueue(filter, await loadOrcidCoverageScope(session));
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "orcid_queue_coverage_link_failed",
        path: BASE_PATH,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return null;
  }
}

export default async function OrcidQueuePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect(`/api/auth/saml/login?return=${BASE_PATH}`);
  }
  if (!isOrcidLibrarianQueueEnabled()) {
    notFound();
  }
  // Re-checked on every GET: a superuser, or a unit administrator (their own
  // grants, read fresh). Anyone else gets the `edit_authz_denied` line.
  const units = session.isSuperuser ? null : await loadManageableUnits(session.cwid, db.read);
  if (!isOrcidQueueTabVisible(session, units !== null && adminsPeopleUnit(units))) {
    requireSuperuserGet({ session, path: BASE_PATH, targetId: "orcid-queue" });
    // A deep link for one person (PM's "Change in Scholars") sends anyone without
    // queue rights to that person's ORCID tab, which runs its own edit check.
    const q = (await searchParams)?.q;
    if (typeof q === "string" && /^[a-z0-9]{2,16}$/i.test(q.trim())) {
      redirect(ORCID_TAB_URL.replace("{cwid}", encodeURIComponent(q.trim().toLowerCase())));
    }
    return (
      <ConsoleShell
        active="orcid-queue"
        session={session}
        pendingSlugRequests={null}
        pendingHonors={null}
      >
        <ForbiddenEditPage session={session} />
      </ConsoleShell>
    );
  }

  const params = (await searchParams) ?? {};
  const filter = parseOrcidQueueFilter(params);
  const scope = orcidQueueScope(session, session.cwid);
  const codes = (us: Array<{ code: string }>) => us.map((u) => u.code);
  const [queue, facetSummaries, rawSession, pendingSlugRequests, pendingHonors, allFacets, notInScholars, coverageHref] = await Promise.all([
    loadOrcidQueue(db.read, filter, { scope }),
    // Every server facet counts the queue without its own pick, so an unpicked
    // option shows who picking it would add. Read only for a facet with a pick
    // (else `summaries` is that list).
    Promise.all(
      ORCID_QUEUE_FACET_GROUPS.map(async (g) => {
        const f = withoutFacet(filter, g);
        if (!f) return [];
        const { summaries } = await loadOrcidQueue(db.read, f, { bylines: false, scope });
        return [[g, summaries.map(facetSummary)] as const];
      }),
    ).then((xs) => Object.fromEntries(xs.flat()) as OrcidQueueData["facetSummaries"]),
    getSession(),
    isSlugRequestEnabled() ? countPendingSlugRequests(db.read) : Promise.resolve(null),
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : Promise.resolve(null),
    // Independent of the queue: a facet failure only narrows the filter bar.
    // Options and labels only: the filter bar counts the queue itself.
    loadDataQualityFacets(db.read, { ithacaRoles: true }).catch((err: unknown) => {
      console.error(
        JSON.stringify({
          event: "orcid_queue_facets_failed",
          path: BASE_PATH,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return null;
    }),
    // The Former and alumni count: the open pairs the tab lists. A unit
    // administrator (`ORCID_NOT_IN_SCHOLARS_UNIT`) counts those of the people
    // their units reach.
    isOrcidNotInScholarsViewEnabled() && (scope.all || isOrcidNotInScholarsUnitEnabled())
      ? db.read.personOrcidCandidate
          .findMany({
            // Sent from Publication Manager (ORCID_RPM_PROPOSAL): superusers only.
            where:
              scope.all && isOrcidRpmProposalEnabled()
                ? {}
                : { personKind: { not: RECITER_PERSON_KIND } },
            select: { cwid: true, orcid: true },
          })
          .then(async (pairs) => {
            const cwids = [...new Set(pairs.map((p) => p.cwid))];
            const decisions = {
              where: { cwid: { in: cwids } },
              select: { cwid: true, orcid: true },
            } as const;
            const [confirmed, dismissed] = await Promise.all([
              db.read.personOrcid.findMany(decisions),
              db.read.personOrcidDismissal.findMany(decisions),
            ]);
            const key = (cwid: string) => cwid.trim().toLowerCase();
            const decided = new Set(
              [...confirmed, ...dismissed].map((d) => `${key(d.cwid)}|${d.orcid}`),
            );
            const open = pairs.filter((p) => !decided.has(`${key(p.cwid)}|${p.orcid}`));
            if (scope.all) return open.length;
            const reached = await notInScholarsScopedCwids(db.read, session.cwid, cwids);
            if (reached.size === 0) return null;
            return open.filter((p) => reached.has(key(p.cwid))).length;
          })
      : Promise.resolve(null),
    // Independent of the queue: a failure only drops the link.
    coverageLink(session, filter),
  ]);
  const data = { ...queue, facetSummaries };
  // A unit administrator filters by their own units only.
  const facets =
    allFacets && units
      ? narrowQueueFacets(allFacets, {
          departments: codes(units.departments),
          divisions: codes(units.divisions),
          centers: codes(units.centers),
          institutions: codes(units.institutions),
        })
      : allFacets;
  // The units the counts are for: the filter bar's picks, else all their units.
  const unitLabel = new Map(
    facets
      ? [
          ...facets.departments.flatMap((d) => [d, ...d.divisions]),
          ...facets.centers,
          ...facets.institutions,
        ].map((o) => [o.value, o.label])
      : [],
  );
  const scopeLine = units
    ? orcidScopeLine(
        [
          ...units.departments,
          ...units.divisions,
          ...units.centers,
          ...units.institutions,
          ...units.colleges,
        ],
        filter.units.flatMap((u) => unitLabel.get(u) ?? []),
      )
    : null;

  return (
    <ConsoleShell
      active="orcid-queue"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <OrcidQueue
        header={
          <div className="mb-1 flex flex-col gap-1.5">
            <h1 className="page-title m-0 text-[32px] leading-tight">
              {isOrcidIdsTabsEnabled() ? "ORCID iDs" : "ORCID queue"}
            </h1>
            <QueueIntro
              panelId="orcid-queue-guide"
              toggleTestId="orcid-queue-guide-toggle"
              introClassName="text-muted-foreground m-0 max-w-[80ch] text-[14.5px] leading-normal"
              intro={
                scope.all ? (
                  <>
                    ORCID iDs that may belong to a scholar, with the evidence from each public
                    ORCID record. A confirmed iD goes on file; WCM iDs reach WCM Identity overnight.
                  </>
                ) : (
                  <>
                    ORCID iD recommendations for the people in your units, with the evidence from
                    each public ORCID record. A confirmed iD goes on file; WCM iDs reach WCM
                    Identity overnight.
                  </>
                )
              }
            >
              <OrcidQueueGuide compare={isOrcidCompareViewEnabled()} scoped={!scope.all} />
            </QueueIntro>
            {scopeLine ? (
              <p className="m-0 text-sm font-medium" data-testid="orcid-queue-scope-line">
                {scopeLine}
              </p>
            ) : null}
            {coverageHref ? (
              <Link
                href={coverageHref}
                className="text-apollo-slate w-fit text-sm hover:underline"
                data-testid="orcid-queue-coverage-link"
              >
                See ORCID coverage for these people
              </Link>
            ) : null}
          </div>
        }
        data={data}
        facets={facets}
        basePath={BASE_PATH}
        readOnly={rawSession ? impersonationActive(rawSession, nowSeconds()) : false}
        pmBaseUrl={publicationManagerBaseUrl()}
        confirmedView={isOrcidConfirmedViewEnabled()}
        tabs={isOrcidIdsTabsEnabled()}
        compare={isOrcidCompareViewEnabled()}
        flag={isOrcidUnitAdminFlagEnabled()}
        lookup={isOrcidIdsTabsEnabled() && isOrcidLookupEnabled()}
        lookupSearch={
          isOrcidIdsTabsEnabled() && isOrcidLookupEnabled() && isOrcidLookupSearchEnabled()
        }
        notInScholars={notInScholars}
        nisDecide={isOrcidNotInScholarsDecideEnabled()}
        initialLookup={typeof params.lookup === "string" ? params.lookup : null}
        initialOpen={typeof params.open === "string" ? params.open.trim().toLowerCase() : null}
        initialTab={params.tab === "nis" || params.tab === "onfile" ? params.tab : null}
      />
    </ConsoleShell>
  );
}
