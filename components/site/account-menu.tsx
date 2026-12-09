"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Building2Icon,
  ChevronDownIcon,
  ChevronLeftIcon,
  EyeIcon,
  FlaskConicalIcon,
  HandCoinsIcon,
  type LucideIcon,
  UsersIcon,
} from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { useImpersonationProbe } from "@/components/site/use-impersonation-probe";
import {
  type Candidate,
  ImpersonationSwitcher,
  ViewAsConfirmDialog,
} from "@/components/site/impersonation-switcher";
import { ROLE_LINKS, subjectDescriptor } from "@/components/site/impersonation-banner";
import type { ConsoleLink } from "@/lib/auth/console-links";
import { identityImageEndpoint } from "@/lib/headshot";
import { profilePath } from "@/lib/profile-url";

/**
 * Signed-in account menu rendered in the site header (UI-SPEC § Signing in
 * and reaching `/edit`) and — the unified account-dropdown (account-dropdown-nav
 * handoff, Workstream A; its `ACCOUNT_CONSOLE_NAV_RESTRUCTURE` flag was retired
 * in #1440) — in the `/edit` `ConsoleTopBar` via `context="console"`. A
 * `Popover` opened by a context-styled trigger:
 *
 *   - With a scholar row (the common case): View my profile · Edit my profile ·
 *     Separator · console rows · Separator · Sign out.
 *   - In the console: the same, but the superuser roster row is replaced by a
 *     "Back to Scholars" link (→ `/`); the other destinations stay.
 *   - Without a scholar row (a staff superuser without their own scholar
 *     profile — D5.3): the console section + Sign out only.
 *
 * **Console entry points (role-aware-navigation-entry-points-spec.md).** The
 * `/api/auth/session` probe reports `consoleLinks` — the ordered `/edit` console
 * destinations the viewer is entitled to, computed server-side
 * (`lib/auth/console-links.ts`). They render as a row each in the "Manage"
 * section, **independent of whether the viewer has a scholar row** — so a
 * `comms_steward` or unit Owner/Curator who is not a superuser (and may have no
 * profile of their own, e.g. dwd2001) finally has a clickable path into the
 * console. Replaces the prior superuser-only "Manage profiles" entry.
 *
 * **"View as" entry (#637, impersonation-spec.md §8).** When the probe reports
 * `canImpersonate` (the real CWID is a superuser, R1) a "View as…" row is added;
 * it swaps the popover's contents to the `ImpersonationSwitcher` panel (an
 * in-place sub-view, not a nested popover). A non-superuser — or a dark
 * deployment — never sees the row, since the probe returns
 * `canImpersonate: false` when the feature flag is off.
 *
 * **Identity + Admin label (Front page tweaks mockup, 2026-09-30).** A
 * superuser / observer sees a header row naming who they are and the role that
 * puts the admin rows in the menu; the console rows sit under an "Admin" label.
 * While viewing as someone, the trigger and header row name the TARGET (the
 * banner says whose edits they are), and a "{First} can access" section links
 * the target's own destinations (`ROLE_LINKS`, moved here from the banner).
 * The menu and the switcher share one width, so swapping views never jumps.
 * Picking a target closes the popover and opens `ViewAsConfirmDialog`.
 *
 * Sign out is a POST `<form>` (not a `<Link>`) — the /api/auth/logout route
 * accepts only POST, so a tricked GET cannot end a session. The Popover
 * primitive provides arrow / Esc keyboarding and focus-return-to-trigger.
 */

const ROW_CLASS =
  "block rounded-sm px-3 py-2 text-sm text-foreground hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground focus:outline-none transition-colors";

/** Leading icon per console destination, keyed by `ConsoleLink["id"]`. */
const SECTION_LABEL_CLASS =
  "px-3 pt-2 pb-1 text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase";

