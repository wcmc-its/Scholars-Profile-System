/** POST /api/edit/funding/event: who is saved, who never is, and what is refused. */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  effective: vi.fn(),
  real: vi.fn(),
  viewAs: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/lib/auth/superuser", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth/superuser")>()),
  isSuperuser: async () => true,
}));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: m.effective,
  impersonationActive: m.viewAs,
}));
vi.mock("@/lib/auth/session-server", () => ({ getSession: m.real }));
vi.mock("@/lib/auth/session", () => ({ nowSeconds: () => 1_000 }));
vi.mock("@/lib/db", () => ({ db: { write: { fundingListEvent: { create: m.create } } } }));

import { POST } from "@/app/api/edit/funding/event/route";

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest("http://localhost/api/edit/funding/event", {
      method: "POST",
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
      body: JSON.stringify(body),
    }),
  );
/** `target` set = `cwid` is using "View as" on them. */
const signIn = (cwid: string, target?: string) => {
  m.real.mockResolvedValue({ cwid, impersonating: target ? { targetCwid: target } : undefined });
  m.effective.mockResolvedValue({ cwid: target ?? cwid, isSuperuser: false });
  m.viewAs.mockReturnValue(target !== undefined);
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("FUNDING_EVENT_EXCLUDED_CWIDS", "zzz0001, ZZZ0002");
  vi.spyOn(console, "error").mockImplementation(() => {});
  signIn("abc1234");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/edit/funding/event", () => {
  it("saves each kind for a signed-in person with no role", async () => {
    await post({ kind: "view" });
    await post({ kind: "open", opportunityId: "grants_gov:1" });
    await post({ kind: "funder", opportunityId: "grants_gov:1" });
    expect(m.create.mock.calls.map(([a]) => a.data)).toEqual([
      { actorCwid: "abc1234", kind: "view", opportunityId: null },
      { actorCwid: "abc1234", kind: "open", opportunityId: "grants_gov:1" },
      { actorCwid: "abc1234", kind: "funder", opportunityId: "grants_gov:1" },
    ]);
  });

  it("refuses a signed-out visitor and another site", async () => {
    expect((await post({ kind: "view" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    m.real.mockResolvedValue(null);
    m.effective.mockResolvedValue(null);
    expect((await post({ kind: "view" })).status).toBe(401);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("saves the real person under View as, not the one they view as", async () => {
    signIn("abc1234", "def5678");
    await post({ kind: "view" });
    expect(m.create.mock.calls[0][0].data.actorCwid).toBe("abc1234");
  });

  it("never saves an excluded person, whatever the case, nor when they use View as", async () => {
    for (const who of ["zzz0001", "ZZZ0001", "zzz0002"]) {
      signIn(who);
      expect(await (await post({ kind: "view" })).json()).toEqual({ ok: true, recorded: false });
    }
    signIn("zzz0001", "abc1234");
    await post({ kind: "view" });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("still saves someone else who views as an excluded person", async () => {
    signIn("abc1234", "zzz0001");
    await post({ kind: "view" });
    expect(m.create.mock.calls[0][0].data.actorCwid).toBe("abc1234");
  });

  it.each([undefined, "", " , "])("saves nothing and logs when the list is %j", async (v) => {
    vi.stubEnv("FUNDING_EVENT_EXCLUDED_CWIDS", v);
    expect(await (await post({ kind: "view" })).json()).toEqual({ ok: true, recorded: false });
    expect(m.create).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("is not set"));
  });

  it.each([
    [{}, "invalid_kind"],
    [{ kind: "close" }, "invalid_kind"],
    [{ kind: "open" }, "invalid_opportunity_id"],
    [{ kind: "funder", opportunityId: " " }, "invalid_opportunity_id"],
    [{ kind: "open", opportunityId: "x".repeat(129) }, "invalid_opportunity_id"],
    [{ kind: "open", opportunityId: 5 }, "invalid_opportunity_id"],
    [{ kind: "view", opportunityId: "grants_gov:1" }, "invalid_opportunity_id"],
  ])("refuses %j", async (body, error) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(error);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("answers 500 when the write fails", async () => {
    m.create.mockRejectedValue(new Error("down"));
    expect((await post({ kind: "view" })).status).toBe(500);
  });
});
