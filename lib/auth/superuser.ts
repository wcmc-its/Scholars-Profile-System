/**
 * B02 — superuser resolution (issue #101).
 *
 * `isSuperuser(cwid)` answers "is this CWID a member of the superuser group?"
 * with a live LDAPS query against the WCM Enterprise Directory — re-evaluated
 * per request, never cached (`self-edit-spec.md` § Authorization; B01's cookie
 * is identity-only by design). `getEditSession()` pairs B01's identity session
 * with that answer as `{ cwid, isSuperuser }`, the shape the `/edit/*` pages
 * and `/api/edit/*` handlers (#356) consume.
 *
 * The superuser group is a real Enterprise Directory group object under
 * `ou=Groups` (cn `ITS:Library:Scholars/superuser-role`); membership is the
 * group's `member` attribute, which lists person DNs (`uid=<cwid>,ou=people,…`).
 * The check is one subtree search under `ou=Groups`: does the named group
 * carry this CWID's person DN in `member`?
 *
 * Node-runtime only. Reuses `lib/sources/ldap.ts` (`ldapts` — Node sockets and
 * TLS): this module, and anything importing it, must never be pulled into the
 * Edge middleware bundle — the same constraint `lib/auth/saml.ts` carries.
 *
 * The check is **fail-closed**: a missing group cn, an unreachable directory,
 * a bind failure, or a search error all resolve to "not a superuser". A
 * directory problem can never *grant* the admin tier.
 */
import { cache } from "react";
import { isCoiOffice } from "@/lib/auth/coi-office";
import { isCommsSteward } from "@/lib/auth/comms-steward";
import { isContentEditor } from "@/lib/auth/content-editor";
import { isCoreDirector } from "@/lib/auth/core-director";
import { isDataSharingViewer } from "@/lib/auth/data-sharing-viewer";
import { isCommunications } from "@/lib/auth/communications";
import { isDeveloper } from "@/lib/auth/development";
import { isHonorsCurator } from "@/lib/auth/honors-curator";
import { isObserver } from "@/lib/auth/observer";
import { isProgramRosterEditor } from "@/lib/auth/program-roster-editor";
import { isResearchSecurityViewer } from "@/lib/auth/research-security-viewer";
import { withContentEditorView, withObserverView } from "@/lib/auth/observer-view";
import { getSuperuserAllowlist, getSuperuserConfig } from "@/lib/auth/config";
import { getSession } from "@/lib/auth/session-server";
import { groupMembersAmong, isGroupMember } from "@/lib/auth/ldap-group";

/**
 * B01 identity (`cwid`) paired with the live authorization verdicts:
 * the B02 superuser tier and the `comms_steward` Method-Family role
 * (`comms-steward-methods-visibility-spec.md` §3). Both are resolved fresh on
 * every `getEditSession()`, never cached for the session.
 */
