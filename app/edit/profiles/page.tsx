/**
 * `/edit/profiles` — the Profiles roster (#160 UI follow-up,
 * `self-edit-launch-spec.md` § The Profiles roster). The admin entry point to
 * *find* a profile before editing it.
 *
 * Formerly two pages: this roster and the standalone Data Quality dashboard
 * (`/edit/data-quality`, prominence sort + leadership + gap tracking). They
 * merged here — see `components/edit/profiles-roster.tsx` and
 * `lib/api/data-quality.ts` for what carried over. COI review did NOT carry
 * over: it's superuser-only and lives on its own page (`/edit/coi`,
 * `app/edit/coi/page.tsx`) so this broader-audience page never touches it.
 *
 * Superuser-gated at B2, with an org-unit-admin scope tier (B3): a unit
 * Owner/Curator sees only the scholars in the unit(s) they administer.
 * Authorization is re-checked here on every GET, never cached; the query — not
 * the UI — is the scope boundary. `force-dynamic` + `noindex`, mirroring the
 * other `/edit/*` pages.
 *
 * `gap` is sanitized to strip `"has-coi"` (falling back to `"all"`) before it
 * ever reaches `loadDataQualityRoster`, regardless of what the query string
 * asks for: `DataQualityGapFilter` is a value shared with `/edit/coi`, and a
 * crafted `?gap=has-coi` here would otherwise narrow the row set by COI
 * presence on a page that never shows a COI column at all — the same class of
 * leak the superuser-only gate on `/edit/coi` exists to prevent.
 */
