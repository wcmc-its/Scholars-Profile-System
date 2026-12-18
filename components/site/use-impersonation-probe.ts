"use client";

import { useEffect, useState } from "react";

import type { ConsoleLink } from "@/lib/auth/console-links";
import { probeSession } from "@/components/site/session-probe";

/**
 * Shared client hook for the impersonation state carried by the
 * `/api/auth/session` probe (#637 §6/§7, T6). The amber banner
 * (`impersonation-banner.tsx`) and the switcher entry
 * (`impersonation-switcher.tsx`) both render off this state, so the fetch lives
 * here once.
 *
 * **Why client-probed (T6).** The banner must render on every surface,
 * including CloudFront-cached public pages whose Cookie header is stripped at
 * the edge (cdk/lib/edge-stack.ts). A server-rendered banner would therefore
 * vanish on exactly the cached pages a superuser is most likely to be QA-ing.
 * `/api/auth/session` is on the cookie-forwarding `/api/auth/*` behavior, so a
 * client fetch sees the real session. The probe returns `impersonating: null`
 * and `canImpersonate: false` whenever the feature flag is off, a stale overlay
 * is past its TTL, or the viewer is not a superuser — so a dark deployment
 * renders neither the banner nor the switcher entry without any flag check on
 * the client.
 *
 * The hook returns `null` until the first probe resolves (initial render shows
 * nothing — no banner flash, no switcher entry), then the parsed payload.
 */

/** The signed-in scholar's public slug + display name (the real human). */
export type ProbeScholar = { slug: string; preferredName: string };

/** The live "view as" overlay's target, mirrored from the probe payload (§7). */
export type ProbeImpersonating = {
  targetCwid: string;
  targetName: string;
  /** The target's public profile slug; absent when they have no Scholar row. */
  targetSlug?: string;
  role:
    | "owner"
    | "curator"
    | "scholar"
    | "comms_steward"
    | "honors_curator"
    | "data_sharing_viewer"
    | "research_security_viewer"
    | "program_roster_editor"
    | "coi_office"
    | "development";
  /** The administered unit's kind, or `null` for a plain scholar / any global role. */
  unitKind: "department" | "division" | "center" | "core" | "institution" | "college" | null;
  unit: string | null;
  startedAt: number;
};

/** The shape `/api/auth/session` returns once impersonation is wired (#637 §7). */
export type ImpersonationProbe = {
  authenticated: boolean;
  /** The REAL signed-in cwid (never the View-as target); `null` signed out. */
  cwid: string | null;
  scholar: ProbeScholar | null;
  /** Fallback display name for the account-menu trigger when `scholar` is
   *  `null` (a profile-less comms_steward or unit admin, e.g. dwd2001),
   *  resolved server-side from `stewardDirectory`. `null` when no fallback
   *  name exists — the trigger then falls back further, to "Account". Never a
   *  substitute for `scholar`: the Edit/View-profile rows stay gated on it
   *  alone. */
  displayName: string | null;
  impersonating: ProbeImpersonating | null;
  canImpersonate: boolean;
  /** The REAL cwid is a superuser. `canImpersonate && !isSuperuser` = a
   *  content editor, whose "View as" is read-only (#2946). */
  isSuperuser: boolean;
  /** The REAL cwid is a content editor (not also a superuser). Names the role
   *  in the account menu; its "View as" is read-only. */
  isContentEditor: boolean;
  /** The REAL cwid is an observer (and neither superuser nor content editor).
   *  Names the role in the account menu; observers have no "View as". */
  isObserver: boolean;
  /** The role-aware `/edit` console entry points the viewer may open, computed
   *  server-side (`lib/auth/console-links.ts`). Each renders as a row in the
   *  account-menu's "Manage" section. `[]` (the default) renders no section —
   *  a plain scholar, or a probe error. Replaces the old superuser-only
   *  `canBrowseProfiles` flag, so a non-superuser steward / unit admin gets an
   *  entry point too. */
  consoleLinks: ConsoleLink[];
};

/**
 * Read the page's shared `/api/auth/session` probe (`session-probe.ts`).
 * Returns `null` while in flight and on any network error (treat as "no
 * impersonation state" — fail closed to a quiet UI). Never throws.
 *
 * `enabled` (default `true`) gates whether the probe fires. The always-mounted
 * banner leaves it `true` so it can render on any surface; the account-menu
 * defers the probe until its popover is actually opened, passing
 * `enabled={open}` — so a signed-in header render fires no `/api/auth/session`
 * request until the menu is used (the cookie-forwarding probe is the header's
 * concern, not this one, per `header-auth-slot.tsx`). When `enabled` is false
 * the hook is inert and returns `null`.
 */
export function useImpersonationProbe(enabled = true): ImpersonationProbe | null {
  const [probe, setProbe] = useState<ImpersonationProbe | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    // Shared with every other auth island on the page (`session-probe.ts`), so
    // the banner and account menu add no request of their own. A failed probe
    // resolves `null`: leave `null`, the banner and switcher stay hidden.
    void probeSession().then((data) => {
      if (!active || !data) return;
      setProbe({
        authenticated: data.authenticated ?? false,
        cwid: data.cwid ?? null,
        scholar: data.scholar ?? null,
        displayName: data.displayName ?? null,
        impersonating: data.impersonating ?? null,
        canImpersonate: data.canImpersonate ?? false,
        isSuperuser: data.isSuperuser ?? false,
        isContentEditor: data.isContentEditor ?? false,
        isObserver: data.isObserver ?? false,
        consoleLinks: data.consoleLinks ?? [],
      });
    });
    return () => {
      active = false;
    };
  }, [enabled]);

  return probe;
}
