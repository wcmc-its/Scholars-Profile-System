/**
 * ORCID iDs step 7, PR 3 (`ORCID_NOT_IN_SCHOLARS_UNIT`): the Not in Scholars
 * list for unit administrators.
 *
 *   - `notInScholarsScopedCwids`: program, MD-PhD, former scholar and mentor.
 *   - `narrowNotInScholarsForUnit`: in scope, open pairs, no outside CWIDs.
 *   - The GET and decide routes for a unit administrator.
 *
 * Every person, CWID, unit and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  editable: vi.fn(),
  resolve: vi.fn(),
  session: vi.fn(),
  units: vi.fn(),
  load: vi.fn(),
  decide: vi.fn(),
  readEditRequest: vi.fn(),
  /** The listed pair's kind, as the decide route reads it in its transaction. */
  listedKind: { current: null as string | null },
  client: { current: null as unknown },
}));

vi.mock("@/lib/edit/unit-scholar-authz", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/unit-scholar-authz")>()),
  scholarsEditableViaUnitAdmin: h.editable,
  resolveEditableUnitViaUnitAdmin: h.resolve,
}));
vi.mock("@/lib/db", () => ({
  db: {
    get read() {
      return h.client.current;
    },
    write: {
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) =>
        fn({
          personOrcidCandidate: {
            findUnique: async () =>
              h.listedKind.current ? { personKind: h.listedKind.current } : null,
          },
        }),
      ),
    },
  },
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/manageable-units", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.units,
}));
vi.mock("@/lib/edit/orcid-not-in-scholars.server", () => ({ loadOrcidNotInScholars: h.load }));
vi.mock("@/lib/edit/person-orcid.server", () => ({ decidePersonOrcid: h.decide }));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));

import { POST } from "@/app/api/edit/orcid-queue/not-in-scholars/decide/route";
import { GET } from "@/app/api/edit/orcid-queue/not-in-scholars/route";
import {
  narrowNotInScholarsForUnit,
  type OrcidNotInScholarsRow,
} from "@/lib/edit/orcid-not-in-scholars";
import { notInScholarsScopedCwids } from "@/lib/edit/orcid-not-in-scholars-scope.server";

const ID = "0000-0000-0000-087X";

type Rows = Partial<Record<string, Record<string, unknown>[]>>;
function fakeClient(grants: { entityType: string; entityId: string }[], rows: Rows = {}) {
  const many = (name: string) => ({ findMany: vi.fn(async () => rows[name] ?? []) });
  return {
    unitAdmin: { findMany: vi.fn(async () => grants) },
    department: many("department"),
    division: many("division"),
    studentPhdProgram: many("studentPhdProgram"),
    aocMentee: many("aocMentee"),
    phdMentorRelationship: many("phdMentorRelationship"),
    postdocMentorRelationship: many("postdocMentorRelationship"),
    scholar: many("scholar"),
  };
}

