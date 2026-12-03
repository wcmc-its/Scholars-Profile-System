/**
 * `/edit/center/[code]` — the center curator surface (#540 Phase 7,
 * `unit-curation-edit-ui-spec.md` § Page-level authorization). The second of the
 * unit-curation editor routes (PR-7b); a sibling of `/edit/department/[code]`.
 *
 * Server Component. Three authorization gates run in order (mirroring the
 * department route):
 *
 *   1. **No session** → SAML-login redirect with `?return=` carrying this URL.
 *   2. **Effective role** on the center (Superuser / Owner / Curator) → render.
 *      `loadUnitEditContext` returns `null` when the actor has no role (and isn't
 *      a Superuser), or when the center is retired and the actor isn't a
 *      Superuser.
 *   3. **No context + center exists** → emit one `edit_authz_denied` line and
 *      render the visible 403. **No context + center absent** → 404.
 *
 * Reads suppression-OFF (via `loadUnitEditContext`); the role gate above is what
 * closes the data-exposure window when a user loses access mid-session.
 *
 * No caching: `force-dynamic` + `noindex`, matching the rest of `/edit/*`.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { UnitEditPage, renderRoster } from "@/components/edit/unit-edit-page";
import { loadUnitEditContext } from "@/lib/api/unit-edit-context";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { getPartnerEditSession, PARTNER_HOME } from "@/lib/auth/partner-login";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { loadConsoleTabs } from "@/lib/edit/console-tabs.server";
import { stripObserverView } from "@/lib/auth/observer-view";
import { canViewProgramRoster, PROGRAM_ROSTER_CENTER, PROGRAM_ROSTER_PATH } from "@/lib/edit/program-roster-access";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Edit center",
  robots: { index: false, follow: false },
};

export default async function EditCenterPage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams?: Promise<{ attr?: string }>;
}) {
  const { code } = await params;

  const session = await getEffectiveEditSession();
  if (!session) {
    // A Cornell Ithaca curator (ITHACA_LOGIN, login step 4) gets this center's
    // Members roster and nothing else; no grant here reads as no such page.
    const partner = await getPartnerEditSession();
    if (partner) {
      const pctx = await loadUnitEditContext("center", code, partner, db.read);
      if (pctx === null) notFound();
      return (
        <main className="mx-auto max-w-7xl px-4 py-8">
          <Link href={PARTNER_HOME} className="text-apollo-slate mb-4 inline-block text-sm hover:underline">
            &larr; Back
          </Link>
          <h1 className="mb-6 text-2xl font-semibold">{pctx.unit.name}: members</h1>
          {renderRoster(pctx)}
        </main>
      );
    }
    redirect(`/api/auth/saml/login?return=/edit/center/${encodeURIComponent(code)}`);
  }

  const ctx = await loadUnitEditContext("center", code, session, db.read);
  if (ctx === null) {
    // Distinguish "no such center" (404) from "exists but you can't edit it"
    // (visible 403 + a logged denial).
    const exists = await db.read.center.findUnique({
      where: { code },
      select: { code: true },
    });
    if (!exists) notFound();
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: code,
      path: `/edit/center/${code}`,
      reason: "not_curator",
      targetEntityType: "center",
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
    (await loadUnitEditContext("center", code, stripObserverView(session), db.read)) === null;
  return (
    <UnitEditPage
      ctx={ctx}
      attr={attr}
      orgUnitsNavVisible={consoleTabs.units}
      orcidCoverageVisible={consoleTabs.orcidCoverage}
      readOnly={readOnly}
      programRosterHref={
        code === PROGRAM_ROSTER_CENTER && canViewProgramRoster(session) ? PROGRAM_ROSTER_PATH : undefined
      }
    />
  );
}
