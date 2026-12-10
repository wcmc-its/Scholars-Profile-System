/**
 * `components/edit/admin-subnav.tsx` — the superuser admin sub-nav
 * (#497 PR-3c, `slug-personalization-ui-spec.md` § 3.1).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// The strip mounts the real AccountMenu (a client island that probes
// /api/auth/session) at its right end. Stub it so the strip is tested in
// isolation without a live fetch / Popover.
vi.mock("@/components/site/account-menu", () => ({
  AccountMenu: ({ context }: { context?: string }) => (
    <div data-testid="account-menu-stub" data-context={context} />
  ),
}));

import { AdminSubnav, ownSubnavTabs } from "@/components/edit/admin-subnav";

describe("AdminSubnav", () => {
  it("puts the pending-request pill on the one Profile URLs tab when the feature is on", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={3} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-profiles")).toBeTruthy();
    expect(screen.getByTestId("admin-tab-slugs").textContent).toContain("Profile URLs");
    expect(screen.getByTestId("admin-subnav-pending-count").textContent).toBe("3");
    // The queue and the registry share one page — no separate queue tab.
    expect(screen.queryByTestId("admin-tab-slug-requests")).toBeNull();
  });

  it("marks the active tab with aria-current and links the inactive one", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={1} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-profiles").getAttribute("aria-current")).toBe("page");
    // The inactive tab is a link to its surface.
    expect(screen.getByTestId("admin-tab-slugs").getAttribute("href")).toBe("/edit/slugs");
  });

  it("drops the pill when the feature is off (pendingSlugRequests null)", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-profiles")).toBeTruthy();
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
  });

  it("a non-superuser sees Profile URLs only with slugsTab (an observer's read-only grant)", () => {
    const { unmount } = render(
      <AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} superuserSurfaces={false} />,
    );
    expect(screen.queryByTestId("admin-tab-slugs")).toBeNull();
    unmount();
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
        slugsTab
      />,
    );
    expect(screen.getByTestId("admin-tab-slugs").getAttribute("href")).toBe("/edit/slugs");
  });

  it("always shows the Profile URLs tab — even when the request feature is off", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    const tab = screen.getByTestId("admin-tab-slugs");
    expect(tab).toBeTruthy();
    expect(tab.getAttribute("href")).toBe("/edit/slugs");
    // it stays visible even when the slug-request feature is on too
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={3} pendingHonors={null} />);
    expect(screen.getAllByTestId("admin-tab-slugs").length).toBeGreaterThan(0);
  });

  it("marks the Slug-registry tab active with aria-current", () => {
    render(<AdminSubnav ownTabs={[]} active="slugs" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-slugs").getAttribute("aria-current")).toBe("page");
  });

  it("omits the count pill when zero pending", () => {
    render(<AdminSubnav ownTabs={[]} active="slugs" pendingSlugRequests={0} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-slugs").getAttribute("aria-current")).toBe("page");
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
  });

  it("hides the Administrators tab when administratorsTab is null", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} administratorsTab={null} />);
    expect(screen.queryByTestId("admin-tab-administrators")).toBeNull();
  });

  it("hides the Administrators tab when administratorsTab is omitted (undefined)", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.queryByTestId("admin-tab-administrators")).toBeNull();
  });

  it("shows the Administrators tab when administratorsTab is 0 (no badge)", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} administratorsTab={0} />);
    const tab = screen.getByTestId("admin-tab-administrators");
    expect(tab).toBeTruthy();
    expect(tab.getAttribute("href")).toBe("/edit/administrators");
    // 0 is a count, not a badge — the pill only renders for count > 0.
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
  });

  it("marks the Administrators tab active with aria-current", () => {
    render(
      <AdminSubnav ownTabs={[]} active="administrators" pendingSlugRequests={null} pendingHonors={null} administratorsTab={0} />,
    );
    expect(screen.getByTestId("admin-tab-administrators").getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("hides the Method families tab when methodsTab is null/omitted", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} methodsTab={null} />);
    expect(screen.queryByTestId("admin-tab-methods")).toBeNull();
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.queryByTestId("admin-tab-methods")).toBeNull();
  });

  it("shows the Method families tab (linking /edit/methods) when methodsTab is 0", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} methodsTab={0} />);
    const tab = screen.getByTestId("admin-tab-methods");
    expect(tab.getAttribute("href")).toBe("/edit/methods");
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
  });

  it("marks the Method families tab active with aria-current", () => {
    render(<AdminSubnav ownTabs={[]} active="methods" pendingSlugRequests={null} pendingHonors={null} methodsTab={0} />);
    expect(screen.getByTestId("admin-tab-methods").getAttribute("aria-current")).toBe("page");
  });

  it("superuserSurfaces=false, no administratorsTab, shows ONLY Method families (a comms_steward who is not a superuser, not a unit Owner)", () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="methods"
        pendingSlugRequests={3} pendingHonors={null}
        methodsTab={0}
        superuserSurfaces={false}
      />,
    );
    expect(screen.getByTestId("admin-tab-methods")).toBeTruthy();
    expect(screen.queryByTestId("admin-tab-profiles")).toBeNull();
    expect(screen.queryByTestId("admin-tab-slugs")).toBeNull();
    expect(screen.queryByTestId("admin-tab-slug-requests")).toBeNull();
    expect(screen.queryByTestId("admin-tab-administrators")).toBeNull();
  });

  // Gap 3 fix (2026-08-14, docs/edit-console-ia-spec.md) — `administratorsTab`'s
  // show condition used to AND `superuserSurfaces`, unlike every sibling
  // count-vs-null-gated tab (methods/dataQuality/dataSharing below), which hid
  // the tab from exactly the non-superuser unit Owner it exists to serve (D5).
  // This test used to pin that bug as intentional ("superuserSurfaces=false...
  // administratorsTab={0}... expect ... toBeNull()"); it now asserts the fix.
  it("🔴 shows the Administrators tab to a NON-superuser unit Owner (administratorsTab=0, superuserSurfaces=false) — Gap 3 fix", () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="administrators"
        pendingSlugRequests={null} pendingHonors={null}
        administratorsTab={0}
        superuserSurfaces={false}
      />,
    );
    const tab = screen.getByTestId("admin-tab-administrators");
    expect(tab.getAttribute("aria-current")).toBe("page");
    // The rest of the superuser-only strip stays hidden — this is an OWNER,
    // not a superuser.
    expect(screen.queryByTestId("admin-tab-profiles")).toBeNull();
    expect(screen.queryByTestId("admin-tab-slugs")).toBeNull();
  });

  // The nav now renders INSIDE ConsoleTopBar, which owns the account menu —
  // mounting it here too would render it twice. Profile actions live in that
  // menu, so there is still no "My Profile" tab.
  it("does not mount the account menu itself (the top bar does) — no My Profile tab", () => {
    render(<AdminSubnav ownTabs={[]} active="self" pendingSlugRequests={null} pendingHonors={null} methodsTab={0} />);
    expect(screen.queryByTestId("admin-subnav-self-edit")).toBeNull();
    expect(screen.queryByTestId("account-menu-stub")).toBeNull();
    // The console tabs themselves are unaffected.
    expect(screen.getByTestId("admin-tab-methods")).toBeTruthy();
  });

  it('active="self" for a superuser shows the full tab strip (no tab active)', () => {
    render(
      <AdminSubnav ownTabs={[]} active="self" pendingSlugRequests={0} pendingHonors={null} administratorsTab={0} methodsTab={0} />,
    );
    // All admin tabs are present and are links (none active — we're on self).
    for (const id of ["profiles", "slugs", "administrators", "methods"]) {
      const tab = screen.getByTestId(`admin-tab-${id}`);
      expect(tab.getAttribute("aria-current")).toBeNull();
    }
  });

  it('active="self" for a steward-only viewer shows only Method families', () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="self"
        pendingSlugRequests={null} pendingHonors={null}
        methodsTab={0}
        superuserSurfaces={false}
      />,
    );
    expect(screen.getByTestId("admin-tab-methods")).toBeTruthy();
    expect(screen.queryByTestId("admin-tab-profiles")).toBeNull();
  });

  // Reports IA redesign (2026-08-14) — reverses the 2026-08-12 "exclusively via
  // /edit/units" direction. Reports is a dedicated top-level tab, not an
  // Insights peer (see the two-tier grouping suite below for its position),
  // mirroring `usageTab`'s reach pattern: superusers get it via
  // `superuserSurfaces`, everyone else needs the per-page `reportsTab` escape
  // hatch. The center editor's header link (`EditShell`'s `reportsHref`,
  // Phase 1 of this redesign) is a SECOND entry point, not a replacement.
  it("shows the Reports tab (linking /edit/reports) to a superuser by default", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-reports").getAttribute("href")).toBe("/edit/reports");
  });

  it("hides the Reports tab from a non-superuser without reportsTab", () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
      />,
    );
    expect(screen.queryByTestId("admin-tab-reports")).toBeNull();
  });

  it("shows the Reports tab to a non-superuser unit admin via reportsTab", () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="reports"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
        reportsTab
      />,
    );
    expect(screen.getByTestId("admin-tab-reports")).toBeTruthy();
  });

  // The Reports tab's "active" state spans 7 distinct routes (index + 6
  // report detail pages), unlike every other tab where "active" means
  // "already on this exact page" — so unlike e.g. Profiles (an inert span
  // while active), Reports stays a real, clickable link back to its home
  // page even while active.
  it("keeps the Reports tab a clickable link back to /edit/reports even while active", () => {
    render(<AdminSubnav ownTabs={[]} active="reports" pendingSlugRequests={null} pendingHonors={null} />);
    const tab = screen.getByTestId("admin-tab-reports");
    expect(tab.tagName).toBe("A");
    expect(tab.getAttribute("href")).toBe("/edit/reports");
    expect(tab.getAttribute("aria-current")).toBe("page");
  });

  // COI dashboard tab — superuser + `EDIT_DATA_QUALITY_DASHBOARD` only, no
  // grant escape hatch at all (mirrors the `coi` predicate in
  // `lib/edit/console-tabs.server.ts`).
  describe("the COI tab", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("shows the COI tab (linking /edit/coi) to a superuser when the flag is on", () => {
      vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "on");
      render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
      const tab = screen.getByTestId("admin-tab-coi");
      expect(tab.textContent).toContain("COI");
      expect(tab.getAttribute("href")).toBe("/edit/coi");
    });

    it("hides the COI tab from a superuser when the flag is off", () => {
      render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
      expect(screen.queryByTestId("admin-tab-coi")).toBeNull();
    });

    it("hides the COI tab from a non-superuser regardless of the flag", () => {
      vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "on");
      render(
        <AdminSubnav ownTabs={[]}
          active="profiles"
          pendingSlugRequests={null}
          pendingHonors={null}
          superuserSurfaces={false}
          profilesTab
        />,
      );
      expect(screen.queryByTestId("admin-tab-coi")).toBeNull();
    });
  });

  // comms-steward-profile-editing-spec.md §3b — a steward edits org units, so
  // the Units tab is shown via the `unitsTab` capability.
  it("shows the Units tab (linking /edit/units) when unitsTab is true", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} profilesTab unitsTab />);
    expect(screen.getByTestId("admin-tab-units").getAttribute("href")).toBe("/edit/units");
  });

  it("hides the Units tab when unitsTab is false/omitted", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} superuserSurfaces />);
    expect(screen.queryByTestId("admin-tab-units")).toBeNull();
  });

  it('marks the Units tab active with aria-current when active="units"', () => {
    render(<AdminSubnav ownTabs={[]} active="units" pendingSlugRequests={null} pendingHonors={null} unitsTab />);
    expect(screen.getByTestId("admin-tab-units").getAttribute("aria-current")).toBe("page");
  });

  // Gap 2 fix (2026-08-14) — News used to piggyback on `profilesTab`, which a
  // unit Owner/Curator also earns (`/edit/profiles`'s `unitScope !== null`
  // override), showing a link that 404s on `isNewsQueueTabVisible`'s real
  // isSuperuser-or-isCommsSteward gate. `newsTab` is the dedicated escape
  // hatch now, mirroring `reportsTab`.
  describe("the News tab (Gap 2)", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("shows the News tab to a superuser by default", () => {
      vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
      render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
      expect(screen.getByTestId("admin-tab-news-queue").getAttribute("href")).toBe("/edit/news-queue");
    });

    it("shows the News tab to a non-superuser comms_steward via newsTab", () => {
      vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
      render(
        <AdminSubnav ownTabs={[]}
          active="news-queue"
          pendingSlugRequests={null}
          pendingHonors={null}
          superuserSurfaces={false}
          newsTab
        />,
      );
      expect(screen.getByTestId("admin-tab-news-queue")).toBeTruthy();
    });

    it("🔴 does NOT show News to a non-superuser with only profilesTab (e.g. a unit Owner/Curator) — the Gap 2 leak", () => {
      vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
      render(
        <AdminSubnav ownTabs={[]}
          active="profiles"
          pendingSlugRequests={null}
          pendingHonors={null}
          superuserSurfaces={false}
          profilesTab
        />,
      );
      expect(screen.queryByTestId("admin-tab-news-queue")).toBeNull();
    });
  });

  // ── The Matcha tab and its explanatory hover (round-2 §2) ───────────────────
  //
  // The whole suite above never sees this tab: `isMatchaEnabled()` reads env, so it is dark by
  // default and every existing assertion passes with the tab absent. That is precisely how this
  // feature shipped a shortlist that was dark in the default density while six tests clicked
  // "compact" first — so the flag is forced ON here rather than left to the ambient env.
  describe("the Matcha tab (§2)", () => {
    it("renders and links when the flag is on — the HoverCard wrap must not swallow the nav", async () => {
      vi.resetModules();
      vi.doMock("@/lib/api/matcha", () => ({ isMatchaEnabled: () => true }));
      const { AdminSubnav: Subnav } = await import("@/components/edit/admin-subnav");
      render(<Subnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} superuserSurfaces />);
      const tab = screen.getByTestId("admin-tab-matcha");
      expect(tab.textContent).toContain("Matcha");
      // The tab is still a LINK. Wrapping a nav item in a hover trigger that ate its href would
      // be invisible to a render-only assertion — the tab would look right and go nowhere.
      expect(tab.getAttribute("href")).toBe("/edit/matcha");
      vi.doUnmock("@/lib/api/matcha");
    });

    it("carries the explanatory copy — the name is opaque BEFORE you reach the page", async () => {
      vi.resetModules();
      vi.doMock("@/lib/api/matcha", () => ({ isMatchaEnabled: () => true }));
      const { AdminSubnav: Subnav } = await import("@/components/edit/admin-subnav");
      render(<Subnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} superuserSurfaces />);
      const tab = screen.getByTestId("admin-tab-matcha");
      // Radix HoverCard opens on pointerenter (200ms) and on focus. Focus is the deterministic
      // path in jsdom and is the accessibility-relevant one besides.
      fireEvent.focus(tab);
      const panel = await screen.findByText(/Paste the ask\. Get the shortlist\./);
      expect(panel).toBeTruthy();
      expect(panel.parentElement?.textContent).toContain("ranks scholars by fit across all of them");
      vi.doUnmock("@/lib/api/matcha");
    });

    it("leaves every other tab hover-free — the prop is additive, not a sweep", async () => {
      // ⚠ This MUST use the same mocked module as the test above. Written against the static
      // import it passed even when every tab was given the hover — the flag is off there, so the
      // card never opened and the assertion could not fail in either direction. Caught by
      // mutation, not by review.
      vi.resetModules();
      vi.doMock("@/lib/api/matcha", () => ({ isMatchaEnabled: () => true }));
      const { AdminSubnav: Subnav } = await import("@/components/edit/admin-subnav");
      render(<Subnav ownTabs={[]} active="profiles" pendingSlugRequests={3} pendingHonors={null} superuserSurfaces />);
      // Proves the card CAN open in this render — otherwise the negative below is vacuous.
      fireEvent.focus(screen.getByTestId("admin-tab-matcha"));
      await screen.findByText(/Paste the ask\. Get the shortlist\./);
      // …and a tab that was passed no hover opens nothing. The wait is load-bearing: Radix opens
      // on a 200ms delay, so asserting absence synchronously would pass before any card COULD
      // have opened — which is exactly how the first version of this test was vacuous.
      fireEvent.focus(screen.getByTestId("admin-tab-slugs"));
      await new Promise((r) => setTimeout(r, 350));
      expect(screen.getAllByText(/Paste the ask\. Get the shortlist\./)).toHaveLength(1);
      vi.doUnmock("@/lib/api/matcha");
    });

    // The href assertion above passes on an iPhone that cannot use it: Radix's hover
    // trigger preventDefaults `touchstart`, which cancels the click iOS would have
    // synthesized, so the tab navigated NOWHERE on touch (#2588).
    it("re-issues the tap as a click on touch — the hover wrap ate the href on iOS (#2588)", async () => {
      vi.resetModules();
      vi.doMock("@/lib/api/matcha", () => ({ isMatchaEnabled: () => true }));
      const { AdminSubnav: Subnav } = await import("@/components/edit/admin-subnav");
      render(<Subnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} superuserSurfaces />);
      const tab = screen.getByTestId("admin-tab-matcha");
      const clicked: string[] = [];
      tab.addEventListener("click", (ev) => {
        ev.preventDefault(); // jsdom cannot navigate; the href itself is asserted above
        clicked.push((ev.currentTarget as HTMLAnchorElement).getAttribute("href") ?? "");
      });
      expect(fireEvent.touchEnd(tab)).toBe(false); // our handler preventDefaulted the tap
      expect(clicked).toEqual(["/edit/matcha"]);
      vi.doUnmock("@/lib/api/matcha");
    });
  });
});

// ── The Grant Matcha tab ────────────────────────────────────────────────────
//
// Same audience as Matcha (superuser or dev-role), additionally gated on
// GRANT_MATCHA layered over MATCHA. Both flags are env reads inside the server
// component, so they are stubbed ON here rather than left to the ambient env
// (the lesson of the Matcha block above). Unlike Matcha it is a PLAIN link tab
// — no Radix hover content (#1783), so no client wrapper.
describe("AdminSubnav — the Grant Matcha tab", () => {
  afterEach(() => vi.unstubAllEnvs());

  const bothFlagsOn = () => {
    vi.stubEnv("MATCHA", "on");
    vi.stubEnv("GRANT_MATCHA", "on");
  };

  it("renders as a plain link (href /edit/grant-matcha) for a superuser when both flags are on", () => {
    bothFlagsOn();
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    const tab = screen.getByTestId("admin-tab-grant-matcha");
    expect(tab.tagName).toBe("A");
    expect(tab.textContent).toContain("Matcha: Grants");
    expect(tab.getAttribute("href")).toBe("/edit/grant-matcha");
    // …right next to the Matcha tab it layers on.
    expect(screen.getByTestId("admin-tab-matcha")).toBeTruthy();
  });

  it('marks the tab active with aria-current for active="grant-matcha"', () => {
    bothFlagsOn();
    render(<AdminSubnav ownTabs={[]} active="grant-matcha" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.getByTestId("admin-tab-grant-matcha").getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("shows the tab to a pure dev-role viewer via viewerCanUseMatcha", () => {
    bothFlagsOn();
    render(
      <AdminSubnav ownTabs={[]}
        active="grant-matcha"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
        viewerCanUseMatcha
      />,
    );
    expect(screen.getByTestId("admin-tab-grant-matcha")).toBeTruthy();
    // the superuser-only surfaces stay hidden for a pure dev-role viewer
    expect(screen.queryByTestId("admin-tab-slugs")).toBeNull();
  });

  it("matchaTab (Communications) shows Matcha alone, never Grant Matcha", () => {
    bothFlagsOn();
    render(
      <AdminSubnav ownTabs={[]}
        active="matcha"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
        matchaTab
      />,
    );
    expect(screen.getByTestId("admin-tab-matcha")).toBeTruthy();
    expect(screen.queryByTestId("admin-tab-grant-matcha")).toBeNull();
  });

  it("hides the tab from a non-superuser, non-developer even with both flags on", () => {
    bothFlagsOn();
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        pendingSlugRequests={null}
        pendingHonors={null}
        superuserSurfaces={false}
        profilesTab
      />,
    );
    expect(screen.queryByTestId("admin-tab-grant-matcha")).toBeNull();
  });

  it("stays hidden while GRANT_MATCHA is off, even with MATCHA on", () => {
    vi.stubEnv("MATCHA", "on");
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.queryByTestId("admin-tab-grant-matcha")).toBeNull();
    // Matcha itself is unaffected — GRANT_MATCHA only layers on top.
    expect(screen.getByTestId("admin-tab-matcha")).toBeTruthy();
  });

  it("stays hidden while MATCHA is off, even with GRANT_MATCHA on — the dependency runs one way", () => {
    vi.stubEnv("GRANT_MATCHA", "on");
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.queryByTestId("admin-tab-grant-matcha")).toBeNull();
  });

  it("lands in the Tools group menu when CONSOLE_SUBNAV_GROUPED is on", async () => {
    bothFlagsOn();
    vi.stubEnv("CONSOLE_SUBNAV_GROUPED", "on");
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    fireEvent.focus(screen.getByTestId("admin-group-tools"));
    const menu = await screen.findByTestId("admin-group-menu-tools");
    const tab = menu.querySelector('[data-testid="admin-tab-grant-matcha"]');
    expect(tab).toBeTruthy();
    expect(tab!.getAttribute("href")).toBe("/edit/grant-matcha");
  });
});

describe("AdminSubnav — the Honors tab (#1762)", () => {
  it("shows the tab with its pending count as a pill", () => {
    // Round 4 dropped the pill; restored 2026-09-28 alongside News and Media highlights.
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={7} />);
    const tab = screen.getByTestId("admin-tab-honors-queue");
    expect(tab.getAttribute("href")).toBe("/edit/honors-queue");
    expect(tab.textContent).toBe("Honors7");
    expect(tab.querySelector('[data-testid="admin-subnav-pending-count"]')?.textContent).toBe("7");
  });

  it("hides the tab when the count is null", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} />);
    expect(screen.queryByTestId("admin-tab-honors-queue")).toBeNull();
  });

  it("🔴 shows the tab to a NON-superuser honors_curator", () => {
    // The regression this pins: the tab was gated on `superuserSurfaces &&`, which
    // is false for a curator — so the Honors tab rendered only for superusers, and
    // (because the prop was optional and defaulted to null) only on the Honors page
    // itself. The Research Dean's office could reach their own queue solely by
    // typing the URL. That is #1767's "an honors surface nobody could find",
    // verbatim. The caller decides visibility by passing a count vs null; this
    // component must not second-guess it with a superuser check.
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        superuserSurfaces={false}
        profilesTab
        pendingSlugRequests={null}
        pendingHonors={3}
      />,
    );
    expect(screen.queryByTestId("admin-tab-honors-queue")).toBeTruthy();
  });

  it("still hides the URL-requests tab from a non-superuser", () => {
    // The counterpart: the slug tab genuinely IS superuser-only, so dropping
    // `superuserSurfaces` from the honors tab must not have leaked to its
    // neighbour.
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        superuserSurfaces={false}
        profilesTab
        pendingSlugRequests={4}
        pendingHonors={3}
      />,
    );
    expect(screen.queryByTestId("admin-tab-slug-requests")).toBeNull();
  });

  it("renders a zero count rather than hiding an empty queue", () => {
    // 0 is not null: an empty queue is a real, reachable state and the tab must
    // stay put, or a curator with nothing to do concludes the surface vanished.
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={0} />);
    expect(screen.queryByTestId("admin-tab-honors-queue")).toBeTruthy();
  });
});

describe("AdminSubnav — the Titles queue tab (formerly report 10)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is hidden unless the caller says the viewer has it", () => {
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} pendingTitles={5} />);
    expect(screen.queryByTestId("admin-tab-titles-queue")).toBeNull();
  });

  it("shows 'Titles' linking to /edit/titles-queue, with the Needs review count as its pill", () => {
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        superuserSurfaces={false}
        pendingSlugRequests={null}
        pendingHonors={null}
        titlesTab
        pendingTitles={12}
      />,
    );
    const tab = screen.getByTestId("admin-tab-titles-queue");
    expect(tab.getAttribute("href")).toBe("/edit/titles-queue");
    expect(tab.textContent).toBe("Titles12");
    expect(tab.querySelector('[data-testid="admin-subnav-pending-count"]')?.textContent).toBe("12");
  });

  it("a failed count (null) keeps the tab and drops only the pill; zero shows no pill", () => {
    const { unmount } = render(
      <AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} titlesTab pendingTitles={null} />,
    );
    expect(screen.getByTestId("admin-tab-titles-queue").textContent).toBe("Titles");
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
    unmount();
    render(<AdminSubnav ownTabs={[]} active="profiles" pendingSlugRequests={null} pendingHonors={null} titlesTab pendingTitles={0} />);
    expect(screen.getByTestId("admin-tab-titles-queue")).toBeTruthy();
    expect(screen.queryByTestId("admin-subnav-pending-count")).toBeNull();
  });

  it("News and Media highlights carry their Pending counts as pills", () => {
    vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
    vi.stubEnv("MEDIA_HIGHLIGHTS_SECTION", "on");
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        superuserSurfaces={false}
        pendingSlugRequests={null}
        pendingHonors={null}
        newsTab
        pendingNews={4}
        pendingClips={null}
      />,
    );
    expect(screen.getByTestId("admin-tab-news-queue").textContent).toBe("News4");
    // A failed count keeps the tab and drops only the pill.
    expect(screen.getByTestId("admin-tab-media-highlights-queue").textContent).toBe("Media highlights");
  });

  it("is marked current on its own page", () => {
    render(
      <AdminSubnav ownTabs={[]} active="titles-queue" pendingSlugRequests={null} pendingHonors={null} titlesTab pendingTitles={3} />,
    );
    expect(screen.getByTestId("admin-tab-titles-queue").getAttribute("aria-current")).toBe("page");
  });

  it("lands in the Queues group menu, pill included, when CONSOLE_SUBNAV_GROUPED is on", async () => {
    vi.stubEnv("CONSOLE_SUBNAV_GROUPED", "on");
    vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
    render(
      <AdminSubnav ownTabs={[]} active="titles-queue" pendingSlugRequests={null} pendingHonors={0} titlesTab pendingTitles={4} />,
    );
    const group = screen.getByTestId("admin-group-queues");
    expect(group.getAttribute("aria-current")).toBe("page");
    fireEvent.focus(group);
    const menu = await screen.findByTestId("admin-group-menu-queues");
    const tab = menu.querySelector('[data-testid="admin-tab-titles-queue"]');
    expect(tab?.getAttribute("href")).toBe("/edit/titles-queue");
    expect(tab?.querySelector('[data-testid="admin-subnav-pending-count"]')?.textContent).toBe("4");
  });
});

// ── Two-tier grouping, behind CONSOLE_SUBNAV_GROUPED ────────────────────────
//
// `docs/2026-07-20-console-subnav-two-tier-spec.md`. The flag defaults OFF, so
// every assertion ABOVE this block is now also the regression pin for the
// flag-off path: the visibility refactor (inline JSX guards → one computed list)
// had to leave that DOM byte-identical, and 35 untouched tests say it did.
//
// Each flag here is stubbed rather than left to the ambient env. That is the
// lesson of the Matcha block above: `isMatchaEnabled()` reads env, so a suite
// that leaves it ambient asserts against a tab that is simply absent, and passes
// in both directions.
describe("AdminSubnav — two-tier grouping (CONSOLE_SUBNAV_GROUPED)", () => {
  afterEach(() => vi.unstubAllEnvs());

  /** Everything a full superuser sees: all 14 tabs visible, all four groups populated. */
  const allOn = {
    pendingSlugRequests: 2,
    pendingHonors: 0,
    administratorsTab: 0,
    methodsTab: 0,
    unitsTab: true,
  } as const;

  function grouped() {
    vi.stubEnv("CONSOLE_SUBNAV_GROUPED", "on");
    vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
    vi.stubEnv("CORE_PAGES", "on");
    vi.stubEnv("MATCHA", "on");
    vi.stubEnv("GRANT_MATCHA", "on");
  }

  it("collapses 15 tabs into a 6-item tier 1", () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    // Profiles + Org units stay top-level; the other thirteen become four groups.
    for (const id of ["profiles", "units"]) expect(screen.getByTestId(`admin-tab-${id}`)).toBeTruthy();
    for (const g of ["queues", "registries", "insights", "tools"])
      expect(screen.getByTestId(`admin-group-${g}`)).toBeTruthy();
    // …and the grouped members are NOT in tier 1 — no group is active here, so
    // they are not in the DOM at all. This is the assertion that would fail if
    // grouping silently rendered both tiers flat.
    for (const id of ["slug-requests", "slugs", "usage", "matcha", "cores", "activity", "etl-status"])
      expect(screen.queryByTestId(`admin-tab-${id}`)).toBeNull();
  });

  it("links a group entry to its first visible member's existing href — no route moved", () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    // Queues' first visible member is Honors. A group entry is a plain
    // <Link>, never a hover menu or a button (#1783).
    expect(screen.getByTestId("admin-group-queues").getAttribute("href")).toBe("/edit/honors-queue");
    expect(screen.getByTestId("admin-group-registries").getAttribute("href")).toBe("/edit/slugs");
    expect(screen.getByTestId("admin-group-insights").getAttribute("href")).toBe("/edit/activity");
    expect(screen.getByTestId("admin-group-tools").getAttribute("href")).toBe("/edit/matcha");
  });

  it("derives the active group correctly for every grouped id", () => {
    // The map is the whole mechanism — a mis-slotted id sends the wrong group
    // entry maroon.
    const expected: Record<string, string> = {
      "honors-queue": "queues", "news-queue": "queues", "titles-queue": "queues", cores: "queues",
      slugs: "registries", administrators: "registries", methods: "registries",
      activity: "insights", usage: "insights", "etl-status": "insights",
      matcha: "tools", "grant-matcha": "tools",
    };
    for (const [id, group] of Object.entries(expected)) {
      grouped();
      const { unmount } = render(<AdminSubnav ownTabs={[]} active={id as never} {...allOn} />);
      // The collapsed group entry carries the active marker; its members live in the
      // (closed) hover menu, not a persistent tier-2 row.
      expect(screen.getByTestId(`admin-group-${group}`).getAttribute("aria-current")).toBe("page");
      expect(screen.queryByTestId(`admin-subnav-tier2-${group}`)).toBeNull();
      unmount();
      vi.unstubAllEnvs();
    }
  });

  it("reveals a group's members in a hover menu — not a persistent tier-2 row", async () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    // Closed by default: no member is in the DOM, and there is no tier-2 row.
    expect(screen.queryByTestId("admin-tab-slugs")).toBeNull();
    expect(screen.queryByTestId("admin-subnav-tier2-registries")).toBeNull();
    // Focus the group entry to open its menu — Registries is inactive here, so its
    // trigger is a focusable <Link> (a mouse hover does the same).
    fireEvent.focus(screen.getByTestId("admin-group-registries"));
    const menu = await screen.findByTestId("admin-group-menu-registries");
    for (const id of ["slugs", "administrators", "methods"])
      expect(menu.querySelector(`[data-testid="admin-tab-${id}"]`)).toBeTruthy();
    // a member of a DIFFERENT group is not smuggled in
    expect(menu.querySelector('[data-testid="admin-tab-usage"]')).toBeNull();
  });

  // ── Touch (#2588) ─────────────────────────────────────────────────────────
  // Radix HoverCard is mouse-only AND hostile to touch: its trigger preventDefaults
  // `touchstart`, which on iOS cancels the synthesized click, so a tap reached neither
  // the menu nor the group's own href — the whole grouped nav was inert on an iPhone.
  // The hover/focus tests above cannot see that: focus is not a tap.
  it("opens a group menu on TOUCH — the tap used to reach nothing at all (#2588)", async () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    const trigger = screen.getByTestId("admin-group-registries");
    // `false` = a handler preventDefaulted, i.e. the tap opens the menu rather than
    // falling through to the first member's href.
    expect(fireEvent.touchEnd(trigger)).toBe(false);
    const menu = await screen.findByTestId("admin-group-menu-registries");
    expect(menu.querySelector('[data-testid="admin-tab-administrators"]')).toBeTruthy();
    // …and it toggles: a second tap closes it.
    fireEvent.touchEnd(trigger);
    await waitFor(() => expect(screen.queryByTestId("admin-group-menu-registries")).toBeNull());
  });

  it("opens the ACTIVE group's menu on touch too — its <span> trigger has no href to fall back on", async () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="slugs" {...allOn} />);
    const trigger = screen.getByTestId("admin-group-registries");
    expect(trigger.getAttribute("href")).toBeNull();
    fireEvent.touchEnd(trigger);
    const menu = await screen.findByTestId("admin-group-menu-registries");
    expect(menu.querySelector('[data-testid="admin-tab-methods"]')).toBeTruthy();
  });

  it("renders no tier-2 sub-bar in any state — the hover menu replaced it", () => {
    grouped();
    for (const active of ["profiles", "slugs", "honors-queue", "self"]) {
      const { unmount } = render(<AdminSubnav ownTabs={[]} active={active as never} {...allOn} />);
      for (const g of ["queues", "registries", "insights", "tools"])
        expect(screen.queryByTestId(`admin-subnav-tier2-${g}`)).toBeNull();
      unmount();
    }
  });

  it("the sub-xl menu names the current tab and lists every tab under its group heading", () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="usage" {...allOn} />);
    const trigger = screen.getByTestId("console-nav-sheet-trigger");
    expect(trigger.textContent).toBe("Usage");
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    for (const h of ["Queues", "Registries", "Insights", "Tools"]) expect(dialog.textContent).toContain(h);
    const usage = [...dialog.querySelectorAll("a")].find((a) => a.textContent === "Usage")!;
    expect(usage.getAttribute("href")).toBe("/edit/usage");
    expect(usage.getAttribute("aria-current")).toBe("page");
    // Only the current page's group starts open; Queues shows its item count.
    expect([...dialog.querySelectorAll("a")].some((a) => a.getAttribute("href") === "/edit/slugs")).toBe(false);
    const registries = [...dialog.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Registries"))!;
    expect(registries.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(registries);
    // Pending count carried onto the Profile URLs link.
    const slug = [...dialog.querySelectorAll("a")].find((a) => a.getAttribute("href") === "/edit/slugs")!;
    expect(slug.textContent).toBe("Profile URLs2");
  });

  it("the sub-xl menu's Jump to filters every item into one list, tagged with its group", () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="usage" {...allOn} />);
    fireEvent.click(screen.getByTestId("console-nav-sheet-trigger"));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(screen.getByLabelText("Jump to"), { target: { value: "url" } });
    const hrefs = [...dialog.querySelectorAll("nav a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/edit/slugs");
    expect(hrefs).not.toContain("/edit/usage");
    fireEvent.change(screen.getByLabelText("Jump to"), { target: { value: "zzz" } });
    expect(dialog.textContent).toContain("No pages match “zzz”");
  });

  it('active="self" renders tier 1 only — no tier 2 row', () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="self" {...allOn} />);
    expect(screen.getByTestId("admin-group-queues")).toBeTruthy();
    for (const g of ["queues", "registries", "insights", "tools"])
      expect(screen.queryByTestId(`admin-subnav-tier2-${g}`)).toBeNull();
  });

  it("omits a group entirely when all its members are hidden", () => {
    grouped();
    // A comms_steward: no superuser surfaces, no admin/data-quality props ⇒
    // Registries loses Profile URLs + Administrators, Insights loses everything.
    render(
      <AdminSubnav ownTabs={[]}
        active="profiles"
        pendingSlugRequests={null}
        pendingHonors={null}
        methodsTab={0}
        superuserSurfaces={false}
        profilesTab
      />,
    );
    expect(screen.queryByTestId("admin-group-insights")).toBeNull();
    expect(screen.queryByTestId("admin-tab-usage")).toBeNull();
  });

  // Single-member promotion. Narrow roles are the common case here, and without
  // this each one's entire console becomes a two-click funnel through a group
  // wrapper that only ever contains the one tab they can reach.
  describe("single-member promotion", () => {
    it("honors_curator → Queues={Honors} renders Honors directly in tier 1", () => {
      grouped();
      render(
        <AdminSubnav ownTabs={[]} active="honors-queue" pendingSlugRequests={null} pendingHonors={3} superuserSurfaces={false} />,
      );
      const tab = screen.getByTestId("admin-tab-honors-queue");
      expect(tab.getAttribute("aria-current")).toBe("page");
      expect(screen.queryByTestId("admin-group-queues")).toBeNull();
      expect(screen.queryByTestId("admin-subnav-tier2-queues")).toBeNull();
    });

    it("comms_steward → News and Method families both promoted, under their own labels", () => {
      grouped();
      render(
        <AdminSubnav ownTabs={[]}
          active="news-queue"
          pendingSlugRequests={null}
          pendingHonors={null}
          methodsTab={0}
          superuserSurfaces={false}
          profilesTab
          unitsTab
          newsTab
        />,
      );
      expect(screen.getByTestId("admin-tab-news-queue").textContent).toContain("News");
      expect(screen.getByTestId("admin-tab-methods").textContent).toContain("Method families");
      expect(screen.queryByTestId("admin-group-queues")).toBeNull();
      expect(screen.queryByTestId("admin-group-registries")).toBeNull();
    });

    it("non-superuser unit admin → Insights={Usage} promoted", () => {
      grouped();
      render(
        <AdminSubnav ownTabs={[]}
          active="usage"
          pendingSlugRequests={null}
          pendingHonors={null}
          superuserSurfaces={false}
          unitsTab
          usageTab
        />,
      );
      expect(screen.getByTestId("admin-tab-usage").getAttribute("aria-current")).toBe("page");
      expect(screen.queryByTestId("admin-group-insights")).toBeNull();
    });

    // The real unit-admin shape: `usage` and `orcidCoverage` share one predicate
    // (`viewerCanViewUsage`), so a grant holder always gets BOTH and Insights
    // becomes a 2-member group rather than a promoted lone Usage tab.
    it("non-superuser unit admin with both usage tabs → Insights grouped, ORCID coverage inside it", async () => {
      grouped();
      render(
        <AdminSubnav ownTabs={[]}
          active="orcid-coverage"
          pendingSlugRequests={null}
          pendingHonors={null}
          superuserSurfaces={false}
          unitsTab
          usageTab
          orcidCoverageTab
        />,
      );
      expect(screen.getByTestId("admin-group-insights").getAttribute("aria-current")).toBe("page");
      fireEvent.focus(screen.getByTestId("admin-group-insights"));
      expect(order(await screen.findByTestId("admin-group-menu-insights"))).toEqual([
        "admin-tab-usage",
        "admin-tab-orcid-coverage",
      ]);
    });

    // 12-10: a research security viewer (also an observer) found the console but
    // not the way back to the dashboard, the fifth item under Insights.
    const markProps = {
      active: "profiles" as const,
      pendingSlugRequests: null,
      pendingHonors: null,
      superuserSurfaces: false,
      profilesTab: true,
      usageTab: true,
      orcidCoverageTab: true,
      coiTab: true,
      dataSharingTab: 0,
      researchSecurityTab: true,
    };

    it("CONSOLE_OWN_TABS on: an own tab leaves its group for the top level", async () => {
      grouped();
      vi.stubEnv("CONSOLE_OWN_TABS", "on");
      render(<AdminSubnav {...markProps} ownTabs={["research-security"]} />);
      const tier1 = screen.getByTestId("admin-subnav-tier1");
      expect(tier1.querySelector('[data-testid="admin-tab-research-security"]')).not.toBeNull();
      fireEvent.click(screen.getByTestId("admin-group-insights"));
      expect(order(await screen.findByTestId("admin-group-menu-insights"))).not.toContain(
        "admin-tab-research-security",
      );
    });

    it("CONSOLE_OWN_TABS off: own tabs stay in their groups (today's bar)", () => {
      grouped();
      render(<AdminSubnav {...markProps} ownTabs={["research-security"]} />);
      const tier1 = screen.getByTestId("admin-subnav-tier1");
      expect(tier1.querySelector('[data-testid="admin-tab-research-security"]')).toBeNull();
      // Today's label is still a link to the group's first member.
      expect(screen.getByTestId("admin-group-insights").tagName).toBe("A");
    });

    // Promoted: Profiles, Org units + 7 own + Registries = 10 > 9.
    it("CONSOLE_OWN_TABS on: over the 9-entry cap nothing is promoted", () => {
      grouped();
      vi.stubEnv("CONSOLE_OWN_TABS", "on");
      const own = ["usage", "orcid-coverage", "coi", "data-sharing", "research-security", "activity", "etl-status"] as const;
      render(
        <AdminSubnav
          {...markProps}
          unitsTab
          activityTab
          etlStatusTab
          methodsTab={0}
          administratorsTab={0}
          newsTab
          ownTabs={own}
        />,
      );
      const tier1 = screen.getByTestId("admin-subnav-tier1");
      expect(tier1.querySelector('[data-testid="admin-tab-research-security"]')).toBeNull();
      expect(screen.getByTestId("admin-group-insights")).not.toBeNull();
    });

    it("CONSOLE_OWN_TABS on: a group label is a button that opens its menu", async () => {
      grouped();
      vi.stubEnv("CONSOLE_OWN_TABS", "on");
      render(<AdminSubnav {...markProps} ownTabs={[]} />);
      const label = screen.getByTestId("admin-group-insights");
      expect(label.tagName).toBe("BUTTON");
      expect(label.getAttribute("href")).toBeNull();
      fireEvent.click(label);
      expect(await screen.findByTestId("admin-group-menu-insights")).not.toBeNull();
      expect(label.getAttribute("aria-expanded")).toBe("true");
    });

    it("ownSubnavTabs maps console tabs to bar tabs", () => {
      const none = Object.fromEntries(
        ["profiles", "units", "slugRequests", "slugs", "honors", "news", "administrators", "methods", "reports", "coi",
          "dataSharing", "researchSecurity", "activity", "usage", "orcidCoverage", "etlStatus", "cores", "matcha",
          "grantMatcha", "fundableWork", "roleVocabulary", "titles", "grantAttribution", "orcidQueue"].map((k) => [k, false]),
      );
      expect(ownSubnavTabs({ ...none, researchSecurity: true, news: true } as never)).toEqual([
        "news-queue",
        "media-highlights-queue",
        "research-security",
      ]);
    });

    it("dev-role viewer → Tools={Matcha} promoted while GRANT_MATCHA is off, grouped when on", () => {
      vi.stubEnv("CONSOLE_SUBNAV_GROUPED", "on");
      vi.stubEnv("MATCHA", "on");
      const props = {
        active: "matcha",
        pendingSlugRequests: null,
        pendingHonors: null,
        superuserSurfaces: false,
        viewerCanUseMatcha: true,
      } as const;
      const { unmount } = render(<AdminSubnav ownTabs={[]} {...props} />);
      expect(screen.getByTestId("admin-tab-matcha").textContent).toContain("Matcha");
      expect(screen.queryByTestId("admin-group-tools")).toBeNull();
      unmount();
      // Flipping GRANT_MATCHA on gives Tools a second member, so the group appears.
      vi.stubEnv("GRANT_MATCHA", "on");
      render(<AdminSubnav ownTabs={[]} {...props} />);
      expect(screen.getByTestId("admin-group-tools").getAttribute("aria-current")).toBe("page");
      expect(screen.queryByTestId("admin-subnav-tier2-tools")).toBeNull();
    });
  });

  // 🔴 #1783. Composing a Radix HoverCard inside the SERVER `admin-subnav.tsx`
  // silently dropped the subtree once — a 200 with a render-error digest, invisible
  // to jsdom. The group hover menu is Radix, so it lives in the CLIENT
  // `AdminGroupMenu`; opening a group's menu proves the composition survives and its
  // members render (Matcha included, now a plain link — no nested HoverCard).
  it("opens a group's hover menu and renders its members — the #1783 guard", async () => {
    grouped();
    // Tools is inactive here (Profiles is active), so its trigger is a focusable
    // <Link> that opens the menu on focus.
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    fireEvent.focus(screen.getByTestId("admin-group-tools"));
    const menu = await screen.findByTestId("admin-group-menu-tools");
    const matcha = menu.querySelector('[data-testid="admin-tab-matcha"]');
    expect(matcha).toBeTruthy();
    expect(matcha!.getAttribute("href")).toBe("/edit/matcha");
    expect(menu.querySelector('[data-testid="admin-tab-grant-matcha"]')).toBeTruthy();
  });

  // Order is spec-pinned twice — the tier-1 bar as `Profiles · Org units · Queues ·
  // Registries · Insights · Tools`, and "member order within each group preserves
  // today's left-to-right bar order, except Cores". On origin/master that order was
  // implicit in a single JSX literal; grouping introduces TWO new independent
  // sources for it (GROUP_ORDER, and the tier-1 spread composition), and every
  // other assertion in this file locates nodes by testid, so an order-only edit
  // would move the console nav off spec with the whole suite green. jsdom cannot
  // verify layout, but DOM sequence is not layout — it observes that exactly.
  const order = (container: HTMLElement) =>
    Array.from(
      container.querySelectorAll("[data-testid^='admin-tab-'], [data-testid^='admin-group-']"),
    ).map((n) => n.getAttribute("data-testid"));

  it("renders tier 1 in the spec's order", () => {
    grouped();
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    expect(order(screen.getByTestId("admin-subnav-tier1"))).toEqual([
      "admin-tab-profiles",
      "admin-tab-units",
      "admin-group-queues",
      "admin-group-registries",
      // Reports IA redesign (2026-08-14) — its own single-member group, so it
      // renders as a plain tab (not a dropdown) right where GROUP_ORDER puts
      // it: left of Insights.
      "admin-tab-reports",
      "admin-group-insights",
      "admin-group-tools",
    ]);
  });

  it("lists a group's menu members in today's left-to-right bar order, with Cores moved into Queues", async () => {
    grouped();
    // Active on Profiles so every group entry is an inactive, focusable <Link>.
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    fireEvent.focus(screen.getByTestId("admin-group-queues"));
    expect(order(await screen.findByTestId("admin-group-menu-queues"))).toEqual([
      "admin-tab-honors-queue",
      "admin-tab-news-queue",
      "admin-tab-cores",
    ]);
    fireEvent.focus(screen.getByTestId("admin-group-registries"));
    expect(order(await screen.findByTestId("admin-group-menu-registries"))).toEqual([
      "admin-tab-slugs",
      "admin-tab-administrators",
      "admin-tab-methods",
    ]);
    // Reports is its own single-member group now (left of Insights, not
    // inside it — see the tier-1 order test above), so it never appears in
    // this menu.
    fireEvent.focus(screen.getByTestId("admin-group-insights"));
    expect(order(await screen.findByTestId("admin-group-menu-insights"))).toEqual([
      "admin-tab-activity",
      "admin-tab-usage",
      "admin-tab-etl-status",
      "admin-tab-orcid-coverage",
    ]);
  });

  // The Insights menu reads Activity, Usage, Data sync, ORCID, COI, Data
  // sharing (2026-11-14). "Data sync" is the label only — the id and route
  // stay `etl-status`.
  it("orders the full Insights menu Activity · Usage · Data sync · ORCID · COI · Data sharing", async () => {
    grouped();
    vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "on");
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} dataSharingTab={0} />);
    fireEvent.focus(screen.getByTestId("admin-group-insights"));
    const menu = await screen.findByTestId("admin-group-menu-insights");
    expect(order(menu)).toEqual([
      "admin-tab-activity",
      "admin-tab-usage",
      "admin-tab-etl-status",
      "admin-tab-orcid-coverage",
      "admin-tab-coi",
      "admin-tab-data-sharing",
    ]);
    const sync = menu.querySelector('[data-testid="admin-tab-etl-status"]');
    expect(sync!.textContent).toContain("Data sync");
    expect(sync!.textContent).not.toContain("ETL");
    expect(sync!.getAttribute("href")).toBe("/edit/etl-status");
    // "ORCID" in the nav; the route and id stay `orcid-coverage`.
    const orcid = menu.querySelector('[data-testid="admin-tab-orcid-coverage"]');
    expect(orcid!.textContent?.trim()).toBe("ORCID");
    expect(orcid!.getAttribute("href")).toBe("/edit/orcid-coverage");
  });

  it("is dark by default — the flag off reproduces the flat tab strip", () => {
    vi.stubEnv("NEWS_APPROVAL_QUEUE", "on");
    vi.stubEnv("CORE_PAGES", "on");
    render(<AdminSubnav ownTabs={[]} active="profiles" {...allOn} />);
    expect(order(screen.getByTestId("admin-subnav-tier1"))).toEqual(
      [
        "profiles", "units", "honors-queue", "news-queue", "slugs",
        "administrators", "methods", "reports", "activity", "usage", "etl-status", "orcid-coverage", "cores",
      ].map((id) => `admin-tab-${id}`),
    );
    for (const g of ["queues", "registries", "insights", "tools"])
      expect(screen.queryByTestId(`admin-group-${g}`)).toBeNull();
  });
});
