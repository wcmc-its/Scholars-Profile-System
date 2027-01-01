// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { useFilters } from "@/components/edit/matcha/use-filters";
import type { MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";
import { MATCHA_PURPOSES, type MatchaPurpose } from "@/lib/edit/matcha-purposes";
import { careerStageLabel, roleCategoryLabel } from "@/lib/match-display";

type Props = Parameters<typeof useFilters>[0];

const person = (cwid: string, roleCategory: string, careerStage: string) => ({
  cwid,
  name: cwid,
  department: "Medicine",
  contributions: [],
  technologyCount: 0,
  measures: { roleCategory, careerStage },
});
const PEOPLE = [
  person("a", "full_time_faculty", "early"),
  person("b", "full_time_faculty", "senior"),
  person("c", "postdoc", "postdoc"),
];
const fact = (seesPatients: boolean, leadershipTitles: string[]) => ({
  leadershipTitles,
  namedProfessorship: null,
  honors: [],
  seesPatients,
});
const FACTS = new Map([
  ["a", fact(true, [])],
  ["b", fact(true, ["Chief, Example Division"])],
  ["c", fact(false, ["Director, Example Center"])],
]) as unknown as ReadonlyMap<string, MatchaPersonFacts>;

const FACULTY = roleCategoryLabel("full_time_faculty");
const POSTDOC = roleCategoryLabel("postdoc");

function open(purpose: MatchaPurpose, people = PEOPLE) {
  const rows = people as unknown as Props["ranked"];
  const props: Props = {
    ranked: rows,
    rankedInYear: rows,
    concepts: [],
    preferences: [],
    personFacts: FACTS,
    purposeCfg: MATCHA_PURPOSES[purpose],
    grantPath: false,
    revised: false,
  };
  const { result } = renderHook(() => useFilters(props));
  return {
    result,
    shown: () => rows.filter((c) => result.current.passesFacets(c)).map((c) => c.cwid),
  };
}

afterEach(cleanup);

it("starts on full-time faculty, and still counts who another person type would add", () => {
  const { result, shown } = open("donor");
  expect([...result.current.roleSelEffective]).toEqual([FACULTY]);
  expect(shown()).toEqual(["a", "b"]);
  expect(new Map(result.current.roleFacetShown).get(POSTDOC)).toBe(1);
});

it("starts with no person type when the run has no full-time faculty", () => {
  const { result, shown } = open("donor", [PEOPLE[2]]);
  expect(result.current.roleSelEffective.size).toBe(0);
  expect(shown()).toEqual(["c"]);
});

it("counts a career stage as if no other stage were ticked", () => {
  const { result, shown } = open("donor");
  act(() => result.current.setStageSel(new Set([careerStageLabel("early")])));
  expect(shown()).toEqual(["a"]);
  const counts = new Map(result.current.stageFacetShown);
  expect(counts.get(careerStageLabel("senior"))).toBe(1);
  // Nobody: the only postdoc is hidden by the person type, which is another group.
  expect(counts.get(careerStageLabel("postdoc"))).toBe(0);
});

it("counts a fact together with the other ticked facts", () => {
  const { result, shown } = open("donor");
  act(() => {
    result.current.clearFilters();
    result.current.setFactSel(new Set(["patients"]));
  });
  expect(shown()).toEqual(["a", "b"]);
  expect(new Map(result.current.factFacetShown).get("Has a leadership role")).toBe(1);
});

it("offers the method filter only when it matches someone", () => {
  expect(open("technical").result.current.factFacetShown).toEqual([]);
});

it("clears every filter, defaults included", () => {
  const { result, shown } = open("donor");
  act(() => result.current.clearFilters());
  expect(result.current.hasFilters).toBe(false);
  expect(result.current.filterChips).toEqual([]);
  expect(shown()).toEqual(["a", "b", "c"]);
});
