/** Answers on the AI grant matches: who may give one, what is kept with it, and who may read them. */
import { NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { opportunityId: string; cwid: string; answeredBy: string; answer: string };
const m = vi.hoisted(() => ({
  session: vi.fn(), scope: vi.fn(), match: vi.fn(), audit: vi.fn(), viewingAs: null as string | null, rows: [] as unknown[],
}));
vi.mock("@/lib/auth/superuser", async (o) => ({ ...(await o<object>()), isSuperuser: async () => true }));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: m.session,
  impersonationActive: () => m.viewingAs !== null,
}));
vi.mock("@/lib/auth/session-server", () => ({
  getSession: async () => ({ cwid: "adm1", impersonating: m.viewingAs ? { targetCwid: m.viewingAs } : undefined }),
}));
vi.mock("@/lib/auth/session", () => ({ nowSeconds: () => 1_000 }));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: m.audit }));
vi.mock("@/lib/edit/person-names", () => ({ resolvePersonNames: async () => new Map([["adm1", "Ada Admin"], ["ann", "Ann Lee"]]) }));
vi.mock("@/lib/funding/unit-scope", () => ({ loadFundingScope: m.scope }));
vi.mock("@/lib/grant-match/best-people", () => ({
  shownMark: (x: { mark: number | null; closeMark: number | null }) => {
    const mark = x.closeMark ?? x.mark;
    return mark === 3 || mark === 2 ? mark : null;
  },
}));
vi.mock("@/lib/db", () => {
  const rows = () => m.rows as Row[];
  const is = (w: Partial<Row>) => (r: Row) => Object.entries(w).every(([k, v]) => v === undefined || r[k] === v);
  return {
    db: {
      read: { opportunityMatch: { findUnique: m.match }, grantMatchFeedback: { findMany: async () => rows() } },
      write: {
        grantMatchFeedback: {
          findMany: async ({ where }: { where: Partial<Row> }) => rows().filter(is(where)),
          updateMany: async ({ where, data }: { where: Partial<Row>; data: object }) => {
            const hit = rows().filter(is(where));
            for (const r of hit) Object.assign(r, data);
            return { count: hit.length };
          },
          upsert: async (a: { where: { opportunityId_cwid_answeredBy: Partial<Row> }; create: Row; update: object }) => {
            const had = rows().find(is(a.where.opportunityId_cwid_answeredBy));
            if (had) Object.assign(had, a.update);
            else m.rows.push({ updatedAt: new Date("2027-01-02T12:00:00Z"), ...a.create });
          },
          deleteMany: async ({ where }: { where: Partial<Row> }) => {
            m.rows = rows().filter((r) => !is(where)(r));
          },
        },
      },
    },
  };
});

import { GET as EXPORT } from "@/app/api/edit/funding-insights/feedback/export/route";
import { GET, POST } from "@/app/api/edit/funding-insights/feedback/route";

const URL_ = "http://localhost/api/edit/funding-insights/feedback";
const post = async (o: object) =>
  (
    await POST(
      new NextRequest(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ opportunityId: "g1", cwid: "ann", answer: "good", ...o }),
      }),
    )
  ).status;
const get = async () => (await GET(new NextRequest(`${URL_}?opp=g1`))).json();
const match = (o = {}) => ({
  mark: 2, closeMark: 3, closeWhy: "Leads an asthma trial", model: "first", closeModel: "close",
  opportunity: { title: "Asthma Pilots" }, ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  m.rows = [];
  m.viewingAs = null;
  m.session.mockResolvedValue({ cwid: "adm1", isSuperuser: false });
  m.scope.mockResolvedValue([{ name: "Allergy", cwids: ["ann", "bob"] }]);
  m.match.mockResolvedValue(match());
});