const UNITS: Rows = {
  department: [
    { code: "GS", name: "Graduate School" },
    { code: "MP", name: "MD-PhD Program" },
    { code: "NEU", name: "Neurology" },
  ],
  division: [
    { code: "GS-NEU", name: "Neuroscience", deptCode: "GS" },
    { code: "GS-PHA", name: "Pharmacology", deptCode: "GS" },
    // Same name outside the student programs: never matched by a program.
    { code: "NEU-NEU", name: "Neuroscience", deptCode: "NEU" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.editable.mockResolvedValue(new Set());
});

describe("notInScholarsScopedCwids", () => {
  it("program: a division grant, or its department's, reaches the program's alumni", async () => {
    const rows = {
      ...UNITS,
      studentPhdProgram: [
        { cwid: "aa00001", program: "Neuroscience", programCode: "NEU" },
        { cwid: "aa00002", program: "Pharmacology", programCode: "PHA" },
      ],
    };
    const div = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "division", entityId: "GS-NEU" }], rows) as never,
      "ua00001",
      ["AA00001", "aa00002"],
    );
    expect([...div.keys()]).toEqual(["aa00001"]);
    expect(div.get("aa00001")).toEqual({ via: { kind: "division", code: "GS-NEU" } });
    const dept = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "department", entityId: "GS" }], rows) as never,
      "ua00001",
      ["aa00001", "aa00002"],
    );
    expect([...dept.keys()].sort()).toEqual(["aa00001", "aa00002"]);
  });

  it("a clinical division of the same name reaches no program alum", async () => {
    const out = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "division", entityId: "NEU-NEU" }], {
        ...UNITS,
        studentPhdProgram: [{ cwid: "aa00001", program: "Neuroscience", programCode: "NEU" }],
      }) as never,
      "ua00001",
      ["aa00001"],
    );
    expect(out.size).toBe(0);
  });

  it("MD-PhD: an MP* code, or an MD-PhD advisor or AOC row, reaches the MD-PhD Program", async () => {
    const out = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "department", entityId: "MP" }], {
        ...UNITS,
        studentPhdProgram: [
          { cwid: "mp00001", program: "MD-PhD WGS Neuroscience", programCode: "MPNEU" },
          { cwid: "gs00001", program: "Neuroscience", programCode: "NEU" },
        ],
        phdMentorRelationship: [
          { menteeCwid: "mp00002", mentorCwid: "fa00001", programType: "MD-PhD" },
          { menteeCwid: "gs00002", mentorCwid: "fa00001", programType: "PhD" },
        ],
        aocMentee: [{ menteeCwid: "mp00003", mentorCwid: "fa00002", programType: "MDPHD" }],
      }) as never,
      "ua00001",
      ["mp00001", "gs00001", "mp00002", "gs00002", "mp00003"],
    );
    expect([...out.keys()].sort()).toEqual(["mp00001", "mp00002", "mp00003"]);
  });

  it("former scholar: the department or division on the soft-deleted row", async () => {
    const out = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "department", entityId: "NEU" }], {
        ...UNITS,
        scholar: [
          { cwid: "fs00001", deptCode: "NEU", divCode: null },
          { cwid: "fs00002", deptCode: "OTHER", divCode: "NEU-NEU" },
          { cwid: "fs00003", deptCode: "OTHER", divCode: null },
        ],
      }) as never,
      "ua00001",
      ["fs00001", "fs00002", "fs00003"],
    );
    expect([...out.keys()].sort()).toEqual(["fs00001", "fs00002"]);
  });

  it("mentor: a mentor the admin reaches brings the mentee, named by the mentor", async () => {
    h.editable.mockResolvedValue(new Set(["FA00001"]));
    const out = await notInScholarsScopedCwids(
      fakeClient([{ entityType: "department", entityId: "NEU" }], {
        ...UNITS,
        postdocMentorRelationship: [
          { menteeCwid: "pd00001", mentorCwid: "fa00001" },
          { menteeCwid: "pd00002", mentorCwid: "fa00009" },
        ],
      }) as never,
      "ua00001",
      ["pd00001", "pd00002"],
    );
    expect([...out.entries()]).toEqual([["pd00001", { mentor: "fa00001" }]]);
  });

  it("no grants: nobody, and nothing else is read", async () => {
    const client = fakeClient([], UNITS);
    expect((await notInScholarsScopedCwids(client as never, "ua00001", ["aa00001"])).size).toBe(0);
    expect(client.department.findMany).not.toHaveBeenCalled();
  });
});

const row = (cwid: string, extra: Partial<OrcidNotInScholarsRow> = {}): OrcidNotInScholarsRow => ({
  cwid,
  name: "Pat Example",
  kind: "phd_alumnus",
  program: "Neuroscience",
  year: 2019,
  orcid: ID,
  orcidName: "Pat Example",
  givenAgrees: "full",
  institutions: [],
  copubs: 2,
  mentor: { cwid: "fa00001", name: "Sam Mentor" },
  papers: [],
  decided: null,
  ...extra,
});

describe("narrowNotInScholarsForUnit", () => {
  it("keeps open pairs in scope; a mentor by name only, never a CWID", () => {
    const out = narrowNotInScholarsForUnit(
      {
        rows: [
          row("AA00001"),
          row("aa00002"),
          row("aa00003", {
            decided: { kind: "dismissed", at: "2026-12-08T00:00:00Z", by: "lib0001" },
          }),
          row("aa00004", { mentor: { cwid: "fa00009", name: null } }),
        ],
      },
      new Set(["aa00001", "aa00003", "aa00004"]),
    );
    expect(out.rows.map((r) => r.cwid)).toEqual(["AA00001", "aa00004"]);
    expect(out.rows[0]!.mentor).toEqual({ cwid: "", name: "Sam Mentor" });
    expect(out.rows[1]!.mentor).toBeNull();
    expect(JSON.stringify(out)).not.toMatch(/fa0000|lib0001/);
  });
});

