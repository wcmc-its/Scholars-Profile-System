/**
 * `/api/edit/matcha/feedback` — a user's own answers about a Matcha search:
 *  - 404 while `MATCHA` or `MATCHA_FEEDBACK` is off; the Matcha gate applies;
 *  - every read and write is under the REAL signed-in cwid: another marker's rows are never
 *    returned, and nothing in the request can name another marker;
 *  - under View as nothing is read and every write is refused;
 *  - `participants`: only an enrolled, not-withdrawn participant may write;
 *  - every pick and length is validated server-side;
 *  - the search row's `submissionId` / `top10Shown` / `weights` are written once;
 *  - `verdictAt` moves only when the verdict changes.
 * The db is an in-memory fake of the four tables the route touches. All ids are synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

type Row = Record<string, unknown>;

const { store, mockReadEditRequest, mockResolveEditIdentity, mockLogEditDenial } = vi.hoisted(
  () => ({
    store: {
      subs: [] as Record<string, unknown>[],
      marks: [] as Record<string, unknown>[],
      searches: [] as Record<string, unknown>[],
      participants: [] as Record<string, unknown>[],
    },
    mockReadEditRequest: vi.fn(),
    mockResolveEditIdentity: vi.fn(),
    mockLogEditDenial: vi.fn(),
  }),
);

vi.mock("@/lib/db", () => {
  // A compound-unique `where` ({ a_b_c: { a, b, c } }) is flattened to its fields.
  const flat = (where: Row): Row => {
    const out: Row = {};
    for (const [k, v] of Object.entries(where)) {
      if (v !== null && typeof v === "object" && !(v instanceof Date)) Object.assign(out, v);
      else out[k] = v;
    }
    return out;
  };
  const hit = (row: Row, where: Row = {}) =>
    Object.entries(flat(where)).every(([k, v]) => (row[k] ?? null) === v);
  // `nulls`: the nullable columns a real insert would fill with NULL.
  const table = (rows: Row[], nulls: Row = {}) => ({
    findUnique: async ({ where }: { where: Row }) => rows.find((r) => hit(r, where)) ?? null,
    findFirst: async ({ where }: { where: Row }) => rows.find((r) => hit(r, where)) ?? null,
    findMany: async ({ where }: { where: Row }) => rows.filter((r) => hit(r, where)),
    create: async ({ data }: { data: Row }) => {
      const row = { ...nulls, ...data, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const row = rows.find((r) => hit(r, where))!;
      // As Prisma: an `undefined` field is left as it was.
      for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
      row.updatedAt = new Date();
      return row;
    },
    deleteMany: async ({ where }: { where: Row }) => {
      const keep = rows.filter((r) => !hit(r, where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    },
  });
  const client = {
    sponsorMatchSubmission: table(store.subs),
    matchaFeedbackMark: table(store.marks),
    matchaFeedbackSearch: table(store.searches, {
      verdict: null,
      verdictAt: null,
      realRequest: null,
      comment: null,
    }),
    matchaFeedbackParticipant: table(store.participants),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(client),
  };
  return { db: { read: client, write: client } };
});
vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: mockReadEditRequest,
  resolveEditIdentity: mockResolveEditIdentity,
}));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: mockLogEditDenial }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: async () => false }));

import { DELETE, GET, PUT } from "@/app/api/edit/matcha/feedback/route";
import { db } from "@/lib/db";

const ME = "usr1";
const OTHER = "usr2";
const HASH = "h".repeat(64);
const me = { cwid: ME, isSuperuser: false, isDeveloper: true };

/** Sign in as `session`; `viewedAs` puts a View-as overlay on top of the real `ME`. */
function signIn(session: Row = me, viewedAs: string | null = null) {
  const id = {
    session: viewedAs ? { ...session, cwid: viewedAs } : session,
    realCwid: session.cwid as string,
    impersonatedCwid: viewedAs,
  };
  mockResolveEditIdentity.mockResolvedValue(id);
  return id;
}
function write(body: Row, session: Row = me, viewedAs: string | null = null) {
  const id = signIn(session, viewedAs);
  mockReadEditRequest.mockResolvedValue({
    ok: true,
    ctx: { ...id, effective: id.session, requestId: "req-1", body },
  });
  return {} as NextRequest;
}
const read = (query = "?submissionId=s1&purpose=industry") =>
  GET({ nextUrl: new URL(`http://x/api/edit/matcha/feedback${query}`) } as unknown as NextRequest);

