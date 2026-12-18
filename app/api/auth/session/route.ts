import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session-server";
import { clearedSignedInHint, signedInHintFor, type SessionData } from "@/lib/auth/session";
import { isContentEditor } from "@/lib/auth/content-editor";
import { isObserver } from "@/lib/auth/observer";
import { isSuperuser } from "@/lib/auth/superuser";
import { isDeveloper } from "@/lib/auth/development";
import { isCommsSteward } from "@/lib/auth/comms-steward";
import { isCommunications } from "@/lib/auth/communications";
import { isMatchaPurposesEnabled, isMatchaUnitAdminsEnabled } from "@/lib/edit/matcha-purposes";
import { buildConsoleLinks, type ConsoleLink } from "@/lib/auth/console-links";
import { impersonationActive } from "@/lib/auth/effective-identity";
import { resolveGlobalRole, type GlobalRole } from "@/lib/auth/global-roles";
import {
  pickDisplayGrant,
  resolveImpersonationDisplay,
  type ImpersonationUnitKind,
} from "@/lib/edit/impersonation-display";
import { isCoreDirector } from "@/lib/auth/core-director";
import { isHonorsCurator } from "@/lib/auth/honors-curator";
import { isDataSharingViewer } from "@/lib/auth/data-sharing-viewer";
import { isResearchSecurityViewer } from "@/lib/auth/research-security-viewer";
import { isProgramRosterEditor } from "@/lib/auth/program-roster-editor";
import { isCoiOffice } from "@/lib/auth/coi-office";
import { composeEditSession } from "@/lib/auth/superuser";
import { consoleHome, loadConsoleGrants } from "@/lib/edit/console-tabs.server";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { db } from "@/lib/db";
import { fetchDirectoryPeopleByCwid } from "@/lib/sources/ldap";

/**
 * GET /api/auth/session — the header's client-side auth probe (#356 Phase 5,
 * extended for "View as" impersonation #637 §6/§7).
 *
 * The site header is rendered on every public surface, but those surfaces are
 * served by CloudFront's *cacheable* default behavior, which strips the Cookie
 * header before it reaches the origin (cdk/lib/edge-stack.ts: the cache spec's
 * "single most important knob"). So a server-rendered header on a public page
 * never sees the session cookie and always shows "Sign in", even for a
 * signed-in user.
 *
 * This route lives under `/api/auth/*`, one of the few CloudFront behaviors
 * that forwards cookies (CachingDisabled + AllViewer), so it CAN read the
 * session. `HeaderAuthSlot` fetches it client-side to render the real auth
 * state. Returns only what the header shows (auth flag + the scholar's public
 * slug/name) -- no PII, no session internals.
 *
 * **Impersonation (#637).** The amber banner and the switcher are also
 * client-probed (T6 — they must survive CloudFront-cached public pages, so a
 * server-only banner would vanish). This probe therefore also reports:
 *   - `impersonating` — the *live* overlay's target (name/slug/role/unit +
 *     `startedAt`), or `null`. Resolved from the EFFECTIVE seam so a stale
 *     (past-TTL) or flag-off overlay reads as `null`, exactly as the server
 *     treats it (spec §2 read-time expiry, E1/E5). The banner reads this; when
 *     null it renders nothing.
 *   - `canImpersonate` — whether the REAL signed-in CWID may *start*
 *     impersonating (`isSuperuser(session.cwid)`, R1, against the real cwid
 *     never the effective one). Gates the switcher entry. Always `false` when
 *     the feature flag is off, so the switcher stays hidden when dark.
 *   - `consoleLinks` — the ordered, role-aware `/edit` console entry points the
 *     viewer is entitled to (`lib/auth/console-links.ts`,
 *     role-aware-navigation-entry-points-spec.md). The account-menu renders them
 *     verbatim under one "Manage" section, so a non-superuser steward or unit
 *     admin finally has a clickable path into the console (replacing the old
 *     superuser-only `canBrowseProfiles` flag). Computed against the REAL cwid;
 *     `[]` for a plain scholar.
 *   - `displayName` — a fallback name for the account-menu trigger when `scholar`
 *     is `null` (a profile-less comms_steward or unit admin, e.g. dwd2001), read
 *     from `stewardDirectory` by the REAL cwid. `null` when there is no
 *     `Scholar` row AND no directory entry, or `scholar` was found (the trigger
 *     then prefers `scholar.preferredName`, per `account-menu.tsx`). This is
 *     display-only — it never stands in for a `Scholar` row, so the Edit/View-
 *     profile rows stay gated on `scholar` alone.
 */
