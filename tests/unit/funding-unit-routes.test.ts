/** The unit view's routes: only the viewer's own people, addresses for a draft, and the record. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  session: vi.fn(), scope: vi.fn(), evidence: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), scholars: vi.fn(), count: vi.fn(),
}));
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveEditSession: m.session,
  impersonationActive: () => false,
}));
vi.mock("@/lib/auth/session-server", () => ({ getSession: async () => ({ cwid: "adm1" }) }));
vi.mock("@/lib/auth/session", () => ({ nowSeconds: () => 1_000 }));
vi.mock("@/lib/funding/unit-scope", () => ({ loadFundingScope: m.scope }));
vi.mock("@/lib/grant-match/best-people", () => ({ EVIDENCE_PEOPLE: 5, loadEvidence: m.evidence }));
vi.mock("@/lib/api/matcha-report", () => ({
  loadOfficerContact: async () => ({ name: "Ada Admin", email: "ada@example.org", dept: null }),
}));
vi.mock("@/lib/profile/email-visibility-flags", () => ({
  exportEmailCell: (r: { email: string | null }) => r.email ?? "",
  isEmailExportableByReleaseCode: () => true,
}));
vi.mock("@/lib/db", () => ({
  db: {
    read: { scholar: { findMany: m.scholars }, opportunity: { count: m.count } },
    write: {
      fundingSent: {
        createMany: m.createMany,
        findMany: async () => m.createMany.mock.calls[0][0].data.map((d: object, i: number) => ({ id: BigInt(i + 1), ...d })),
        deleteMany: m.deleteMany,
      },
    },
  },
}));

import { GET } from "@/app/api/edit/funding-insights/evidence/route";
import { DELETE, GET as SENDER, POST } from "@/app/api/edit/funding-insights/send/route";

const URL_ = "http://localhost/api/edit/funding-insights";
const call = (fn: typeof POST, method: string, body: unknown) =>
  fn(
    new NextRequest(`${URL_}/send`, {
      method,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify(body),
    }),
  );
const post = (body: unknown) => call(POST, "POST", body);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  m.session.mockResolvedValue({ cwid: "adm1", isSuperuser: false });
  m.scope.mockResolvedValue([{ name: "Allergy", cwids: ["ann", "bob"] }]);
  m.evidence.mockResolvedValue({ ann: [] });
  m.count.mockImplementation(async ({ where }) => where.opportunityId.in.length);
  m.scholars.mockResolvedValue([
    { cwid: "ann", preferredName: "Ann Lee", email: "ann@example.org", roleCategory: "full_time_faculty" },
    { cwid: "bob", preferredName: "Bob Ray", email: null, roleCategory: "full_time_faculty" },
  ]);
  m.deleteMany.mockResolvedValue({ count: 1 });
});

describe("sender", () => {
  it("gives the caller's own name for the sign-off, and nothing without a session", async () => {
    expect(await (await SENDER()).json()).toMatchObject({ sender: { name: "Ada Admin", dept: null } });
    m.session.mockResolvedValue(null);
    expect((await SENDER()).status).toBe(401);
  });
});

describe("evidence", () => {
  const get = (q: string) => GET(new NextRequest(`${URL_}/evidence?${q}`));
  it("answers for the viewer's own people only", async () => {
    expect((await get("opp=g:1&cwids=ann")).status).toBe(200);
    expect((await get("opp=g:1&cwids=ann,eve")).status).toBe(403);
    m.scope.mockResolvedValue([]);
    expect((await get("opp=g:1&cwids=ann")).status).toBe(403);
    m.session.mockResolvedValue(null);
    expect((await get("opp=g:1&cwids=ann")).status).toBe(401);
    expect(m.evidence).toHaveBeenCalledTimes(1);
  });
  it("refuses more people than it can read at once", async () => {
    expect((await get("opp=g:1&cwids=a,b,c,d,e,f")).status).toBe(400);
  });
});

describe("send", () => {
  it("returns the addresses, and records only the people who have one", async () => {
    const r = await post({ opportunityIds: ["g:1"], cwids: ["ann", "bob"] });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      contacts: [{ cwid: "ann", email: "ann@example.org" }],
      missing: [{ cwid: "bob", name: "Bob Ray" }],
      sent: [{ id: "1", opportunityId: "g:1", cwid: "ann", by: "adm1", byName: "Ada Admin" }],
    });
    expect(m.createMany.mock.calls[0][0].data).toHaveLength(1);
  });
  it("gives no address and writes nothing for someone outside the unit", async () => {
    expect((await post({ opportunityIds: ["g:1"], cwids: ["ann", "eve"] })).status).toBe(403);
    expect(m.scholars).not.toHaveBeenCalled();
    expect(m.createMany).not.toHaveBeenCalled();
  });
  it.each([
    ["more than 50 people", { opportunityIds: ["g:1"], cwids: Array.from({ length: 51 }, (_, i) => `p${i}`) }],
    ["several grants to several people", { opportunityIds: ["g:1", "g:2"], cwids: ["ann", "bob"] }],
    ["no one", { opportunityIds: ["g:1"], cwids: [] }],
    ["a bad list", { opportunityIds: "g:1", cwids: ["ann"] }],
  ])("refuses %s", async (_, body) => {
    expect((await post(body)).status).toBe(400);
    expect(m.createMany).not.toHaveBeenCalled();
  });
  it("refuses a grant we don't have", async () => {
    m.count.mockResolvedValue(0);
    expect((await post({ opportunityIds: ["nope"], cwids: ["ann"] })).status).toBe(400);
  });
  it("removes only the signed-in person's own records", async () => {
    expect((await call(DELETE, "DELETE", { ids: ["7"] })).status).toBe(200);
    expect(m.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [7n] }, sentBy: "adm1" } });
    expect((await call(DELETE, "DELETE", { ids: ["7; drop"] })).status).toBe(400);
  });
});