const CONSOLE_LINK_ICON: Record<ConsoleLink["id"], LucideIcon> = {
  "manage-profiles": UsersIcon,
  methods: FlaskConicalIcon,
  units: Building2Icon,
  profiles: UsersIcon,
  matcha: HandCoinsIcon,
  proxy: UsersIcon,
};

/** Generational / degree suffixes that stay whole and aren't the surname. */
const NAME_SUFFIX = /^(jr\.?|sr\.?|ii|iii|iv|md|phd|m\.d\.|ph\.d\.)$/i;

/** Split a display name into first / middles / last, setting a suffix aside. */
function nameParts(name: string) {
  const tokens = name.trim().split(/\s+/);
  const suffix = tokens.length > 2 && NAME_SUFFIX.test(tokens[tokens.length - 1]) ? tokens.pop()! : null;
  const first = tokens[0];
  const last = tokens.length > 1 ? tokens[tokens.length - 1] : null;
  return { first, middles: tokens.slice(1, -1), last, suffix };
}

/** "Terrie Rose Wheeler" → "Terrie R. Wheeler"; two-token names unchanged. */
export function shortName(name: string): string {
  const { first, middles, last, suffix } = nameParts(name);
  if (!last) return first;
  const mid = middles.map((m) => (m.endsWith(".") ? m : `${m[0]}.`));
  return [first, ...mid, last, ...(suffix ? [suffix] : [])].join(" ");
}

/** "Terrie Rose Wheeler" → "TW" (first + surname; a lone token → one letter). */
export function nameInitials(name: string): string {
  const { first, last } = nameParts(name);
  return `${first[0]}${last ? last[0] : ""}`.toUpperCase();
}

export type AccountMenuProps = {
  /**
   * The signed-in scholar's slug + preferred display name, or `null` when no
   * `Scholar` row exists for the session's cwid (a staff superuser case).
   * Optional: the console mount (`context="console"`) omits it and falls back to
   * the `/api/auth/session` probe's `scholar`, since `AdminSubnav` (a server
   * component) has no scholar object to thread in.
   */
  scholar?: { slug: string; preferredName: string } | null;
  /**
   * Show the "View my profile" row. Default true. The public header and the
   * unified console mount both show it (profile actions live in the dropdown).
   */
  showViewProfile?: boolean;
  /**
   * Where the menu is mounted (account-dropdown-nav handoff, Workstream A):
   *   - `"public"` (default) — the site header. The context row is the
   *     superuser "Admin console" roster link (rendered as a normal console row).
   *   - `"console"` — the `/edit` `ConsoleTopBar`. The context row becomes
   *     "Back to Scholars" (→ `/`), and the roster row is dropped (the Profiles
   *     tab already covers it). Trigger styled for the dark console bar.
   */
  context?: "public" | "console";
};

