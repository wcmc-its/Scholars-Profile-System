/**
 * ORCID iDs step 7: Confirm, Not them and Undo for a person with no scholar row
 * (`decidePersonOrcid`, `POST /api/edit/orcid-queue/not-in-scholars/decide`), and
 * one iD, one holder across `scholar.orcid` and `person_orcid` (`assertOrcidFree`).
 * Every person, CWID and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => {
  const matches = (r: Row, w: Row = {}) =>
    Object.entries(w).every(([k, c]) => {
      const v = r[k];
      if (c && typeof c === "object" && !(c instanceof Date)) {
        const o = c as { in?: unknown[]; not?: unknown; gte?: Date };
        if (o.in) return o.in.includes(v);
        if ("not" in o) return v !== o.not;
        if (o.gte) return (v as Date) >= o.gte;
      }
      return v === c;
    });
  const unique = (w: Row) => {
    const [only] = Object.values(w);
    return Object.keys(w).length === 1 && only && typeof only === "object" ? (only as Row) : w;
  };
  const table = (rows: Row[] = []) => {
    const t = {
      rows,
      findUnique: vi.fn(
        async (a: { where: Row }) => t.rows.find((r) => matches(r, unique(a.where))) ?? null,
      ),
      findMany: vi.fn(async (a?: { where?: Row }) => t.rows.filter((r) => matches(r, a?.where))),
      count: vi.fn(
        async (a?: { where?: Row }) => t.rows.filter((r) => matches(r, a?.where)).length,
      ),
      create: vi.fn(async (a: { data: Row }) => void t.rows.push({ ...a.data })),
      deleteMany: vi.fn(async (a: { where: Row }) => {
        const before = t.rows.length;
        t.rows = t.rows.filter((r) => !matches(r, a.where));
        return { count: before - t.rows.length };
      }),
    };
    return t;
  };
  const tx = {
    scholar: table(),
    scholarIdentityLink: table(),
    personOrcid: table(),
    personOrcidCandidate: table(),
    personOrcidDismissal: table(),
    personOrcidEvidence: table(),
    orcidCandidateEvidence: table(),
  };
  return { tx, table, appendAuditRow: vi.fn(), readEditRequest: vi.fn() };
});

vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: h.appendAuditRow }));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));
vi.mock("@/lib/db", () => ({
  db: { write: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(h.tx)) } },
}));

import { POST } from "@/app/api/edit/orcid-queue/not-in-scholars/decide/route";
import { POST as BULK } from "@/app/api/edit/orcid-queue/not-in-scholars/bulk-confirm/route";
import { assertOrcidFree } from "@/lib/edit/orcid-queue.server";
import { decidePersonOrcid } from "@/lib/edit/person-orcid.server";

const ID_A = "0000-0000-0000-087X";
const ID_B = "0000-0000-0000-0511";
const T0 = new Date("2026-12-08T15:00:00Z");
const meta = (actor = "lib0001", ts = T0) => ({
  actor,
  impersonatedCwid: null,
  requestId: "r",
  ts,
});
const tx = h.tx as never;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(h.tx) as (keyof typeof h.tx)[]) h.tx[k] = h.table();
  h.tx.personOrcidCandidate.rows = [
    { cwid: "alm1001", orcid: ID_A },
    { cwid: "alm1001", orcid: ID_B },
    { cwid: "alm2002", orcid: ID_B },
  ];
  for (const f of [
    "ORCID_LIBRARIAN_QUEUE",
    "ORCID_NOT_IN_SCHOLARS_VIEW",
    "ORCID_NOT_IN_SCHOLARS_DECIDE",
  ])
    process.env[f] = "on";
});

describe("decidePersonOrcid", () => {
  it("refuses a confirm while another of the person's iDs is open; Not them on it frees the confirm", async () => {
    expect(
      await code(decidePersonOrcid(tx, { cwid: "alm1001", orcid: ID_A }, "confirm", meta())),
    ).toBe("competing");
    await decidePersonOrcid(tx, { cwid: "alm1001", orcid: ID_B }, "dismiss", meta());
    await decidePersonOrcid(tx, { cwid: "alm1001", orcid: ID_A }, "confirm", meta());
    expect(h.tx.personOrcid.rows).toEqual([
      {
        cwid: "alm1001",
        orcid: ID_A,
        confirmedAt: T0,
        confirmedBy: "lib0001",
        method: "librarian",
      },
    ]);
    expect(
      h.appendAuditRow.mock.calls.map((c) => [
        c[1].targetEntityType,
        c[1].action,
        c[1].afterValues,
      ]),
    ).toEqual([
      ["person_orcid", "orcid_librarian_dismiss", { orcid: ID_B, reason: "not_this_person" }],
      ["person_orcid", "orcid_librarian_confirm", { orcid: ID_A, method: "librarian" }],
    ]);
  });

  it("a unit administrator's confirm is method unit_admin; the audit row names the unit", async () => {
    const via = { kind: "department" as const, code: "GS" };
    await decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "confirm", { ...meta("ua00001"), via });
    expect(h.tx.personOrcid.rows[0]).toMatchObject({ confirmedBy: "ua00001", method: "unit_admin" });
    expect(h.appendAuditRow.mock.calls[0]![1].afterValues).toEqual({
      orcid: ID_B,
      method: "unit_admin",
      edited_via: "unit_admin",
      via_unit_type: "department",
      via_unit_code: "GS",
    });
  });

  it("one iD, one holder: refused when a scholar or another person holds it", async () => {
    h.tx.scholar.rows = [{ cwid: "sch3003", orcid: ID_B, deletedAt: null }];
    expect(
      await code(decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "confirm", meta())),
    ).toBe("held_by_other");
    h.tx.scholar.rows = [];
    h.tx.personOrcid.rows = [{ cwid: "alm1001", orcid: ID_B }];
    expect(
      await code(decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "confirm", meta())),
    ).toBe("held_by_other");
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("a pair not on the list, or already ruled out, is refused", async () => {
    expect(
      await code(decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_A }, "dismiss", meta())),
    ).toBe("not_in_queue");
    await decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "dismiss", meta());
    expect(
      await code(decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "confirm", meta())),
    ).toBe("dismissed");
  });

  it("Undo: only the actor's own decision, inside 15 minutes", async () => {
    await decidePersonOrcid(tx, { cwid: "alm2002", orcid: ID_B }, "confirm", meta());
    const pair = { cwid: "alm2002", orcid: ID_B };
    expect(await code(decidePersonOrcid(tx, pair, "undo_confirm", meta("lib0002")))).toBe(
      "undo_expired",
    );
    const late = new Date(T0.getTime() + 16 * 60 * 1000);
    expect(await code(decidePersonOrcid(tx, pair, "undo_confirm", meta("lib0001", late)))).toBe(
      "undo_expired",
    );
    await decidePersonOrcid(tx, pair, "undo_confirm", meta());
    expect(h.tx.personOrcid.rows).toEqual([]);
    expect(h.appendAuditRow.mock.calls.at(-1)![1].afterValues).toEqual({
      orcid: ID_B,
      unconfirmed: true,
    });
  });
});

describe("assertOrcidFree", () => {
  it("refuses an iD in person_orcid for another CWID, not for the same one", async () => {
    h.tx.personOrcid.rows = [{ cwid: "alm1001", orcid: ID_A }];
    expect(await code(assertOrcidFree(tx, "sch3003", ID_A))).toBe("held_by_other");
    expect(await code(assertOrcidFree(tx, "alm1001", ID_A))).toBe("ok");
  });
});

describe("POST …/not-in-scholars/decide", () => {
  const req = (
    body: Row,
    session: Row = { isSuperuser: true },
    impersonatedCwid: string | null = null,
  ) => {
    h.readEditRequest.mockResolvedValue({
      ok: true,
      ctx: { session, realCwid: "lib0001", impersonatedCwid, body, requestId: "r" },
    });
    return new Request("http://x", { method: "POST" }) as never;
  };

  it("404 with the flag off; 403 under View as and for anyone but a superuser", async () => {
    process.env.ORCID_NOT_IN_SCHOLARS_DECIDE = "off";
    expect((await POST(req({}))).status).toBe(404);
    process.env.ORCID_NOT_IN_SCHOLARS_DECIDE = "on";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const body = { cwid: "alm2002", orcid: ID_B, decision: "confirm" };
    expect((await POST(req(body, { isSuperuser: true }, "vas0001"))).status).toBe(403);
    expect((await POST(req(body, { isSuperuser: false }))).status).toBe(403);
    expect(h.tx.personOrcid.rows).toEqual([]);
  });

  it("a pair sent from Publication Manager: 404 with ORCID_RPM_PROPOSAL off; a superuser decides it with it on", async () => {
    h.tx.personOrcidCandidate.rows = [{ cwid: "rpm7001", orcid: ID_A, personKind: "reciter_person" }];
    const body = { cwid: "rpm7001", orcid: ID_A, decision: "confirm" };
    process.env.ORCID_RPM_PROPOSAL = "off";
    try {
      const off = await POST(req(body));
      expect([off.status, ((await off.json()) as { error: string }).error]).toEqual([404, "not_in_queue"]);
      expect(h.tx.personOrcid.rows).toEqual([]);
      process.env.ORCID_RPM_PROPOSAL = "on";
      expect((await POST(req(body))).status).toBe(200);
      expect(h.tx.personOrcid.rows).toMatchObject([{ cwid: "rpm7001", orcid: ID_A, method: "librarian" }]);
    } finally {
      delete process.env.ORCID_RPM_PROPOSAL;
    }
  });

  it("400 for a bad decision or iD; a refusal keeps its code", async () => {
    expect((await POST(req({ cwid: "alm2002", orcid: ID_B, decision: "queue" }))).status).toBe(400);
    expect((await POST(req({ cwid: "alm2002", orcid: "nope", decision: "confirm" }))).status).toBe(
      400,
    );
    const res = await POST(req({ cwid: "alm1001", orcid: ID_A, decision: "confirm" }));
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      409,
      "competing",
    ]);
    const ok = await POST(req({ cwid: "alm2002", orcid: ID_B, decision: "confirm" }));
    expect(ok.status).toBe(200);
    expect(h.tx.personOrcid.rows).toHaveLength(1);
  });
});

describe("POST …/not-in-scholars/bulk-confirm", () => {
  const ID_C = "0000-0000-0000-0327";
  const bulk = async (body: Row, isSuperuser = true, viewAs: string | null = null) => {
    h.readEditRequest.mockResolvedValue({
      ok: true,
      ctx: { session: { isSuperuser }, realCwid: "lib0001", impersonatedCwid: viewAs, body, requestId: "r" },
    });
    const res = await BULK(new Request("http://x", { method: "POST" }) as never);
    const data = (await res.json().catch(() => null)) as { results?: Row[] } | null;
    return { status: res.status, codes: data?.results?.map((r) => (r.ok ? "ok" : r.code)) };
  };
  const A = { cwid: "alm3003", orcid: ID_A };
  const C = { cwid: "alm4004", orcid: ID_C };
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.tx.personOrcidCandidate.rows = [
      { ...A, personKind: "former_scholar" },
      { ...C, personKind: "phd_alumnus" },
    ];
    h.tx.personOrcidEvidence.rows = [
      { ...A, band: "strong" },
      { ...C, band: "strong" },
    ];
  });

  it("404 with the flag off; 403 under View as and for a unit administrator; nothing written", async () => {
    process.env.ORCID_NOT_IN_SCHOLARS_DECIDE = "off";
    expect((await bulk({ pairs: [A] })).status).toBe(404);
    process.env.ORCID_NOT_IN_SCHOLARS_DECIDE = "on";
    expect((await bulk({ pairs: [A] }, true, "vas0001")).status).toBe(403);
    expect((await bulk({ pairs: [A] }, false)).status).toBe(403);
    expect(h.tx.personOrcid.rows).toEqual([]);
  });

  it("400 for no pairs, too many, a bad iD, or one person twice", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ cwid: `a${i}`, orcid: ID_A }));
    for (const pairs of [[], many, [{ ...A, orcid: "nope" }], [A, { ...A, cwid: "ALM3003" }], [null]])
      expect((await bulk({ pairs })).status).toBe(400);
  });

  it("confirms Strong pairs, marks the audit rows bulk, and undoes them together", async () => {
    expect((await bulk({ pairs: [A, C] })).codes).toEqual(["ok", "ok"]);
    expect(h.tx.personOrcid.rows).toMatchObject([A, C]);
    expect(h.appendAuditRow.mock.calls[0]![1].afterValues).toEqual({
      orcid: ID_A,
      method: "librarian",
      bulk: true,
    });
    expect((await bulk({ pairs: [A, C], undo: true })).codes).toEqual(["ok", "ok"]);
    expect(h.tx.personOrcid.rows).toEqual([]);
  });

  it.each([
    ["Moderate", () => (h.tx.personOrcidEvidence.rows[0]!.band = "moderate")],
    ["not rated", () => h.tx.personOrcidEvidence.rows.shift()],
    ["sent from Publication Manager", () => (h.tx.personOrcidCandidate.rows[0]!.personKind = "reciter_person")],
    [
      "Strong for an active profile too",
      () => h.tx.orcidCandidateEvidence.rows.push({ cwid: "act5005", orcid: ID_A, band: "strong", scholar: { deletedAt: null } }),
    ],
  ])("refuses a pair that is %s, and still saves the others", async (_, change) => {
    change();
    // The fake matches flat fields only; the live-profile filter is Prisma's.
    const count = h.tx.orcidCandidateEvidence.count;
    count.mockImplementation(async (a?: { where?: Row }) => {
      const w = a!.where!;
      expect(w.scholar).toEqual({ deletedAt: null });
      return h.tx.orcidCandidateEvidence.rows.filter((r) => r.orcid === w.orcid).length;
    });
    expect((await bulk({ pairs: [A, C] })).codes).toEqual(["not_bulk_eligible", "ok"]);
    expect(h.tx.personOrcid.rows).toMatchObject([C]);
  });

  it("keeps a single Confirm's own refusals", async () => {
    h.tx.personOrcidCandidate.rows.push({ cwid: A.cwid, orcid: ID_B, personKind: "former_scholar" });
    h.tx.scholar.rows = [{ cwid: "sch3003", orcid: ID_C, deletedAt: null }];
    expect((await bulk({ pairs: [A, C] })).codes).toEqual(["competing", "held_by_other"]);
  });
});
