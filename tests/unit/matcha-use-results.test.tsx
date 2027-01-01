// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { useRanking, useResultRows } from "@/components/edit/matcha/use-results";

type RankingProps = Parameters<typeof useRanking>[0];
type RowsProps = Parameters<typeof useResultRows>[0];

const YEAR = new Date().getUTCFullYear();
const SHOWS_FIT = { showFit: true, fitRule: "partnership" } as RankingProps["purposeCfg"];
const NO_FIT = { ...SHOWS_FIT, showFit: false };
const CLINICAL = { ...SHOWS_FIT, fitRule: "clinical" } as RankingProps["purposeCfg"];
const FULL_TIME = "full_time_faculty";
const concept = (term: string, centrality = 1) => ({
  term,
  centrality,
  weightFactor: 1,
  members: [term],
});
const ids = (people: readonly { cwid: string }[]) => people.map((c) => c.cwid).join(" ");

afterEach(cleanup);

/** a and b match Sleep, c matches Aging, and d has no evidence to show. */
function ranking(over: Record<string, unknown> = {}) {
  const person = (cwid: string, term: string, rank: number, rest: object) => ({
    cwid,
    contributions: [{ term, rank }],
    searchEvidence: [{}],
    ...rest,
  });
  const props = {
    candidates: [
      person("a", "Sleep", 1, { mostRecentYear: 2001 }),
      person("b", "Sleep", 2, {
        mostRecentYear: YEAR,
        measures: { isClinician: true, esiEligible: true },
      }),
      person("c", "Aging", 3, {}),
      person("d", "Sleep", 1, { searchEvidence: [] }),
    ],
    concepts: [concept("Sleep"), concept("Aging", 0.9)],
    preferences: [{ label: "Clinicians", importance: 1, measure: "isClinician" }],
    activePrefs: new Set(),
    esiTargeted: undefined,
    personFacts: null,
    purposeCfg: SHOWS_FIT,
    ...over,
  } as unknown as RankingProps;
  return renderHook((p: Partial<RankingProps>) => useRanking({ ...props, ...p }), {
    initialProps: {},
  });
}

it("ranks only people with evidence, and a slider reorders them", () => {
  const { result, rerender } = ranking();
  act(() => result.current.setRecency("any"));
  expect(ids(result.current.ranked)).toBe("a b c");
  expect(result.current.excludedCount).toBe(1);
  expect(ids(result.current.noEvidence)).toBe("d");
  rerender({ concepts: [concept("Sleep", 0), concept("Aging")] as RankingProps["concepts"] });
  expect(result.current.ranked[0].cwid).toBe("c");
});

it("lifts people for a preference only while it is ticked", () => {
  const { result, rerender } = ranking();
  act(() => result.current.setRecency("any"));
  expect(result.current.ranked[0].cwid).toBe("a");
  rerender({ activePrefs: new Set(["Clinicians"]) });
  expect(result.current.ranked[0].cwid).toBe("b");
});

it("lifts early-stage investigators when the opportunity asks for them, until turned off", () => {
  const { result } = ranking({ esiTargeted: true });
  act(() => result.current.setRecency("any"));
  expect(result.current.ranked[0].cwid).toBe("b");
  act(() => result.current.setEsiBoostOn(false));
  expect(result.current.ranked[0].cwid).toBe("a");
});

it("keeps the request's own preferences beside the early-stage one", () => {
  const people = (["esi", "clinician"] as const).map((cwid) => ({
    cwid,
    contributions: [{ term: "Sleep", rank: 1 }],
    searchEvidence: [{}],
    measures: cwid === "esi" ? { esiEligible: true } : { esiEligible: true, isClinician: true },
  }));
  const { result } = ranking({
    candidates: people,
    esiTargeted: true,
    activePrefs: new Set(["Clinicians"]),
  });
  expect(ids(result.current.ranked)).toBe("clinician esi");
});

