/**
 * `etl/orcid-evidence/former` — how pairs of people with no profile are rated:
 * the WCM line rule (unit and dates from one line and one stint), the bands,
 * what holds a clear pair back, and which ties settle. Invented people only.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { write: {} } }));
vi.mock("@/lib/sources/reciterdb", () => ({ withReciterConnection: vi.fn() }));

import {
  bandPeople,
  bestWcmLine,
  namesakesOf,
  settledTies,
  type Stint,
} from "@/etl/orcid-evidence/former";
import { type PersonPaper, type WcmLine } from "@/lib/edit/orcid-not-in-scholars";
import type { OrcidAffiliation } from "@/lib/orcid/institution-match";

const ID_A = "0000-0002-1825-0097";
const ID_B = "0000-0001-5109-3700";
const org = (over: Partial<OrcidAffiliation> = {}): OrcidAffiliation => ({
  name: "Weill Cornell Medicine",
  ror: null,
  kind: "employment",
  start: 2021,
  end: 2024,
  title: "Postdoctoral Associate",
  department: "Gastroenterology and Hepatology",
  ...over,
});
const gi: Stint = { unit: "Gastroenterology & Hepatology", start: 2021, end: 2024 };
const facts = (l: WcmLine | null) => l && [l.unitMatches, l.datesMatch];

describe("bestWcmLine", () => {
  it("matches a unit and dates within a year", () => {
    expect(facts(bestWcmLine([org({ start: 2022, end: null })], [gi]))).toEqual([true, true]);
    expect(facts(bestWcmLine([org({ start: 2023, end: 2026 })], [gi]))).toEqual([true, false]);
  });

  it("never joins one stint's unit to another's dates", () => {
    const line = bestWcmLine([org({ start: 2010, end: 2012 })], [gi, { unit: "Surgery", start: 2010, end: 2012 }]);
    expect(facts(line)).not.toEqual([true, true]);
  });

  it("does not match on words every unit shares", () => {
    const line = bestWcmLine([org({ department: "Department of Medicine" })], [{ ...gi, unit: "Emergency Medicine" }]);
    expect(facts(line)).toEqual([false, true]);
    const plain = bestWcmLine([org({ department: "Department of Medicine" })], [{ ...gi, unit: "Medicine" }]);
    expect(facts(plain)).toEqual([true, true]);
  });

  it("reads only lines that name WCM or Cornell", () => {
    expect(bestWcmLine([org({ name: "Example University" })], [gi])).toBeNull();
  });
});

const papers = (n: number): PersonPaper[] =>
  Array.from({ length: n }, (_, i) => ({ pmid: String(i + 1), title: null, year: null, journal: null }));
const line: WcmLine = {
  org: "Weill Cornell Medicine",
  department: null,
  title: null,
  start: 2021,
  end: 2024,
  unitMatches: true,
  datesMatch: true,
};
const pair = (over: Partial<Parameters<typeof bandPeople>[0][number]> = {}) => ({
  cwid: "gon1003",
  orcid: ID_A,
  personKind: "former_scholar",
  givenAgrees: "full",
  tie: false,
  shared: [] as PersonPaper[],
  line: null as WcmLine | null,
  ...over,
});
const bandOf = (p: ReturnType<typeof pair>) => bandPeople([p])[0]!.band;

describe("bandPeople", () => {
  it("is strong on three papers, or on one line's unit and dates", () => {
    expect(bandOf(pair({ shared: papers(3) }))).toBe("strong");
    expect(bandOf(pair({ line }))).toBe("strong");
  });

  it("is moderate on part of that, and weak on the name only", () => {
    expect(bandOf(pair({ shared: papers(2) }))).toBe("moderate");
    expect(bandOf(pair({ line: { ...line, unitMatches: false } }))).toBe("moderate");
    expect(bandOf(pair({ line: { ...line, unitMatches: false, datesMatch: false } }))).toBe("weak");
    expect(bandOf(pair())).toBe("weak");
  });

  it("is strong on a Weill Cornell line with our dates or one shared paper, not on a plain Cornell line", () => {
    const other = { ...line, unitMatches: false };
    const weill = { ...other, weill: true };
    expect(bandOf(pair({ line: weill }))).toBe("strong");
    expect(bandOf(pair({ line: { ...weill, datesMatch: false }, shared: papers(1) }))).toBe(
      "strong",
    );
    expect(bandOf(pair({ line: { ...weill, datesMatch: false } }))).toBe("weak");
    expect(bandOf(pair({ line: { ...other, org: "Cornell University", weill: false } }))).toBe(
      "moderate",
    );
    expect(bandOf(pair({ line: { ...other, weill: false }, shared: papers(1) }))).toBe("moderate");
  });

  it("marks a line Weill Cornell only when it names Weill Cornell", () => {
    const stints: Stint[] = [
      { unit: "Systems and Computational Biomedicine", start: 2019, end: 2021 },
    ];
    const at = (name: string) =>
      bestWcmLine(
        [org({ name, department: "physiology and biophysics", start: 2020, end: 2021 })],
        stints,
      );
    expect(at("Weill Cornell Medicine")).toMatchObject({
      weill: true,
      datesMatch: true,
      unitMatches: false,
    });
    expect(at("Cornell University")).toMatchObject({ weill: false, datesMatch: true });
    for (const name of [
      "Joan and Sanford I Weill Medical College of Cornell University",
      "Weill-Cornell Graduate School",
      "Cornell University Medical College",
    ])
      expect(at(name)).toMatchObject({ weill: true });
    for (const name of ["Cornell Tech", "Cornell SC Johnson College of Business"])
      expect(at(name)).toMatchObject({ weill: false });
  });

  it("is never strong on initials", () => {
    const [r] = bandPeople([pair({ givenAgrees: "initial", shared: papers(5) })]);
    expect([r!.band, r!.detail.heldBack]).toEqual(["moderate", "initial_only"]);
  });

  it("holds back both sides when one iD fits two people, or one person has two iDs", () => {
    for (const other of [{ cwid: "gon1004" }, { orcid: ID_B }]) {
      const rows = bandPeople([pair({ shared: papers(3) }), pair({ ...other, line })]);
      expect(rows.map((r) => [r.band, r.detail.heldBack])).toEqual([
        ["moderate", "rival"],
        ["moderate", "rival"],
      ]);
    }
  });
});

describe("namesakes", () => {
  const people = [
    { cwid: "gon1003", givenName: "Mira", surname: "Solberg" },
    { cwid: "gon2002", givenName: "Mira Jo", surname: "Sólberg" },
    { cwid: "gon9999", givenName: "Mina", surname: "Solberg" },
    { cwid: "gon9998", givenName: null, surname: "Solberg" },
  ];
  const names = namesakesOf(people, ["GON1003", "gon9999", "gon9998"]);
  const dates = { ...line, unitMatches: false, weill: true };
  const held = (p: ReturnType<typeof pair>) => {
    const r = bandPeople([p], names)[0]!;
    return [r.band, r.detail.heldBack];
  };

  it("finds others with the same surname and first given name", () => {
    expect([...names].map(([c, o]) => [c, [...o]])).toEqual([["gon1003", ["gon2002"]]]);
  });

  it("holds back a pair that rests on dates alone, and no other", () => {
    expect(held(pair({ line: dates }))).toEqual(["moderate", "namesake"]);
    expect(held(pair({ cwid: "gon9999", line: dates }))).toEqual(["strong", null]);
    expect(held(pair({ line }))).toEqual(["strong", null]);
    expect(held(pair({ line: dates, shared: papers(1) }))).toEqual(["strong", null]);
  });

  it("still settles a tie with a namesake already rated for the same iD", () => {
    const tie = [pair({ tie: true, line: dates }), pair({ tie: true, cwid: "gon2002" })];
    expect(settledTies(tie, bandPeople(tie, names)).map((p) => p.cwid)).toEqual(["gon1003"]);
  });
});

describe("settledTies", () => {
  it("settles a tie only when exactly one person is strong", () => {
    const one = [pair({ tie: true, shared: papers(3) }), pair({ tie: true, cwid: "gon1004", shared: papers(1) })];
    expect(settledTies(one, bandPeople(one)).map((p) => p.cwid)).toEqual(["gon1003"]);
    const both = [pair({ tie: true, shared: papers(3) }), pair({ tie: true, cwid: "gon1004", line })];
    expect(settledTies(both, bandPeople(both))).toEqual([]);
  });

  it("leaves a pair that was never a tie alone", () => {
    const p = [pair({ shared: papers(3) })];
    expect(settledTies(p, bandPeople(p))).toEqual([]);
  });
});
