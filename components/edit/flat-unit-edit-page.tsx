/**
 * The console page of a grant-only unit: an institution (`/edit/institution/
 * [code]`, an ED primary-organization code) or a Cornell college
 * (`/edit/college/[code]`). Neither has a unit row, so this is a bespoke page
 * on the shared `UnitEditSections` shell, like `/edit/core/[coreId]`.
 *
 * Authorization mirrors the unit editor routes: no session → SAML redirect;
 * superuser / comms steward / content editor / Owner or Curator of this unit →
 * render; anyone else → a logged 403. A code the catalog does not name (or a
 * college that folds into another, or `NONE`) → 404. The home institution is
 * not in the catalog (an administrator over every WCM scholar is the comms
 * steward role), so it has no page.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { FlatUnitEditSections, type FlatUnitKind } from "@/components/edit/flat-unit-edit-sections";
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
import { isCornellDirectoryMembersEnabled } from "@/lib/edit/cornell-directory-flag";
import {
  CORNELL_COLLEGES,
  INSTITUTIONS,
  ITHACA_INSTITUTION_CODE,
  collegeCodesFor,
  isGrantableCollege,
} from "@/lib/institutions";
import type { Prisma } from "@/lib/generated/prisma/client";

/** The rows the Profiles roster lists for the unit, so the count is the
 *  number the link opens. Cornell Ithaca rows are `external`. */
function peopleWhere(kind: FlatUnitKind, code: string): Prisma.ScholarWhereInput {
  return kind === "college"
    ? {
        deletedAt: null,
        campus: "ithaca",
        status: "external",
        primaryOrgCode: ITHACA_INSTITUTION_CODE,
        collegeCode: { in: collegeCodesFor([code]) },
      }
    : {
        deletedAt: null,
        primaryOrgCode: code,
        OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
      };
}

export async function FlatUnitEditPage({ kind, rawCode }: { kind: FlatUnitKind; rawCode: string }) {
  const code = decodeURIComponent(rawCode);
  const path = `/edit/${kind}/${encodeURIComponent(code)}`;

  const session = await getEffectiveEditSession();
  if (!session) redirect(`/api/auth/saml/login?return=${path}`);
  if (kind === "college" ? !isGrantableCollege(code) : !Object.hasOwn(INSTITUTIONS, code))
    notFound();

  const role = await getFlatUnitRole(session, kind, code, db.read as unknown as CoreOwnerLookup);
  const authz = canEditUnit(session, role);
  if (!authz.ok) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: code,
      path,
      reason: authz.reason,
      targetEntityType: kind,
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
          where: { entityType: kind, entityId: code },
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
    db.read.scholar.count({ where: peopleWhere(kind, code) }),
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
      console.warn(`edit ${kind} page: ED name lookup failed`, err);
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
    <FlatUnitEditSections
      kind={kind}
      code={code}
      name={kind === "college" ? CORNELL_COLLEGES[code] : INSTITUTIONS[code]}
      scholarCount={scholarCount}
      access={access}
      accessReadOnly={session.isContentEditor === true}
      actorCwid={session.cwid}
      // A comms steward or content editor with no grant edits at curator parity.
      actorRole={session.isSuperuser ? "superuser" : role === "none" ? "curator" : role}
      orgUnitsNavVisible={consoleTabs.units}
      orcidCoverageVisible={consoleTabs.orcidCoverage}
      // NetID grants: superusers and comms stewards only (Paul, 2026-12-16).
      cornellGrantable={
        process.env.ITHACA_LOGIN === "on" &&
        isCornellDirectoryMembersEnabled() &&
        (session.isSuperuser || session.isCommsSteward === true)
      }
    />
  );
}
