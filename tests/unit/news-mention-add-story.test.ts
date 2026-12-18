/**
 * "Add a story": `POST /api/edit/news-mention` with `action: "add"` publishes a
 * story the feeds missed, at once, as a CURATOR row; never overwrites a row on
 * file for that person and link; same authorization as hide / show.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  readEditRequest: vi.fn(),
  appendAuditRow: vi.fn(),
  authorizeOverviewWrite: vi.fn(),
  txFindUnique: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: h.appendAuditRow }));
vi.mock("@/lib/edit/overview-authz", () => ({ authorizeOverviewWrite: h.authorizeOverviewWrite }));
vi.mock("@/lib/edit/revalidation", () => ({
  reflectVisibilityChange: vi.fn(),
  resolveAffectedProfiles: vi.fn(async () => []),
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: { newsMention: { findUnique: vi.fn() } },
    write: {
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) =>
        fn({ newsMention: { findUnique: h.txFindUnique, create: h.create } }),
      ),
    },
  },
}));

import { parseAddBody, POST } from "@/app/api/edit/news-mention/route";

const good = {
  action: "add",
  cwid: "ABC1001",
  url: "https://radio.example.org/story",
  title: "An invented story",
  outlet: "Example Radio",
  date: "2026-10-24",
};

function post(body: Record<string, unknown>) {
  h.readEditRequest.mockResolvedValue({
    ok: true,
    ctx: {
      session: { cwid: "cur1001", isSuperuser: false },
      realCwid: "cur1001",
      impersonatedCwid: null,
      body,
      requestId: "req-1",
    },
  });
  return POST(new Request("http://x/api/edit/news-mention", { method: "POST" }) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.authorizeOverviewWrite.mockResolvedValue({ ok: true });
  h.txFindUnique.mockResolvedValue(null);
  h.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: "new-1", ...data }));
});

describe("parseAddBody", () => {
  it("accepts a press story and normalizes the cwid", () => {
    const p = parseAddBody(good);
    expect(p).toMatchObject({ ok: true, cwid: "abc1001", outlet: "Example Radio" });
  });
  it("a blank outlet is a Weill Cornell story (null)", () => {
    expect(parseAddBody({ ...good, outlet: "  " })).toMatchObject({ ok: true, outlet: null });
  });
  it.each([
    ["url", { url: "javascript:alert(1)" }],
    ["url", { url: "not a link" }],
    ["title", { title: " " }],
    ["date", { date: "2026-02-30" }],
    ["date", { date: "" }],
    ["cwid", { cwid: "" }],
  ])("refuses a bad %s", (field, patch) => {
    expect(parseAddBody({ ...good, ...patch })).toEqual({ ok: false, field });
  });
});

describe("add a story", () => {
  it("creates a published CURATOR row, shown on the profile, human-touched", async () => {
    const res = await post(good);
    expect(res.status).toBe(200);
    expect(h.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        cwid: "abc1001",
        url: good.url,
        outlet: "Example Radio",
        publishedAt: new Date("2026-10-24T00:00:00Z"),
        status: "published",
        showOnProfile: true,
        source: "CURATOR",
        enteredByCwid: "cur1001",
      }),
    });
    expect(h.appendAuditRow).toHaveBeenCalledTimes(1);
  });

  it("checks authorization against the target scholar", async () => {
    h.authorizeOverviewWrite.mockResolvedValue({ ok: false, reason: "not_self" });
    const res = await post(good);
    expect(res.status).toBe(403);
    expect(h.authorizeOverviewWrite).toHaveBeenCalledWith(expect.objectContaining({ entityId: "abc1001" }));
    expect(h.create).not.toHaveBeenCalled();
  });

  it("refuses a link already on file for that person", async () => {
    h.txFindUnique.mockResolvedValue({ status: "published" });
    const res = await post(good);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "story_exists" });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("never brings back a link marked Not me", async () => {
    h.txFindUnique.mockResolvedValue({ status: "rejected" });
    const res = await post(good);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "story_rejected" });
  });

  it("400s a bad body before touching the database", async () => {
    const res = await post({ ...good, url: "ftp://x" });
    expect(res.status).toBe(400);
    expect(h.authorizeOverviewWrite).not.toHaveBeenCalled();
  });
});