export interface EditSession {
  cwid: string;
  isSuperuser: boolean;
  /** Live `comms_steward` verdict (§3); a superuser is a superset of this. */
  isCommsSteward: boolean;
  /**
   * Live `development` verdict (GrantRecs Phase 4); a superuser is a superset of
   * this. Gates ONLY the in-progress admin tooling (`/edit/grant-matcha`,
   * `/edit/matcha`, and their data routes) — no edit-authz predicate reads it, so
   * unlike `isSuperuser` / `isCommsSteward` it is OPTIONAL: the synthetic
   * `EditSession` shapes the field / unit authz helpers build need not carry a
   * flag they never consume. The live resolvers (`getEditSession` /
   * `getEffectiveEditSession`) always populate it, and those matcher gates only
   * ever read a session from those.
   */
  isDeveloper?: boolean;
  /**
   * Live External Affairs Communications verdict (`lib/auth/communications.ts`):
   * a registry grant with the Communications function, never the steward
   * allowlist or group, and never set synthetically for an observer or content
   * editor. Opens Matcha only while `MATCHA_PURPOSES` is on
   * (`lib/edit/matcha-purposes.ts`). OPTIONAL like `isDeveloper`.
   */
  isCommunications?: boolean;
  /**
   * Live `honors_curator` verdict (#1762); a superuser is a superset of this.
   * Gates ONLY the honors approval queue (`/edit/honors-queue` and its decision
   * endpoint) — no edit-authz predicate reads it, so like `isDeveloper` it is
   * OPTIONAL: the synthetic `EditSession` shapes the field / unit authz helpers
   * build need not carry a flag they never consume. The live resolvers
   * (`getEditSession` / `getEffectiveEditSession`) always populate it, and the
   * queue's gates only ever read a session from those.
   */
  isHonorsCurator?: boolean;
  /**
   * Live `data_sharing_viewer` verdict (2026-08-15); a superuser is a
   * superset of this. Gates ONLY the `/edit/data-sharing` dashboard — no
   * other edit-authz predicate reads it, so like `isDeveloper` /
   * `isHonorsCurator` it is OPTIONAL: the synthetic `EditSession` shapes the
   * field / unit authz helpers build need not carry a flag they never
   * consume. The live resolvers (`getEditSession` / `getEffectiveEditSession`)
   * always populate it, and the dashboard's own gate
   * (`canViewDataSharingDashboard`) only ever reads a session from those.
   */
  isDataSharingViewer?: boolean;
  /**
   * Live `research_security_viewer` verdict; a superuser is a superset of this.
   * Gates ONLY `/edit/research-security` and its export. OPTIONAL for the same
   * reason as `isDataSharingViewer`: only the live resolvers populate it, and
   * the dashboard gate only ever reads a session from those.
   */
  isResearchSecurityViewer?: boolean;
  /**
   * Live `program_roster_editor` verdict; a superuser is a superset of this.
   * Gates ONLY the internal program roster (`lib/edit/program-roster-access.ts`).
   * OPTIONAL for the same reason as `isDataSharingViewer`.
   */
  isProgramRosterEditor?: boolean;
  /**
   * Live `coi_office` verdict (`lib/auth/coi-office.ts`); a superuser is a
   * superset of this. Gates ONLY `/edit/coi` and its sub-views (read-only);
   * never the scholar editor or the coi-gap action routes. OPTIONAL for the
   * same reason as `isDataSharingViewer`.
   */
  isCoiOffice?: boolean;
  /**
   * `true` ONLY on a "View as" session started by a non-superuser (an observer
   * or content editor). The sensitive dashboards (`SENSITIVE_DASHBOARDS`,
   * `lib/edit/dashboard-access.ts`) are then closed whatever the impersonated
   * person holds, by role or by an ad hoc grant. Set by
   * `getEffectiveEditSession` alone; absent everywhere else.
   */
  sensitiveDashboardsBlocked?: boolean;
  /**
   * `observer` (`lib/auth/observer.ts`): `true` ONLY when this session's
   * `isCommsSteward` is the observer's SYNTHETIC read grant, not a real one.
   * Read surfaces treat the viewer as a steward; every write path strips the
   * grant first (`stripObserverView`), so no write predicate ever sees it.
   */
  isObserver?: boolean;
  /**
   * `content_editor` (`lib/auth/content-editor.ts`): `true` when this person is
   * a content editor who is not also a real superuser / comms_steward. On the
   * READ session `isCommsSteward` is then a SYNTHETIC grant
   * (`withContentEditorView`); the write path strips it and keeps this flag
   * (`stripContentEditorView`), so only predicates that name `isContentEditor`
   * admit a content editor's write.
   */
  isContentEditor?: boolean;
  /**
   * Live `core_director` verdict (`lib/auth/core-director.ts`): Owner of every
   * core facility and the all-cores report roll-up. OPTIONAL like
   * `isDeveloper`: the synthetic `EditSession` shapes need not carry it, and an
   * absent flag reads as "not a director" (fail-closed). The live resolvers
   * always populate it; `getFlatUnitRole` and `canViewAllCores` read it.
   */
  isCoreDirector?: boolean;
}



/** One structured log line for a directory-side failure of the superuser check. */
function logCheckFailed(cwid: string, reason: string): void {
  console.warn(
    JSON.stringify({ event: "superuser_check_failed", reason, cwid }),
  );
}

/**
 * Whether `cwid` is a member of the superuser group, by a live LDAPS search of
 * the group's `member` attribute. Never throws — every failure mode resolves
 * to `false`.
 *
 * Wrapped in React `cache()`, keyed on `cwid`, so a given CWID is resolved at
 * most once per server request/render — the LDAPS bind/search is deduped when
 * the same CWID is checked repeatedly within one request (e.g. via
 * `getEditSession`, `getEffectiveEditSession`, and per-route re-checks). This is
 * request-scoped only: it does NOT cache across requests or for the session, so
 * the spec invariant holds — `isSuperuser` is re-evaluated live on every `/edit`
 * GET and every `/api/edit` POST (`self-edit-spec.md` § Authorization). Distinct
 * CWIDs (e.g. a proxy's own vs. the effective/target CWID) key independently and
 * each evaluate on their own.
 */