describe("GET for a unit administrator", () => {
  const UA = { cwid: "ua00001", isSuperuser: false };
  beforeEach(() => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_VIEW", "on");
    h.session.mockResolvedValue(UA);
    h.units.mockResolvedValue({
      departments: [{ code: "NEU" }],
      divisions: [],
      centers: [],
      institutions: [],
      total: 1,
    });
    h.load.mockResolvedValue({ rows: [row("pd00001"), row("pd00002")] });
    h.client.current = fakeClient([{ entityType: "department", entityId: "NEU" }], {
      ...UNITS,
      postdocMentorRelationship: [{ menteeCwid: "pd00001", mentorCwid: "fa00001" }],
    });
    h.editable.mockResolvedValue(new Set(["fa00001"]));
  });

  it("403 with the unit flag off", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await GET()).status).toBe(403);
    expect(h.load).not.toHaveBeenCalled();
  });

  it("with the flag on: only the people their units reach", async () => {
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_UNIT", "on");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: OrcidNotInScholarsRow[] };
    expect(body.rows.map((r) => r.cwid)).toEqual(["pd00001"]);
  });
});

describe("POST decide for a unit administrator", () => {
  const req = (cwid: string) => {
    h.readEditRequest.mockResolvedValue({
      ok: true,
      ctx: {
        session: { isSuperuser: false },
        realCwid: "ua00001",
        impersonatedCwid: null,
        body: { cwid, orcid: ID, decision: "confirm" },
        requestId: "r",
      },
    });
    return new Request("http://x", { method: "POST" }) as never;
  };
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    for (const f of [
      "ORCID_LIBRARIAN_QUEUE",
      "ORCID_NOT_IN_SCHOLARS_VIEW",
      "ORCID_NOT_IN_SCHOLARS_DECIDE",
    ])
      vi.stubEnv(f, "on");
    h.client.current = fakeClient([{ entityType: "department", entityId: "GS" }], {
      ...UNITS,
      studentPhdProgram: [{ cwid: "aa00001", program: "Neuroscience", programCode: "NEU" }],
      postdocMentorRelationship: [{ menteeCwid: "pd00001", mentorCwid: "fa00001" }],
    });
  });

  it("403 with the unit flag off, and for a person outside their units", async () => {
    expect((await POST(req("aa00001"))).status).toBe(403);
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_UNIT", "on");
    expect((await POST(req("zz00001"))).status).toBe(403);
    expect(h.decide).not.toHaveBeenCalled();
  });

  it("in scope by program: the write carries the granted unit", async () => {
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_UNIT", "on");
    expect((await POST(req("aa00001"))).status).toBe(200);
    expect(h.decide.mock.calls[0]![3]).toMatchObject({
      actor: "ua00001",
      via: { kind: "department", code: "GS" },
    });
  });

  it("a pair sent from Publication Manager is for superusers only: 403, nothing written", async () => {
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_UNIT", "on");
    vi.stubEnv("ORCID_RPM_PROPOSAL", "on");
    h.listedKind.current = "reciter_person";
    try {
      const res = await POST(req("aa00001"));
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
        403,
        "not_in_scope",
      ]);
      expect(h.decide).not.toHaveBeenCalled();
    } finally {
      h.listedKind.current = null;
    }
  });

  it("in scope by mentor: the write carries the mentor's unit", async () => {
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_UNIT", "on");
    h.editable.mockResolvedValue(new Set(["fa00001"]));
    h.resolve.mockResolvedValue({ kind: "division", code: "GS-PHA" });
    expect((await POST(req("pd00001"))).status).toBe(200);
    expect(h.resolve).toHaveBeenCalledWith("ua00001", "fa00001", expect.anything());
    expect(h.decide.mock.calls[0]![3]).toMatchObject({ via: { kind: "division", code: "GS-PHA" } });
  });
});

describe("narrowNotInScholarsForUnit: pairs sent from Publication Manager", () => {
  it("drops reciter_person rows and the RPM line, even for a person in scope", () => {
    const base = {
      name: "Testa Personne",
      program: null,
      year: null,
      orcidName: null,
      givenAgrees: "full" as const,
      institutions: [],
      copubs: 0,
      mentor: null,
      papers: [],
      decided: null,
    };
    const rpm = { by: "cur0001", pmid: "39000001", at: "2026-12-10T15:00:00.000Z" };
    const out = narrowNotInScholarsForUnit(
      {
        rows: [
          { ...base, cwid: "aa00001", orcid: ID, kind: "reciter_person", rpm },
          { ...base, cwid: "aa00002", orcid: "0000-0000-0000-0511", kind: "former_scholar", rpm },
        ] as OrcidNotInScholarsRow[],
      },
      new Set(["aa00001", "aa00002"]),
    );
    expect(out.rows.map((r) => [r.cwid, r.rpm])).toEqual([["aa00002", null]]);
  });
});
