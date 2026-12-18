/**
 * "View as" impersonation — assumable-target search (#637,
 * impersonation-spec.md §6/§7/§8, R1/R2).
 *
 * `GET /api/impersonation/candidates?kind=&q=` powers the switcher popover
 * (`components/site/impersonation-switcher.tsx`): the superuser searches by name
 * or CWID, optionally filtered by **unit-kind** chip
 * (All · Department · Division · Center · Core · Scholar), and gets back rows
 * `{ cwid, preferredName, slug, role, unitKind, unit }` to "View as".
 *
 * Two security properties live in this query so the UI is never the boundary:
 *   R1 — gate the whole route on `IMPERSONATION_ENABLED` (404 when off) and on
 *        `canImpersonate(REAL session.cwid)` (403). The real cwid, never an
 *        effective one (threat T1).
 *   R2 — PRE-FILTER OUT any candidate who is themselves a superuser. We never
 *        return a target the actor would be rejected for at `POST` time
 *        (down-only escalation guard); the switcher should not even offer them.
 *
 * Role/unit labels follow the real RBAC model (ADR-005 Amendment 1 / #540,
 * widened for cores-as-org-units): a candidate's `role` (`owner`/`curator`) and
 * `unitKind` (`department`/`division`/`center`/`core`) come from their
 * most-privileged `unit_admin` grant (`pickDisplayGrant`, shared with the probe
 * so both classify identically); `unit` is that administered unit's display
 * name. A CWID with no grant is a `scholar` (`unitKind: null`, `unit`: home
 * department for context). The query is bounded (≤50 rows, `q`-filtered) so the
 * per-candidate superuser pre-filter and the unit-name lookups stay small.
 *
 * **Directory name search (global roles).** A global-role holder
 * (`lib/auth/global-roles.ts`: honors_curator, data_sharing_viewer,
 * development, content_editor, core_director, observer) usually has no Scholar
 * row, and the LDAP groups behind those roles cannot be enumerated, so none of
 * the table-backed passes can surface them. For a NAME query (`q` of 2+ chars
 * with no digit) the route also searches ED by name
 * (`searchDirectoryPeopleByName`, the same app-runtime LDAP read that backs
 * `GET /api/directory/people`), capped at {@link ED_SEARCH_LIMIT} hits, and
 * checks each hit with the existing predicates: a unit-admin grant (fed into
 * the unit-admin pass), the steward allowlist (fed into the steward pass), or
 * `resolveGlobalRole` (the global-role pass, `all` view only). The `POST`
 * target check stays the authority; this only decides what is OFFERED. Every
 * directory step is fail-soft and time-boxed ({@link ED_TIMEOUT_MS}): an
 * unreachable or slow directory returns exactly the table-backed results.
 *
 * Node runtime by construction: `isSuperuser` (`lib/auth/superuser.ts`) runs a
 * live LDAPS query and Prisma is server-only.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getSession } from "@/lib/auth/session-server";
import { canImpersonate } from "@/lib/auth/effective-identity";
import { superusersAmong } from "@/lib/auth/superuser";
import { listCommsStewardCwids } from "@/lib/auth/comms-steward";
import { resolveGlobalRole, type GlobalRole } from "@/lib/auth/global-roles";
import { directoryDisplayName } from "@/lib/edit/directory-names";
import {
  fetchDirectoryPeopleByCwid,
  searchDirectoryPeopleByName,
  type DirectoryPerson,
} from "@/lib/sources/ldap";
import {
  pickDisplayGrant,
  summarizeUnitAdminGrants,
  type ImpersonationUnitKind,
} from "@/lib/edit/impersonation-display";
import { buildScholarNameClauses } from "@/lib/api/scholar-name-search";
import { db } from "@/lib/db";
import { CORNELL_COLLEGES, INSTITUTIONS } from "@/lib/institutions";

export const dynamic = "force-dynamic";

/** Max rows returned — keeps the per-candidate superuser pre-filter bounded. */
const CANDIDATE_LIMIT = 50;

