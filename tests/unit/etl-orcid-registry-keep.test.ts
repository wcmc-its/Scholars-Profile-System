/**
 * `etl/orcid-registry/alumni` — the ORCID_REGISTRY_KEEP half of the registry sweep:
 * the flag gate (exactly "on"; off reads and writes nothing), the stored shape of a
 * swept record (no email address), which records count as having no live scholar,
 * the alumni pool (no live row, one kind per person), the exactly-one name rule with
 * full vs initial given-name agreement, ties when a name fits several people, people
 * whose appointments have all ended, upsert-and-never-delete for registry records, and the
 * refuse-empty guard on the candidate replace. Invented people and ids only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => {
  const upsert = vi.fn((args: unknown) => args);
  const tx = {
    personOrcidCandidate: { deleteMany: vi.fn(), createMany: vi.fn() },
    personOrcidTie: { deleteMany: vi.fn(), createMany: vi.fn() },
  };
  return {
    upsert,
    tx,
    write: {
      orcidRegistryRecord: { upsert },
      personOrcidCandidate: { count: vi.fn() },
      $transaction: vi.fn(async (arg: unknown) =>
        typeof arg === "function" ? (arg as (t: typeof tx) => Promise<void>)(tx) : arg,
      ),
    },
  };
});
vi.mock("../../lib/db", () => ({ db: { write: dbMock.write } }));

import {
  assertNotEmptied,
  buildAlumni,
  formerAppointees,
  formerScholars,
  MAX_TIE,
  matchPeople,
  maxCopubs,
  prismaStore,
  recordsWithoutLiveScholar,
  registryKeepEnabled,
  runRegistryKeep,
  toRegistryRow,
  type AlumniSources,
  type KeepInput,
  type KeepStore,
  type Person,
} from "@/etl/orcid-registry/alumni";
import type { ExpandedResult } from "@/etl/orcid-registry/orcid-api";

const ID_A = "0000-0002-1825-0097";
const ID_B = "0000-0002-1825-009X";
const ID_C = "0000-0001-5109-3700";

const rec = (over: Partial<ExpandedResult> = {}): ExpandedResult => ({
  "orcid-id": ID_A,
  "given-names": "Marisol",
  "family-names": "Quenby",
  "credit-name": null,
  "other-name": null,
  email: null,
  "institution-name": null,
  ...over,
});

const person = (cwid: string, name: string, kind: Person["kind"] = "phd_alumnus"): Person => ({
  cwid,
  kind,
  names: [name],
});

const noSources = (): AlumniSources => ({ phd_alumnus: [], postdoc_alumnus: [], md_alumnus: [] });

describe("registryKeepEnabled", () => {
  it("is on only for exactly \"on\"", () => {
    expect(registryKeepEnabled({ ORCID_REGISTRY_KEEP: "on" })).toBe(true);
    for (const v of [undefined, "", "off", "ON", "true", "1", " on"]) {
      expect(registryKeepEnabled({ ORCID_REGISTRY_KEEP: v })).toBe(false);
    }
  });
});

describe("toRegistryRow", () => {
  it("keeps names and institutions and reduces emails to a boolean", () => {
    const row = toRegistryRow(
      rec({
        "credit-name": " M. Quenby ",
        "other-name": ["Mari Quenby", "", null as unknown as string],
        "institution-name": ["Example Medical College"],
        email: ["someone@example.org"],
      }),
    );
    expect(row).toEqual({
      orcid: ID_A,
      givenNames: "Marisol",
      familyNames: "Quenby",
      creditName: "M. Quenby",
      otherNames: ["Mari Quenby"],
      institutionNames: ["Example Medical College"],
      hasPublicEmail: true,
    });
    expect(JSON.stringify(row)).not.toContain("example.org");
  });

  it("stores empty lists and false for a bare record", () => {
    const row = toRegistryRow(rec({ "given-names": null, email: [] }));
    expect(row.givenNames).toBeNull();
    expect(row.otherNames).toEqual([]);
    expect(row.institutionNames).toEqual([]);
    expect(row.hasPublicEmail).toBe(false);
  });
});

describe("recordsWithoutLiveScholar", () => {
  const scholars = [
    { cwid: "liv1001", orcid: null, deletedAt: null },
    { cwid: "liv1002", orcid: ID_C, deletedAt: null },
    { cwid: "gon1003", orcid: null, deletedAt: new Date("2026-03-01") },
  ];
  const A = rec({ "orcid-id": ID_A });
  const B = rec({ "orcid-id": ID_B });
  const C = rec({ "orcid-id": ID_C });

  it("drops records tied to a live scholar by email, by name, or as the iD on file", () => {
    expect(
      recordsWithoutLiveScholar([A, B, C], [{ cwid: "liv1001", orcid: ID_A }], new Map(), scholars),
    ).toEqual([B]);
    expect(
      recordsWithoutLiveScholar([A, B], [], new Map([[ID_B, new Set(["gon1003", "liv1001"])]]), scholars),
    ).toEqual([A]);
  });

  it("keeps a record whose only scholar matches are soft-deleted rows", () => {
    expect(
      recordsWithoutLiveScholar(
        [A, B],
        [{ cwid: "gon1003", orcid: ID_A }],
        new Map([[ID_B, new Set(["gon1003"])]]),
        scholars,
      ),
    ).toEqual([A, B]);
  });
});

describe("buildAlumni", () => {
  it("leaves out anyone with a live scholar row and counts the nameless", () => {
    const { people, nameless } = buildAlumni(
      {
        phd_alumnus: [
          { cwid: "alu2001", first: "Marisol", last: "Quenby" },
          { cwid: "LIV1001", first: "Tobias", last: "Wrenfield" },
          { cwid: "alu2002", first: null, last: null },
        ],
        postdoc_alumnus: [],
        md_alumnus: [],
      },
      new Set(["liv1001"]),
    );
    expect(people).toEqual([{ cwid: "alu2001", kind: "phd_alumnus", names: ["Marisol Quenby"] }]);
    expect(nameless).toBe(1);
  });

  it("gives a person in several tables one kind (PhD, then postdoc, then MD) and every name", () => {
    const { people, nameless } = buildAlumni(
      {
        phd_alumnus: [{ cwid: "alu2001", first: null, last: null }],
        postdoc_alumnus: [
          { cwid: "alu2001", first: "Marisol", last: "Quenby" },
          { cwid: "alu2003", first: "Idris", last: "Okonjo-Vale" },
        ],
        md_alumnus: [
          { cwid: "alu2001", first: "Mari", last: "Quenby" },
          { cwid: "alu2003", first: "Idris", last: "Okonjo-Vale" },
          { cwid: "alu2004", first: "Petra", last: "Lindqvist" },
        ],
      },
      new Set(),
    );
    expect(people).toEqual([
      { cwid: "alu2001", kind: "postdoc_alumnus", names: ["Marisol Quenby", "Mari Quenby"] },
      { cwid: "alu2003", kind: "postdoc_alumnus", names: ["Idris Okonjo-Vale"] },
      { cwid: "alu2004", kind: "md_alumnus", names: ["Petra Lindqvist"] },
    ]);
    expect(nameless).toBe(0);
  });
});

describe("matchPeople", () => {
  it("keeps a record that fits exactly one alumnus, on a full given name", () => {
    const { pairs, counts } = matchPeople(
      [rec()],
      [person("alu2001", "Marisol Quenby"), person("alu2002", "Tobias Wrenfield")],
    );
    expect(pairs).toEqual([{ cwid: "alu2001", orcid: ID_A, personKind: "phd_alumnus", givenAgrees: "full" }]);
    expect(counts.kept.phd_alumnus).toBe(1);
    expect(counts.fullGiven).toBe(1);
  });

  it("marks agreement on an initial only as initial", () => {
    const { pairs, counts } = matchPeople(
      [rec({ "given-names": "M", "orcid-id": ID_B })],
      [person("alu2001", "Marisol Quenby", "md_alumnus")],
    );
    expect(pairs).toEqual([{ cwid: "alu2001", orcid: ID_B, personKind: "md_alumnus", givenAgrees: "initial" }]);
    expect(counts.fullGiven).toBe(0);
  });

  it("matches through diacritics and the record's other names", () => {
    const { pairs } = matchPeople(
      [rec({ "given-names": "Zoë", "family-names": "Brandão", "other-name": ["Zoe Halloran"] })],
      [person("alu2005", "Zoe Halloran", "postdoc_alumnus")],
    );
    expect(pairs.map((p) => [p.cwid, p.givenAgrees])).toEqual([["alu2005", "full"]]);
  });

  it("stores a tie, and keeps nothing, when the name fits several people of any kind", () => {
    const { pairs, ties, counts } = matchPeople(
      [rec()],
      [person("alu2001", "Marisol Quenby"), person("gon1003", "Marisol Quenby", "former_scholar")],
    );
    expect(pairs).toEqual([]);
    expect(ties.map((t) => [t.cwid, t.personKind, t.givenAgrees])).toEqual([
      ["alu2001", "phd_alumnus", "full"],
      ["gon1003", "former_scholar", "full"],
    ]);
    expect(counts.ties).toBe(1);
    expect(counts.kept).toEqual({ phd_alumnus: 0, postdoc_alumnus: 0, md_alumnus: 0, former_scholar: 0 });
  });

  it("keeps the only full given name over people who fit by initial", () => {
    const { pairs, ties } = matchPeople(
      [rec()],
      [person("alu2001", "M Quenby"), person("gon1003", "Marisol Quenby", "former_scholar")],
    );
    expect(pairs.map((p) => [p.cwid, p.givenAgrees])).toEqual([["gon1003", "full"]]);
    expect(ties).toEqual([]);
  });

  it("drops a name that fits more than MAX_TIE people", () => {
    const crowd = Array.from({ length: MAX_TIE + 1 }, (_, i) => person(`alu30${i}`, "Marisol Quenby"));
    const { pairs, ties, counts } = matchPeople([rec()], crowd);
    expect([pairs, ties, counts.tooMany]).toEqual([[], [], 1]);
  });

  it("counts a record that fits nobody", () => {
    const { pairs, counts } = matchPeople([rec()], [person("alu2002", "Tobias Wrenfield")]);
    expect(pairs).toEqual([]);
    expect(counts.nobody).toBe(1);
  });
});

describe("formerScholars", () => {
  it("takes only soft-deleted rows, with both names", () => {
    expect(
      formerScholars([
        { cwid: "liv1001", fullName: "Tobias Wrenfield", preferredName: "Tobias Wrenfield", deletedAt: null },
        {
          cwid: "gon1003",
          fullName: "Marisol A Quenby",
          preferredName: "Marisol Quenby",
          deletedAt: new Date("2026-03-01"),
        },
      ]),
    ).toEqual([{ cwid: "gon1003", kind: "former_scholar", names: ["Marisol A Quenby", "Marisol Quenby"] }]);
  });
});

describe("formerAppointees", () => {
  it("takes people whose every appointment has ended, once, with every name", () => {
    const row = (cwid: string, givenName: string | null, isCurrent: boolean, surname: string | null = "Quenby") => ({
      cwid,
      givenName,
      surname,
      isCurrent,
    });
    expect(
      formerAppointees([
        row("gon1003", "Marisol", false),
        row("GON1003", "Mari", false),
        row("cur1004", "Petra", false),
        row("cur1004", "Petra", true),
        row("gon1005", "Idris", false, null),
      ]),
    ).toEqual([{ cwid: "gon1003", kind: "former_scholar", names: ["Marisol Quenby", "Mari Quenby"] }]);
  });
});

describe("maxCopubs", () => {
  it("takes the largest count with any one mentor, not the sum", () => {
    const m = maxCopubs([
      { menteeCwid: "alu2001", count: 2 },
      { menteeCwid: "ALU2001", count: 5 },
      { menteeCwid: "alu2003", count: 1 },
    ]);
    expect(m.get("alu2001")).toBe(5);
    expect(m.get("alu2003")).toBe(1);
  });
});

describe("assertNotEmptied", () => {
  it("refuses an empty set over a populated table only", () => {
    expect(() => assertNotEmptied(0, 40)).toThrow(/refusing to mirror an empty match set/);
    expect(() => assertNotEmptied(0, 0)).not.toThrow();
    expect(() => assertNotEmptied(3, 40)).not.toThrow();
  });
});

describe("runRegistryKeep", () => {
  const fakeStore = (sources: AlumniSources = noSources(), existing = 0) => {
    const store = {
      loadAlumniSources: vi.fn(async () => sources),
      loadAppointees: vi.fn(async (): ReturnType<KeepStore["loadAppointees"]> => [
        // A live scholar's ended appointment never makes them a former person.
        { cwid: "LIV1001", givenName: "Marisol", surname: "Quenby", isCurrent: false, endDate: new Date("2021-06-30") },
      ]),
      loadCopubs: vi.fn(async () => [{ menteeCwid: "alu2001", count: 4 }]),
      upsertRegistryRecords: vi.fn(async () => undefined),
      countPersonCandidates: vi.fn(async () => existing),
      replacePersonCandidates: vi.fn(async () => undefined),
    };
    return store satisfies KeepStore;
  };
  const scholars = [
    {
      cwid: "liv1001",
      orcid: null,
      deletedAt: null,
      fullName: "Tobias Wrenfield",
      preferredName: "Tobias Wrenfield",
    },
  ];
  const input = (over: Partial<KeepInput> = {}): KeepInput => ({
    records: [rec(), rec({ "orcid-id": ID_B, "given-names": "Tobias", "family-names": "Wrenfield" })],
    emailRows: [],
    nameMatched: new Map([[ID_B, new Set(["liv1001"])]]),
    scholars,
    dryRun: false,
    ...over,
  });
  const alumni: AlumniSources = {
    ...noSources(),
    phd_alumnus: [{ cwid: "alu2001", first: "Marisol", last: "Quenby" }],
  };
  const ON = { ORCID_REGISTRY_KEEP: "on" };

  beforeEach(() => vi.spyOn(console, "log").mockImplementation(() => undefined));

  it("reads and writes nothing when the flag is not exactly on", async () => {
    for (const env of [{}, { ORCID_REGISTRY_KEEP: "off" }, { ORCID_REGISTRY_KEEP: "true" }]) {
      const store = fakeStore(alumni);
      expect(await runRegistryKeep(input(), store, env)).toBeNull();
      for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it("stores every swept record and the matched pair when on", async () => {
    const store = fakeStore(alumni);
    expect(await runRegistryKeep(input(), store, ON)).toEqual({ records: 2, pairs: 1 });
    const [stored] = store.upsertRegistryRecords.mock.calls[0] as unknown as [Array<{ orcid: string }>];
    // Matched to a live scholar or not, the record is kept.
    expect(stored.map((r) => r.orcid)).toEqual([ID_A, ID_B]);
    const [rows] = store.replacePersonCandidates.mock.calls[0] as unknown as [unknown[]];
    expect(rows).toEqual([
      { cwid: "alu2001", orcid: ID_A, personKind: "phd_alumnus", givenAgrees: "full", mentorCopubs: 4 },
    ]);
  });

  it("matches people who left before 2020 only to records that fit nobody else", async () => {
    const store = fakeStore(alumni);
    const ID_C = "0000-0002-0000-0003";
    const old = { isCurrent: false, endDate: new Date("2009-06-30") };
    store.loadAppointees.mockResolvedValue([
      // The alumnus's namesake: together they would be a tie.
      { cwid: "old3001", givenName: "Marisol", surname: "Quenby", ...old },
      { cwid: "old3002", givenName: "Ottoline", surname: "Farrow", ...old },
      // Left before 2020 once, and back since.
      { cwid: "old3003", givenName: "Ottoline", surname: "Farrow", ...old },
      { cwid: "old3003", givenName: "Ottoline", surname: "Farrow", isCurrent: true, endDate: null },
    ]);
    const farrow = rec({ "orcid-id": ID_C, "given-names": "Ottoline", "family-names": "Farrow" });
    await runRegistryKeep(input({ records: [rec(), farrow] }), store, ON);
    const [rows, ties] = store.replacePersonCandidates.mock.calls[0] as unknown as [
      Array<{ cwid: string; orcid: string; personKind: string }>,
      unknown[],
    ];
    expect(rows.map((r) => [r.cwid, r.orcid, r.personKind])).toEqual([
      ["alu2001", ID_A, "phd_alumnus"],
      ["old3002", ID_C, "former_scholar"],
    ]);
    expect(ties).toEqual([]);
  });

  it("writes nothing on a dry run", async () => {
    const store = fakeStore(alumni);
    expect(await runRegistryKeep(input({ dryRun: true }), store, ON)).toEqual({ records: 2, pairs: 1 });
    expect(store.upsertRegistryRecords).not.toHaveBeenCalled();
    expect(store.replacePersonCandidates).not.toHaveBeenCalled();
  });

  it("refuses to replace earlier pairs with an empty set, but still keeps the records", async () => {
    const store = fakeStore(noSources(), 40);
    await expect(runRegistryKeep(input(), store, ON)).rejects.toThrow(/refusing to mirror an empty match set/);
    expect(store.upsertRegistryRecords).toHaveBeenCalledTimes(1);
    expect(store.replacePersonCandidates).not.toHaveBeenCalled();
  });

  it("writes an empty set on a first run with no matches", async () => {
    const store = fakeStore(noSources(), 0);
    expect(await runRegistryKeep(input(), store, ON)).toEqual({ records: 2, pairs: 0 });
    expect(store.replacePersonCandidates).toHaveBeenCalledTimes(1);
  });
});

describe("prismaStore", () => {
  beforeEach(() => vi.clearAllMocks());

  it("upserts registry records: first_seen_at on create only, last_seen_at always, no delete", async () => {
    const now = new Date("2026-12-06T08:00:00Z");
    await prismaStore.upsertRegistryRecords([toRegistryRow(rec({ email: ["someone@example.org"] }))], now);
    expect(dbMock.upsert).toHaveBeenCalledTimes(1);
    const arg = dbMock.upsert.mock.calls[0]![0] as {
      where: unknown;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(arg.where).toEqual({ orcid: ID_A });
    expect(arg.create).toMatchObject({ orcid: ID_A, firstSeenAt: now, lastSeenAt: now, hasPublicEmail: true });
    expect(arg.update).toMatchObject({ lastSeenAt: now, familyNames: "Quenby" });
    expect(arg.update).not.toHaveProperty("firstSeenAt");
    expect(arg.update).not.toHaveProperty("orcid");
    // The store has no way to delete a registry record: the mock exposes upsert only.
    expect(Object.keys(dbMock.write.orcidRegistryRecord)).toEqual(["upsert"]);
    expect(dbMock.tx.personOrcidCandidate.deleteMany).not.toHaveBeenCalled();
  });

  it("alumni evidence takes over an RPM proposal's row for the same pair, and only that", async () => {
    const now = new Date("2026-12-10T08:00:00Z");
    await prismaStore.replacePersonCandidates(
      [{ cwid: "alu2001", orcid: ID_A, personKind: "former_scholar", givenAgrees: "full", mentorCopubs: 0 }],
      [],
      now,
    );
    expect(dbMock.tx.personOrcidCandidate.deleteMany).toHaveBeenCalledWith({
      where: { source: { in: ["rpm_proposal", "registry_tie"] }, OR: [{ cwid: "alu2001", orcid: ID_A }] },
    });
    // The take-over runs before the insert, so the alumni row is never skipped as a duplicate.
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder;
    expect(Math.max(...order(dbMock.tx.personOrcidCandidate.deleteMany))).toBeLessThan(
      Math.min(...order(dbMock.tx.personOrcidCandidate.createMany)),
    );
  });

  it("replaces only this source's person candidates", async () => {
    const now = new Date("2026-12-06T08:00:00Z");
    await prismaStore.replacePersonCandidates(
      [{ cwid: "alu2001", orcid: ID_A, personKind: "phd_alumnus", givenAgrees: "full", mentorCopubs: 4 }],
      [{ cwid: "gon1003", orcid: ID_B, personKind: "former_scholar", givenAgrees: "full" }],
      now,
    );
    expect(dbMock.tx.personOrcidCandidate.deleteMany).toHaveBeenCalledWith({ where: { source: "registry_name" } });
    expect(dbMock.tx.personOrcidCandidate.createMany).toHaveBeenCalledWith({
      data: [
        {
          cwid: "alu2001",
          orcid: ID_A,
          personKind: "phd_alumnus",
          givenAgrees: "full",
          mentorCopubs: 4,
          source: "registry_name",
          computedAt: now,
        },
      ],
      skipDuplicates: true,
    });
  });
});
