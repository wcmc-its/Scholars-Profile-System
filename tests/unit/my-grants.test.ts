/** "Grants for me" from the AI matches: who may ask, and which grants are listed. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { identity, superuser, flag, scholar, grants, counts, profile } = vi.hoisted(() => ({
  identity: vi.fn(),
  superuser: vi.fn(),
  flag: vi.fn(),
  scholar: vi.fn(),
  grants: vi.fn(),
  counts: vi.fn(),
  profile: vi.fn(),
}));
vi.mock("@/lib/edit/request", async () => {
  const { NextResponse } = await import("next/server");
  return {
    resolveEditIdentity: identity,
    editError: (status: number, error: string) => NextResponse.json({ ok: false, error }, { status }),
  };
});
vi.mock("@/lib/auth/superuser", () => ({ isSuperuser: superuser }));
vi.mock("@/lib/edit/grant-recs", () => ({ isGrantRecsEnabled: flag }));
vi.mock("@/lib/api/profile", () => ({ getScholarFullProfileBySlug: profile }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findFirst: scholar },
      opportunity: { findMany: grants },
      opportunityMatch: { groupBy: counts },
    },
  },
}));

import { GET } from "@/app/api/edit/grant-recs/matches/route";
import { closedToFaculty, needsCheck, tooSenior, withNihCodes, timeLimit, yearsAllowed } from "@/lib/grant-match/eligibility";

const eligibility = {
  school: "yes", trainee: "?", aimed: "no", staff: "?", early: "?", senior: "?",
  phd: "?", md: "?", part: "?", member: "", window: "", quote: "",
} as const;
const grant = (id: string, over: object = {}, reading: object | null = {}) => ({
  opportunityId: id, title: `Grant ${id}`, sponsor: "Funder", mechanism: null, status: "open",
  dueDate: null, dueDateKind: null, sourceUrl: "https://f.example", awardCeiling: null,
  matches: [{ mark: 3, closeMark: null, closeWhy: null }],
  reading: reading && { about: "Melanoma", who: "", terms: [], anyField: false, eligibility, rosterHash: "h", ...reading },
  ...over,
});
const appointment = (title: string, start: string, end: string | null = null) => ({
  title, startDate: new Date(start), endDate: end ? new Date(end) : null,
});
const get = async (cwid = "abc1001") =>
  GET(new Request(`https://a.example/x?cwid=${cwid}`) as never);
const ids = async () => (await (await get()).json()).grants.map((g: { opportunityId: string }) => g.opportunityId);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  identity.mockResolvedValue({ session: {}, realCwid: "abc1001", impersonatedCwid: null });
  superuser.mockResolvedValue(false);
  flag.mockReturnValue(true);
  scholar.mockResolvedValue({ slug: "a", primaryTitle: "Assistant Professor", appointments: [] });
  grants.mockResolvedValue([]);
  counts.mockResolvedValue([]);
  profile.mockResolvedValue({ grants: [], clinicalTrials: [], publications: [] });
});

describe("access", () => {
  it("lets in the person, or a real superuser, and nobody else", async () => {
    grants.mockResolvedValue([grant("a")]);
    expect((await get()).status).toBe(200);
    identity.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    identity.mockResolvedValue({ session: {}, realCwid: "xyz1001", impersonatedCwid: null });
    expect((await get()).status).toBe(404);
    // An observer using "View as" is not the person.
    identity.mockResolvedValue({ session: {}, realCwid: "xyz1001", impersonatedCwid: "abc1001" });
    expect((await get()).status).toBe(404);
    superuser.mockResolvedValue(true);
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(superuser).toHaveBeenCalledWith("xyz1001");
  });

  it("reads nothing for the person while the flag is off", async () => {
    flag.mockReturnValue(false);
    expect((await get()).status).toBe(404);
    expect(grants).not.toHaveBeenCalled();
  });
});

describe("which grants", () => {
  it("lists every strong fit the closer read didn't turn down, soonest deadline first", async () => {
    grants.mockResolvedValue([
      grant("rolling"),
      grant("late", { dueDate: new Date("2027-09-01") }),
      grant("soon", { dueDate: new Date("2027-02-01") }),
      grant("worth", { matches: [{ mark: 2, closeMark: null }] }),
      grant("stretch", { matches: [{ mark: 3, closeMark: 2 }], dueDate: new Date("2027-04-01") }),
      grant("foundWeak", { matches: [{ mark: null, closeMark: 2 }] }),
      grant("rejected", { matches: [{ mark: 3, closeMark: 0 }] }),
      grant("upgraded", { matches: [{ mark: null, closeMark: 3 }], dueDate: new Date("2027-03-01") }),
      grant("other", { matches: [] }),
    ]);
    expect(await ids()).toEqual(["soon", "upgraded", "stretch", "late", "rolling"]);
  });

  it("sends the reason, says when it is a stretch, and flags limits people miss", async () => {
    grants.mockResolvedValue([
      grant("a", { title: "O&rsquo;Brien Award", matches: [{ mark: 3, closeMark: 2, closeWhy: "Kidney trials" }] }, {
        who: "Within 5 years of residency", eligibility: { ...eligibility, window: "within 5 years of residency" },
      }),
      grant("b", {}, { who: "MD or PhD" }),
      grant("fed", { source: "grants_gov", dueDate: new Date("2027-05-01"), sourceUrl: "javascript:x", awardCeiling: 1n }),
    ]);
    const { grants: g } = await (await get()).json();
    const by = Object.fromEntries(g.map((x: { opportunityId: string }) => [x.opportunityId, x]));
    expect(by.a).toMatchObject({ title: "O’Brien Award", why: "Kidney trials", stretch: true, checkWho: true });
    expect(by.fed).toMatchObject({ dueDateKind: "closing", sourceUrl: null, awardCeiling: null });
    expect(by.b).toMatchObject({ why: null, stretch: false, checkWho: false });
  });

  it("leaves out calls we can't lead, any-field calls, and calls that are past this person's stage", async () => {
    grants.mockResolvedValue([
      grant("ok"),
      grant("closed", {}, { eligibility: { ...eligibility, school: "no" } }),
      grant("any", {}, { anyField: true }),
      grant("early", {}, { eligibility: { ...eligibility, window: "within 5 years of first faculty appointment" } }),
    ]);
    scholar.mockResolvedValue({
      slug: "a", primaryTitle: "Associate Professor", appointments: [appointment("Assistant Professor of Medicine", "2010-07-01")],
    });
    expect(await ids()).toEqual(["ok"]);
  });

  it("puts calls that 55 or more people fit, and center programs, in the broad section", async () => {
    grants.mockResolvedValue([grant("narrow"), grant("wide"), grant("center", { mechanism: "P30" }), grant("net", { title: "Trials Network (UM1)" })]);
    counts.mockResolvedValue([
      { opportunityId: "narrow", _count: { _all: 54 } },
      { opportunityId: "wide", _count: { _all: 55 } },
    ]);
    const { grants: g } = await (await get()).json();
    expect(Object.fromEntries(g.map((x: { opportunityId: string; broad: boolean }) => [x.opportunityId, x.broad]))).toEqual({
      narrow: false, wide: true, center: true, net: true,
    });
  });

  it("says when some grants haven't been read, and falls back when none has or the person isn't covered", async () => {
    grants.mockResolvedValue([grant("a"), grant("b", {}, { rosterHash: null })]);
    expect((await (await get()).json()).partial).toBe(true);
    // Never read against the faculty on purpose, so nothing is missing.
    grants.mockResolvedValue([grant("a"), grant("b", {}, { rosterHash: null, anyField: true })]);
    expect((await (await get()).json()).partial).toBe(false);
    grants.mockResolvedValue([grant("b", {}, { rosterHash: null })]);
    expect(await (await get()).json()).toEqual({ state: "unread" });
    grants.mockResolvedValue([grant("a")]);
    scholar.mockResolvedValue(null);
    expect(await (await get()).json()).toEqual({ state: "unread" });
  });
});

describe("career-stage rule", () => {
  const now = new Date("2026-12-30");
  const out = (e: object, title: string, appts: ReturnType<typeof appointment>[] = []) =>
    tooSenior({ ...eligibility, ...e }, title, appts, now);

  it("reads the time limit, in figures or words, and ignores minimums", () => {
    expect(yearsAllowed("within first 5 years of initial tenure-track Assistant Professor position")).toBe(5);
    expect(yearsAllowed("Within seven years of completing residency")).toBe(7);
    expect(yearsAllowed("within the first five (5) years of")).toBe(5);
    expect(yearsAllowed("Must be an early-stage investigator as defined by NIH ESI policy")).toBe(10);
    expect(yearsAllowed("Independent position for at least five years")).toBeNull();
    expect(yearsAllowed("moving from training to an academic faculty position")).toBeNull();
    expect(yearsAllowed("")).toBeNull();
  });

  it("tells a limit from a minimum, and from what isn't about time", () => {
    for (const most of [
      "within 0-10 years of terminal degree", "15 years or less since an independent position", "first- to third-year medical student",
      "no more than 10 years postdoctoral", "at least two years of fellowship, and no more than seven years since training",
      "New or Early-Stage Investigator under NIH criteria", "Ph.D. issued within the past 8 years",
      "PhD obtained a maximum of five years prior to January 15", "between zero and four years from completing residency",
      "No more than 12 months of postdoctoral experience", "must not exceed 7 years", "under 10 years since PhD", "10 or fewer years",
      "Must not be more than 10 years past terminal degree",
    ])
      expect(timeLimit(most), most).toBe("most");
    expect(timeLimit("At least three years after completing training")).toBe(3);
    expect(timeLimit("Minimum 3 years' experience as group leader")).toBe(3);
    expect(timeLimit("more than five (5) years of research")).toBe(5);
    expect(timeLimit("more than 13 years since residency")).toBe(13);
    for (const none of [
      "", "?", "possible", "Must hold an M.D. and/or Ph.D. by the LOI application deadline", "generally age 35 and younger",
      "may re-apply after five years", "at least one academic year left in program", "under 40 years old on the proposal deadline",
    ])
      expect(timeLimit(none), none).toBeNull();
  });

  it("counts from the first faculty job here, not from instructor or adjunct ones", () => {
    const e = { window: "within 5 years of first appointment" };
    expect(out(e, "Assistant Professor", [appointment("Assistant Professor of Medicine", "2021-11-01")])).toBe(true);
    expect(
      out(e, "Assistant Professor", [
        appointment("Instructor in Medicine", "2018-01-01", "2023-05-31"),
        appointment("Adjunct Assistant Professor", "2015-01-01", "2018-01-01"),
        appointment("Assistant Professor of Medicine", "2023-06-01"),
      ]),
    ).toBe(false);
    expect(out(e, "Assistant Professor")).toBe(false); // No date, so they stay in.
  });

  it("keeps full professors out of calls that bar them, but not associate professors", () => {
    expect(out({ senior: "no" }, "Professor of Medicine")).toBe(true);
    expect(out({ senior: "no" }, "Smith Family Scholar", [appointment("Professor of Medicine", "2020-01-01")])).toBe(true);
    expect(out({ senior: "no" }, "Associate Professor of Medicine")).toBe(false);
    expect(out({ senior: "?" }, "Professor of Medicine")).toBe(false);
  });

  it("closes calls that need a nomination from an NCCN member", () => {
    const e = { ...eligibility, school: "?" as const, member: "NCCN Member Institution (nominating)" };
    expect(closedToFaculty(withNihCodes(e, "Young Investigator Awards", null))).toBe("our school can't apply");
  });
});

describe("needsCheck", () => {
  const check = (who: string, e: object = {}) => needsCheck({ ...eligibility, ...e }, who);
  it("says to check a limit that many faculty won't meet", () => {
    expect(check("ACAAI members", { member: "ACAAI" })).toBe(true);
    expect(check("Within 5 years of training", { window: "within 5 years of training" })).toBe(true);
    expect(check("Assistant professors", { early: "yes", senior: "no" })).toBe(true);
    expect(check("Associate professors; no full professors", { early: "no", senior: "no" })).toBe(true);
    for (const who of ["Clinician scientists holding NIH K08 awards", "Current NIH awardees", "K01 award holders", "PIs with an active grant"])
      expect(check(who), who).toBe(true);
  });
  it("says nothing for a degree, a faculty job, or text that is no limit", () => {
    for (const who of ["Researchers holding an MD, PhD, or MD/PhD", "Anesthesiology faculty members of any rank", "Fellows only if holding a faculty-level appointment", "Collaboration among at least two institutions"])
      expect(check(who), who).toBe(false);
    expect(check("MD or PhD", { window: "Must hold an M.D. by the deadline" })).toBe(false);
    expect(check("MD or PhD", { window: "?" })).toBe(false);
    expect(check("", { member: "ACAAI" })).toBe(false);
  });
});
