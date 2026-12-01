import { describe, expect, it } from "vitest";

import {
  MATCHA_PURPOSES,
  matchaPurposesFor,
  POSITIVE_RESEARCHER_TYPES,
  toMatchaPurpose,
} from "@/lib/edit/matcha-purposes";

describe("matcha purposes", () => {
  it("is Industry only while the flag is off", () => {
    expect(matchaPurposesFor({ isSuperuser: true }, false)).toEqual({
      available: ["industry"],
      opensOn: "industry",
    });
  });

  it("gives every sign-in every purpose, and sets only the opening tab by sign-in", () => {
    const su = matchaPurposesFor({ isSuperuser: true, isDeveloper: true }, true);
    const dev = matchaPurposesFor({ isSuperuser: false, isDeveloper: true }, true);
    const observer = matchaPurposesFor({ isSuperuser: false }, true);
    expect(su.available).toEqual(["general", "industry"]);
    expect(dev.available).toEqual(su.available);
    expect(observer.available).toEqual(su.available);
    expect([su.opensOn, dev.opensOn, observer.opensOn]).toEqual(["general", "industry", "general"]);
  });

  it("reads a missing or unknown stored purpose as Industry", () => {
    expect(toMatchaPurpose(null)).toBe("industry");
    expect(toMatchaPurpose("toString")).toBe("industry");
    expect(toMatchaPurpose("general")).toBe("general");
  });

  it("General drops the fit label, the laboratory default, the angle and the triage types", () => {
    const g = MATCHA_PURPOSES.general;
    expect([g.showFit, g.defaultLaboratoryOnly, g.angle, g.allTypeLabels]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(POSITIVE_RESEARCHER_TYPES.has("unclassified")).toBe(false);
    expect(POSITIVE_RESEARCHER_TYPES.has("basic_scientist")).toBe(true);
  });
});