import { ITHACA_INSTITUTION_CODE } from "@/lib/institutions";
import { redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { ProfilesRoster } from "@/components/edit/profiles-roster";
import {
  asksForIthaca,
  loadDataQualityFacets,
  loadDataQualityRoster,
  parseDataQualityParams,
} from "@/lib/api/data-quality";
import { getEffectiveEditSession, impersonationEnabled } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { requireSuperuserGet } from "@/lib/edit/authz";
import { STUDENT_PROGRAM_DEPT_NAMES } from "@/lib/non-academic-units";
import { isEmptyScope, loadDataQualityScope } from "@/lib/edit/data-quality";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { isOrcidLookupEnabled } from "@/lib/edit/orcid-lookup";
import {
  adminsPeopleUnit,
  isOrcidIdsTabsEnabled,
  isOrcidQueueTabVisible,
} from "@/lib/edit/orcid-queue";
import { loadQueueState, orcidQueueScope } from "@/lib/edit/orcid-queue.server";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Profiles — Scholars Console",
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 100;

export default async function EditScholarsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect("/api/auth/saml/login?return=/edit/profiles");
  }
  // Roster access on every GET (B3 — the org-unit-admin tier this page shipped
  // without). Three outcomes:
  //   - superuser / comms_steward → global profile editors, `{ all: true }`,
  //     unchanged: browse and open any profile.
  //   - unit Owner/Curator → a NON-EMPTY unit scope: admitted, and the query
  //     below is filtered to it. This is the same membership rule the per-scholar
  //     editor already enforces (Amendment 4, `resolveEditableUnitViaUnitAdmin`),
  //     so the roster can no longer list a profile they'd be refused on open.
  //   - anyone else (a plain scholar) → empty scope, falls through to the
  //     superuser re-check, which emits the `edit_authz_denied` line and 403s.
  const scope = await loadDataQualityScope(session, db.read);
  if (isEmptyScope(scope)) {
    const denial = requireSuperuserGet({ session, path: "/edit/profiles", targetId: "roster" });
    if (denial !== null) {
      return (
        <ConsoleShell active="profiles" session={session} pendingSlugRequests={null} pendingHonors={null}>
          <ForbiddenEditPage session={session} />
        </ConsoleShell>
      );
    }
  }

  const params = parseDataQualityParams((await searchParams) ?? {});
  // Strip "has-coi" — see the module doc comment.
  const gap = params.gap === "has-coi" ? "all" : params.gap;

  const allFacets = await loadDataQualityFacets(db.read, {
    selection: { types: params.roleCategories, unitValues: params.unitValues, ranks: params.ranks, scope },
  });

  // Narrow the org-unit filter dropdowns to the viewer's own scope. Without this
  // a curator is offered every department in the institution and any pick but
  // their own returns zero rows (scope AND filter) — an empty list that reads as
  // "no such people" rather than "not yours". Person-type stays global: those
  // categories are not unit-specific. Divisions nest inside their department
  // here (unlike the old flat roster facets), so a division-only curator's
  // department survives the filter too — dropping it would drop their division
  // along with it.
  const codeOf = (value: string) => value.slice(value.indexOf(":") + 1);
  // Colleges belong to Cornell Ithaca rows, which the roster lists only through
  // the Cornell University institution; anywhere else the filter would match nothing.
  // A college admin is offered their own colleges only (never "No college on file").
  const colleges = asksForIthaca(scope, params.unitValues)
    ? scope.all === false && !(scope.institutionCodes ?? []).includes(ITHACA_INSTITUTION_CODE)
      ? allFacets.colleges?.filter((c) => (scope.collegeCodes ?? []).includes(codeOf(c.value)))
      : allFacets.colleges
    : [];
  const scopedFacets =
    scope.all === false
      ? {
          ...allFacets,
          departments: allFacets.departments
            .map((d) => ({
              ...d,
              divisions: d.divisions.filter((div) => scope.unitCodes.includes(codeOf(div.value))),
            }))
            .filter((d) => scope.unitCodes.includes(codeOf(d.value)) || d.divisions.length > 0),
          centers: allFacets.centers.filter((c) => scope.centerCodes.includes(codeOf(c.value))),
          institutions: allFacets.institutions.filter((i) =>
            (scope.institutionCodes ?? []).includes(codeOf(i.value)),
          ),
        }
      : allFacets;
  const facets = { ...scopedFacets, colleges };

  // An educational-program admin's people ARE students: show them by default.
  // Everyone else keeps the hide-students default. `?students=1|0` overrides.
  const studentsDefault =
    scope.all === false &&
    scopedFacets.departments.some((d) => STUDENT_PROGRAM_DEPT_NAMES.has(d.label));
  const includeStudents = params.studentsExplicit ? params.includeStudents : studentsDefault;

  const roster = await loadDataQualityRoster(
    {
      scope,
      query: params.q,
      roleCategories: params.roleCategories,
      unitValues: params.unitValues,
      gap,
      overviewAge: params.overviewAge,
      includeHidden: includeStudents,
      hiddenOnly: params.hiddenOnly,
      visibleOnly: params.visibleOnly,
      orcid: params.orcid,
      funding: params.funding,
      ranks: params.ranks,
      limit: PAGE_SIZE,
      offset: params.page * PAGE_SIZE,
    },
    db.read,
  );

  // ORCID iD cell: for a viewer who can open the ORCID iDs page (the queue's own
  // gate) and its look-up, each person with no iD on file links there, with the
  // number of iDs To review shows them (the queue's own reading, in their scope),
  // and each iD on file links to its evidence on the On file tab.
  let orcidLookup = false;
  if (isOrcidIdsTabsEnabled() && isOrcidLookupEnabled()) {
    // Units are read only for a non-superuser, and only once the flags are on.
    const units = session.isSuperuser ? null : await loadManageableUnits(session.cwid, db.read);
    orcidLookup = isOrcidQueueTabVisible(session, units !== null && adminsPeopleUnit(units));
  }
  const noIdCwids = roster.entries.filter((e) => !e.orcid).map((e) => e.cwid);
  const orcidToReview: Record<string, number> = {};
  if (orcidLookup && noIdCwids.length > 0) {
    const state = await loadQueueState(
      db.read,
      orcidQueueScope(session, session.cwid),
      undefined,
      noIdCwids,
    );
    for (const p of state.open) orcidToReview[p.cwid] = (orcidToReview[p.cwid] ?? 0) + 1;
  }

  // The "URL requests" admin tab + pending-count pill (#497 PR-3c); `null` when
  // the slug-request feature is off, which hides the tab.
  const pendingSlugRequests =
    session.isSuperuser && isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
  // #1762 — drives the "Honors" tab + its pending badge. `null` hides the tab:
  // flag off, or this viewer is neither superuser nor honors_curator.
  const pendingHonors = isHonorsQueueTabVisible(session)
    ? await countPendingHonors(db.read)
    : null;

  return (
    <ConsoleShell
      active="profiles"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
      // No per-page override needed for `profilesTab`/`unitsTab`/`dataQualityTab`
      // anymore — `ConsoleShell` derives all three from `session` via
      // `loadConsoleTabs` (docs/edit-console-ia-spec.md Part B §2).
    >
      <ProfilesRoster
        entries={roster.entries}
        total={roster.total}
        counts={roster.counts}
        facets={facets}
        roleCategories={params.roleCategories}
        units={params.unitValues}
        q={params.q}
        gap={gap}
        overviewAge={params.overviewAge}
        includeStudents={includeStudents}
        studentsDefault={studentsDefault}
        hiddenOnly={params.hiddenOnly}
        visibleOnly={params.visibleOnly}
        orcid={params.orcid}
        funding={params.funding}
        ranks={params.ranks}
        page={params.page}
        pageSize={PAGE_SIZE}
        canImpersonate={
          impersonationEnabled() &&
          (session.isSuperuser || session.isObserver === true || session.isContentEditor === true)
        }
        viewAsReadOnly={!session.isSuperuser}
        viewerCwid={session.cwid}
        orcidLookup={orcidLookup}
        orcidEvidence={orcidLookup && isOrcidConfirmedViewEnabled()}
        orcidToReview={orcidToReview}
      />
    </ConsoleShell>
  );
}
