/**
 * Matcha per-person facts (Donor interest, Press comment):
 *  - the display strings and filters (`lib/edit/matcha-person-facts.ts`);
 *  - the batched loader reads the profile's facts with the profile's rules, one query per table
 *    over every cwid (`lib/api/matcha-person-facts.ts`);
 *  - `POST /api/edit/matcha/facts`: dark unless `MATCHA` and `MATCHA_PURPOSES`, the Matcha gate,
 *    the body checked.
 * Mocks the DB. Names are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const {
  mockReadEditRequest,
  mockLogEditDenial,
  mockIsObserver,
  mockRecords,
  mockReach,
  mockStageMix,
  mockPress,
  mockTools,
  mockNotable,
  read,
} = vi.hoisted(() => ({
  mockTools: vi.fn(),
  mockNotable: vi.fn(),
  mockStageMix: vi.fn(),
  mockPress: vi.fn(),
  mockReadEditRequest: vi.fn(),
  mockRecords: vi.fn(),
  mockReach: vi.fn(),
  mockLogEditDenial: vi.fn(),
  mockIsObserver: vi.fn(),
  read: {
    scholar: { findMany: vi.fn() },
    orgUnitRoleAssignment: { findMany: vi.fn() },
    unitLeadershipRole: { findMany: vi.fn() },
    honor: { findMany: vi.fn() },
    department: { findMany: vi.fn() },
    division: { findMany: vi.fn() },
    center: { findMany: vi.fn() },
    centerProgram: { findMany: vi.fn() },
    newsMention: { groupBy: vi.fn() },
    coiActivity: { findMany: vi.fn() },
    coiGapCandidate: { findMany: vi.fn() },
    publication: { findMany: vi.fn() },
    fieldOverride: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: mockReadEditRequest,
}));
vi.mock("@/lib/edit/authz", () => ({ logEditDenial: mockLogEditDenial }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: mockIsObserver }));
// The translational record has its own suite (`matcha-translational-record.test.ts`).
vi.mock("@/lib/api/matcha-translational-record", () => ({
  loadTranslationalRecords: mockRecords,
  loadDonorReach: mockReach,
  loadStageMix: mockStageMix,
  loadPressRecords: mockPress,
  loadNotablePapers: mockNotable,
}));

vi.mock("@/lib/api/matcha-tools", () => ({ loadMatchaTools: mockTools }));

import { POST } from "@/app/api/edit/matcha/facts/route";
import { loadMatchaPersonFacts } from "@/lib/api/matcha-person-facts";
import { MATCHA_PURPOSES } from "@/lib/edit/matcha-purposes";
import {
  MATCHA_FACT_FILTERS,
  hasLeadershipRole,
  honorFlag,
  honorText,
  leadershipFlag,
  onTopicSinceYear,
  personFlags,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: false,
};

describe("person facts display", () => {
  it("writes an honor as name, body and year, without repeating the body", () => {
    expect(honorText({ name: "Member", organization: "Example Academy", year: 2021 })).toBe(
      "Member, Example Academy, 2021",
    );
    expect(
      honorText({ name: "Example Academy Medal", organization: "Example Academy", year: null }),
    ).toBe("Example Academy Medal");
  });

  it("flags the first leadership title, else a named professorship, and the newest honor", () => {
    const f: MatchaPersonFacts = {
      ...none,
      leadershipTitles: ["Chair, Department of Example", "Director, Example Center"],
      honors: [
        { name: "Fellow", organization: "Example Society", year: 2025 },
        { name: "Member", organization: "Example Academy", year: 2019 },
      ],
    };
    expect(leadershipFlag(f)).toBe("Chair, Department of Example");
    expect(honorFlag(f)).toBe("Fellow, Example Society, 2025 (+1 more)");
    expect(leadershipFlag({ ...none, namedProfessorship: "Jane Doe Professor of Example" })).toBe(
      "Named professorship",
    );
    expect(leadershipFlag(none)).toBeNull();
    expect(honorFlag(none)).toBeNull();
  });

  it("filters on a leadership role (named professorship included) and on seeing patients", () => {
    expect(hasLeadershipRole({ ...none, namedProfessorship: "X Professor" })).toBe(true);
    expect(MATCHA_FACT_FILTERS.leadership.test(none, {})).toBe(false);
    expect(MATCHA_FACT_FILTERS.patients.test({ ...none, seesPatients: true }, {})).toBe(true);
    // Facts not loaded fail a facts filter.
    expect(MATCHA_FACT_FILTERS.patients.test(null, {})).toBe(false);
    expect(MATCHA_FACT_FILTERS.leadership.label).toBe("Has a leadership role");
    expect(MATCHA_FACT_FILTERS.patients.label).toBe("Sees patients");
  });

  it("Press: keeps people who published on the topic in the last five years, or whose year is unknown", () => {
    const since = onTopicSinceYear();
    expect(since).toBe(new Date().getFullYear() - 4);
    expect(onTopicSinceYear(new Date("2026-12-04T12:00:00Z"))).toBe(2022);
    const recent = MATCHA_FACT_FILTERS.onTopicRecent;
    expect(recent.label).toBe(`Published on this since ${since}`);
    expect(recent.test(null, { latestOnTopicYear: since })).toBe(true);
    expect(recent.test(null, { latestOnTopicYear: since - 1 })).toBe(false);
    // No year (keyword-only concepts, a stored run from before the field) is unknown: kept.
    expect(recent.test(null, {})).toBe(true);
    const quoted = MATCHA_FACT_FILTERS.quoted;
    expect(quoted.label).toBe("Quoted in the press before");
    expect(quoted.test({ ...none, timesQuoted: 2 }, {})).toBe(true);
    expect(quoted.test({ ...none, timesQuoted: 0 }, {})).toBe(false);
    expect(quoted.test(null, {})).toBe(false);
  });

  it("flags by purpose: Donor leadership and honors, Press the on-topic year and times quoted", () => {
    const f: MatchaPersonFacts = {
      ...none,
      leadershipTitles: ["Chair, Department of Example"],
      timesQuoted: 3,
    };
    expect(personFlags(MATCHA_PURPOSES.donor.rowFlags, f, { latestOnTopicYear: 2024 })).toEqual([
      "Chair, Department of Example",
    ]);
    expect(personFlags(MATCHA_PURPOSES.press.rowFlags, f, { latestOnTopicYear: 2024 })).toEqual([
      "Published on this in 2024",
      "Quoted 3 times since Sep 2026",
    ]);
    expect(personFlags(MATCHA_PURPOSES.press.rowFlags, { ...none, timesQuoted: 1 }, {})).toEqual([
      "Quoted 1 time since Sep 2026",
    ]);
    // The on-topic year needs no facts; nothing for a purpose without a fact set.
    expect(personFlags(MATCHA_PURPOSES.press.rowFlags, undefined, { latestOnTopicYear: 2023 })).toEqual([
      "Published on this in 2023",
    ]);
    expect(personFlags([], f, { latestOnTopicYear: 2024 })).toEqual([]);
  });
});

function seed() {
  read.scholar.findMany.mockResolvedValue([
    {
      cwid: "aaa1001",
      preferredName: "Ann Example",
      postnominal: "Doctor of Medicine",
      roleCategory: "full_time_faculty",
      primaryTitle: "Professor of Example Medicine",
      workingTitle: null,
      edPrimaryTitle: null,
      hasClinicalProfile: true,
    },
    {
      cwid: "bbb2002",
      preferredName: "Bo Sample",
      postnominal: null,
      roleCategory: "full_time_faculty",
      primaryTitle: "Jane Doe Professor of Example Biology",
      workingTitle: null,
      edPrimaryTitle: null,
      hasClinicalProfile: false,
    },
  ]);
  read.orgUnitRoleAssignment.findMany.mockResolvedValue([
    {
      cwid: "aaa1001",
      entityType: "division",
      entityId: "DIV1",
      interim: false,
      role: { label: "Chief" },
    },
    {
      cwid: "aaa1001",
      entityType: "department",
      entityId: "DEP1",
      interim: true,
      role: { label: "Chair" },
    },
    {
      cwid: "aaa1001",
      entityType: "center",
      entityId: "GONE",
      interim: false,
      role: { label: "Director" },
    },
    {
      cwid: "aaa1001",
      entityType: "center_program",
      entityId: "CEN1:PRG1",
      interim: false,
      role: { label: "Leader" },
    },
  ]);
  read.unitLeadershipRole.findMany.mockResolvedValue([
    { cwid: "bbb2002", entityId: "DEP1", displayTitle: "Vice Chair for Research", tier: "vice" },
  ]);
  read.honor.findMany.mockResolvedValue([
    { cwid: "aaa1001", name: "Member", organization: "Example Academy", year: null },
    { cwid: "aaa1001", name: "Fellow", organization: "Example Society", year: 2024 },
  ]);
  read.department.findMany.mockResolvedValue([
    { code: "DEP1", name: "Example Medicine", officialName: "Department of Example Medicine" },
  ]);
  read.division.findMany.mockResolvedValue([{ code: "DIV1", name: "Example Cardiology" }]);
  read.center.findMany.mockResolvedValue([]);
  read.centerProgram.findMany.mockResolvedValue([
    {
      centerCode: "CEN1",
      code: "PRG1",
      label: "Example Program",
      center: { name: "Example Center", officialName: null },
    },
  ]);
  read.newsMention.groupBy.mockResolvedValue([{ cwid: "aaa1001", _count: { _all: 2 } }]);
  read.fieldOverride.findMany.mockResolvedValue([]);
  read.coiActivity.findMany.mockResolvedValue([
    { cwid: "aaa1001", entity: "Example Pharma ", activityGroup: "Speaker/Lecturer" },
    { cwid: "aaa1001", entity: "Example Pharma", activityGroup: "Speaker/Lecturer" },
    { cwid: "aaa1001", entity: "Sample Devices", activityGroup: "Ownership" },
  ]);
  read.coiGapCandidate.findMany.mockResolvedValue([
    { cwid: "aaa1001", pmid: "100", sourceSentence: "A.E. consults for Example Bio." },
    { cwid: "aaa1001", pmid: "100", sourceSentence: "A.E. consults for Example Bio." },
    { cwid: "aaa1001", pmid: "200", sourceSentence: "A.E. holds stock in Sample Co." },
  ]);
  read.publication.findMany.mockResolvedValue([
    { pmid: "100", title: "An example paper", year: 2021 },
    { pmid: "200", title: "A later paper", year: 2024 },
  ]);
}

describe("loadMatchaPersonFacts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reads every cwid in one query per table, in the profile's order and rules", async () => {
    vi.stubEnv("UNIT_LEADERSHIP_ROLES", "on");
    const facts = await loadMatchaPersonFacts(["aaa1001", "bbb2002", "aaa1001"]);
    expect(read.scholar.findMany).toHaveBeenCalledOnce();
    expect(read.scholar.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
    });
    // Only published honors shown on the profile; only leadership roles that are titles.
    expect(read.honor.findMany.mock.calls[0][0].where).toMatchObject({
      status: "published",
      showOnProfile: true,
    });
    expect(read.orgUnitRoleAssignment.findMany.mock.calls[0][0].where.role).toEqual({
      roleGroup: "leadership",
      profileTitle: true,
    });

    const a = facts.get("aaa1001")!;
    // Department, division, (a vanished center gives no line), program.
    expect(a.leadershipTitles).toEqual([
      "Interim Chair, Department of Example Medicine",
      "Chief, Example Cardiology",
      "Leader, Example Program (Example Center)",
    ]);
    expect(a.namedProfessorship).toBeNull();
    expect(a.honors.map((h) => h.year)).toEqual([2024, null]);
    expect(a.seesPatients).toBe(true);

    const b = facts.get("bbb2002")!;
    expect(b.leadershipTitles).toEqual(["Vice Chair for Research, Department of Example Medicine"]);
    expect(b.namedProfessorship).toBe("Jane Doe Professor of Example Biology");
    expect(b.honors).toEqual([]);
    expect(b.seesPatients).toBe(false);
  });

  it("reads no Press facts unless asked for their parts", async () => {
    mockReach.mockResolvedValue(new Map());
    const facts = await loadMatchaPersonFacts(["aaa1001"], { parts: ["reach"] });
    expect(read.newsMention.groupBy).not.toHaveBeenCalled();
    expect(read.coiActivity.findMany).not.toHaveBeenCalled();
    expect(read.coiGapCandidate.findMany).not.toHaveBeenCalled();
    const a = facts.get("aaa1001")!;
    expect(a.timesQuoted).toBeUndefined();
    expect(a.disclosures).toBeUndefined();
    // The name with degrees comes with every person.
    expect(a.publishedName).toBe("Ann Example, MD");
  });

  it("Press: a scholar who hid their news section is not counted as quoted", async () => {
    read.fieldOverride.findMany.mockResolvedValue([{ entityId: "aaa1001" }]);
    const facts = await loadMatchaPersonFacts(["aaa1001", "bbb2002"], {
      parts: ["quoted", "disclosures", "conflicts", "pressRecord"],
    });
    expect(read.fieldOverride.findMany.mock.calls[0][0].where).toMatchObject({
      fieldName: "hideNews",
      value: "true",
    });
    expect(facts.get("aaa1001")!.timesQuoted).toBe(0);
  });

  it("Press: times quoted, grouped disclosures, the name with degrees; no inferred conflicts while the item-level switch is off", async () => {
    vi.stubEnv("COI_OFFICE_ITEM_LEVEL", "off");
    const facts = await loadMatchaPersonFacts(["aaa1001", "bbb2002"], {
      parts: ["quoted", "disclosures", "conflicts", "pressRecord"],
    });
    // Outside press clips only, published, shown on the profile, lead copies only.
    expect(read.newsMention.groupBy.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      outlet: { not: null },
      status: "published",
      showOnProfile: true,
      duplicateOf: null,
    });
    expect(read.coiGapCandidate.findMany).not.toHaveBeenCalled();
    const a = facts.get("aaa1001")!;
    expect(a.publishedName).toBe("Ann Example, MD");
    expect(a.timesQuoted).toBe(2);
    expect(a.disclosures).toEqual([
      { group: "Ownership", entities: ["Sample Devices"] },
      { group: "Speaker/Lecturer", entities: ["Example Pharma"] },
    ]);
    expect(a.inferredConflicts).toBeUndefined();
    const b = facts.get("bbb2002")!;
    expect(b.timesQuoted).toBe(0);
    expect(b.disclosures).toEqual([]);
  });

  it("Press, item-level switch on: open High-tier inferred conflicts, one per paper and sentence, newest first", async () => {
    vi.stubEnv("COI_OFFICE_ITEM_LEVEL", "on");
    const facts = await loadMatchaPersonFacts(["aaa1001", "bbb2002"], {
      parts: ["quoted", "disclosures", "conflicts", "pressRecord"],
    });
    expect(read.coiGapCandidate.findMany.mock.calls[0][0].where).toEqual({
      cwid: { in: ["aaa1001", "bbb2002"] },
      status: "new",
      tier: "High",
    });
    expect(facts.get("aaa1001")!.inferredConflicts).toEqual([
      {
        pmid: "200",
        title: "A later paper",
        year: 2024,
        sourceSentence: "A.E. holds stock in Sample Co.",
      },
      {
        pmid: "100",
        title: "An example paper",
        year: 2021,
        sourceSentence: "A.E. consults for Example Bio.",
      },
    ]);
    expect(facts.get("bbb2002")!.inferredConflicts).toEqual([]);
  });

  it("Industry: disclosures on file and the translational record, and no Press facts", async () => {
    const record = { technologies: [], industryTrials: [], industryAgreements: [] };
    mockRecords.mockResolvedValue(new Map([["aaa1001", record]]));
    const out = await loadMatchaPersonFacts(["aaa1001", "bbb2002"], {
      parts: ["translational", "disclosures"],
      descriptorUisByCwid: new Map([["aaa1001", ["D000001"]]]),
    });
    expect(mockRecords).toHaveBeenCalledExactlyOnceWith(
      ["aaa1001", "bbb2002"],
      new Map([["aaa1001", ["D000001"]]]),
      undefined,
    );
    expect(read.coiActivity.findMany).toHaveBeenCalledOnce();
    expect(read.newsMention.groupBy).not.toHaveBeenCalled();
    const a = out.get("aaa1001")!;
    expect(a.translational).toBe(record);
    expect(a.disclosures!.length).toBeGreaterThan(0);
    expect(a.timesQuoted).toBeUndefined();
    expect(out.get("bbb2002")!.translational).toBeUndefined();
  });

  it("reads no translational record for Donor or Press", async () => {
    await loadMatchaPersonFacts(["aaa1001"]);
    await loadMatchaPersonFacts(["aaa1001"], {
      parts: ["quoted", "disclosures", "conflicts", "pressRecord"],
      descriptorUisByCwid: new Map([["aaa1001", ["D000001"]]]),
    });
    expect(mockRecords).not.toHaveBeenCalled();
  });

  it("leaves Vice Chairs out while their flag is off, and reads nothing for no cwids", async () => {
    vi.stubEnv("UNIT_LEADERSHIP_ROLES", "off");
    const facts = await loadMatchaPersonFacts(["bbb2002"]);
    expect(read.unitLeadershipRole.findMany).not.toHaveBeenCalled();
    expect(facts.get("bbb2002")!.leadershipTitles).toEqual([]);
    vi.clearAllMocks();
    expect((await loadMatchaPersonFacts([])).size).toBe(0);
    expect(read.scholar.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/edit/matcha/facts", () => {
  const dev = { cwid: "dev1", isSuperuser: false, isDeveloper: true };
  function req(session: Record<string, unknown>, body: unknown) {
    mockReadEditRequest.mockResolvedValue({
      ok: true,
      ctx: { session, effective: session, realCwid: session.cwid, impersonatedCwid: null, body },
    });
    return {} as NextRequest;
  }
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    vi.stubEnv("MATCHA", "on");
    vi.stubEnv("MATCHA_PURPOSES", "on");
    mockIsObserver.mockResolvedValue(false);
    mockRecords.mockResolvedValue(new Map());
  });
  afterEach(() => vi.unstubAllEnvs());

  it("404s unless Matcha and purposes are both on", async () => {
    vi.stubEnv("MATCHA_PURPOSES", "off");
    expect((await POST(req(dev, { cwids: ["aaa1001"] }))).status).toBe(404);
    vi.stubEnv("MATCHA_PURPOSES", "on");
    vi.stubEnv("MATCHA", "off");
    expect((await POST(req(dev, { cwids: ["aaa1001"] }))).status).toBe(404);
  });

  it("refuses a sign-in outside Matcha, and logs it", async () => {
    const res = await POST(req({ cwid: "u1", isSuperuser: false }, { cwids: ["aaa1001"] }));
    expect(res.status).toBe(403);
    expect(mockLogEditDenial).toHaveBeenCalledOnce();
  });

  it("admits Communications and the observer", async () => {
    const comms = { cwid: "com1", isSuperuser: false, isCommunications: true };
    expect((await POST(req(comms, { cwids: ["aaa1001"] }))).status).toBe(200);
    mockIsObserver.mockResolvedValue(true);
    expect((await POST(req({ cwid: "obs1", isSuperuser: false }, { cwids: [] }))).status).toBe(200);
  });

  it("checks the body", async () => {
    expect((await POST(req(dev, { cwids: "aaa1001" }))).status).toBe(400);
    expect((await POST(req(dev, { cwids: [""] }))).status).toBe(400);
    expect((await POST(req(dev, { cwids: Array(2001).fill("aaa1001") }))).status).toBe(400);
  });

  it("returns the facts by cwid", async () => {
    const res = await POST(req(dev, { cwids: ["aaa1001", "bbb2002"] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { facts: Record<string, MatchaPersonFacts> };
    expect(Object.keys(body.facts).sort()).toEqual(["aaa1001", "bbb2002"]);
    expect(body.facts.aaa1001.seesPatients).toBe(true);
    // No purpose reads as Industry: the translational record, on topic unknown, no Press facts.
    expect(body.facts.aaa1001.timesQuoted).toBeUndefined();
    expect(mockRecords).toHaveBeenCalledExactlyOnceWith(["aaa1001", "bbb2002"], new Map(), false);
  });

  it("checks onTopic, and passes each person's own sets to the Industry record only", async () => {
    const cwids = ["aaa1001", "bbb2002"];
    for (const onTopic of [
      "D000001",
      { sets: "D000001", byCwid: {} },
      { sets: [[1]], byCwid: {} },
      { sets: [[""]], byCwid: {} },
      { sets: [["D".repeat(17)]], byCwid: {} },
      { sets: [Array(5001).fill("D000001")], byCwid: {} },
      { sets: Array(51).fill(["D000001"]), byCwid: {} },
      { sets: [["D000001"]], byCwid: [] },
      { sets: [["D000001"]], byCwid: { aaa1001: [1] } },
      { sets: [["D000001"]], byCwid: { aaa1001: [0.5] } },
    ]) {
      const res = await POST(req(dev, { cwids, purpose: "industry", onTopic }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_on_topic" });
    }
    expect(mockRecords).not.toHaveBeenCalled();

    // A broad concept another person matched on never reaches aaa1001's set.
    const onTopic = {
      sets: [["D000001", "D000002"], ["D015415", "D000943"], ["D000002"]],
      byCwid: { aaa1001: [0, 2], bbb2002: [1] },
    };
    const ok = await POST(req(dev, { cwids, purpose: "industry", onTopic }));
    expect(ok.status).toBe(200);
    expect(mockRecords).toHaveBeenCalledExactlyOnceWith(
      cwids,
      new Map([
        ["aaa1001", ["D000001", "D000002"]],
        ["bbb2002", ["D015415", "D000943"]],
      ]),
      false,
    );

    // Donor: the same sets, to the reach record instead.
    mockRecords.mockClear();
    mockReach.mockResolvedValue(new Map());
    expect((await POST(req(dev, { cwids, purpose: "donor", onTopic }))).status).toBe(200);
    expect(mockRecords).not.toHaveBeenCalled();
    expect(mockReach).toHaveBeenCalledExactlyOnceWith(
      cwids,
      new Map([
        ["aaa1001", ["D000001", "D000002"]],
        ["bbb2002", ["D015415", "D000943"]],
      ]),
      false,
    );
    // General: its rows read nothing beyond the base facts, so the whole list loads no part. The
    // open person gets the stage mix and the reach record (open trials led), never the
    // translational record.
    mockReach.mockClear();
    mockStageMix.mockClear();
    const mix = { papers: 10, staged: 6, byStage: { T0: 6 } };
    mockStageMix.mockResolvedValue(new Map([["aaa1001", mix]]));
    const list = await POST(req(dev, { cwids, purpose: "general", onTopic }));
    expect(list.status).toBe(200);
    expect(mockReach).not.toHaveBeenCalled();
    expect(mockStageMix).not.toHaveBeenCalled();
    const general = await POST(
      req(dev, { cwids: ["aaa1001"], purpose: "general", onTopic, papers: true }),
    );
    expect(general.status).toBe(200);
    expect(mockRecords).not.toHaveBeenCalled();
    expect(mockReach).toHaveBeenCalledOnce();
    expect(mockStageMix).toHaveBeenCalledExactlyOnceWith(["aaa1001"]);
    const body = (await general.json()) as { facts: Record<string, MatchaPersonFacts> };
    expect(body.facts.aaa1001.stageMix).toEqual(mix);
  });

  it("lists the cited papers for one person only, when asked", async () => {
    for (const body of [
      { cwids: ["aaa1001"], papers: "yes" },
      { cwids: ["aaa1001", "bbb2002"], papers: true },
    ]) {
      const res = await POST(req(dev, { purpose: "industry", ...body }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_papers" });
    }
    expect(mockRecords).not.toHaveBeenCalled();
    expect(mockNotable).not.toHaveBeenCalled();
    const ok = await POST(req(dev, { cwids: ["aaa1001"], purpose: "industry", papers: true }));
    expect(ok.status).toBe(200);
    expect(mockRecords).toHaveBeenCalledExactlyOnceWith(["aaa1001"], new Map(), true);
    // Notable papers for the open person only, under their own descriptors (none here).
    expect(mockNotable).toHaveBeenCalledExactlyOnceWith("aaa1001", []);
  });

  it("reads notable papers only for one person with the lists", async () => {
    mockNotable.mockResolvedValue([
      { pmid: "1", title: "T", journal: "J", year: 2023, role: "senior author", citedIn: null },
    ]);
    const run = await loadMatchaPersonFacts(["aaa1001", "bbb2002"], { parts: ["notable"] });
    expect(mockNotable).not.toHaveBeenCalled();
    expect(run.get("aaa1001")!.notablePapers).toBeUndefined();
    const one = await loadMatchaPersonFacts(["aaa1001"], {
      parts: ["notable"],
      listPapers: true,
      descriptorUisByCwid: new Map([["aaa1001", ["D000001"]]]),
    });
    expect(mockNotable).toHaveBeenCalledExactlyOnceWith("aaa1001", ["D000001"]);
    expect(one.get("aaa1001")!.notablePapers).toHaveLength(1);
  });

  it("checks the method terms, and passes them to the Technical tools", async () => {
    for (const methods of ["organoids", [""], [42], Array(61).fill("x"), ["x".repeat(201)]]) {
      const res = await POST(req(dev, { cwids: ["aaa1001"], purpose: "technical", methods }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid_methods" });
    }
    expect(mockTools).not.toHaveBeenCalled();
    const tools = { methodTools: [{ name: "organoids", papers: 2, lastYear: 2025 }] };
    mockTools.mockResolvedValue(new Map([["aaa1001", tools]]));
    const ok = await POST(
      req(dev, { cwids: ["aaa1001"], purpose: "technical", methods: ["Organoids"] }),
    );
    expect(ok.status).toBe(200);
    expect(mockTools).toHaveBeenCalledExactlyOnceWith(["aaa1001"], ["Organoids"], false, {
      uisByCwid: new Map(),
    });
    const body = (await ok.json()) as { facts: Record<string, MatchaPersonFacts> };
    expect(body.facts.aaa1001.methodTools).toEqual(tools.methodTools);
  });

  it("loads the Press set for the Press purpose, with its record", async () => {
    const record = { newestOnTopicPaper: { pmid: "1", title: "A paper", year: 2025 } };
    mockPress.mockResolvedValue(new Map([["aaa1001", record]]));
    const onTopic = { sets: [["D000001"]], byCwid: { aaa1001: [0] } };
    const res = await POST(req(dev, { cwids: ["aaa1001"], purpose: "press", onTopic }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { facts: Record<string, MatchaPersonFacts> };
    expect(body.facts.aaa1001.timesQuoted).toBe(2);
    expect(body.facts.aaa1001.pressRecord).toEqual(record);
    expect(read.newsMention.groupBy).toHaveBeenCalledOnce();
    expect(mockPress).toHaveBeenCalledExactlyOnceWith(
      ["aaa1001"],
      new Map([["aaa1001", ["D000001"]]]),
      false,
    );
  });
});
