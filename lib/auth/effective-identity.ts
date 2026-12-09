/**
 * "View as" impersonation — the effective-identity seam (#637,
 * impersonation-spec.md §2/§3, R1/R2/R6).
 *
 * The ONE place "acting as" is decided. The session cookie (`lib/auth/session.ts`)
 * carries an optional `impersonating` overlay inside the same AEAD seal; this
 * module reads it and answers the only question the rest of the app should ask:
 * *which CWID am I effectively acting as right now?* Render, data-scoping, and
 * edit authorization all read the EFFECTIVE cwid; only three call sites read the
 * real `s.cwid` directly — audit attribution, the banner, and the escalation
 * guard (spec §2).
 *
 * Auto-expiry is read-time (the security boundary, R6): an overlay older than
 * `IMPERSONATION_TTL_SECONDS` is ignored wherever `getEffectiveCwid` is read,
 * regardless of whether middleware has re-sealed it away yet. The whole feature
 * is gated by `IMPERSONATION_ENABLED` (default off) — flag-off means any overlay
 * present in a cookie is ignored entirely (spec test E5), so the feature lands
 * dark and a hand-crafted overlay on a flag-off deployment is inert.
 *
 * Node-runtime only: `getEffectiveEditSession`/`assertImpersonable` call
 * `isSuperuser` (`lib/auth/superuser.ts`), which runs a live LDAPS query. Like
 * `superuser.ts`, this module must never be pulled into the Edge middleware
 * bundle — middleware reads the overlay via `getEffectiveCwid` on a decoded
 * `SessionData`, which needs neither `next/headers` nor LDAP.
 */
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
import { getSession } from "@/lib/auth/session-server";
import { type SessionData, nowSeconds } from "@/lib/auth/session";
import { withContentEditorView, withObserverView } from "@/lib/auth/observer-view";
import { type EditSession, isSuperuser } from "@/lib/auth/superuser";

/**
 * Read-time impersonation TTL, seconds (#637). Default 1 hour — the 2026-06-15
 * conservative-defaults decision; the hard cap remains the 8h cookie `exp`. Read
 * at CALL TIME (not module load) so tests and
 * deployments can vary it without re-import — mirroring `impersonationEnabled()`.
 * (#991: the prior module-load `const` froze the value and contradicted this.)
 */
function impersonationTtlSeconds(): number {
  return Number(process.env.IMPERSONATION_TTL_SECONDS ?? 3600);
}

/** Whether the impersonation feature is enabled at all (default off). */
export function impersonationEnabled(): boolean {
  return process.env.IMPERSONATION_ENABLED === "true";
}

/**
 * Whether `s` carries a *live* "view as" overlay at `now` (epoch seconds).
 * TRUE only when the feature flag is on AND the overlay exists AND it is within
 * its TTL — strict less-than, so the overlay is "down-only" in time and expires
 * exactly at `startedAt + TTL` (spec test E1). Flag-off ignores any overlay
 * (spec test E5).
 */
export function impersonationActive(s: SessionData, now: number): boolean {
  return (
    impersonationEnabled() &&
    !!s.impersonating &&
    s.impersonating.startedAt + impersonationTtlSeconds() > now
  );
}

/**
 * The effective CWID: the impersonation target while the overlay is live,
 * otherwise the real signed-in CWID. The single source of truth for "who am I
 * acting as" — render, data scoping, and edit authorization all read this.
 */
export function getEffectiveCwid(s: SessionData, now = nowSeconds()): string {
  return impersonationActive(s, now) ? s.impersonating!.targetCwid : s.cwid;
}

/**
 * The effective edit session: `{ cwid, isSuperuser, isCommsSteward }` resolved
 * for the EFFECTIVE CWID (spec §3 — "you can do exactly what they can"). `null`
 * when there is no session. Both verdicts are the EFFECTIVE cwid's, computed
 * live — so impersonating a non-superuser / non-steward strips that tier for the
 * duration, as intended. Initiator gating (R1) and the escalation guard (R2)
 * read the REAL cwid elsewhere; this function is deliberately about the
 * effective identity.
 */