export const isSuperuser = cache(async (cwid: string): Promise<boolean> => {
  // A Cornell NetID (`netid@cornell.edu`) is never a superuser.
  if (!cwid || cwid.includes("@")) return false;
  // Interim allowlist (#443) — confers superuser WITHOUT LDAP, checked before
  // any directory work. The SPS VPC has no route to the WCM directory yet, so
  // the live group search below times out and fails closed; this keeps the
  // admin tier (incl. #637 "View as") usable for a named operator set in the
  // meantime. Matched case-insensitively. Empty/unset => no-op (the default in
  // every env once routing lands and SCHOLARS_SUPERUSER_GROUP_CN takes over).
  if (getSuperuserAllowlist().includes(cwid.toLowerCase())) return true;
  const { groupCn } = getSuperuserConfig();
  // Group cn not configured yet — the admin tier is dormant, not broken.
  if (!groupCn) return false;

  return isGroupMember(groupCn, cwid, (reason) => logCheckFailed(cwid, reason));
});

/**
 * The superusers among `cwids` — {@link isSuperuser} for a list, on one LDAPS
 * connection (`groupMembersAmong`). Same allowlist-first order and the same
 * failure mode: a CWID the directory can't answer for is not in the set.
 */
export async function superusersAmong(cwids: readonly string[]): Promise<Set<string>> {
  const allow = getSuperuserAllowlist();
  const out = new Set(cwids.filter((c) => c && allow.includes(c.toLowerCase())));
  const { groupCn } = getSuperuserConfig();
  const rest = cwids.filter((c) => c && !out.has(c));
  if (!groupCn || rest.length === 0) return out;
  const members = await groupMembersAmong(groupCn, rest, (reason) =>
    logCheckFailed(`batch:${rest.length}`, reason),
  );
  for (const c of members) out.add(c);
  return out;
}

/**
 * The current edit session: B01's identity plus the live `isSuperuser` and
 * `isCommsSteward` verdicts. `null` when unauthenticated — the caller's gate
 * (B01 middleware, and the per-route check) handles the 401 / redirect.
 * Resolved fresh on every call; neither group claim is cached for the session.
 */
export async function getEditSession(): Promise<EditSession | null> {
  const session = await getSession();
  if (!session) return null;
  // #1514 — independent LDAPS group checks; resolve concurrently so the
  // wall-clock cost is one directory round-trip, not one each. All are
  // fail-closed and never throw, so Promise.all cannot reject.
  const [su, cs, dev, comm, hc, dsv, obs, ce, cd, rsv, pre, coi] = await Promise.all([
    isSuperuser(session.cwid),
    isCommsSteward(session.cwid),
    isDeveloper(session.cwid),
    isCommunications(session.cwid),
    isHonorsCurator(session.cwid),
    isDataSharingViewer(session.cwid),
    isObserver(session.cwid),
    isContentEditor(session.cwid),
    isCoreDirector(session.cwid),
    isResearchSecurityViewer(session.cwid),
    isProgramRosterEditor(session.cwid),
    isCoiOffice(session.cwid),
  ]);
  return composeEditSession(session.cwid, {
    isSuperuser: su,
    isCommsSteward: cs,
    isDeveloper: dev,
    isCommunications: comm,
    isHonorsCurator: hc,
    isDataSharingViewer: dsv,
    isObserver: obs,
    isContentEditor: ce,
    isCoreDirector: cd,
    isResearchSecurityViewer: rsv,
    isProgramRosterEditor: pre,
    isCoiOffice: coi,
  });
}

/** Every role flag on `EditSession`, derived from the type: a new `is*` flag
 *  joins this union on its own, so every `Record<RoleKey, …>` (the console's
 *  `CONSOLE_ROLE` table, its tests) fails to compile until the flag is placed. */
export type RoleKey = Extract<keyof EditSession, `is${string}`>;

/**
 * The raw verdicts → an `EditSession`, with the read-all views applied.
 * Content editor first: its synthetic steward grant then makes the observer
 * view a no-op, so someone in both groups edits rather than viewing only.
 * Shared by `getEditSession` and the header probe (`/api/auth/session`), which
 * resolves the same verdicts itself and must build the same session.
 */
export function composeEditSession(cwid: string, raw: Record<RoleKey, boolean>): EditSession {
  const { isObserver: obs, isContentEditor: ce, ...rest } = raw;
  return withObserverView(withContentEditorView({ cwid, ...rest }, ce), obs);
}