export const dynamic = "force-dynamic";

type ScholarLite = { slug: string; preferredName: string };

type ImpersonatingBlock = {
  targetCwid: string;
  targetName: string;
  /** The target's public profile slug; absent when they have no Scholar row. */
  targetSlug?: string;
  role: "owner" | "curator" | "scholar" | "comms_steward" | "proxy" | GlobalRole;
  unitKind: ImpersonationUnitKind | null;
  unit: string | null;
  startedAt: number;
};

/** ED display name for a profile-less cwid (no Scholar / steward_directory row). One LDAPS
 *  search, only on that fallback path; fail-soft to null so the caller shows the cwid. */
async function directoryName(cwid: string): Promise<string | null> {
  const [person] = await fetchDirectoryPeopleByCwid([cwid]).catch(() => []);
  if (!person) return null;
  const full = [person.firstName, person.lastName].filter(Boolean).join(" ");
  return full || person.name || null;
}

/**
 * Mirror this answer onto the signed-in hint (`lib/auth/session.ts`): set it
 * for a valid session, clear it otherwise, so a browser holding a stale hint
 * (an idled-out session) stops probing. The hint grants nothing and is never
 * read server-side. Fail-soft: without session config there is no session to
 * mirror, and the probe answer must still go out.
 */
function withSignedInHint(res: NextResponse, session: SessionData | null): NextResponse {
  try {
    const hint = session ? signedInHintFor(session) : clearedSignedInHint();
    res.cookies.set(hint.name, hint.value, hint.options);
  } catch {
    /* misconfigured session secret: no hint */
  }
  return res;
}

/**
 * Every role verdict + the console rows for ONE cwid. Run for the real
 * signed-in cwid, and again for the View-as target so the account menu shows
 * exactly what the target sees (never the impersonator's admin rows).
 */
