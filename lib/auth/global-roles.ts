/**
 * The global, LDAP-group-sourced roles "View as" (#637) needs to recognize as
 * assumable targets, beyond `comms_steward` (which keeps its own dedicated
 * code path — steward-directory name resolution — throughout the
 * impersonation routes and is deliberately NOT folded in here).
 *
 * Each role already has its own narrow `is<Role>` predicate
 * (`lib/auth/honors-curator.ts`, `data-sharing-viewer.ts`,
 * `development.ts`) — by design, per every one of those modules' own
 * docblocks: "a non-superuser global role is always added via a narrow
 * predicate at its own surface, never by widening a shared one." This module
 * does not touch that; it only gives the impersonation POST target-check and
 * the session-probe display resolution ONE place to ask "is this CWID any of
 * them", instead of hand-listing all four at every call site. A future 5th
 * narrow role module plugs in here with one line.
 *
 * **Ceiling, not a gap to "fix" later.** Membership can only be checked
 * per-CWID (`isGroupMember`'s LDAP `compare`, `lib/auth/ldap-group.ts`) — the
 * read-only bind account can compare `member` but cannot READ the list, so
 * there is no way to enumerate who holds a role. "View as" can start a
 * session for any of these roles once you know the CWID, and its candidates
 * route finds a holder by name only by searching the directory first and then
 * asking {@link resolveGlobalRole} about each hit — never by listing a group.
 * Any future role added to the table below inherits the same ceiling.
 *
 * Node-runtime only (every predicate here reuses `lib/sources/ldap.ts`) —
 * never pull this into the Edge middleware bundle or a client component.
 */
import { isCoiOffice } from "@/lib/auth/coi-office";
import { isContentEditor } from "@/lib/auth/content-editor";
import { isCoreDirector } from "@/lib/auth/core-director";
import { isHonorsCurator } from "@/lib/auth/honors-curator";
import { isDataSharingViewer } from "@/lib/auth/data-sharing-viewer";
import { isDeveloper } from "@/lib/auth/development";
import { isObserver } from "@/lib/auth/observer";
import { isProgramRosterEditor } from "@/lib/auth/program-roster-editor";
import { isResearchSecurityViewer } from "@/lib/auth/research-security-viewer";
import { isSuperuser } from "@/lib/auth/superuser";

export type GlobalRole =
  | "honors_curator"
  | "data_sharing_viewer"
  | "development"
  | "content_editor"
  | "core_director"
  | "research_security_viewer"
  | "program_roster_editor"
  | "coi_office"
  | "observer";

/** Display label per role — reused by the session route; client components
 *  (banner) keep their own copy rather than import this Node-only module. */
export const GLOBAL_ROLE_LABEL: Record<GlobalRole, string> = {
  honors_curator: "Honors Curator",
  data_sharing_viewer: "Data Sharing Viewer",
  research_security_viewer: "Research Security Viewer",
  program_roster_editor: "Program Roster Editor",
  coi_office: "COI office",
  development: "Development",
  content_editor: "Content Editor",
  core_director: "Cores director",
  observer: "Observer",
};

/** Each role's one console entry point (every one of these modules' own
 *  docblock names its single surface) + the page-name label for a link to it
 *  (deliberately NOT `GLOBAL_ROLE_LABEL` above — that's the ROLE's name, e.g.
 *  "Development", which reads as a place called Development, not a
 *  description of what's there; this is the PAGE's name, "Matcha").
 *  Reused by `/edit`'s profile-less fallthrough (`app/edit/page.tsx`, href
 *  only) and `ForbiddenEditPage` (`components/edit/forbidden-edit-page.tsx`,
 *  href + label) so a global-role holder with no Scholar row lands on their
 *  actual page — by redirect in the first case, by a direct link in the
 *  second — instead of 404ing or bouncing through a generic `/edit`. */
export const GLOBAL_ROLE_HOME: Record<GlobalRole, { href: string; label: string }> = {
  honors_curator: { href: "/edit/honors-queue", label: "Honors queue" },
  data_sharing_viewer: { href: "/edit/data-sharing", label: "Data sharing" },
  research_security_viewer: { href: "/edit/research-security", label: "Research security" },
  program_roster_editor: { href: "/edit/center/meyer_cancer_center/program-roster", label: "Program roster" },
  coi_office: { href: "/edit/coi", label: "COI" },
  // Matcha is the front door; its console nav reaches Grant Matcha too.
  development: { href: "/edit/matcha", label: "Matcha: Open search" },
  content_editor: { href: "/edit/profiles", label: "Profiles" },
  core_director: { href: "/edit/core", label: "Cores" },
  observer: { href: "/edit/profiles", label: "Profiles" },
};

const GLOBAL_ROLE_CHECKS: ReadonlyArray<{ role: GlobalRole; check: (cwid: string) => Promise<boolean> }> = [
  { role: "honors_curator", check: isHonorsCurator },
  { role: "data_sharing_viewer", check: isDataSharingViewer },
  { role: "development", check: isDeveloper },
  { role: "content_editor", check: isContentEditor },
  // A functional_role_grant row, not an LDAP group (`lib/auth/core-director.ts`).
  { role: "core_director", check: isCoreDirector },
  // After every working role: someone who also edits content or runs a core
  // lands on that work, not on a dashboard that may be dark. See also
  // `SENSITIVE_GLOBAL_ROLES`.
  { role: "research_security_viewer", check: isResearchSecurityViewer },
  { role: "program_roster_editor", check: isProgramRosterEditor },
  { role: "coi_office", check: isCoiOffice },
  // Last: observer is the broadest read-only role, so any narrower one held alongside it wins.
  { role: "observer", check: isObserver },
];

/** Roles told only to the holder and to a superuser, never to another "View
 *  as" user, whose overlay cannot open the page anyway. */
const SENSITIVE_GLOBAL_ROLES: ReadonlySet<GlobalRole> = new Set<GlobalRole>([
  "research_security_viewer",
  "program_roster_editor",
  "coi_office",
]);

/**
 * The first matching role for `cwid` (table order breaks a multi-role tie —
 * membership in more than one of these is not expected but not impossible).
 * `null` if none match. Fail-closed: a thrown predicate counts as "not this
 * role", never as a grant. Checked in PARALLEL — each predicate is its own
 * LDAP round trip, and this sits in the impersonation POST/probe request
 * path, so latency is bounded to the slowest single check, not their sum.
 *
 * `viewerCwid` is the REAL signed-in user the answer is for. When it is given,
 * is someone other than `cwid`, and is not a superuser (an observer or content
 * editor using "View as"), a sensitive role is passed over as if not held, so
 * the next role, or `null`, is returned. Every impersonation call site passes
 * it. `exclude` passes over roles outright (a role whose one page is dark).
 */
export async function resolveGlobalRole(
  cwid: string,
  opts: { viewerCwid?: string; exclude?: readonly GlobalRole[] } = {},
): Promise<GlobalRole | null> {
  if (!cwid) return null;
  const checks = GLOBAL_ROLE_CHECKS.filter(({ role }) => !opts.exclude?.includes(role));
  const results = await Promise.all(checks.map(({ check }) => check(cwid).catch(() => false)));
  const held = checks.filter((_, i) => results[i]).map(({ role }) => role);
  if (
    opts.viewerCwid &&
    opts.viewerCwid !== cwid &&
    held.some((role) => SENSITIVE_GLOBAL_ROLES.has(role)) &&
    !(await isSuperuser(opts.viewerCwid).catch(() => false))
  ) {
    return held.find((role) => !SENSITIVE_GLOBAL_ROLES.has(role)) ?? null;
  }
  return held[0] ?? null;
}