/** ED name-search hits checked per request. Each unmatched hit costs one
 *  `resolveGlobalRole` (a handful of parallel LDAP compares), so keep it small. */
const ED_SEARCH_LIMIT = 6;

/** Budget for each directory step (the search, then the role checks). */
const ED_TIMEOUT_MS = 2_500;

/** A name query (vs. a CWID): 2+ chars and no digit. A digit-free CWID still
 *  works — ED's name filter also matches an exact CWID. */
function isNameQuery(q: string): boolean {
  return q.length >= 2 && !/\d/.test(q);
}

/** Resolve `promise`, or `fallback` after `ms` / on rejection. Never throws. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** The unit-kind filter (spec §8). `unit` = any org-unit owner/curator — the
 *  switcher's "Org unit roles" tab; the per-kind values stay accepted. */
type KindFilter = ImpersonationUnitKind | "unit" | "scholar" | "all";

/** One assumable target (spec §7). */
interface Candidate {
  cwid: string;
  preferredName: string;
  /** `null` for a comms_steward with no Scholar profile of their own (dwd2001). */
  slug: string | null;
  /** Most-privileged `UnitAdmin` role (owner > curator), else `scholar`; or
   *  `comms_steward` for a Method-Family steward with no scholar/unit role; or
   *  a global role for a profile-less holder found by directory name search; or
   *  `proxy` for a profile-less proxy editor (`scholar_proxy`). */
  role: "owner" | "curator" | "scholar" | "comms_steward" | "proxy" | GlobalRole;
  /** The administered unit's kind, or `null` for a plain scholar / steward. */
  unitKind: ImpersonationUnitKind | null;
  /** Administered unit display name (owner/curator) or home unit (scholar). */
  unit: string | null;
}

function parseKind(value: string | null): KindFilter {
  return value === "department" ||
    value === "division" ||
    value === "center" ||
    value === "core" ||
    value === "institution" ||
    value === "college" ||
    value === "scholar" ||
    value === "unit"
    ? value
    : "all";
}

function impersonationEnabled(): boolean {
  return process.env.IMPERSONATION_ENABLED === "true";
}

/**
 * Batch-resolve unit `code -> name` for one kind. The `find` thunk keeps the
 * concrete Prisma delegate at each call site (no generic-delegate typing); an
 * empty code set short-circuits with no query. Fail-soft to an empty map.
 */