const shown = { submissionId: "s1", purpose: "industry", weights: { fibrosis: 1 }, top10Shown: ["ppl1", "ppl2"] };
const mark = (over: Row = {}) => ({
  ...shown,
  cwid: "ppl1",
  verdict: "yes",
  fitPosition: 1,
  tierShown: "Strong fit",
  ...over,
});
const key = { descriptionHash: HASH, purpose: "industry" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-05T10:00:00Z"));
  process.env.MATCHA = "on";
  process.env.MATCHA_FEEDBACK = "on";
  for (const rows of Object.values(store)) rows.length = 0;
  store.subs.push(
    { id: "s1", descriptionHash: HASH, submittedBy: ME, deletedAt: null },
    { id: "s2", descriptionHash: HASH, submittedBy: ME, deletedAt: null }, // a Re-run
    { id: "theirs", descriptionHash: HASH, submittedBy: OTHER, deletedAt: null },
    { id: "hidden", descriptionHash: "g".repeat(64), submittedBy: ME, deletedAt: new Date() },
  );
  signIn();
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env.MATCHA_FEEDBACK;
});

describe("gates", () => {
  it.each(["off", undefined, "study"])("404s every method while MATCHA_FEEDBACK is %s", async (v) => {
    if (v === undefined) delete process.env.MATCHA_FEEDBACK;
    else process.env.MATCHA_FEEDBACK = v;
    expect((await read()).status).toBe(404);
    expect((await PUT(write(mark()))).status).toBe(404);
    expect((await DELETE(write({ ...shown, cwid: "ppl1" }))).status).toBe(404);
    expect(store.marks).toHaveLength(0);
  });

  it("404s while MATCHA itself is off", async () => {
    process.env.MATCHA = "off";
    expect((await read()).status).toBe(404);
    expect((await PUT(write(mark()))).status).toBe(404);
  });

  it("applies the Matcha gate: no access reads 403, and a write is 403 with a denial log", async () => {
    const outsider = { cwid: "usr9", isSuperuser: false, isDeveloper: false };
    signIn(outsider);
    expect((await read()).status).toBe(403);
    const resp = await PUT(write(mark(), outsider));
    expect(resp.status).toBe(403);
    expect(await resp.json()).toEqual({ ok: false, error: "not_developer_feedback" });
    expect(mockLogEditDenial).toHaveBeenCalledWith(
      expect.objectContaining({ actorCwid: "usr9", reason: "not_developer_feedback" }),
    );
    expect(store.marks).toHaveLength(0);
  });
});

