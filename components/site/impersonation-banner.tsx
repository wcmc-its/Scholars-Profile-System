"use client";

import { useEffect, useState } from "react";
import { EyeIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { useImpersonationProbe } from "@/components/site/use-impersonation-probe";
import { invalidateSessionProbe } from "@/components/site/session-probe";

/**
 * The "View as" impersonation banner (#637, impersonation-spec.md §6/§8, R7/T6).
 *
 * A one-line **light warm-neutral** bar (#f2efeb with a #dbd3cd rule; Front
 * page tweaks mockup, 2026-09-30 — it was a three-line amber bar). Neither
 * Cornell red (#B31B1B, the header chrome) nor Apollo maroon (#7d1c1c, the /edit
 * editor), and light against both, so it never blends into either surface.
 * Full-width, sticky to the very top, and it **pushes content down**
 * (it is a flow element, not an overlay) so it can never be missed or hidden
 * behind the header. Non-dismissible (R7) — the only exit is "Return to my view"
 * or auto-expiry.
 *
 * **Client-probed (T6), never server-only.** Mounted in the root layout above
 * the header, it reads its state from `/api/auth/session` via
 * `useImpersonationProbe`. A server-rendered banner would vanish on
 * CloudFront-cached public pages whose Cookie header is stripped at the edge —
 * exactly the pages a superuser QA's. When the probe reports no live overlay
 * (none, past-TTL, or feature flag off) this renders nothing.
 *
 * Editing is live while impersonating (edits authorize as the target but are
 * attributed to the real actor + `impersonated_cwid`, R3), so the copy states
 * plainly that edits are *logged to you* — the confused-deputy mitigation (T6)
 * made explicit in words, not just color. The header's account trigger shows
 * the target's name while this bar is up (`account-menu.tsx`).
 *
 * `role="status"` + `aria-live="polite"` announces the state to assistive tech
 * on entry; the "Return to my view" exit is an always-present, keyboard-
 * focusable button. The countdown mirrors the server's read-time TTL
 * (`NEXT_PUBLIC_IMPERSONATION_TTL_SECONDS`, default 1800) measured from the
 * overlay's `startedAt`; it is advisory — the authoritative expiry is the server
 * seam (`lib/auth/effective-identity.ts`).
 *
 * The target's own destination(s) (`ROLE_LINKS` below) render in the account
 * menu, not here. Without them, a superuser previewing a narrower role has no
 * way to know where that role's own console page lives — the four global roles
 * aren't even searchable in the switcher, and reloading on whatever `/edit/*`
 * page they started from just as likely 403s.
 */

export type SubjectRole =
  | "owner"
  | "curator"
  | "scholar"
  | "comms_steward"
  | "proxy"
  | "honors_curator"
  | "data_sharing_viewer"
  | "research_security_viewer"
  | "program_roster_editor"
  | "coi_office"
  | "development"
  | "content_editor"
  | "core_director"
  | "observer";

const ROLE_LABEL: Record<SubjectRole, string> = {
  owner: "Owner",
  curator: "Curator",
  scholar: "Scholar",
  comms_steward: "Communications Steward",
  proxy: "Proxy editor",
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

/**
 * Where the target's own role actually goes (2026-08-19 — a superuser
 * impersonating a search-blind global role, e.g. `development`, otherwise has
 * no way to find the one page it unlocks: the switcher can't enumerate them
 * (`impersonation-switcher.tsx`'s exact-CWID-fallback docblock), and reloading
 * on whatever `/edit/*` page the superuser started from just as likely lands
 * on `ForbiddenEditPage` for the target's real, narrower permissions). Static,
 * not probe-fetched — every one of these roles has a FIXED destination (each
 * global role's own doc comment calls out its single entry point; `owner`/
 * `curator` get the same two links `lib/auth/console-links.ts` gives a
 * non-superuser unit admin), so no extra round trip is needed. `Record<SubjectRole,
 * …>` mirrors `ROLE_LABEL` above — a role added to the union fails to compile
 * here until it's placed.
 */
export const ROLE_LINKS: Record<SubjectRole, ReadonlyArray<{ label: string; href: string }>> = {
  scholar: [{ label: "Their profile", href: "/edit" }],
  owner: [
    { label: "Profiles", href: "/edit/profiles" },
    { label: "Org units", href: "/edit/units" },
  ],
  curator: [
    { label: "Profiles", href: "/edit/profiles" },
    { label: "Org units", href: "/edit/units" },
  ],
  // Mirrors `buildConsoleLinks`' steward collapse (#2521): one "Admin console"
  // door; the steward's own AdminSubnav fans out to Method families and the
  // rest from there (incl. cores + access management since #2522).
  comms_steward: [{ label: "Admin console", href: "/edit/profiles" }],
  // `/edit` routes a proxy to the scholar they edit (one grant) or a list (several).
  proxy: [{ label: "Profiles they edit", href: "/edit" }],
  honors_curator: [{ label: "Honors queue", href: "/edit/honors-queue" }],
  data_sharing_viewer: [{ label: "Data sharing", href: "/edit/data-sharing" }],
  research_security_viewer: [{ label: "Research security", href: "/edit/research-security" }],
  program_roster_editor: [{ label: "Program roster", href: "/edit/center/meyer_cancer_center/program-roster" }],
  coi_office: [{ label: "COI", href: "/edit/coi" }],
  development: [
    { label: "Matcha: Open search", href: "/edit/matcha" },
    { label: "Matcha: Grants", href: "/edit/grant-matcha" },
  ],
  content_editor: [
    { label: "Profiles", href: "/edit/profiles" },
    { label: "Org units", href: "/edit/units" },
  ],
  core_director: [{ label: "Cores", href: "/edit/core" }],
  observer: [
    { label: "Profiles", href: "/edit/profiles" },
    { label: "Org units", href: "/edit/units" },
  ],
};

/**
 * The subject descriptor after the name: a plain `Scholar`, or `Owner, {unit}`
 * for a unit owner/curator (ADR-005 Amendment 1 role × unit-kind, #540). The
 * unit kind is left off here (Front page tweaks mockup); the picker rows keep it.
 */
export function subjectDescriptor(im: {
  role: SubjectRole;
  unitKind: "department" | "division" | "center" | "core" | "institution" | "college" | null;
  unit: string | null;
}): string {
  // Only owner/curator carry an administered unit — every other role (a plain
  // scholar, comms_steward, or any global LDAP-group role) stands alone. A
  // positive check (owner/curator) rather than an enumeration of the unit-less
  // roles, so a future role added to `SubjectRole` needs no edit here.
  if (im.role !== "owner" && im.role !== "curator") return ROLE_LABEL[im.role];
  return im.unit ? `${ROLE_LABEL[im.role]}, ${im.unit}` : ROLE_LABEL[im.role];
}

/** Client mirror of the server read-time TTL; falls back to 30 min. */
export const TTL_SECONDS = Number(process.env.NEXT_PUBLIC_IMPERSONATION_TTL_SECONDS ?? 1800);

/** Format whole seconds remaining as `m:ss` (clamped at 0). */
function formatRemaining(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function ImpersonationBanner() {
  const probe = useImpersonationProbe();
  const impersonating = probe?.impersonating ?? null;

  // Live countdown to the overlay's read-time expiry. `nowSeconds` ticks once a
  // second while a banner is shown; the effect is a no-op (and the interval is
  // never set) when there is no overlay, so a non-impersonating page pays
  // nothing.
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!impersonating) return;
    setNowSeconds(Math.floor(Date.now() / 1000));
    const id = window.setInterval(() => {
      setNowSeconds(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [impersonating]);

  const [returning, setReturning] = useState(false);

  async function returnToMyView() {
    setReturning(true);
    try {
      await fetch("/api/impersonation", {
        method: "DELETE",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
      });
    } catch {
      /* best-effort — reload regardless so the cleared cookie takes effect */
    }
    invalidateSessionProbe();
    window.location.reload();
  }

  // At 0:00 the server already reads the real session (the overlay's read-time
  // expiry), so a page left open would keep the banner while showing the real
  // user's data. End the overlay as "Return to my view" does; clearing the
  // cookie (not just reloading) means a client clock ahead of the server's
  // cannot reload into a still-live overlay again and again.
  const expired = !!impersonating && nowSeconds >= impersonating.startedAt + TTL_SECONDS;
  useEffect(() => {
    if (expired) void returnToMyView();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once, on expiry
  }, [expired]);

  if (!impersonating) return null;

  const realName = probe?.scholar?.preferredName ?? probe?.displayName ?? null;
  const expiresAt = impersonating.startedAt + TTL_SECONDS;
  const remaining = formatRemaining(expiresAt - nowSeconds);

  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="impersonation-banner"
      data-testid="impersonation-banner"
      className="text-foreground sticky top-0 z-[60] w-full border-b border-[#dbd3cd] bg-[#f2efeb]"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-1 px-6 py-2.5 text-sm">
        <EyeIcon className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          Viewing as <strong className="font-semibold">{impersonating.targetName}</strong>{" "}
          <span className="font-mono text-xs">{impersonating.targetCwid}</span>
          {" · "}
          {subjectDescriptor(impersonating)}
        </span>
        <span className="text-muted-foreground">Edits logged to {realName ?? "you"}</span>
        <span
          className="text-muted-foreground ml-auto whitespace-nowrap tabular-nums"
          aria-label={`Auto-expires in ${remaining}`}
          data-testid="impersonation-countdown"
        >
          {remaining} left
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={returnToMyView}
          disabled={returning}
          data-testid="impersonation-return"
        >
          {returning ? "Returning…" : "Return to my view"}
        </Button>
      </div>
    </div>
  );
}