async function resolveRoles(cwid: string) {
  // External Affairs Communications opens Matcha only while MATCHA_PURPOSES is on (no registry
  // read otherwise). Started first so it runs alongside the lookups below.
  const communicationsP = isMatchaPurposesEnabled()
    ? isCommunications(cwid)
    : Promise.resolve(false);
  const coreDirectorP = isCoreDirector(cwid).catch(() => false);
  // CONSOLE_OWN_TABS — the "Admin console" row for EVERY console role holder
  // needs the roles this probe never read before. Started now so they run
  // alongside the lookups below; skipped entirely with the flag off.
  const ownTabs = process.env.CONSOLE_OWN_TABS === "on";
  const narrowRolesP = ownTabs
    ? Promise.all(
        [isHonorsCurator, isDataSharingViewer, isResearchSecurityViewer, isProgramRosterEditor, isCoiOffice].map(
          (check) => check(cwid).catch(() => false),
        ),
      )
    : null;

  // Every role verdict, against the REAL cwid, resolved CONCURRENTLY. Each is a
  // fresh LDAPS connect + bind + search + compare (~230 ms, `lib/auth/ldap-group.ts`)
  // and React `cache()` does not dedupe inside a route handler, so awaiting them
  // one by one put up to six round trips on every signed-in page's header probe:
  // this route was half the prod ALB p99 tail (p90 1.8 s, 2026-10-13). A
  // superuser now pays for the lookups it ignores below, in parallel and at no
  // latency cost. All are fail-closed: a directory hiccup just hides a surface.
  const [superuser, developerRaw, contentEditorRaw, observer, commsStewardRaw, manageable, proxyFor] =
    await Promise.all([
      isSuperuser(cwid).catch(() => false),
      // isDeveloper is self-gated by DEVELOPMENT_ENABLED.
      isDeveloper(cwid).catch(() => false),
      isContentEditor(cwid).catch(() => false),
      isObserver(cwid).catch(() => false),
      // Flag-gated: no directory call when `COMMS_STEWARD_ENABLED` is off.
      isCommsSteward(cwid).catch(() => false),
      // A Cores director (flag-gated, fail-closed) manages every core.
      coreDirectorP
        .then((cd) => loadManageableUnits(cwid, db.read, { allCores: cd }))
        .catch(() => null),
      // Scholars this cwid serves as an assigned proxy (#779) — one indexed
      // lookup on `scholar_proxy.proxy_cwid`, then live scholar names.
      Promise.resolve()
        .then(() =>
          db.read.scholarProxy.findMany({
            where: { proxyCwid: cwid },
            select: { scholarCwid: true },
          }),
        )
        .then((rows) =>
          rows.length === 0
            ? []
            : db.read.scholar.findMany({
                where: { cwid: { in: rows.map((r) => r.scholarCwid) }, deletedAt: null },
                select: { cwid: true, preferredName: true },
                orderBy: { preferredName: "asc" },
              }),
        )
        .then((rows) => rows.map((r) => ({ cwid: r.cwid, name: r.preferredName })))
        .catch(() => []),
    ]);
  const communicationsRaw = await communicationsP;

  // GrantRecs Phase 4 — the top-nav "Researchers for funding" link is gated to the
  // same audience as the tool: a superuser OR a development-role member.
  const developer = !superuser && developerRaw;
  const canAccessFundingMatcher = superuser || developer;

  // R1 — only a superuser or a content editor (read-only "View as") may
  // initiate impersonation, AND the feature must be enabled. Observers may not
  // (Paul, 2026-12-09). The flag-off short-circuit
  // (mirrored from `impersonationActive`) keeps a dark deployment from
  // advertising the switcher entry.
  const featureEnabled = process.env.IMPERSONATION_ENABLED === "true";
  // A content editor's verdict also names the role in the account menu, so it
  // is resolved once here (never for a superuser, who outranks it).
  const contentEditor = !superuser && contentEditorRaw;
  const canImpersonate = featureEnabled && (superuser || contentEditor);
  // Names the role in the account menu (no longer implied by canImpersonate).
  const observerRole = !superuser && !contentEditor && observer;

  // Role-aware console entry points for the account-menu dropdown
  // (`lib/auth/console-links.ts`, role-aware-navigation-entry-points-spec.md).
  // A superuser collapses to the Profiles roster (its AdminSubnav fans out to
  // the rest) and ignores the steward / unit verdicts. A non-superuser's links
  // come from the roles they hold: comms steward and one indexed `unit_admin`
  // lookup. Fail-closed: a lookup error just drops that link.
  let consoleLinks: ConsoleLink[];
  if (superuser) {
    consoleLinks = buildConsoleLinks({
      isSuperuser: true,
      isCommsSteward: false,
      managesUnits: false,
      isDeveloper: false,
    });
  } else {
    // An observer or content editor gets the steward's console entry (their
    // steward-shaped read view).
    const commsSteward = commsStewardRaw || contentEditor || observer;
    const managesUnits = manageable !== null && manageable.total > 0;
    // One link to wherever this person's console work is (`consoleHome`, the
    // same answer `/edit` lands on). The grant reads run once, here, after the
    // role verdicts they depend on. Fail-closed: an error hides the row.
    let home: string | null | undefined;
    if (narrowRolesP) {
      const [hc, dsv, rsv, pre, coi] = await narrowRolesP;
      const editSession = composeEditSession(cwid, {
        isSuperuser: false,
        isCommsSteward: commsStewardRaw,
        isDeveloper: developerRaw,
        isCommunications: communicationsRaw,
        isHonorsCurator: hc,
        isDataSharingViewer: dsv,
        isResearchSecurityViewer: rsv,
        isProgramRosterEditor: pre,
        isCoiOffice: coi,
        isObserver: observer,
        isContentEditor: contentEditorRaw,
        isCoreDirector: await coreDirectorP,
      });
      const units = manageable
        ? [
            ...manageable.departments,
            ...manageable.divisions,
            ...manageable.centers,
            ...manageable.cores,
            ...manageable.institutions,
            ...manageable.colleges,
          ]
        : [];
      home = await loadConsoleGrants(editSession, db.read)
        .then((grants) => consoleHome(editSession, grants, units))
        .catch(() => null);
    }
    consoleLinks = buildConsoleLinks({
      home,
      isSuperuser: false,
      isCommsSteward: commsSteward,
      managesUnits,
      isDeveloper: developer,
      isCommunications: communicationsRaw,
      isMatchaUnitAdmin: managesUnits && isMatchaPurposesEnabled() && isMatchaUnitAdminsEnabled(),
      proxyFor,
    });
  }

  return { superuser, contentEditor, observerRole, canImpersonate, canAccessFundingMatcher, consoleLinks };
}