describe("own rows only", () => {
  beforeEach(() => {
    store.marks.push({ ...key, markedBy: OTHER, cwid: "ppl1", verdict: "no", updatedAt: new Date() });
    store.searches.push({ ...key, markedBy: OTHER, verdict: "no", missing: [], top10Shown: [] });
  });

  it("GET returns the caller's marks and search, never another marker's on the same paste", async () => {
    await PUT(write(mark({ cwid: "ppl2", verdict: "maybe" })));
    const body = await (await read()).json();
    expect(body).toMatchObject({ ok: true, available: true, participant: false, viewAs: false });
    expect(body.marks).toHaveLength(1);
    expect(body.marks[0]).toMatchObject({ cwid: "ppl2", verdict: "maybe" });
    expect(body.search).toMatchObject({ verdict: null, top10Shown: ["ppl1", "ppl2"] });
    // Neither the marker nor the hash is on the wire.
    expect(JSON.stringify(body)).not.toContain(OTHER);
    expect(body.marks[0]).not.toHaveProperty("markedBy");
  });

  it("no query parameter can name another marker", async () => {
    const body = await (
      await read(`?submissionId=s1&purpose=industry&markedBy=${OTHER}&marked_by=${OTHER}&cwid=${OTHER}`)
    ).json();
    expect(body.marks).toEqual([]);
    expect(body.search).toBeNull();
  });

  it("GET by hash reads the same rows, and only for a paste the caller ran", async () => {
    await PUT(write(mark()));
    expect((await (await read(`?hash=${HASH}`)).json()).marks).toHaveLength(1);
    expect((await read(`?hash=${"z".repeat(64)}`)).status).toBe(404);
  });

  it("GET 404s for another user's run and for a deleted one", async () => {
    expect((await read("?submissionId=theirs")).status).toBe(404);
    expect((await read("?submissionId=hidden")).status).toBe(404);
  });

  it("GET with no search named answers availability only", async () => {
    expect(await (await read("")).json()).toEqual({
      ok: true,
      available: true,
      participant: false,
      viewAs: false,
      marks: [],
      search: null,
    });
  });

  it("a write is stored under the caller whatever the body says", async () => {
    const resp = await PUT(
      write(mark({ markedBy: OTHER, marked_by: OTHER, descriptionHash: "x".repeat(64) })),
    );
    expect(resp.status).toBe(200);
    const mine = store.marks.filter((m) => m.markedBy === ME);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ ...key, cwid: "ppl1", verdict: "yes" });
    // The other marker's answer for the same person is untouched.
    expect(store.marks.find((m) => m.markedBy === OTHER)).toMatchObject({ verdict: "no" });
  });

  it("a run that is another user's, deleted or unknown is refused and writes nothing", async () => {
    for (const submissionId of ["theirs", "hidden", "nope"]) {
      expect((await PUT(write(mark({ submissionId })))).status).toBe(404);
      expect((await DELETE(write({ ...shown, submissionId, cwid: "ppl1" }))).status).toBe(404);
    }
    expect(store.marks.filter((m) => m.markedBy === ME)).toHaveLength(0);
    expect(store.searches.filter((m) => m.markedBy === ME)).toHaveLength(0);
  });

  it("DELETE clears the caller's mark for that person and no one else's", async () => {
    await PUT(write(mark()));
    const resp = await DELETE(write({ ...shown, cwid: "ppl1", markedBy: OTHER }));
    expect(await resp.json()).toEqual({ ok: true, cleared: "ppl1", count: 1 });
    expect(store.marks).toHaveLength(1);
    expect(store.marks[0].markedBy).toBe(OTHER);
    // Already clear is still success.
    expect(await (await DELETE(write({ ...shown, cwid: "ppl1" }))).json()).toMatchObject({ count: 0 });
  });
});

describe("View as", () => {
  beforeEach(() => {
    // The viewed person has answers of their own on their own run of the paste.
    store.marks.push({ ...key, markedBy: OTHER, cwid: "ppl1", verdict: "no", updatedAt: new Date() });
    store.participants.push({ cwid: OTHER, studyId: "P01", withdrawnAt: null });
  });

  it("refuses every write, and records nothing under either name", async () => {
    const put = await PUT(write(mark({ submissionId: "theirs" }), me, OTHER));
    expect(put.status).toBe(403);
    expect(await put.json()).toEqual({ ok: false, error: "feedback_view_as" });
    expect((await PUT(write({ ...shown, verdict: "yes" }, me, OTHER))).status).toBe(403);
    expect((await DELETE(write({ ...shown, submissionId: "theirs", cwid: "ppl1" }, me, OTHER))).status).toBe(403);
    expect(store.marks).toHaveLength(1);
    expect(store.searches).toHaveLength(0);
  });

  it("GET shows neither the viewed person's answers nor their enrollment", async () => {
    signIn(me, OTHER);
    expect(await (await read("?submissionId=theirs")).json()).toEqual({
      ok: true,
      available: true,
      participant: false,
      viewAs: true,
      marks: [],
      search: null,
    });
  });
});

