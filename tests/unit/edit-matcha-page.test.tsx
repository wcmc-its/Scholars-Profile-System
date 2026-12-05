/**
 * `app/edit/matcha/page.tsx` — the panel's permissions must match the export route's. A
 * Communications grant holder is also a comms steward, so `withObserverView` never sets
 * `isObserver` on their read session; the page asks the directory, as the export route does.
 * The returned JSX is inspected unevaluated (no render).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const { mockGetSession, mockIsObserver } = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockIsObserver: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("__NOT_FOUND__");
  },
  redirect: (url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  },
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: mockGetSession }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: mockIsObserver }));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/components/edit/console-shell", () => ({ ConsoleShell: () => null }));
vi.mock("@/components/edit/forbidden-edit-page", () => ({ ForbiddenEditPage: () => null }));
vi.mock("@/components/edit/matcha-panel", () => ({ MatchaPanel: () => null }));

import MatchaPage from "@/app/edit/matcha/page";
import type { MatchaPurposeAccess } from "@/lib/edit/matcha-purposes";

async function panelPurposes(): Promise<MatchaPurposeAccess> {
  const shell = (await MatchaPage()) as ReactElement<{ children: ReactElement }>;
  const panel = shell.props.children as ReactElement<{ purposes: MatchaPurposeAccess }>;
  return panel.props.purposes;
}

beforeEach(() => {
  vi.stubEnv("MATCHA", "on");
  vi.stubEnv("MATCHA_PURPOSES", "on");
  mockIsObserver.mockResolvedValue(false);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

const COMMS = {
  cwid: "comm1",
  isSuperuser: false,
  isDeveloper: false,
  isCommunications: true,
  // A Communications grant also confers the steward role, so the observer view is not applied.
  isCommsSteward: true,
  isObserver: false,
};

describe("/edit/matcha page purposes", () => {
  it("gives the union: Communications who is also an observer may download in the panel", async () => {
    mockGetSession.mockResolvedValue(COMMS);
    mockIsObserver.mockResolvedValue(true);
    const p = await panelPurposes();
    expect(p).toMatchObject({
      canDownload: true,
      canReport: true,
      canDraft: true,
      canEmail: false,
    });
    expect(mockIsObserver).toHaveBeenCalledWith("comm1");
  });

  it("keeps Communications alone from downloading", async () => {
    mockGetSession.mockResolvedValue(COMMS);
    const p = await panelPurposes();
    expect(p).toMatchObject({ canDownload: false, canReport: true, canDraft: true });
  });

  it("does not ask the directory for a superuser", async () => {
    mockGetSession.mockResolvedValue({ cwid: "su1", isSuperuser: true, isCommsSteward: true });
    const p = await panelPurposes();
    expect(p).toMatchObject({ canDownload: true, canEmail: true });
    expect(mockIsObserver).not.toHaveBeenCalled();
  });
});