describe("who may answer", () => {
  it("lets someone answer about their own units' people only", async () => {
    expect(await post({})).toBe(200);
    expect(await post({ cwid: "eve" })).toBe(403);
    m.scope.mockResolvedValue([]);
    expect(await post({})).toBe(403);
    expect(m.rows).toHaveLength(1);
  });
  it("lets a superuser answer about anyone", async () => {
    m.session.mockResolvedValue({ cwid: "adm1", isSuperuser: true });
    expect(await post({ cwid: "eve" })).toBe(200);
    expect((await get()).cwids).toBeNull();
    expect(m.scope).not.toHaveBeenCalled();
  });
  it("saves and returns nothing under View as, even for a superuser", async () => {
    await post({});
    m.viewingAs = "chair";
    m.session.mockResolvedValue({ cwid: "chair", isSuperuser: false });
    expect(await post({ answer: "bad" })).toBe(403);
    expect(m.rows).toMatchObject([{ answer: "good" }]);
    expect(await get()).toMatchObject({ viewAs: true, saved: [] });
  });
  it("refuses a match that isn't shown, and answers it can't read", async () => {
    m.match.mockResolvedValue(match({ closeMark: 0 }));
    expect(await post({})).toBe(404);
    m.match.mockResolvedValue(null);
    expect(await post({})).toBe(404);
    for (const bad of [
      { answer: "maybe" }, { answer: undefined }, { reason: "wrong_topic" }, { answer: "bad", reason: "toString" },
      { answer: "bad", note: "x".repeat(501) }, { note: "only with bad" }, { cwid: "" }, { opportunityId: 7 },
    ])
      expect(await post(bad)).toBe(400);
    expect(m.rows).toEqual([]);
  });
});

describe("what is kept", () => {
  it("has one row for each person who answers, replaced by a new answer and removed by null", async () => {
    await post({});
    await post({ answer: "bad", reason: "wrong_topic", note: "  Not now " });
    expect(m.rows).toMatchObject([{ answeredBy: "adm1", answer: "bad", reason: "wrong_topic", note: "Not now" }]);
    await post({ answer: null });
    expect(m.rows).toEqual([]);
  });
  it("copies what was shown from the database, and a reread doesn't change it", async () => {
    await post({ answer: "bad", why: "typed in the browser" });
    const shown = { title: "Asthma Pilots", mark: 2, closeMark: 3, why: "Leads an asthma trial", model: "close" };
    expect(m.rows).toMatchObject([shown]);
    m.match.mockResolvedValue(match({ closeMark: 2, closeWhy: "Reread" }));
    await post({ answer: "bad", reason: "other" });
    expect(m.rows).toMatchObject([{ ...shown, reason: "other" }]);
    // A new answer is about what they see now.
    await post({ answer: "good" });
    expect(m.rows).toMatchObject([{ closeMark: 2, why: "Reread", reason: null }]);
  });
});

describe("who may read", () => {
  it("returns a person's own answers and never another administrator's", async () => {
    await post({});
    (m.rows as Row[]).push({ ...(m.rows[0] as Row), answeredBy: "adm2", answer: "bad" });
    expect((await get()).saved).toEqual([{ opp: "g1", cwid: "ann", answer: "good", reason: null, note: null }]);
  });
  it("gives the download to superusers only, never under View as, and records it", async () => {
    await post({ answer: "bad", reason: "bad_reason", note: "=1+1" });
    expect((await EXPORT()).status).toBe(403);
    m.session.mockResolvedValue({ cwid: "adm1", isSuperuser: true });
    m.viewingAs = "chair";
    expect((await EXPORT()).status).toBe(403);
    m.viewingAs = null;
    const res = await EXPORT();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect((wb.worksheets[0].getRow(2).values as unknown[]).slice(1, 9)).toEqual([
      "Ada Admin", "Ann Lee", "Asthma Pilots", "Strong fit", "Leads an asthma trial", "Not a match",
      "The reason shown is wrong", "=1+1",
    ]);
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit.mock.calls[0][1]).toMatchObject({ action: "funding_feedback_export", actorCwid: "adm1", afterValues: { rows: 1 } });
    m.audit.mockRejectedValue(new Error("down"));
    expect((await EXPORT()).status).toBe(500);
  });
});