describe("participants", () => {
  beforeEach(() => {
    process.env.MATCHA_FEEDBACK = "participants";
  });

  it("refuses someone who is not enrolled, and shows them nothing", async () => {
    store.marks.push({ ...key, markedBy: ME, cwid: "ppl1", verdict: "yes", updatedAt: new Date() });
    const put = await PUT(write(mark()));
    expect(put.status).toBe(403);
    expect(await put.json()).toEqual({ ok: false, error: "feedback_unavailable" });
    expect((await DELETE(write({ ...shown, cwid: "ppl1" }))).status).toBe(403);
    expect(store.marks).toHaveLength(1);
    expect(await (await read()).json()).toMatchObject({ available: false, participant: false, marks: [] });
  });

  it("admits an enrolled participant, and refuses one who withdrew", async () => {
    store.participants.push({ cwid: ME, studyId: "P01", withdrawnAt: null });
    expect((await PUT(write(mark()))).status).toBe(200);
    expect(await (await read()).json()).toMatchObject({ available: true, participant: true });

    store.participants[0].withdrawnAt = new Date();
    expect((await PUT(write(mark({ verdict: "no" })))).status).toBe(403);
    expect(await (await read()).json()).toMatchObject({ available: false, participant: false, marks: [] });
  });

  it("with the flag on, a participant is still reported as one (feedback starts switched on)", async () => {
    process.env.MATCHA_FEEDBACK = "on";
    store.participants.push({ cwid: ME, studyId: "P01", withdrawnAt: null });
    expect(await (await read("")).json()).toMatchObject({ available: true, participant: true });
  });
});

describe("validation", () => {
  it.each([
    ["invalid_submission_id", { submissionId: 7 }],
    ["invalid_purpose", { purpose: "nonsense" }],
    ["invalid_weights", { weights: [1, 2] }],
    ["invalid_weights", { weights: { a: "x".repeat(8001) } }],
    ["invalid_top10_shown", { top10Shown: Array.from({ length: 11 }, (_, i) => `ppl${i}`) }],
    ["invalid_top10_shown", { top10Shown: ["ppl1", "ppl1"] }],
    ["invalid_top10_shown", { top10Shown: "ppl1" }],
    ["invalid_cwid", { cwid: "" }],
    ["invalid_cwid", { cwid: "c".repeat(33) }],
    ["invalid_verdict", { verdict: "partly" }],
    ["invalid_verdict", { verdict: null }],
    ["invalid_fit_position", { fitPosition: 0 }],
    ["invalid_fit_position", { fitPosition: 1.5 }],
    ["invalid_fit_position", { fitPosition: "1" }],
    ["invalid_tier_shown", { tierShown: "" }],
    ["invalid_tier_shown", { tierShown: "Strong match" }],
    ["invalid_tier_shown", { tierShown: 3 }],
    // A real purpose, but not one this sign-in may use (purposes are off: Industry only).
    ["invalid_purpose", { purpose: "general" }],
    ["invalid_reason", { verdict: "no", reason: "too_junior" }],
    ["invalid_reason", { verdict: "yes", reason: "topic" }],
    ["invalid_familiarity", { familiarity: "stranger" }],
    ["invalid_familiarity", { verdict: "no", familiarity: "new_person" }],
    ["invalid_note", { note: "n".repeat(301) }],
    ["invalid_note", { note: 5 }],
  ])("a mark is refused with %s for %j", async (error, over) => {
    const resp = await PUT(write(mark(over)));
    expect(resp.status).toBe(400);
    expect((await resp.json()).error).toBe(error);
    expect(store.marks).toHaveLength(0);
    expect(store.searches).toHaveLength(0);
  });

  it.each([
    ["invalid_verdict", { verdict: "maybe" }],
    ["invalid_real_request", { realRequest: "yes" }],
    ["invalid_missing", { missing: "ppl1" }],
    ["invalid_missing", { missing: [""] }],
    ["invalid_missing", { missing: Array.from({ length: 51 }, (_, i) => `ppl${i}`) }],
    ["invalid_comment", { comment: "c".repeat(501) }],
  ])("search answers are refused with %s for %j", async (error, over) => {
    const resp = await PUT(write({ ...shown, ...over }));
    expect(resp.status).toBe(400);
    expect((await resp.json()).error).toBe(error);
    expect(store.searches).toHaveLength(0);
  });

  it("DELETE needs a person", async () => {
    expect((await DELETE(write({ ...shown }))).status).toBe(400);
  });

  it("accepts the longest note and comment, trimmed, and an empty one clears", async () => {
    expect((await PUT(write(mark({ note: ` ${"n".repeat(300)} ` })))).status).toBe(200);
    expect(store.marks[0].note).toBe("n".repeat(300));
    await PUT(write(mark({ note: "  " })));
    expect(store.marks[0].note).toBeNull();
    expect((await PUT(write({ ...shown, comment: "c".repeat(500) }))).status).toBe(200);
    expect(store.searches[0].comment).toBe("c".repeat(500));
  });

  it("accepts each fit label the panel shows, and none", async () => {
    for (const [i, tierShown] of ["Strong fit", "Good fit", "Weak fit", "none"].entries()) {
      expect((await PUT(write(mark({ cwid: `ppl${i}`, tierShown })))).status).toBe(200);
    }
    expect(store.marks.map((m) => m.tierShown)).toEqual(["Strong fit", "Good fit", "Weak fit", "none"]);
  });

  it("a missing purpose is stored as the default, never NULL", async () => {
    await PUT(write(mark({ purpose: undefined })));
    expect(store.marks[0].purpose).toBe("industry");
    expect(store.searches[0].purpose).toBe("industry");
  });
});