async function unitNameMap(
  find: (codes: string[]) => Promise<Array<{ code: string; name: string }>>,
  codes: Set<string>,
): Promise<Map<string, string>> {
  if (codes.size === 0) return new Map();
  const rows = await find([...codes]).catch(() => [] as Array<{ code: string; name: string }>);
  return new Map(rows.map((r) => [r.code, r.name]));
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!impersonationEnabled()) {
    return new NextResponse(null, { status: 404 });
  }

  const session = await getSession();
  if (!session) return new NextResponse(null, { status: 401 });

  // R1 — initiator gate on the REAL cwid (the effective cwid is irrelevant to
  // who may search for targets; threat T1).
  if (!(await canImpersonate(session.cwid))) {
    return NextResponse.json({ ok: false, error: "not_superuser" }, { status: 403 });
  }

  const { searchParams } = request.nextUrl;
  const q = (searchParams.get("q") ?? "").trim();
  const kindFilter = parseKind(searchParams.get("kind"));

  // Directory name search — started now so it overlaps the table queries below.
  // Fail-soft + time-boxed: no directory means no extra hits, never an error.
  const edSearch: Promise<DirectoryPerson[]> = isNameQuery(q)
    ? within(searchDirectoryPeopleByName(q, ED_SEARCH_LIMIT), ED_TIMEOUT_MS, [])
    : Promise.resolve([]);

  // A unit filter ("Org unit roles", or one kind) narrows the scholar page to
  // grant holders IN the query, before `take`. Filtering only in memory after a
  // 50-row alphabetical page dropped every grant holder past row 50 — "Org unit
  // roles" with a short query came back near-empty. The in-memory check below
  // still applies (it filters on the TOP grant's kind, a subset of this).
  const unitScope =
    kindFilter === "all" || kindFilter === "scholar"
      ? null
      : await db.read.unitAdmin
          .findMany({
            where: {
              entityType:
                kindFilter === "unit"
                  ? { in: ["department", "division", "center", "core", "institution", "college"] }
                  : kindFilter,
            },
            select: { cwid: true },
            distinct: ["cwid"],
          })
          .then((rows) => rows.map((r) => r.cwid))
          .catch(() => [] as string[]);

  // Candidate scholars: non-departed, name/cwid search — the query is tokenized
  // on whitespace and AND'd (`buildScholarNameClauses`), so "First Last" matches
  // regardless of a stored middle name; still `contains`, case-insensitive by the
  // column's MariaDB collation. Over-fetch is unnecessary — the role/unit labels
  // and the superuser pre-filter both run in memory over this bounded page.
  const rows = await db.read.scholar
    .findMany({
      where: {
        deletedAt: null,
        ...(unitScope ? { cwid: { in: unitScope } } : {}),
        ...(q ? { AND: buildScholarNameClauses(q) } : {}),
      },
      select: {
        cwid: true,
        preferredName: true,
        slug: true,
        department: { select: { name: true } },
        division: { select: { name: true } },
      },
      orderBy: [{ preferredName: "asc" }, { cwid: "asc" }],
      take: CANDIDATE_LIMIT,
    })
    .catch(() => [] as Array<{
      cwid: string;
      preferredName: string;
      slug: string;
      department: { name: string } | null;
      division: { name: string } | null;
    }>);

  // Most-privileged unit grant per candidate, classified by the SAME rule the
  // probe uses (`pickDisplayGrant`: owner > curator, ties by unit-kind rank).
  // One `findMany` over the page's CWIDs, reduced in memory. A CWID with no
  // grant stays a `scholar` — exactly what they can do.
  const cwids = rows.map((r) => r.cwid);
  const grants =
    cwids.length === 0
      ? []
      : await db.read.unitAdmin
          .findMany({
            where: { cwid: { in: cwids } },
            select: { cwid: true, role: true, entityType: true, entityId: true },
          })
          .catch(
            () =>
              [] as Array<{
                cwid: string;
                role: "owner" | "curator";
                entityType: string;
                entityId: string;
              }>,
          );

  const grantsByCwid = new Map<
    string,
    Array<{ role: "owner" | "curator"; entityType: string; entityId: string }>
  >();
  for (const g of grants) {
    const list = grantsByCwid.get(g.cwid);
    if (list) list.push(g);
    else grantsByCwid.set(g.cwid, [g]);
  }
  const topByCwid = new Map<string, ReturnType<typeof pickDisplayGrant>>();
  for (const [cwid, list] of grantsByCwid) topByCwid.set(cwid, pickDisplayGrant(list));

  // Resolve the administered unit's display name, one batched query per kind.
  const codesByKind: Record<ImpersonationUnitKind, Set<string>> = {
    department: new Set(),
    division: new Set(),
    center: new Set(),
    core: new Set(),
    institution: new Set(),
    college: new Set(),
  };
  for (const top of topByCwid.values()) {
    if (top) codesByKind[top.entityType].add(top.entityId);
  }
  const [deptNames, divNames, centerNames, coreNames] = await Promise.all([
    unitNameMap(
      (codes) =>
        db.read.department.findMany({
          where: { code: { in: codes } },
          select: { code: true, name: true },
        }),
      codesByKind.department,
    ),
    unitNameMap(
      (codes) =>
        db.read.division.findMany({
          where: { code: { in: codes } },
          select: { code: true, name: true },
        }),
      codesByKind.division,
    ),
    unitNameMap(
      (codes) =>
        db.read.center.findMany({
          where: { code: { in: codes } },
          select: { code: true, name: true },
        }),
      codesByKind.center,
    ),
    // `Core`'s PK is `id`, not `code` — remapped to the shared `{code, name}` shape.
    unitNameMap(
      (codes) =>
        db.read.core
          .findMany({ where: { id: { in: codes } }, select: { id: true, name: true } })
          .then((rows) => rows.map((r) => ({ code: r.id, name: r.name }))),
      codesByKind.core,
    ),
  ]);
  const nameMaps: Record<ImpersonationUnitKind, Map<string, string>> = {
    department: deptNames,
    division: divNames,
    center: centerNames,
    core: coreNames,
    // No table — the static catalog (lib/institutions.ts) names every code.
    institution: new Map(Object.entries(INSTITUTIONS)),
    college: new Map(Object.entries(CORNELL_COLLEGES)),
  };

  // R2 pre-filter — drop any candidate who is themselves a superuser. The check
  // is the same live LDAPS `isSuperuser` the `POST` guard uses, so the switcher
  // never offers a target that `assertImpersonable` would reject. One LDAPS
  // connection for the whole page (`superusersAmong`). A directory failure lists
  // the candidate, as `isSuperuser` always did; the POST guard still refuses.
  const superusers = await superusersAmong(rows.map((r) => r.cwid));

  const candidates: Candidate[] = [];
  rows.forEach((r) => {
    if (superusers.has(r.cwid)) return; // R2 — not assumable
    const top = topByCwid.get(r.cwid) ?? null;
    const role: Candidate["role"] = top?.role ?? "scholar";
    const unitKind = top?.entityType ?? null;
    const homeUnit = r.department?.name ?? r.division?.name ?? null;
    const unit = top ? (nameMaps[top.entityType].get(top.entityId) ?? homeUnit) : homeUnit;
    // Unit-kind filter: a kind matches the administered kind; `unit` matches any
    // administered kind; `scholar` matches an ungranted scholar; `all` passes everything.
    if (kindFilter === "unit") {
      if (unitKind === null) return;
    } else if (kindFilter !== "all") {
      if (kindFilter === "scholar" ? role !== "scholar" : unitKind !== kindFilter) return;
    }
    candidates.push({ cwid: r.cwid, preferredName: r.preferredName, slug: r.slug, role, unitKind, unit });
  });

  // comms_steward candidates (role-aware-navigation-entry-points-spec.md): a
  // steward (e.g. dwd2001) is a global Method-Family role, NOT a scholar — they
  // may have no `Scholar` row at all — so the query above never surfaces them.
  // Append the enumerable stewards (the allowlist; see `listCommsStewardCwids`)
  // here. Only under the `all` view — a steward is not a department/division/
  // center/scholar, so the unit-kind chips correctly exclude them. Each still
  // passes the R2 down-only guard (superusers dropped) and the `q` filter.
  // ED hits keyed by lowercased CWID → display name. Lets the steward and
  // unit-admin passes match a person by their directory name when our own
  // tables only hold the bare CWID.
  const edHits = await edSearch;
  const edNameByCwid = new Map<string, string>();
  for (const p of edHits) {
    edNameByCwid.set(p.cwid.toLowerCase(), directoryDisplayName(p) ?? p.name);
  }

  if (kindFilter === "all") {
    const emitted = new Set(candidates.map((c) => c.cwid.toLowerCase()));
    const stewardCwids = listCommsStewardCwids().filter((c) => !emitted.has(c));
    if (stewardCwids.length > 0) {
      // Resolve a display name/slug from a Scholar row when one exists; a steward
      // without a profile (the common case) takes their name from the ED-name
      // bridge (`steward_directory`, comms-steward-profile-editing-spec.md §5),
      // and shows the bare CWID only when neither has it.
      const [profiles, stewardNames] = await Promise.all([
        db.read.scholar
          .findMany({
            where: { cwid: { in: stewardCwids }, deletedAt: null },
            select: { cwid: true, preferredName: true, slug: true },
          })
          .catch(() => [] as Array<{ cwid: string; preferredName: string; slug: string }>),
        db.read.stewardDirectory
          .findMany({
            where: { cwid: { in: stewardCwids } },
            select: { cwid: true, displayName: true },
          })
          .catch(() => [] as Array<{ cwid: string; displayName: string }>),
      ]);
      const profileByCwid = new Map(profiles.map((p) => [p.cwid.toLowerCase(), p]));
      const nameByCwid = new Map(stewardNames.map((n) => [n.cwid.toLowerCase(), n.displayName]));
      // R2 — exclude any steward who is themselves a superuser, as the scholar pass.
      const stewardSuperusers = await superusersAmong(stewardCwids);
      const qLower = q.toLowerCase();
      stewardCwids.forEach((cwid) => {
        if (stewardSuperusers.has(cwid)) return; // R2 — not assumable
        const profile = profileByCwid.get(cwid);
        const preferredName =
          profile?.preferredName ?? nameByCwid.get(cwid) ?? edNameByCwid.get(cwid) ?? cwid;
        // `q` matches the CWID or the resolved name (the scholar pass already
        // applied `q` server-side; mirror it for the steward set in memory), or
        // the directory name search returned them.
        if (
          qLower &&
          !cwid.includes(qLower) &&
          !preferredName.toLowerCase().includes(qLower) &&
          !edNameByCwid.has(cwid)
        ) {
          return;
        }
        candidates.push({
          cwid: profile?.cwid ?? cwid,
          preferredName,
          slug: profile?.slug ?? null,
          role: "comms_steward",
          unitKind: null,
          unit: null,
        });
      });
    }
  }

  // Unit-admin candidates with NO `Scholar` row (#540 / Amendment 4 grants). An
  // org-unit Owner/Curator is very often administrative staff rather than
  // faculty, so the scholar query above cannot see them at all — the same
  // profile-less shape the steward pass handles, and the reason a real prod
  // curator was unfindable in the switcher. Omitting them hid exactly the
  // identity a superuser most needs to preview: the person who filed the ticket.
  //
  // Unlike the steward pass this runs under EVERY chip, not just `all` — a unit
  // admin genuinely has a `unitKind`, so "Department" must list department
  // admins whether or not they happen to hold a profile. Each still passes R2
  // (superusers dropped, fail-closed) and the `q` filter.
  {
    const emitted = new Set(candidates.map((c) => c.cwid.toLowerCase()));
    // ponytail: one bounded scan — `q`-filtered in SQL and capped at 4× the page
    // so someone holding several grants still fits. If a real search ever
    // truncates, raise the multiplier; a cursor would be machinery for a
    // ≤50-row popover.
    // `entityType` widens to `string` here on purpose — `pickDisplayGrant` takes
    // it as such and filters the non-unit kinds out itself, so the route never
    // re-encodes which `EntityType`s are org units.
    const adminRows: Array<{
      cwid: string;
      granteeName: string | null;
      entityType: string;
      entityId: string;
      role: "owner" | "curator";
    }> = await db.read.unitAdmin
      .findMany({
        where: q
          ? {
              OR: [
                { cwid: { contains: q } },
                { granteeName: { contains: q } },
                // A grant whose `granteeName` was never filled (#443) is still
                // found by the holder's directory name.
                ...(edNameByCwid.size > 0 ? [{ cwid: { in: [...edNameByCwid.keys()] } }] : []),
              ],
            }
          : {},
        select: { cwid: true, granteeName: true, entityType: true, entityId: true, role: true },
        take: CANDIDATE_LIMIT * 4,
      })
      .catch(() => []);

    // One subject per person, classified by the SAME `pickDisplayGrant` the
    // scholar pass and the probe use, so an admin gets an identical role/unit
    // label on whichever path surfaces them. Drops anyone the scholar pass
    // already emitted.
    const subjects = summarizeUnitAdminGrants(adminRows, emitted).filter((s) => s.top !== null);

    if (subjects.length > 0) {
      const adminCwids = subjects.map((s) => s.cwid.toLowerCase());
      // A grant-holder MAY still have a profile that fell outside the scholar
      // page's 50 rows; resolve it so they get their real name + slug rather
      // than a degraded duplicate (mirrors the steward pass's `profiles` read).
      const [profiles, adminSuperusers] = await Promise.all([
        db.read.scholar
          .findMany({
            where: { cwid: { in: adminCwids }, deletedAt: null },
            select: { cwid: true, preferredName: true, slug: true },
          })
          .catch(() => [] as Array<{ cwid: string; preferredName: string; slug: string }>),
        // R2 — same superuser pre-filter as both passes above.
        superusersAmong(adminCwids),
      ]);
      const profileByCwid = new Map(profiles.map((p) => [p.cwid.toLowerCase(), p]));

      // Unit display names for any code the scholar pass didn't already resolve.
      const extraCodes: Record<ImpersonationUnitKind, Set<string>> = {
        department: new Set(),
        division: new Set(),
        center: new Set(),
        core: new Set(),
        institution: new Set(), // already fully named in `nameMaps` — nothing to fetch
        college: new Set(), // likewise
      };
      for (const s of subjects) {
        const top = s.top!; // non-null: filtered above
        if (!nameMaps[top.entityType].has(top.entityId)) {
          extraCodes[top.entityType].add(top.entityId);
        }
      }
      const [xDept, xDiv, xCenter, xCore] = await Promise.all([
        unitNameMap(
          (codes) =>
            db.read.department.findMany({
              where: { code: { in: codes } },
              select: { code: true, name: true },
            }),
          extraCodes.department,
        ),
        unitNameMap(
          (codes) =>
            db.read.division.findMany({
              where: { code: { in: codes } },
              select: { code: true, name: true },
            }),
          extraCodes.division,
        ),
        unitNameMap(
          (codes) =>
            db.read.center.findMany({
              where: { code: { in: codes } },
              select: { code: true, name: true },
            }),
          extraCodes.center,
        ),
        unitNameMap(
          (codes) =>
            db.read.core
              .findMany({ where: { id: { in: codes } }, select: { id: true, name: true } })
              .then((rows) => rows.map((r) => ({ code: r.id, name: r.name }))),
          extraCodes.core,
        ),
      ]);
      for (const [code, name] of xDept) nameMaps.department.set(code, name);
      for (const [code, name] of xDiv) nameMaps.division.set(code, name);
      for (const [code, name] of xCenter) nameMaps.center.set(code, name);
      for (const [code, name] of xCore) nameMaps.core.set(code, name);

      subjects.forEach((s, i) => {
        if (adminSuperusers.has(adminCwids[i])) return; // R2 — not assumable
        const top = s.top!; // non-null: filtered above
        if (kindFilter !== "all" && (kindFilter === "scholar" || top.entityType !== kindFilter)) {
          return;
        }
        const profile = profileByCwid.get(s.cwid.toLowerCase());
        candidates.push({
          cwid: profile?.cwid ?? s.cwid,
          // `granteeName` is populated by the ed-admins pull (the app runtime
          // cannot reach LDAP, #443); a grant predating that shows the bare CWID,
          // which the `q` filter still matches — degraded, never missing.
          preferredName:
            profile?.preferredName ??
            s.granteeName ??
            edNameByCwid.get(s.cwid.toLowerCase()) ??
            s.cwid,
          slug: profile?.slug ?? null,
          role: top.role,
          unitKind: top.entityType,
          unit: nameMaps[top.entityType].get(top.entityId) ?? null,
        });
      });
    }
  }

  // Global-role holders found by directory name (see the module docblock). Only
  // under `all` — a global role has no unit kind. Only directory hits nothing
  // above emitted and with no Scholar row (a scholar is already assumable and
  // found by the scholar pass), so the per-CWID role checks stay few.
  if (kindFilter === "all" && edNameByCwid.size > 0) {
    const emitted = new Set(candidates.map((c) => c.cwid.toLowerCase()));
    const pending = [...edNameByCwid.keys()].filter((c) => !emitted.has(c));
    if (pending.length > 0) {
      const withProfile = await db.read.scholar
        .findMany({
          where: { cwid: { in: pending }, deletedAt: null },
          select: { cwid: true },
        })
        .then((rows) => new Set(rows.map((r) => r.cwid.toLowerCase())))
        // Unknown profile state: treat as profile-less and let the role check decide.
        .catch(() => new Set<string>());
      const profileless = pending.filter((c) => !withProfile.has(c));
      const [roles, globalSuperusers] = await Promise.all([
        within(
          // The REAL caller: an observer or content editor is not told who
          // holds a sensitive role (`resolveGlobalRole`).
          Promise.all(
            profileless.map((c) =>
              resolveGlobalRole(c, { viewerCwid: session.cwid }).catch(() => null),
            ),
          ),
          ED_TIMEOUT_MS,
          profileless.map(() => null),
        ),
        // R2 — same superuser pre-filter as every pass above.
        within(superusersAmong(profileless), ED_TIMEOUT_MS, null),
      ]);
      // An unanswered superuser check fails closed: offer nobody.
      if (globalSuperusers) {
        profileless.forEach((cwid, i) => {
          const role = roles[i];
          if (!role || globalSuperusers.has(cwid)) return;
          candidates.push({
            cwid,
            preferredName: edNameByCwid.get(cwid) ?? cwid,
            slug: null,
            role,
            unitKind: null,
            unit: null,
          });
        });
      }
    }
  }

  // Proxy editors with no Scholar row and no other role (`scholar_proxy`). The
  // POST gate accepts them (#3388), so the switcher must be able to find them:
  // by directory name (the ED hits above) or by exact CWID. Same R2 superuser
  // pre-filter, failing closed. Names come from the directory, never the CWID
  // alone, unless the lookup fails.
  if (kindFilter === "all") {
    const emitted = new Set(candidates.map((c) => c.cwid.toLowerCase()));
    const probe = [...edNameByCwid.keys()];
    if (q && !isNameQuery(q) && !/\s/.test(q)) probe.push(q.toLowerCase());
    const pending = [...new Set(probe)].filter((c) => !emitted.has(c));
    if (pending.length > 0) {
      const proxyCwids = await db.read.scholarProxy
        .findMany({
          where: { proxyCwid: { in: pending } },
          select: { proxyCwid: true },
          distinct: ["proxyCwid"],
        })
        .then((rows) => rows.map((r) => r.proxyCwid.toLowerCase()))
        .catch(() => [] as string[]);
      if (proxyCwids.length > 0) {
        const unnamed = proxyCwids.filter((c) => !edNameByCwid.has(c));
        const [hydrated, proxySuperusers] = await Promise.all([
          within(fetchDirectoryPeopleByCwid(unnamed), ED_TIMEOUT_MS, [] as DirectoryPerson[]),
          within(superusersAmong(proxyCwids), ED_TIMEOUT_MS, null),
        ]);
        for (const p of hydrated) {
          edNameByCwid.set(p.cwid.toLowerCase(), directoryDisplayName(p) ?? p.name);
        }
        if (proxySuperusers) {
          for (const cwid of proxyCwids) {
            if (proxySuperusers.has(cwid)) continue;
            candidates.push({
              cwid,
              preferredName: edNameByCwid.get(cwid) ?? cwid,
              slug: null,
              role: "proxy",
              unitKind: null,
              unit: null,
            });
          }
        }
      }
    }
  }

  return NextResponse.json(candidates.slice(0, CANDIDATE_LIMIT), {
    headers: { "cache-control": "no-store" },
  });
}