it("weighs recent work by default, and a year limit hides only people known to be older", () => {
  const { result } = ranking();
  expect(result.current.ranked[0].cwid).toBe("b");
  expect(ids(result.current.rankedInYear)).toBe(ids(result.current.ranked));
  expect(result.current.hiddenByYear).toBe(0);
  expect(result.current.currentYear).toBe(YEAR);
  expect(result.current.staleYear).toBeLessThan(YEAR);
  act(() => result.current.setRecency({ since: 2001 }));
  expect(result.current.hiddenByYear).toBe(0);
  act(() => result.current.setRecency({ since: 2020 }));
  // c has no year on record, which is not the same as old.
  expect(ids(result.current.rankedInYear)).toBe("b c");
  expect(result.current).toMatchObject({ hiddenByYear: 1, yearCutoff: 2020, staleYear: 2020 });
});

it("offers the year limit only when some result carries a year", () => {
  expect(ranking().result.current.hasRecencyData).toBe(true);
  const none = [{ cwid: "x", contributions: [], searchEvidence: [{}] }];
  expect(ranking({ candidates: none }).result.current.hasRecencyData).toBe(false);
});

it("marks clinical backing under the clinical fit rule only", () => {
  const facts = new Map([["a", { topicTrials: [{}] }]]) as unknown as RankingProps["personFacts"];
  const { result, rerender } = ranking({ personFacts: facts, purposeCfg: CLINICAL });
  const a = () => result.current.rankedInYear.find((c) => c.cwid === "a");
  expect(a()).toMatchObject({ clinicalBacked: true });
  expect(result.current.clinicalFacts).toBe(facts);
  for (const purposeCfg of [SHOWS_FIT, { ...CLINICAL, showFit: false }]) {
    rerender({ purposeCfg });
    expect(a()).not.toHaveProperty("clinicalBacked");
  }
});

const scored = (cwid: string, fusedScore: number, rest: Record<string, unknown> = {}) => ({
  cwid,
  name: cwid,
  fusedScore,
  ...rest,
});

/** Scores are out of 100 and the best person sets the bar, so under 33 is a weak match. */
function rows(people: unknown[], over: Record<string, unknown> = {}) {
  const props = {
    rankedInYear: people,
    concepts: [],
    roleSelEffective: new Set(),
    passesFacets: () => true,
    careerStages: undefined,
    shortlist: new Set(),
    purposeCfg: SHOWS_FIT,
    revised: false,
    ...over,
  } as unknown as RowsProps;
  const { result } = renderHook(() => useResultRows(props));
  const list = (
    key: "rankedRows" | "filtered" | "visible" | "primaryRows" | "collapsedWeak" | "shortlistRows",
  ) => result.current[key].map((r) => `${r.rank}${r.c.cwid}`).join(" ");
  return { result, list };
}

const many = (n: number, score: (i: number) => number) =>
  Array.from({ length: n }, (_, i) => scored(`p${i}`, score(i)));

it("keeps each person's rank under a filter and a name sort, and ticked people in the shortlist", () => {
  const { result, list } = rows(
    [
      scored("zed", 100, { name: "Ann Zed", lastNameSort: "zed" }),
      scored("low", 90),
      scored("abe", 80, { name: "Zoe Abe" }),
    ],
    { passesFacets: (c: { cwid: string }) => c.cwid !== "low", shortlist: new Set(["low"]) },
  );
  expect(list("rankedRows")).toBe("1zed 2low 3abe");
  expect(list("filtered")).toBe("1zed 3abe");
  expect(list("shortlistRows")).toBe("2low");
  expect(list("visible")).toBe("1zed 3abe");
  act(() => result.current.setSort("name"));
  expect(list("visible")).toBe("3abe 1zed");
});

it("sorts by the stored surname when there is one, then by full name", () => {
  const { result, list } = rows([
    scored("b", 100, { name: "Bea Young" }),
    scored("a", 90, { name: "Ann Young" }),
    scored("first", 80, { name: "Cy Zimmer", lastNameSort: "abbott" }),
  ]);
  act(() => result.current.setSort("name"));
  expect(list("visible")).toBe("3first 2a 1b");
});