describe("marks", () => {
  it("stores what the run showed, and keeps one row per person", async () => {
    const resp = await PUT(write(mark({ familiarity: "new_person" })));
    expect(await resp.json()).toMatchObject({
      ok: true,
      mark: {
        cwid: "ppl1",
        verdict: "yes",
        reason: null,
        familiarity: "new_person",
        note: null,
        submissionId: "s1",
        fitPosition: 1,
        tierShown: "Strong fit",
      },
    });
    await PUT(write(mark({ verdict: "maybe" })));
    expect(store.marks).toHaveLength(1);
    // Not sent, so left as it was.
    expect(store.marks[0]).toMatchObject({ verdict: "maybe", familiarity: "new_person" });
  });

  it("changing the answer clears the other answer's follow-up", async () => {
    await PUT(write(mark({ familiarity: "knew_fit" })));
    await PUT(write(mark({ verdict: "no", reason: "partial" })));
    expect(store.marks[0]).toMatchObject({ verdict: "no", reason: "partial", familiarity: null });
    await PUT(write(mark({ verdict: "yes" })));
    expect(store.marks[0]).toMatchObject({ verdict: "yes", reason: null, familiarity: null });
  });

  it("restamps the run, position, tier and weights only when the answer changes", async () => {
    await PUT(write(mark()));
    const later = { submissionId: "s2", fitPosition: 4, tierShown: "Good fit", weights: { fibrosis: 0.2 } };
    // A note added on a Re-run with moved sliders: the mark still belongs to the first run.
    await PUT(write(mark({ ...later, note: "active in this area" })));
    expect(store.marks[0]).toMatchObject({
      note: "active in this area",
      submissionId: "s1",
      fitPosition: 1,
      tierShown: "Strong fit",
      weights: { fibrosis: 1 },
    });
    await PUT(write(mark({ ...later, verdict: "no" })));
    expect(store.marks[0]).toMatchObject({ verdict: "no", ...later });
  });
});