export function AccountMenu({
  scholar,
  showViewProfile = true,
  context = "public",
}: AccountMenuProps) {
  const isConsole = context === "console";
  // In-place sub-view of the popover: the menu rows, or the "View as" switcher.
  const [view, setView] = useState<"menu" | "switcher">("menu");
  const [open, setOpen] = useState(false);
  // The View-as target awaiting confirmation; the dialog lives outside the popover.
  const [pending, setPending] = useState<Candidate | null>(null);
  // The headshot URL that 404'd, so a new target (View as) gets its own try.
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  // Probe on mount, not on open: deferring it made the console rows and
  // "View as…" pop in a beat after the menu opened. The root-layout
  // ImpersonationBanner already probes /api/auth/session on every page, and
  // the probe is shared per page load (`session-probe.ts`), so this adds no
  // request.
  const probe = useImpersonationProbe();
  const canImpersonate = probe?.canImpersonate ?? false;
  // The role-aware console destinations the viewer may open (Manage profiles /
  // Method Families / Units you manage), computed server-side. Empty for a plain
  // scholar or before the probe resolves — the "Manage" section then renders
  // nothing.
  const consoleLinks = probe?.consoleLinks ?? [];
  // The signed-in scholar: the prop (public header) or the probe (console mount).
  const effectiveScholar = scholar ?? probe?.scholar ?? null;
  // A profile-less comms_steward / unit admin (e.g. dwd2001) has no scholar row
  // to name the trigger after, but the probe's `displayName` fallback
  // (`stewardDirectory`) still gives them a real name instead of the bare
  // "Account" default.
  const realName = effectiveScholar?.preferredName ?? probe?.displayName ?? null;
  const impersonating = probe?.impersonating ?? null;
  // Whose profile the View / Edit rows are about: under View as, the target's
  // (none when they have no Scholar row), never the real viewer's.
  const profileSlug = impersonating ? (impersonating.targetSlug ?? null) : (effectiveScholar?.slug ?? null);
  // While viewing as someone the header names THEM, matching the banner.
  const fullName = impersonating?.targetName ?? realName;
  const label = fullName ? shortName(fullName) : "Account";
  const initials = fullName ? nameInitials(fullName) : null;
  // Directory headshot over the initials, for whoever the chip names. A 404
  // (no photo) hides the img and the initials beneath show through.
  const photoCwid = impersonating?.targetCwid ?? probe?.cwid ?? null;
  const photoSrc = initials && photoCwid ? identityImageEndpoint(photoCwid) : null;
  // canImpersonate without superuser = an observer (read-only View as, #2946),
  // unless the probe names the viewer a content editor.
  const adminRole = probe?.isSuperuser
    ? "Superuser"
    : probe?.isContentEditor
      ? "Content Editor"
      : canImpersonate
        ? "Observer"
        : null;
  // In the console the per-role roster link is replaced by "Back to Scholars",
  // so drop the manage-profiles row; any remaining role destinations (Method
  // Families / Units) stay reachable.
  const consoleRows = isConsole
    ? consoleLinks.filter((link) => link.id !== "manage-profiles")
    : consoleLinks;
  const showConsoleSection = isConsole || consoleLinks.length > 0 || canImpersonate;

  // Reset to the menu whenever the popover closes so it reopens on the rows.
  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setView("menu");
  }

  function onPick(c: Candidate) {
    onOpenChange(false);
    setPending(c);
  }

  const identityRow = impersonating ? (
    <div className="flex flex-col gap-0.5 px-3 pt-2 pb-1.5" data-testid="account-menu-identity">
      <span className="text-sm font-medium">
        {impersonating.targetName}{" "}
        <span className="font-mono text-xs font-normal text-muted-foreground">{impersonating.targetCwid}</span>
      </span>
      <span className="text-xs text-muted-foreground">{subjectDescriptor(impersonating)}</span>
    </div>
  ) : adminRole && realName ? (
    <div className="flex flex-col gap-0.5 px-3 pt-2 pb-1.5" data-testid="account-menu-identity">
      <span className="text-sm font-medium">{realName}</span>
      <span className="text-xs text-muted-foreground">
        {probe?.cwid ? (
          <>
            <span className="font-mono">{probe.cwid}</span> · {adminRole}
          </>
        ) : (
          adminRole
        )}
      </span>
    </div>
  ) : null;

  const editRow = (
    <Link href="/edit" className={ROW_CLASS} data-testid="account-menu-edit">
      Edit my profile
    </Link>
  );
  const viewRow =
    showViewProfile && profileSlug ? (
      <Link
        href={profilePath(profileSlug)}
        prefetch={false}
        className={ROW_CLASS}
        data-testid="account-menu-view"
      >
        View my profile
      </Link>
    ) : null;

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        {/* An outlined pill with a headshot avatar, initials as the no-photo
            fallback (Front page tweaks mockup, 2026-09-30). The bare "Account"
            fallback has no name to initial. */}
        <PopoverTrigger
          data-slot="account-menu-trigger"
          className={`inline-flex items-center gap-2 rounded-full border border-white/50 py-1 text-sm font-medium text-white/90 transition-colors hover:border-white hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 ${
            // Every console mount sits in the dark `ConsoleTopBar`; keep its bar height.
            isConsole ? "my-1.5" : ""
          } ${initials ? "pr-3 pl-1" : "px-3"}`}
          aria-label="Account menu"
        >
          {initials ? (
            <span
              aria-hidden="true"
              className={`relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white text-[11px] font-semibold ${
                isConsole ? "text-apollo-bar" : "text-[var(--color-primary-cornell-red)]"
              }`}
            >
              {initials}
              {photoSrc && photoSrc !== failedPhoto ? (
                // eslint-disable-next-line @next/next/no-img-element -- external directory image, 404 fallback
                <img
                  src={photoSrc}
                  alt=""
                  className="absolute inset-0 size-full object-cover"
                  data-testid="account-menu-photo"
                  onError={() => setFailedPhoto(photoSrc)}
                />
              ) : null}
            </span>
          ) : null}
          <span className="max-w-[18ch] truncate">{label}</span>
          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className={`bg-popover ${canImpersonate ? "w-80" : "w-48"} ${view === "switcher" ? "p-2" : "p-1"}`}
          data-slot="account-menu-content"
        >
          {view === "switcher" ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => setView("menu")}
                  className="inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronLeftIcon className="size-3.5" aria-hidden="true" />
                  Back
                </button>
                <span className="ml-auto px-1.5 text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
                  View as
                </span>
              </div>
              <ImpersonationSwitcher onPick={onPick} />
            </div>
          ) : (
            <>
              {identityRow ? (
                <>
                  {identityRow}
                  <Separator className="my-1" />
                </>
              ) : null}
              {impersonating ? (
                <>
                  <p className={SECTION_LABEL_CLASS}>
                    {impersonating.targetName.split(/\s+/)[0]} can access
                  </p>
                  {ROLE_LINKS[impersonating.role].map((link) => (
                    <Link
                      key={link.href}
                      href={link.href}
                      className={ROW_CLASS}
                      data-testid="account-menu-target-link"
                    >
                      {link.label}
                    </Link>
                  ))}
                  <Separator className="my-1" />
                </>
              ) : null}
              {profileSlug ? (
                <>
                  {viewRow}
                  {editRow}
                  <Separator className="my-1" />
                </>
              ) : null}
              {showConsoleSection ? (
                <>
                  <p className={SECTION_LABEL_CLASS}>Admin</p>
                  {isConsole ? (
                    <Link
                      href="/"
                      className={`${ROW_CLASS} flex w-full items-center gap-2`}
                      data-testid="account-menu-back-to-scholars"
                    >
                      <ChevronLeftIcon
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      Back to Scholars
                    </Link>
                  ) : null}
                  {consoleRows.map((link) => {
                    const Icon = CONSOLE_LINK_ICON[link.id];
                    return (
                      <Link
                        key={link.id}
                        href={link.href}
                        className={`${ROW_CLASS} flex w-full items-center gap-2`}
                        data-testid={`account-menu-console-${link.id}`}
                      >
                        <Icon
                          className="size-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        {link.label}
                      </Link>
                    );
                  })}
                  {canImpersonate ? (
                    <button
                      type="button"
                      onClick={() => setView("switcher")}
                      className={`${ROW_CLASS} flex w-full items-center gap-2 text-left`}
                      data-testid="account-menu-view-as"
                    >
                      <EyeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      View as another user…
                    </button>
                  ) : null}
                  <Separator className="my-1" />
                </>
              ) : null}
              <form action="/api/auth/logout" method="POST">
                <button
                  type="submit"
                  className={`${ROW_CLASS} w-full text-left`}
                  data-testid="account-menu-signout"
                >
                  Sign out
                </button>
              </form>
            </>
          )}
        </PopoverContent>
      </Popover>
      <ViewAsConfirmDialog
        candidate={pending}
        readOnly={canImpersonate && !probe?.isSuperuser}
        onClose={() => setPending(null)}
      />
    </>
  );
}
