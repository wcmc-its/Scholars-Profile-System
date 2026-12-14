import { describe, expect, it } from "vitest";

import {
  evalMatches,
  planEvalSeed,
  type EvalRow,
  type SeedAward,
} from "@/scripts/backfills/2026-12-05-nci-2a-eval-seed";

const award = (over: Partial<SeedAward> & { id: string; projectNumber: string }): SeedAward => ({
  projectStartDate: "2022-04-01",
  projectEndDate: "2027-03-31",
  pi: "Doe, Jane",
  cancerRelevantPercent: 50,
  cancerRelevantPercentSource: "llm",
  isNce: false,
  ...over,
});
const row = (over: Partial<EvalRow> & { sponsorNumber: string }): EvalRow => ({
  pct: 100,
  start: "2025-04-01",
  end: "2026-03-31",
  pi: "Doe, Jane",
  title: "A project",
  ...over,
});

describe("EVAL seed matching", () => {
  it("matches the same number ignoring case and spaces, else the NIH core plus supplement", () => {
    const a = award({ id: "a", projectNumber: "R01 CA123456" });
    expect(evalMatches(a, [row({ sponsorNumber: "r01ca123456" })])).toHaveLength(1);
    expect(evalMatches(a, [row({ sponsorNumber: "5R01CA123456-04" })])).toHaveLength(1);
    expect(evalMatches(a, [row({ sponsorNumber: "5R01CA123456-04S1" })])).toHaveLength(0);
    expect(
      evalMatches(award({ id: "b", projectNumber: "ACS-99" }), [
        row({ sponsorNumber: "ACS-99 #NCE" }),
      ]),
    ).toHaveLength(1);
  });

  it("drops every EVAL '#' tag (#NCE1, #2, #Project 1) and flags numbered NCEs", () => {
    const a = award({ id: "a", projectNumber: "5 R01 DK132244-04" });
    expect(evalMatches(a, [row({ sponsorNumber: "5 R01 DK132244-04 #NCE1" })])).toHaveLength(1);
    expect(evalMatches(a, [row({ sponsorNumber: "5 R01 DK132244-04 #2" })])).toHaveLength(1);
    expect(evalMatches(a, [row({ sponsorNumber: "5 R01 DK132244-04 #Project 1" })])).toHaveLength(1);
    const plan = planEvalSeed([a], [row({ sponsorNumber: "5 R01 DK132244-04 #NCE1", pct: 0 })]);
    expect(plan.writes).toMatchObject([{ pct: 0, isNce: true }]);
    const notNce = planEvalSeed([a], [row({ sponsorNumber: "5 R01 DK132244-04 #Year3", pct: 0 })]);
    expect(notNce.writes).toMatchObject([{ pct: 0, isNce: false }]);
  });

  it("prefers EVAL periods overlapping the award, latest end first", () => {
    const a = award({ id: "a", projectNumber: "R01 CA123456" });
    const old = row({
      sponsorNumber: "5R01CA123456-02",
      pct: 25,
      start: "2012-01-01",
      end: "2013-12-31",
    });
    const cur = row({ sponsorNumber: "5R01CA123456-04", pct: 100 });
    expect(evalMatches(a, [old, cur])).toEqual([cur]);
  });
});

describe("EVAL seed plan", () => {
  it("writes the EVAL percent and NCE, keeps a reviewer's value, holds conflicts", () => {
    const awards = [
      award({ id: "ai", projectNumber: "R01 CA000001" }),
      award({
        id: "rev-same",
        projectNumber: "R01 CA000002",
        cancerRelevantPercentSource: "human",
        cancerRelevantPercent: 100,
      }),
      award({
        id: "rev-diff",
        projectNumber: "R01 CA000003",
        cancerRelevantPercentSource: "human",
        cancerRelevantPercent: 25,
      }),
      award({ id: "conflict", projectNumber: "R01 CA000004" }),
      award({
        id: "nce-only",
        projectNumber: "R01 CA000005",
        cancerRelevantPercentSource: "human",
        cancerRelevantPercent: 100,
      }),
      award({ id: "none", projectNumber: "R01 CA000006" }),
    ];
    const rows = [
      row({ sponsorNumber: "R01CA000001", pct: 0 }),
      row({ sponsorNumber: "R01CA000002" }),
      row({ sponsorNumber: "R01CA000003" }),
      row({ sponsorNumber: "5R01CA000004-02", pct: 50 }),
      row({ sponsorNumber: "5R01CA000004-03", pct: 100 }),
      row({ sponsorNumber: "R01CA000005#NCE" }),
    ];
    const p = planEvalSeed(awards, rows);
    expect(p.writes.map((w) => [w.award.id, w.pct, w.isNce])).toEqual([
      ["ai", 0, false],
      ["nce-only", null, true],
    ]);
    expect(p.held.map((h) => [h.award.id, h.reason])).toEqual([
      ["rev-diff", "disagrees_with_reviewer"],
      ["conflict", "eval_conflict"],
    ]);
    expect(p.agree).toBe(2);
    expect(p.unmatched).toBe(1);
  });
});