export async function getEffectiveEditSession(): Promise<EditSession | null> {
  const session = await getSession();
  if (!session) return null;
  const cwid = getEffectiveCwid(session);
  // A live overlay started by someone who is NOT a superuser (an observer or
  // content editor, R1). Decided on the REAL cwid, like every initiator check.
  const borrowedByNonSuperuser = cwid !== session.cwid && !(await isSuperuser(session.cwid));
  // #1514 — same concurrent resolve as getEditSession: independent fail-closed
  // checks, one directory round-trip of wall-clock instead of five.
  const [su, cs, dev, comm, hc, dsv, obs, ce, cd, rsv, pre, coi] = await Promise.all([
    isSuperuser(cwid),
    isCommsSteward(cwid),
    isDeveloper(cwid),
    isCommunications(cwid),
    isHonorsCurator(cwid),
    isDataSharingViewer(cwid),
    isObserver(cwid),
    isContentEditor(cwid),
    // The TARGET's Cores director verdict under "View as", never the real
    // user's: impersonating a non-director strips it, as for every role here.
    isCoreDirector(cwid),
    isResearchSecurityViewer(cwid),
    isProgramRosterEditor(cwid),
    isCoiOffice(cwid),
  ]);
  // Same order as getEditSession: content editor first, then observer.
  return withObserverView(
    withContentEditorView(
      {
        cwid,
        isSuperuser: su,
        isCommsSteward: cs,
        isDeveloper: dev,
        isCommunications: comm,
        isHonorsCurator: hc,
        isDataSharingViewer: dsv,
        // The research security dashboard is sensitive: under "View as", the
        // target's access carries over only when a SUPERUSER started the
        // overlay. An observer or content editor may start one too, and must
        // not reach the dashboard through a person they impersonate, whether
        // that person holds it by role (stripped here) or by an ad hoc
        // `dash:research-security` grant (`sensitiveDashboardsBlocked`, which
        // the dashboard gate reads before the birthright and the registry).
        isResearchSecurityViewer: rsv && !borrowedByNonSuperuser,
        // The program roster names trainees: same rule.
        isProgramRosterEditor: pre && !borrowedByNonSuperuser,
        // The COI office reads suggested conflicts, which are not for an
        // observer or content editor to see through a person they impersonate:
        // same rule.
        isCoiOffice: coi && !borrowedByNonSuperuser,
        isCoreDirector: cd,
        ...(borrowedByNonSuperuser ? { sensitiveDashboardsBlocked: true } : {}),
      },
      ce,
    ),
    obs,
  );
}

/**
 * Initiator gate (R1): who may *start* impersonating — a superuser, or a
 * `content_editor` (read-only: `readEditRequest` refuses every write under an
 * overlay a non-superuser started). Observers may not (Paul, 2026-12-09).
 * Always evaluated against the REAL `session.cwid`, never the effective cwid
 * (threat T1).
 */
export async function canImpersonate(cwid: string): Promise<boolean> {
  // A Cornell NetID (`netid@cornell.edu`) never starts View as.
  if (cwid.includes("@")) return false;
  return (await isSuperuser(cwid)) || (await isContentEditor(cwid));
}

/**
 * Escalation guard, down-only (R2). A superuser may impersonate anyone who is
 * NOT themselves a superuser — `assertImpersonable` rejects a target that is a
 * superuser (`isSuperuser(targetCwid)`), blocking lateral admin→admin (strict
 * `<`, stricter than the generic spec's `≤`). The `actorCwid` is taken for
 * symmetry and future-proofing; the verdict turns only on the target's tier.
 */
export async function assertImpersonable(
  actorCwid: string,
  targetCwid: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (await isSuperuser(targetCwid)) {
    return { ok: false, reason: "target_is_superuser" };
  }
  return { ok: true };
}
