import { describe, expect, it } from "vitest";

import { cleanGrantDisease } from "@/lib/edit/grant-disease";
import {
  buildDiseasePrompt,
  carriedDisease,
  meshCodes,
  needsDisease,
  piMatches,
  relevantByPrimary,
  settleAnswer,
  subprojectParent,
} from "@/scripts/backfills/2026-12-14-nci-2a-grant-disease";

describe("cleanGrantDisease", () => {
  it("keeps a valid pair, codes deduped in display order", () => {
    expect(cleanGrantDisease(["SKIN", "BREAST", "SKIN"], "SKIN")).toEqual({ codes: ["BREAST", "SKIN"], primary: "SKIN" });
    expect(cleanGrantDisease(["SKIN", "GI_PANCREAS"], "MULTI")).toEqual({ codes: ["GI_PANCREAS", "SKIN"], primary: "MULTI" });
    expect(cleanGrantDisease([], "NONE")).toEqual({ codes: [], primary: "NONE" });
  });
  it("refuses unknown codes, a primary outside the codes, MULTI under two, NONE with codes", () => {
    expect(cleanGrantDisease(["GYN"], "GYN")).toBeNull();
    expect(cleanGrantDisease(["SKIN"], "BREAST")).toBeNull();
    expect(cleanGrantDisease(["SKIN"], "MULTI")).toBeNull();
    expect(cleanGrantDisease(["SKIN"], "NONE")).toBeNull();
    expect(cleanGrantDisease([], "SKIN")).toBeNull();
    expect(cleanGrantDisease("SKIN", "SKIN")).toBeNull();
    expect(cleanGrantDisease(["SKIN"], null)).toBeNull();
  });
});

describe("grant disease draft script", () => {
  it("classifies awards above 0% or not inferred, never a reviewer's", () => {
    expect(needsDisease({ cancerRelevantPercent: 25, diseaseSource: null })).toBe(true);
    expect(needsDisease({ cancerRelevantPercent: null, diseaseSource: "llm" })).toBe(true);
    expect(needsDisease({ cancerRelevantPercent: 0, diseaseSource: null })).toBe(false);
    expect(needsDisease({ cancerRelevantPercent: 100, diseaseSource: "human" })).toBe(false);
  });

  it("settles the model's answer into a valid pair", () => {
    // A primary left out of codes is added.
    expect(settleAnswer(["BREAST"], "SKIN")).toEqual({ codes: ["BREAST", "SKIN"], primary: "SKIN" });
    // MULTI over a single area means that area leads.
    expect(settleAnswer(["SKIN", "SKIN"], "MULTI")).toEqual({ codes: ["SKIN"], primary: "SKIN" });
    // NONE with codes contradicts itself: dropped.
    expect(settleAnswer(["SKIN"], "NONE")).toBeNull();
    expect(settleAnswer([], "NONE")).toEqual({ codes: [], primary: "NONE" });
  });

  it("maps MeSH to areas, known UIs only, in display order", () => {
    const codeByUi = new Map([
      ["D008545", new Set(["SKIN"])],
      ["D010190", new Set(["GI_PANCREAS"])],
    ]);
    expect(meshCodes(["D010190", "D999999", "D008545"], codeByUi)).toEqual(["GI_PANCREAS", "SKIN"]);
  });

  it("sends only the text it has", () => {
    const a = { projectTitle: "Melanoma T cells", specificFundingSource: "NCI" };
    expect(buildDiseasePrompt(a, undefined, [])).toBe("Title: Melanoma T cells\nFunding source: NCI");
    const full = buildDiseasePrompt(a, { abstract: "Abs.", phrText: "PHR.", keywords: ["k1", "k2"], meshUis: [] }, ["SKIN"]);
    expect(full).toContain("Abstract: Abs.");
    expect(full).toContain("RePORTER keywords: k1; k2");
    expect(full).toContain("MeSH hint: SKIN");
  });

  it("carries a reviewer's areas from the latest earlier cycle for the same award", () => {
    const prior = [
      { reportingCycle: "infoed-2026-09-01", institutionNumber: 7, projectNumber: "x", codes: ["BREAST"], primary: "BREAST" },
      { reportingCycle: "infoed-2026-11-01", institutionNumber: 9, projectNumber: "5 R01 CA123456-04", codes: ["LUNG"], primary: "LUNG" },
    ];
    expect(carriedDisease({ institutionNumber: 7, projectNumber: "y" }, prior)).toEqual({ codes: ["BREAST"], primary: "BREAST" });
    // Same NIH core project after renewal, new institution number.
    expect(carriedDisease({ institutionNumber: 1, projectNumber: "2 R01 CA123456-05" }, prior)?.primary).toBe("LUNG");
    expect(carriedDisease({ institutionNumber: 1, projectNumber: "R01 CA999999" }, prior)).toBeNull();
  });

  it("--pi matches names as plain text, case-insensitive", () => {
    expect(piMatches("Wolchok, Jedd", ["merghoub", "wolchok"])).toBe(true);
    expect(piMatches("Smith, A", ["merghoub", "wolchok"])).toBe(false);
    expect(piMatches("a.b", ["a*"])).toBe(false);
  });

  it("sums relevant direct costs by primary, skipping 0% and unknown percents", () => {
    const m = relevantByPrimary([
      { primary: "SKIN", dc: 100, pct: 100 },
      { primary: "SKIN", dc: 100, pct: 50 },
      { primary: null, dc: 100, pct: 25 },
      { primary: "LUNG", dc: 100, pct: 0 },
      { primary: "LUNG", dc: 100, pct: null },
    ]);
    expect(Object.fromEntries(m)).toEqual({ SKIN: 150, "—": 25 });
  });
});

describe("subprojectParent", () => {
  it("reads the parent row's institution number from a subaward title", () => {
    expect(subprojectParent("Subproject for Institution # 251335")).toBe(251335);
    expect(subprojectParent("Subproject for Biomedicine # 251335")).toBe(251335);
    expect(subprojectParent(" subproject for institution #224033 ")).toBe(224033);
  });
  it("is null for a real title", () => {
    expect(subprojectParent("Mechanisms of cAMP-dependent regulation of melanosome pH")).toBeNull();
    expect(subprojectParent("Project 2")).toBeNull();
    expect(subprojectParent("Subproject for Institution # 221284 and more")).toBeNull();
  });
});
