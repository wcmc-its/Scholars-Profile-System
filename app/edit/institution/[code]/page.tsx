/**
 * `/edit/institution/[code]` — an institution's console page: its scholars
 * (a link into the Profiles roster) and its Access list, the same Owner /
 * Curator model a department or center has. An institution is an ED
 * primary-organization code (`lib/institutions.ts`) with no unit row, so this
 * is a bespoke page on the shared `UnitEditSections` shell, like
 * `/edit/core/[coreId]`.
 *
 * Authorization mirrors the unit editor routes: no session → SAML redirect;
 * superuser / comms steward / content editor / Owner or Curator of this
 * institution → render; anyone else → a logged 403. A code the catalog does
 * not name → 404. The home institution is not in the catalog (an
 * administrator over every WCM scholar is the comms steward role), so it has
 * no page.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { InstitutionEditSections } from "@/components/edit/institution-edit-sections";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import {
  canEditUnit,
  canManageAccess,
  getFlatUnitRole,
  logEditDenial,
  type CoreOwnerLookup,
} from "@/lib/edit/authz";
import { loadConsoleTabs } from "@/lib/edit/console-tabs.server";
import { resolveDirectoryNames } from "@/lib/edit/directory-names";
import { INSTITUTIONS } from "@/lib/institutions";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Institution access",
  robots: { index: false, follow: false },
};

export default async function EditInstitutionPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const code = decodeURIComponent((await params).code);
  const path = `/edit/institution/${encodeURIComponent(code)}`;

  const session = await getEffectiveEditSession();
  if (!session) redirect(`/api/auth/saml/login?return=${path}`);
  if (!Object.hasOwn(INSTITUTIONS, code)) notFound();

  const role = await getFlatUnitRole(
    session,
    "institution",
    code,
    db.read as unknown as CoreOwnerLookup,
  );
  const authz = canEditUnit(session, role);
  if (!authz.ok) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: code,
      path,
      reason: authz.reason,
      targetEntityType: "institution",
      targetEntityId: code,
    });
    return (
      <div className="bg-apollo-page min-h-screen">
        <ConsoleTopBar variant="console" />
        <ForbiddenEditPage variant="unit" targetEntity={code} />
      </div>
    );
  }

  const managesAccess = canManageAccess(session, role).ok;
  const [accessRows, scholarCount, consoleTabs] = await Promise.all([
    managesAccess
      ? db.read.unitAdmin.findMany({
          where: { entityType: "institution", entityId: code },
          select: {
            cwid: true,
            role: true,
            source: true,
            grantedBy: true,
            createdAt: true,
            granteeName: true,
          },
          orderBy: { createdAt: "asc" },
        })
      : Promise.resolve([]),
    // The Profiles roster's own Institution facet rule, so the count is the
    // number of rows the link opens.
    // (Cornell Ithaca rows are `external`, and count toward their institution.)
    db.read.scholar.count({
      where: {
        deletedAt: null,
        primaryOrgCode: code,
        OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
      },
    }),
    loadConsoleTabs(session, db.read),
  ]);

  // Names: Scholar first; an institution's administrator is often staff with
  // no Scholar row, so a miss falls back to the stored `granteeName`, then one
  // batched ED lookup (fail-soft: the card retries a bare CWID client-side).
  const granters = accessRows
    .map((a) => a.grantedBy)
    .filter((g): g is string => !!g && g !== "ED-ETL");
  const cwids = [...new Set([...accessRows.map((a) => a.cwid), ...granters])];
  const scholars = cwids.length
    ? await db.read.scholar.findMany({
        where: { cwid: { in: cwids } },
        select: { cwid: true, preferredName: true, primaryTitle: true },
      })
    : [];
  const byCwid = new Map(scholars.map((s) => [s.cwid, s]));
  const stored = new Map(
    accessRows.flatMap((a) => (a.granteeName ? [[a.cwid, a.granteeName] as const] : [])),
  );
  const misses = cwids.filter((c) => !byCwid.has(c) && !stored.has(c));
  let directory = new Map<string, string>();
  if (misses.length > 0) {
    try {
      directory = await resolveDirectoryNames(misses);
    } catch (err) {
      console.warn("edit institution page: ED name lookup failed", err);
    }
  }
  const nameOf = (cwid: string): string | null =>
    byCwid.get(cwid)?.preferredName ??
    stored.get(cwid) ??
    directory.get(cwid.trim().toLowerCase()) ??
    null;

  const access = managesAccess
    ? accessRows.map((a) => ({
        cwid: a.cwid,
        name: nameOf(a.cwid) ?? a.cwid,
        title: byCwid.get(a.cwid)?.primaryTitle ?? null,
        role: a.role,
        source: a.source,
        grantedBy: a.grantedBy,
        grantedByName: a.grantedBy && a.grantedBy !== "ED-ETL" ? nameOf(a.grantedBy) : null,
        grantedAt: a.createdAt,
      }))
    : null;

  return (
    <InstitutionEditSections
      code={code}
      name={INSTITUTIONS[code]}
      scholarCount={scholarCount}
      access={access}
      accessReadOnly={session.isContentEditor === true}
      actorCwid={session.cwid}
      // A comms steward or content editor with no grant edits at curator parity.
      actorRole={session.isSuperuser ? "superuser" : role === "none" ? "curator" : role}
      orgUnitsNavVisible={consoleTabs.units}
      orcidCoverageVisible={consoleTabs.orcidCoverage}
    />
  );
}
