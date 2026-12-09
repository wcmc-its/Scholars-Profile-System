/**
 * `components/site/impersonation-banner.tsx` — the one-line "View as" bar
 * (Front page tweaks mockup, 2026-09-30). The target's role links moved to the
 * account menu (`account-menu.test.tsx`, "while viewing as").
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { ImpersonationBanner } from "@/components/site/impersonation-banner";

beforeEach(() => {
  vi.restoreAllMocks();
});

function stubProbe(impersonating: Record<string, unknown> | null) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        authenticated: true,
        scholar: { slug: "paul-albert", preferredName: "Paul Albert" },
        impersonating,
        canImpersonate: true,
        isSuperuser: true,
        consoleLinks: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
}

describe("ImpersonationBanner", () => {
  it("names the target and logs edits to the REAL user (never 'made as Paul')", async () => {
    stubProbe({
      targetCwid: "own001",
      targetName: "Terrie Rose Wheeler",
      role: "curator",
      unitKind: "department",
      unit: "Library",
      startedAt: Math.floor(Date.now() / 1000),
    });
    render(<ImpersonationBanner />);

    const banner = await screen.findByTestId("impersonation-banner");
    expect(banner.textContent).toContain("Viewing as Terrie Rose Wheeler own001 · Curator, Library");
    expect(banner.textContent).toContain("Edits logged to Paul Albert");
    expect(banner.textContent).not.toContain("made as Paul");
    // The role links live in the account menu now, not the bar.
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders nothing when there is no live overlay", async () => {
    const fetchMock = stubProbe(null);
    render(<ImpersonationBanner />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId("impersonation-banner")).toBeNull();
  });

  it("ends View as by itself at 0:00, so the page stops showing the real user's data under the banner", async () => {
    const fetchMock = stubProbe({
      targetCwid: "own001",
      targetName: "Terrie Rose Wheeler",
      role: "curator",
      unitKind: "department",
      unit: "Library",
      startedAt: Math.floor(Date.now() / 1000) - 31 * 60,
    });
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    render(<ImpersonationBanner />);

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/impersonation",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("does not end a live View as", async () => {
    stubProbe({
      targetCwid: "own001",
      targetName: "Terrie Rose Wheeler",
      role: "curator",
      unitKind: "department",
      unit: "Library",
      startedAt: Math.floor(Date.now() / 1000),
    });
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    render(<ImpersonationBanner />);

    await screen.findByTestId("impersonation-banner");
    expect(reload).not.toHaveBeenCalled();
  });
});
