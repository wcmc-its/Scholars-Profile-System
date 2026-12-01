/**
 * `lib/edit/coi-office-params.ts`, PR 5 half: the Companies and
 * Follow-through parameters (sort and threshold allowlists, URL round trips)
 * and the company key carried by `/edit/coi/company/[key]` and `?ckey=`.
 */
import { describe, expect, it } from "vitest";

import {
  coiCompanyHref,
  companiesHref,
  COMPANY_SORTS,
  decodeCoiCompanyKeySegment,
  DEFAULT_COMPANY_PARAMS,
  DEFAULT_FOLLOW_THROUGH_PARAMS,
  followThroughHref,
  parseCoiCompanyKey,
  parseCoiCompanyParams,
  parseCoiFollowThroughParams,
  parseCoiSuggestionParams,
  suggestionsHref,
} from "@/lib/edit/coi-office-params";

describe("Companies params", () => {
  it("defaults: High, everything, undisclosed scholars desc, page 1", () => {
    expect(parseCoiCompanyParams({ tab: "companies" })).toEqual(DEFAULT_COMPANY_PARAMS);
    expect(DEFAULT_COMPANY_PARAMS).toMatchObject({
      tier: "High",
      undisclosedOnly: false,
      sort: "undisclosed",
      dir: "desc",
    });
    expect(companiesHref()).toBe("/edit/coi?tab=companies");
  });

  it("sort is allowlisted; anything else falls back to the default", () => {
    for (const s of COMPANY_SORTS) expect(parseCoiCompanyParams({ sort: s }).sort).toBe(s);
    for (const s of ["evil", "companyKey; DROP TABLE x", "g.papers", ""]) {
      expect(parseCoiCompanyParams({ sort: s }).sort).toBe("undisclosed");
    }
    expect(parseCoiCompanyParams({ dir: "sideways" }).dir).toBe("desc");
    expect(parseCoiCompanyParams({ sort: "company" }).dir).toBe("asc");
  });

  it("tier is High unless exactly 'all'", () => {
    expect(parseCoiCompanyParams({ tier: "all" }).tier).toBe("all");
    expect(parseCoiCompanyParams({ tier: "Medium" }).tier).toBe("High");
  });

  it("round-trips every filter through the href", () => {
    const want = {
      q: "Examplecorp 50%",
      tier: "all" as const,
      undisclosedOnly: true,
      sort: "disclosers" as const,
      dir: "asc" as const,
      page: 4,
    };
    const href = companiesHref(want);
    expect(parseCoiCompanyParams(new URLSearchParams(href.split("?")[1]))).toEqual(want);
  });
});

describe("Follow-through params", () => {
  it("defaults to 90 days, every list on page 1", () => {
    expect(parseCoiFollowThroughParams({})).toEqual(DEFAULT_FOLLOW_THROUGH_PARAMS);
    expect(followThroughHref()).toBe("/edit/coi?tab=followthrough");
  });

  it("days is allowlisted (30/90/180/365)", () => {
    for (const d of ["30", "90", "180", "365"]) {
      expect(parseCoiFollowThroughParams({ days: d }).days).toBe(Number(d));
    }
    for (const d of ["0", "45", "-90", "9999", "90; DROP", ""]) {
      expect(parseCoiFollowThroughParams({ days: d }).days).toBe(90);
    }
  });

  it("each list pages on its own parameter; the href keeps the others and anchors the list", () => {
    const p = parseCoiFollowThroughParams({ days: "180", ip: "2", dp: "3", rp: "x" });
    expect(p.pages).toEqual({ ignored: 2, disclosed: 3, reopened: 1 });
    const href = followThroughHref({ days: 180, pages: { ...p.pages, reopened: 2 } }, "reopened");
    expect(href).toBe("/edit/coi?tab=followthrough&days=180&ip=2&dp=3&rp=2#coi-ft-reopened");
  });
});

describe("company key", () => {
  it("accepts a trimmed key of 1-512 characters without control characters", () => {
    expect(parseCoiCompanyKey("  Examplecorp ")).toBe("Examplecorp");
    expect(parseCoiCompanyKey("x".repeat(512))).toBe("x".repeat(512));
    expect(parseCoiCompanyKey("x".repeat(513))).toBeNull();
    expect(parseCoiCompanyKey("   ")).toBeNull();
    expect(parseCoiCompanyKey("bad\u0000key")).toBeNull();
    expect(parseCoiCompanyKey("bad\nkey")).toBeNull();
    expect(parseCoiCompanyKey(undefined)).toBeNull();
  });

  it("the path segment round-trips through coiCompanyHref, encoded or already decoded", () => {
    for (const key of ["Examplecorp & Co", "sample bio", "Ünicode Labs/Holdings"]) {
      const seg = coiCompanyHref(key).split("/").pop()!;
      expect(decodeCoiCompanyKeySegment(seg)).toBe(key);
      expect(decodeCoiCompanyKeySegment(key)).toBe(key);
    }
    expect(decodeCoiCompanyKeySegment("%E0%A4%A")).toBeNull();
    expect(decodeCoiCompanyKeySegment("%00")).toBeNull();
    expect(coiCompanyHref("a b", "disclose")).toBe("/edit/coi/company/a%20b#coi-company-disclose");
  });

  it("?ckey= carries an exact company key into the Suggestions tab", () => {
    expect(suggestionsHref({ companyKey: "Examplecorp" })).toBe(
      "/edit/coi?tab=suggestions&ckey=Examplecorp",
    );
    expect(parseCoiSuggestionParams({ ckey: " Examplecorp " }).companyKey).toBe("Examplecorp");
    expect(parseCoiSuggestionParams({ ckey: "" }).companyKey).toBeNull();
  });
});
