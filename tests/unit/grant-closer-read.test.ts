import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/api/profile", () => ({ getScholarFullProfileBySlug: vi.fn() }));

import { closerPrompt, parseCloser, THIN_NOTE } from "@/lib/grant-match/closer";
import { personRecord, type PersonExtras } from "@/lib/grant-match/person-record";
import { whyPrompt } from "@/lib/grant-match/why";

describe("parseCloser", () => {
  const row = (n: number, keep: string, record: string) => ({ n, keep, record, why: "w" });
  const reply = (...rows: object[]) => `Here it is:\n${JSON.stringify(rows)}`;

  it("puts a thin record under a stretch with a note, and keeps the order asked", () => {
    expect(parseCloser(reply(row(3, "no", "yes"), row(1, "yes", "yes"), row(2, "yes", "no")), 3)).toEqual([
      { closeMark: 3, closeWhy: "w", closeNote: null },
      { closeMark: 2, closeWhy: "w", closeNote: THIN_NOTE },
      { closeMark: 0, closeWhy: "w", closeNote: null },
    ]);
  });
  it.each([
    ["a person missing", reply(row(1, "yes", "yes"))],
    ["a person twice", reply(row(1, "yes", "yes"), row(1, "no", "no"))],
    ["a number nobody has", reply(row(1, "yes", "yes"), row(3, "no", "no"))],
    ["an answer that isn't yes or no", reply(row(1, "yes", "yes"), row(2, "maybe", "no"))],
    ["no list", "Nobody fits."],
  ])("refuses %s", (_, text) => expect(() => parseCloser(text, 2)).toThrow());
});

it("closerPrompt numbers people from 1", () => {
  expect(closerPrompt("G", ["A", "B"])).toContain("## Person 1\nA\n\n## Person 2\nB");
});

it("whyPrompt shows one record, numbers grants from 1 and gives today's date", () => {
  const text = whyPrompt("RECORD", ["A", "B"], new Date("2026-12-30T12:00:00Z"));
  expect(text).toContain("# Person\nRECORD\n");
  expect(text).toContain("## Opportunity 1\nA\n\n## Opportunity 2\nB");
  expect(text).toContain("Today is 2026-12-30.");
});

describe("personRecord", () => {
  const none: PersonExtras = {
    professorialRank: null, specialties: [], expertise: [], grantSummary: new Map(), trial: new Map(), paperSummary: new Map(),
  };
  type P = Parameters<typeof personRecord>[0];
  const person = (over: object = {}): P =>
    ({
      preferredName: "Jane Young", fullName: "Jane Q. Young", primaryTitle: "Assistant Professor", primaryDepartment: "Medicine",
      division: null, roleCategory: "full_time_faculty", leadershipTitles: [], overview: null, appointments: [], educations: [],
      trainings: [], grants: [], clinicalTrials: [], families: [], publications: [], ...over,
    }) as unknown as P;
  const grant = (title: string, endDate: string) => ({ title, role: "PI", funder: "NIH", mechanism: "R01", startDate: "2020-01-01", endDate });
  const paper = (pmid: string, title: string, year: number, isLast = false) => ({
    pmid, title, year, dateAddedToEntrez: null, authorship: { isFirst: false, isLast },
  });
  const now = new Date("2026-12-28T12:00:00Z");

  it("takes the person's name and email out of their statement", () => {
    const text = personRecord(person({ overview: "<p>Dr. Jane Young treats young patients. jy@x.edu</p>" }), none, now);
    expect(text).toContain("## Their own statement\nthis person treats young patients.");
    expect(text).not.toMatch(/Jane|Young|@/);
  });

  it("separates current from ended funding and counts what it leaves out", () => {
    const text = personRecord(
      person({ grants: [grant("Old", "2015-01-01"), grant("Now", "2027-01-01"), grant("Ended", "2024-01-01")] }),
      { ...none, grantSummary: new Map([["2020-01-01|Now", "Studies hearts."]]) },
      now,
    );
    expect(text).toContain("## Current funding\n- Now | NIH R01 | principal investigator | 2020 to 2027\n  Studies hearts.\n\n");
    expect(text).toContain("- Ended | NIH R01 | principal investigator | 2020 to 2024\n(1 older awards not listed)");
    expect(text).not.toContain("Old |");
  });

  it("lists a preprint and its paper once, and adds earlier papers they led", () => {
    const newest = Array.from({ length: 20 }, (_, i) => paper(`n${i}`, `New ${i}`, 2026));
    const text = personRecord(
      person({ publications: [paper("pre", "Same title.", 2025), paper("pub", "Same Title", 2024, true), ...newest, paper("co", "Helped", 2020)] }),
      { ...none, paperSummary: new Map([["pub", "What it found"]]) },
      now,
    );
    expect(text).toContain("## Papers: the 20 newest, then the 1 newest earlier ones as first or last author, of 22");
    expect(text).toContain("- 2024 (last author): Same Title [What it found]");
    expect(text).not.toMatch(/Same title\.|Helped/);
  });
});