describe("the search row", () => {
  it("is created by the first mark, and its run, top ten and weights are never overwritten", async () => {
    await PUT(write(mark()));
    expect(store.searches).toHaveLength(1);
    const first = { submissionId: "s1", top10Shown: ["ppl1", "ppl2"], weights: { fibrosis: 1 } };
    expect(store.searches[0]).toMatchObject({ ...key, markedBy: ME, verdict: null, missing: [], ...first });

    const later = { submissionId: "s2", top10Shown: ["ppl9"], weights: { fibrosis: 0.1 } };
    await PUT(write(mark({ ...later, cwid: "ppl9" })));
    const resp = await PUT(write({ ...shown, ...later, verdict: "partly", realRequest: true }));
    expect(store.searches).toHaveLength(1);
    expect(store.searches[0]).toMatchObject({ verdict: "partly", realRequest: true, ...first });
    expect((await resp.json()).search).toMatchObject({ submissionId: "s1", top10Shown: ["ppl1", "ppl2"] });
  });

  it("is created by a search answer when that comes first, with what was shown then", async () => {
    await PUT(write({ ...shown, realRequest: false }));
    expect(store.searches[0]).toMatchObject({
      realRequest: false,
      verdict: null,
      submissionId: "s1",
      top10Shown: ["ppl1", "ppl2"],
    });
    await PUT(write(mark({ submissionId: "s2", top10Shown: ["ppl9"] })));
    expect(store.searches[0]).toMatchObject({ submissionId: "s1", top10Shown: ["ppl1", "ppl2"] });
  });

  it("verdictAt is set when the verdict changes, and only then", async () => {
    await PUT(write({ ...shown, realRequest: true }));
    expect(store.searches[0].verdictAt).toBeNull();

    await PUT(write({ ...shown, verdict: "yes" }));
    const t1 = new Date("2026-01-05T10:00:00Z");
    expect(store.searches[0].verdictAt).toEqual(t1);

    vi.setSystemTime(new Date("2026-01-05T11:00:00Z"));
    // The same verdict again, a comment, a missing person, a mark: none of them move it.
    await PUT(write({ ...shown, verdict: "yes" }));
    await PUT(write({ ...shown, comment: "useful list", missing: ["ppl7", "ppl7"] }));
    await PUT(write(mark()));
    expect(store.searches[0]).toMatchObject({ verdictAt: t1, comment: "useful list", missing: ["ppl7"] });

    await PUT(write({ ...shown, verdict: "partly" }));
    expect(store.searches[0].verdictAt).toEqual(new Date("2026-01-05T11:00:00Z"));
    // Cleared: no verdict, so no time.
    await PUT(write({ ...shown, verdict: null }));
    expect(store.searches[0]).toMatchObject({ verdict: null, verdictAt: null, comment: "useful list" });
  });
});

describe("two first saves at once", () => {
  // The fake tables, without Prisma's types.
  const fake = (table: "matchaFeedbackSearch" | "matchaFeedbackMark") =>
    db.write[table] as unknown as { create: (args: unknown) => Promise<unknown> };
  /** The other save's row lands between this request's read and its insert, as the unique key
   *  reports it. */
  function raceOnce(rows: Row[], table: "matchaFeedbackSearch" | "matchaFeedbackMark", winner: Row) {
    const spy = vi.spyOn(fake(table), "create").mockImplementationOnce(async () => {
      rows.push({ ...winner, createdAt: new Date(), updatedAt: new Date() });
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    });
    return { spy };
  }
  const searchRow = { ...key, markedBy: ME, verdict: null, verdictAt: null, realRequest: null, comment: null, missing: [], submissionId: "s1", top10Shown: ["ppl1", "ppl2"], weights: {} };

  it("a mark that loses the race for the search row is saved on the second pass", async () => {
    const { spy } = raceOnce(store.searches, "matchaFeedbackSearch", searchRow);
    const resp = await PUT(write(mark()));
    expect(resp.status).toBe(200);
    expect(store.searches).toHaveLength(1);
    expect(store.marks).toHaveLength(1);
    spy.mockRestore();
  });

  it("the same mark sent twice at once ends as one row with the later answer", async () => {
    store.searches.push(searchRow);
    const { spy } = raceOnce(store.marks, "matchaFeedbackMark", {
      ...key,
      markedBy: ME,
      cwid: "ppl1",
      verdict: "yes",
    });
    const resp = await PUT(write(mark({ verdict: "maybe" })));
    expect(resp.status).toBe(200);
    expect(store.marks).toHaveLength(1);
    expect(store.marks[0]).toMatchObject({ verdict: "maybe" });
    spy.mockRestore();
  });

  it("a search answer that loses the race is applied to the row the other save created", async () => {
    const { spy } = raceOnce(store.searches, "matchaFeedbackSearch", searchRow);
    const resp = await PUT(write({ ...shown, realRequest: true }));
    expect(resp.status).toBe(200);
    expect(store.searches).toHaveLength(1);
    expect(store.searches[0]).toMatchObject({ realRequest: true });
    spy.mockRestore();
  });

  it("any other failure is still a 500, tried once", async () => {
    const spy = vi.spyOn(fake("matchaFeedbackSearch"), "create").mockRejectedValue(new Error("down"));
    const resp = await PUT(write(mark()));
    expect(resp.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
