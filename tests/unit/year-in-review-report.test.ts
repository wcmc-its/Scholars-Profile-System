/**
 * Report 29 (Year in review): the counting rules that decide a published
 * number. Story merging (one story per lead URL, across people), NIH sums
 * (in-scope PIs only, one award per core number), the year picker, the
 * person types, and the RePORTER row mapping the ETL writes.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import { toNihAwardYearRow } from "@/etl/reporter-grants/award-years";
import { formerPaperRows, type FormerPaperSource } from "@/etl/reciter/former-faculty-papers";
import {
  buildYear,
  facultyOf,
  fiscalYearLabel,
  mergeStories,
  parseCount,
  parseYear,
  personTypesFor,
  sumNih,
  topCounts,
  unitAppointments,
  yearChoices,
  yearInReviewSentences,
  type MentionRow,
  type UnitAppointment,
  type YearInReview,
} from "@/lib/edit/year-in-review-report";

const row = (o: Partial<MentionRow>): MentionRow => ({
  cwid: "aaa1001",
  name: "Ada Lovelace",
  url: "https://a.example/1",
  lead_url: null,
  title: "Story",
  outlet: "Outlet",
  lead_outlet: null,
  published_at: new Date("2026-03-01T00:00:00Z"),
  ...o,
});

describe("mergeStories", () => {
  it("counts a story naming two people once, with both named", () => {
    const s = mergeStories([row({}), row({ cwid: "bbb2002", name: "Grace Hopper" })]);
    expect(s).toHaveLength(1);
    expect(s[0].people.map((p) => p.cwid)).toEqual(["aaa1001", "bbb2002"]);
  });

  it("collapses a syndicated copy onto its lead's URL, across people, with the lead's outlet", () => {
    const s = mergeStories([
      row({ url: "https://lead.example/x", outlet: "Lead Outlet" }),
      row({ cwid: "bbb2002", url: "https://copy.example/x", lead_url: "https://lead.example/x", lead_outlet: "Lead Outlet", outlet: "Copy Outlet" }),
    ]);
    expect(s).toHaveLength(1);
    expect(s[0].url).toBe("https://lead.example/x");
    expect(s[0].outlet).toBe("Lead Outlet");
  });

  it("keeps an undated story with a null date and dates a story by its earliest row", () => {
    const s = mergeStories([
      row({ url: "u1", published_at: null }),
      row({ url: "u2", published_at: new Date("2026-05-02T00:00:00Z") }),
      row({ url: "u2", cwid: "bbb2002", published_at: new Date("2026-05-01T00:00:00Z") }),
    ]);
    expect(s.find((x) => x.url === "u1")!.date).toBeNull();
    expect(s.find((x) => x.url === "u2")!.date).toBe("2026-05-01");
  });
});

describe("sumNih", () => {
  const ada = { cwid: "aaa1001", name: "Ada Lovelace" };
  const byProfile = new Map([[11, ada]]);
  const nih = (o: object) => ({
    appl_id: 1,
    core_project_num: "R01GM000001",
    project_num: "5R01GM000001-03",
    title: "T",
    award_amount: 100,
    pi_profile_ids: [11],
    ...o,
  });

  it("keeps only awards with an in-scope PI and sums one award's rows (a supplement included)", () => {
    const out = sumNih(
      [nih({}), nih({ appl_id: 2, award_amount: 50 }), nih({ appl_id: 3, core_project_num: "R01X", pi_profile_ids: [99] })],
      byProfile,
    );
    expect(out).toHaveLength(1);
    expect(out[0].amount).toBe(150);
    expect(out[0].people).toEqual([ada]);
  });

  it("reads a JSON array of profile ids and ignores anything else", () => {
    expect(sumNih([nih({ pi_profile_ids: null })], byProfile)).toHaveLength(0);
  });
});

describe("parseYear / fiscalYearLabel / personTypesFor / topCounts", () => {
  const now = new Date("2026-12-15T00:00:00Z");
  it("takes a year in the picker's range, else the current year", () => {
    expect(parseYear("2025", now)).toBe(2025);
    expect(parseYear("2022", now)).toBe(2022);
    expect(parseYear("2021", now)).toBe(2021);
    expect(parseYear("2020", now)).toBe(2026);
    expect(parseYear("2027", now)).toBe(2026);
    expect(parseYear("x", now)).toBe(2026);
    expect(parseYear(undefined, now)).toBe(2026);
  });

  it("labels the federal fiscal year", () => {
    expect(fiscalYearLabel(2026)).toBe("FY2026 (October 2025 to September 2026)");
  });

  it("counts full- and part-time faculty in a department; a center counts members of any type", () => {
    expect(personTypesFor("department", "ANES")).toEqual(["full_time_faculty", "part_time_faculty"]);
    expect(personTypesFor("division", "X")).toEqual(["full_time_faculty", "part_time_faculty"]);
    expect(personTypesFor("center", "MCC")).toEqual([]);
  });

  it("ranks by count, then name", () => {
    expect(topCounts(["b", "a", "b", "c", "a"], 2)).toEqual([
      { name: "a", count: 2 },
      { name: "b", count: 2 },
    ]);
  });

  it("counts names that differ only in case as one, in the most common spelling", () => {
    expect(topCounts(["Anesthesiology Clinics", "Anesthesiology clinics"], 5)).toEqual([
      { name: "Anesthesiology clinics", count: 2 },
    ]);
    expect(topCounts(["Pain Medicine", "Pain medicine", "Pain medicine"], 5)).toEqual([
      { name: "Pain medicine", count: 3 },
    ]);
  });
});

describe("yearInReviewSentences", () => {
  it("never mentions the review backlog", () => {
    const r = {
      year: 2026,
      faculty: [],
      leftYearBefore: 0,
      publications: [{ pmid: "1", title: "t", journal: "J", people: [] }],
      topJournals: [{ journal: "J", count: 1 }],
      highImpact: [],
      awards: [],
      sponsors: [],
      nih: { fiscalYear: 2026, total: 1234.4, awards: [], loaded: true },
      press: [],
      topOutlets: [],
      newsroom: [],
      undated: [],
      pendingMentions: 9,
    } satisfies YearInReview;
    const s = yearInReviewSentences("Anesthesiology", r);
    expect(s.publications).toBe("In 2026, Anesthesiology faculty published 1 paper.");
    expect(s.nih).toBe("In federal fiscal year 2026, NIH awarded Anesthesiology faculty $1,234 across 0 awards.");
    expect(Object.values(s).join(" ")).not.toMatch(/wait|pending|9/);
  });
});

describe("toNihAwardYearRow", () => {
  it("maps a RePORTER row: notice date to a UTC day, WCM flag, unique PI profile ids", () => {
    const r = toNihAwardYearRow({
      appl_id: 5,
      core_project_num: "R01HL000001",
      project_num: "2R01HL000001-06",
      fiscal_year: 2026,
      project_start_date: "2019-04-01T00:00:00",
      project_end_date: null,
      award_amount: 635074,
      award_type: "2",
      award_notice_date: "2026-03-09T00:00:00",
      activity_code: "R01",
      org_name: "WEILL MEDICAL COLL OF CORNELL UNIV",
      project_title: "T",
      principal_investigators: [
        { profile_id: 7, first_name: null, middle_name: null, last_name: null, full_name: null, is_contact_pi: true, title: null },
        { profile_id: 7, first_name: null, middle_name: null, last_name: null, full_name: null, is_contact_pi: false, title: null },
      ],
    });
    expect(r.awardNoticeDate).toEqual(new Date("2026-03-09T00:00:00Z"));
    expect(r.isWcm).toBe(true);
    expect(r.piProfileIds).toEqual([7]);
    expect(r.awardType).toBe("2");
  });

  it("is not WCM for another institution", () => {
    const r = toNihAwardYearRow({
      appl_id: 6, core_project_num: null, project_num: null, fiscal_year: 2026, project_start_date: null,
      project_end_date: null, award_amount: null, org_name: "HARVARD MEDICAL SCHOOL", project_title: null,
    });
    expect(r.isWcm).toBe(false);
    expect(r.awardAmount).toBeNull();
  });
});

const appt = (cwid: string, start: string | null, end: string | null, div: string | null = null): UnitAppointment => ({
  cwid,
  given_name: "Ada",
  surname: "Lovelace",
  dept_code: "D1",
  div_code: div,
  start_date: start ? new Date(`${start}T00:00:00Z`) : null,
  end_date: end ? new Date(`${end}T00:00:00Z`) : null,
});

describe("facultyOf", () => {
  it("holds a year the appointment touches, and counts one year past its end", () => {
    const rows = [appt("aaa1001", "2021-09-01", "2023-02-01")];
    const at = (y: number) => {
      const f = facultyOf(y, rows);
      return [f.held.size, f.counted.size];
    };
    expect([2020, 2021, 2023, 2024, 2025].map(at)).toEqual([[0, 0], [1, 1], [1, 1], [0, 1], [0, 0]]);
  });

  it("an open end runs on, a missing start counts from the first year, a future start not yet", () => {
    expect(facultyOf(2026, [appt("a", "2020-01-01", null)]).held.size).toBe(1);
    expect(facultyOf(2021, [appt("a", null, "2022-01-01")]).held.size).toBe(1);
    expect(facultyOf(2026, [appt("a", "2027-02-01", "2028-01-31")]).counted.size).toBe(0);
  });
});

describe("unitAppointments", () => {
  it("a division takes its own rows, and a row with no division when the person has only this one", () => {
    const rows = [
      appt("one", "2015-01-01", "2022-06-30"),
      appt("one", "2022-07-01", null, "V1"),
      appt("two", "2015-01-01", "2019-06-30"),
      appt("two", "2019-07-01", "2021-06-30", "V1"),
      appt("two", "2021-07-01", null, "V2"),
      appt("none", "2015-01-01", "2022-06-30"),
    ];
    expect(unitAppointments(rows, "division", "V1")).toEqual([rows[0], rows[1], rows[3]]);
    expect(unitAppointments(rows, "department", "D1")).toHaveLength(6);
  });
});

describe("buildYear", () => {
  const ada = { cwid: "aaa1001", name: "Ada Lovelace" };
  const grace = { cwid: "bbb2002", name: "Grace Hopper", left: 2024 };
  const grant = { external_id: "G1", award_number: null, title: "Grant", sponsor: "Foundation" };
  const rows = {
    authors: [
      { pmid: "1", year: 2025, cwid: "aaa1001", hi: 0 },
      { pmid: "1", year: 2025, cwid: "bbb2002", hi: 0 },
      { pmid: "2", year: 2025, cwid: "bbb2002", hi: 1n },
      { pmid: "3", year: 2024, cwid: "aaa1001", hi: 1 },
      { pmid: "4", year: 2025, cwid: "ccc3003", hi: 1 },
    ],
    grants: [
      { ...grant, cwid: "aaa1001", start_date: new Date("2025-03-01T00:00:00Z") },
      { ...grant, external_id: "G2", cwid: "ccc3003", start_date: new Date("2025-03-01T00:00:00Z") },
    ],
    profiles: [{ cwid: "aaa1001", nih_profile_id: 11 }],
    nih: [2024, 2025].map((fiscal_year) => ({
      appl_id: fiscal_year,
      core_project_num: "R01",
      project_num: null,
      title: "T",
      award_amount: fiscal_year,
      pi_profile_ids: [11],
      fiscal_year,
    })),
    renewals: [],
    nihLoaded: true,
    mentions: [row({ published_at: new Date("2025-01-02T00:00:00Z") }), row({ cwid: "ccc3003", url: "u3" })],
    pending: [
      { cwid: "aaa1001", n: 2n },
      { cwid: "ccc3003", n: 5 },
    ],
  };
  const counted = new Map([ada, grace].map((p) => [p.cwid, p]));
  const r = buildYear(2025, [ada], counted, rows, new Map([["1", { title: "One", journal: "J" }]]));

  it("counts one paper per pmid, with every counted author named, for this year and these people only", () => {
    expect(r.publications).toEqual([
      { pmid: "2", title: "2", journal: null, people: [grace] },
      { pmid: "1", title: "One", journal: "J", people: [ada, grace] },
    ]);
    expect(r.highImpact.map((p) => p.pmid)).toEqual(["2"]);
  });

  it("keeps grants, NIH dollars, stories and the backlog to the year and the people counted", () => {
    expect(r.awards.map((a) => a.key)).toEqual(["G1"]);
    expect(r.nih.total).toBe(2025);
    expect(r.press).toHaveLength(1);
    expect(r.pendingMentions).toBe(2);
  });
});

describe("parseCount / yearChoices", () => {
  it("defaults to the faculty of the time; offers six years, oldest first", () => {
    expect([undefined, "then", "x", "now"].map(parseCount)).toEqual(["then", "then", "then", "now"]);
    expect(yearChoices(new Date("2026-12-15T00:00:00Z"))).toEqual([2021, 2022, 2023, 2024, 2025, 2026]);
  });
});

describe("formerPaperRows", () => {
  const src = (o: Partial<FormerPaperSource>): FormerPaperSource => ({
    personIdentifier: "BBB2002",
    pmid: 5,
    article_id: null,
    articleTitle: "Title",
    journalTitleVerbose: "Journal",
    articleYear: 2022,
    publicationTypeCanonical: "Review",
    ...o,
  });
  it("keys an external record on its article id, a pmid on itself, one row per person and paper", () => {
    const out = formerPaperRows(
      [src({}), src({}), src({ pmid: -9, article_id: "SCOPUS:123", articleTitle: " " })],
      new Map([[5, "J Abbr"]]),
    );
    expect(out).toEqual([
      { cwid: "bbb2002", pmid: "5", year: 2022, title: "Title", journal: "Journal", journalAbbrev: "J Abbr", publicationType: "Review" },
      { cwid: "bbb2002", pmid: "SCOPUS:123", year: 2022, title: "(untitled, pmid -9)", journal: "Journal", journalAbbrev: null, publicationType: "Review" },
    ]);
  });
});