it("sets the bar from the ticked person types, which the revised list also counts ranks within", () => {
  const people = [
    scored("vol", 100, { measures: { roleCategory: "affiliated_faculty" } }),
    scored("ft", 60, { measures: { roleCategory: FULL_TIME } }),
  ];
  expect(rows(people).result.current.topScore).toBe(100);
  const only = { roleSelEffective: new Set(["Full-time faculty"]) };
  expect(rows(people, only).result.current.topScore).toBe(60);
  expect(rows(people, only).list("rankedRows")).toBe("1vol 2ft");
  expect(rows(people, { ...only, revised: true }).list("rankedRows")).toBe("1ft");
  expect(rows(people, { revised: true }).list("rankedRows")).toBe("1vol 2ft");
});

it("folds weak matches in fit order, and never folds the whole list", () => {
  const people = [scored("top", 100), scored("weak", 10)];
  const fit = rows(people);
  expect([fit.list("primaryRows"), fit.list("collapsedWeak")]).toEqual(["1top", "2weak"]);
  act(() => fit.result.current.setSort("name"));
  expect([fit.list("primaryRows"), fit.list("collapsedWeak")]).toEqual(["1top 2weak", ""]);

  const plain = rows(people, { purposeCfg: NO_FIT });
  expect([plain.list("primaryRows"), plain.list("collapsedWeak")]).toEqual(["1top 2weak", ""]);
  const revised = rows(people, { purposeCfg: NO_FIT, revised: true });
  expect([revised.list("primaryRows"), revised.list("collapsedWeak")]).toEqual(["1top", "2weak"]);

  const onlyWeak = rows(people, { passesFacets: (c: { cwid: string }) => c.cwid === "weak" });
  expect([onlyWeak.list("primaryRows"), onlyWeak.list("collapsedWeak")]).toEqual(["2weak", ""]);
});

it("shows 100 at most, and only the revised fold reads past them", () => {
  const people = many(130, (i) => (i < 20 ? 100 : 10));
  const older = rows(people).result.current;
  expect([older.filtered.length, older.visible.length]).toEqual([130, 100]);
  expect([older.primaryRows.length, older.collapsedWeak.length]).toEqual([20, 80]);
  const revised = rows(people, { revised: true }).result.current;
  expect([revised.primaryRows.length, revised.collapsedWeak.length]).toEqual([20, 110]);
  // Everyone shown is weak: still no more than 100.
  const weak = rows(people, {
    revised: true,
    passesFacets: (c: { fusedScore: number }) => c.fusedScore < 100,
  }).result.current;
  expect(weak.primaryRows).toHaveLength(100);
});

it("sets aside people outside the opportunity's career stages until the rule is relaxed", () => {
  const people = [
    scored("mid", 100, { measures: { careerStage: "mid" } }),
    scored("early", 90, { measures: { careerStage: "early" } }),
    scored("unknown", 80),
  ];
  const { result } = rows(people, { careerStages: ["early"] });
  const names = (key: "eligibleRows" | "ineligibleRows") => ids(result.current[key].map((r) => r.c));
  expect([names("eligibleRows"), names("ineligibleRows")]).toEqual(["early", "mid unknown"]);
  act(() => result.current.setStageGateOn(false));
  expect([names("eligibleRows"), names("ineligibleRows")]).toEqual(["mid early unknown", ""]);
  // The badge still says who meets the stated rule.
  expect(result.current.filtered.map(({ c }) => result.current.meetsStageRule!(c))).toEqual([
    false,
    true,
    false,
  ]);
  expect(rows(people).result.current.meetsStageRule).toBeNull();

  const long = rows(many(130, () => 100), { careerStages: ["early"] }).result.current;
  expect([long.ineligibleRows.length, long.ineligibleShown.length]).toEqual([130, 100]);
});

it("orders the grid's columns by weight and leaves out a concept turned down to zero", () => {
  const concepts = [concept("Low", 0.2), concept("Off", 0), concept("High", 0.9)];
  const { result } = rows([], { concepts });
  expect(result.current.gridConcepts.map((c) => c.term)).toEqual(["High", "Low"]);
});
