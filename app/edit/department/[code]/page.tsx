/**
 * `/edit/department/[code]` — the department curator surface (#540 Phase 7,
 * `unit-curation-edit-ui-spec.md` § Page-level authorization). The first of the
 * unit-curation editor routes; PR-7b/7c add center + division.
 *
 * Server Component. Three authorization gates run in order (mirroring
 * `/edit/scholar/[cwid]`):
 *
 *   1. **No session** → SAML-login redirect with `?return=` carrying this URL.
 *   2. **Effective role** on the department (Superuser / Owner / Curator) →
 *      render. `loadUnitEditContext` returns `null` when the actor has no role
 *      (and isn't a Superuser), or when the unit is retired and the actor isn't
 *      a Superuser.
 *   3. **No context + unit exists** → emit one `edit_authz_denied` line and
 *      render the visible 403. **No context + unit absent** → 404.
 *
 * Reads suppression-OFF (via `loadUnitEditContext`); the role gate above is what
 * closes the data-exposure window when a user loses access mid-session.
 *
 * No caching: `force-dynamic` + `noindex`, matching the rest of `/edit/*`.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { UnitEditPage } from "@/components/edit/unit-edit-page";
import { loadMethodServicesForViewer } from "@/lib/api/method-service-access";
import { loadUnitEditContext } from "@/lib/api/unit-edit-context";
import { loadUnitLeadershipRoles } from "@/lib/api/unit-leadership-roles";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { STUDENT_PROGRAM_DEPT_NAMES } from "@/lib/non-academic-units";
import { logEditDenial } from "@/lib/edit/authz";
import { loadConsoleTabs } from "@/lib/edit/console-tabs.server";
import { isUnitLeadershipEnabled } from "@/lib/edit/unit-leadership-flags";
import { stripObserverView } from "@/lib/auth/observer-view";

export const dynamic = "force-dynamic";

/** An educational program (lib/non-academic-units.ts) is not a department. */
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const row = await db.read.department.findUnique({ where: { code }, select: { name: true } });
  return {
    title: STUDENT_PROGRAM_DEPT_NAMES.has(row?.name ?? "") ? "Edit educational program" : "Edit department",
    robots: { index: false, follow: false },
  };
}

export default async function EditDepartmentPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams?: Promise<{ attr?: string }>;
}) {
  const { code } = await params;

  const session = await getEffectiveEditSession();
  if (!session) {
    redirect(`/api/auth/saml/login?return=/edit/department/${encodeURIComponent(code)}`);
  }

  const ctx = await loadUnitEditContext("department", code, session, db.read);
  if (ctx === null) {
    // Distinguish "no such department" (404) from "exists but you can't edit it"
    // (visible 403 + a logged denial).
    const exists = await db.read.department.findUnique({
      where: { code },
      select: { code: true },
    });
    if (!exists) notFound();
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: code,
      path: `/edit/department/${code}`,
      reason: "not_curator",
      targetEntityType: "department",
      targetEntityId: code,
    });
    return (
      <div className="bg-apollo-page min-h-screen">
        <ConsoleTopBar variant="console" />
        <ForbiddenEditPage variant="unit" targetEntity={code} />
      </div>
    );
  }

  const { attr } = (await searchParams) ?? {};
  // Drives `EditShell`'s "Org units" breadcrumb (dwd2001 bug #7) — the same
  // units-tab predicate `/edit/units` itself gates on, not a bespoke check.
  const consoleTabs = await loadConsoleTabs(session, db.read);
  // An observer's steward grant is read-only; their OWN unit role (if any) still edits.
  const readOnly =
    session.isObserver === true &&
    (await loadUnitEditContext("department", code, stripObserverView(session), db.read)) === null;
  const viceChairs = isUnitLeadershipEnabled() ? await loadUnitLeadershipRoles(code, db.read) : null;
  // Method services: the whole editor for a superuser; for the department's
  // own editors, the publications half of the services it already has; no
  // section (and no read) for anyone else. As `/api/edit/method-service`.
  const methodServices = await loadMethodServicesForViewer(session, "department", code);
  return (
    <UnitEditPage
      ctx={ctx}
      attr={attr}
      orgUnitsNavVisible={consoleTabs.units}
      orcidCoverageVisible={consoleTabs.orcidCoverage}
      readOnly={readOnly}
      viceChairs={viceChairs}
      methodServices={methodServices}
    />
  );
}