export async function GET(): Promise<NextResponse> {
  const session = await getSession().catch(() => null);
  const noStore = { "cache-control": "no-store" };

  if (!session) {
    const res = NextResponse.json(
      {
        authenticated: false,
        scholar: null,
        displayName: null,
        impersonating: null,
        canImpersonate: false,
        canAccessFundingMatcher: false,
        consoleLinks: [],
      },
      { headers: noStore },
    );
    return withSignedInHint(res, null);
  }

  // The real signed-in scholar (always the real `cwid`, never the effective
  // one — the banner's "You are <real>" line and the switcher gate both read
  // the human, per spec §2/§3).
  const scholar = await db.read.scholar
    .findUnique({
      where: { cwid: session.cwid },
      select: { slug: true, preferredName: true },
    })
    .catch(() => null);

  // A signed-in viewer with no `Scholar` row (a profile-less comms_steward,
  // e.g. dwd2001, or a unit admin) still deserves a real name in the header
  // trigger instead of the bare "Account" fallback. `stewardDirectory` is the
  // same ED-name bridge the impersonation-target branch below already reads
  // (comms-steward-profile-editing-spec.md §5); looked up by the REAL cwid,
  // same `.catch(() => null)` resilience as the scholar lookup above, and
  // skipped entirely once a real `scholar` row exists — this is a fallback,
  // never a second source of truth for the Edit/View-profile rows, which stay
  // keyed on `scholar` alone.
  const displayName = scholar
    ? null
    : (
        await db.read.stewardDirectory
          .findUnique({ where: { cwid: session.cwid }, select: { displayName: true } })
          .catch(() => null)
      )?.displayName ?? (await directoryName(session.cwid));

  // View as: the menu's console rows come from the TARGET's roles, so the
  // impersonator sees exactly the target's menu. The real cwid still decides who
  // the human is (identity, canImpersonate, read-only View as).
  const viewAsCwid =
    impersonationActive(session, Math.floor(Date.now() / 1000)) && session.impersonating
      ? session.impersonating.targetCwid
      : null;
  const [real, viewed] = await Promise.all([
    resolveRoles(session.cwid),
    viewAsCwid ? resolveRoles(viewAsCwid) : null,
  ]);
  const { superuser, contentEditor, observerRole, canImpersonate } = real;
  const { canAccessFundingMatcher, consoleLinks } = viewed ?? real;

  // The live overlay's target, if any. `impersonationActive` already folds in
  // the flag and the read-time TTL, so a stale or flag-off overlay yields null.
  let impersonating: ImpersonatingBlock | null = null;
  if (impersonationActive(session, Math.floor(Date.now() / 1000)) && session.impersonating) {
    const targetCwid = session.impersonating.targetCwid;
    const target = await db.read.scholar
      .findUnique({
        where: { cwid: targetCwid },
        select: { slug: true, preferredName: true, primaryDepartment: true },
      })
      .catch(() => null);
    if (target) {
      const display = await resolveImpersonationDisplay(
        targetCwid,
        db.read,
        target.primaryDepartment,
      ).catch(() => ({
        role: "scholar" as const,
        unitKind: null as ImpersonationUnitKind | null,
        unit: target.primaryDepartment,
      }));
      impersonating = {
        targetCwid,
        targetName: target.preferredName,
        targetSlug: target.slug,
        role: display.role,
        unitKind: display.unitKind,
        unit: display.unit,
        startedAt: session.impersonating.startedAt,
      };
    } else if (await isCommsSteward(targetCwid).catch(() => false)) {
      // A profile-less comms_steward target (e.g. dwd2001): no Scholar row to
      // read, but the overlay is real (the POST guard admitted it,
      // role-aware-navigation-entry-points-spec.md). Surface it anyway so the
      // amber banner AND its "Return to my view" exit still render — otherwise a
      // superuser viewing as a steward would be stuck with no visible way out.
      // Name comes from the ED-name bridge (`steward_directory`,
      // comms-steward-profile-editing-spec.md §5) when present, else the CWID.
      const stewardName = await db.read.stewardDirectory
        .findUnique({ where: { cwid: targetCwid }, select: { displayName: true } })
        .catch(() => null);
      impersonating = {
        targetCwid,
        targetName: stewardName?.displayName ?? (await directoryName(targetCwid)) ?? targetCwid,
        role: "comms_steward",
        unitKind: null,
        unit: null,
        startedAt: session.impersonating.startedAt,
      };
    } else {
      // A profile-less ORG-UNIT admin target (#540 / Amendment 4) — the same
      // stranding hazard the steward branch above exists to prevent, for the
      // other role that legitimately has no Scholar row. Leaving this null would
      // render no amber banner and therefore no "Return to my view" exit, so the
      // superuser would be silently stuck acting as someone else until the TTL
      // expired. Name/unit come from `resolveImpersonationDisplay`'s own inputs:
      // the grant rows (`granteeName` for the human, resolved at ed-admins pull
      // time since the app runtime cannot reach LDAP, #443).
      const grants = await db.read.unitAdmin
        .findMany({
          where: { cwid: targetCwid },
          select: { granteeName: true, entityType: true, entityId: true, role: true },
        })
        .catch(
          () =>
            [] as Array<{
              granteeName: string | null;
              entityType: string;
              entityId: string;
              role: "owner" | "curator";
            }>,
        );
      const top = pickDisplayGrant(grants);
      if (top) {
        const display = await resolveImpersonationDisplay(targetCwid, db.read, null).catch(() => ({
          role: top.role,
          unitKind: top.entityType as ImpersonationUnitKind | null,
          unit: null as string | null,
        }));
        impersonating = {
          targetCwid,
          targetName:
            grants.find((g) => g.granteeName)?.granteeName ??
            (await directoryName(targetCwid)) ??
            targetCwid,
          role: display.role,
          unitKind: display.unitKind,
          unit: display.unit,
          startedAt: session.impersonating.startedAt,
        };
      } else {
        // A profile-less GLOBAL-ROLE target (honors_curator /
        // data_sharing_viewer / development / content_editor / observer, `lib/auth/global-roles.ts`) — the
        // same stranding hazard the steward/unit-admin branches above exist to
        // prevent. These roles have no name-resolution bridge of their own (no
        // steward_directory-equivalent), so the name comes from ED, degrading to
        // the bare CWID if the directory is unreachable — never missing.
        const globalRole = await resolveGlobalRole(targetCwid, {
          viewerCwid: session.cwid,
        }).catch(() => null);
        if (globalRole) {
          impersonating = {
            targetCwid,
            targetName: (await directoryName(targetCwid)) ?? targetCwid,
            role: globalRole,
            unitKind: null,
            unit: null,
            startedAt: session.impersonating.startedAt,
          };
        } else if (
          await db.read.scholarProxy
            .findFirst({ where: { proxyCwid: targetCwid }, select: { proxyCwid: true } })
            .then((row) => row !== null)
            .catch(() => false)
        ) {
          // A proxy-only target (#3388 admits them at the POST gate): same
          // stranding hazard as the branches above — without this the banner and
          // its "Return to my view" exit never render.
          impersonating = {
            targetCwid,
            targetName: (await directoryName(targetCwid)) ?? targetCwid,
            role: "proxy",
            unitKind: null,
            unit: null,
            startedAt: session.impersonating.startedAt,
          };
        }
      }
    }
    // else: the target vanished (departed / invalid) — leave `impersonating`
    // null, exactly as before.
  }

  const res = NextResponse.json(
    {
      authenticated: true,
      // The REAL signed-in cwid (never the View-as target): the account menu's
      // identity row ("pja2001 · Superuser"). The caller's own id, so no leak.
      cwid: session.cwid,
      scholar,
      displayName,
      impersonating,
      canImpersonate,
      // The REAL cwid's superuser verdict: the account menu names the role, and
      // canImpersonate && !isSuperuser marks a content editor's read-only View as.
      isSuperuser: superuser,
      isContentEditor: contentEditor,
      isObserver: observerRole,
      canAccessFundingMatcher,
      consoleLinks,
    },
    { headers: noStore },
  );
  return withSignedInHint(res, session);
}
