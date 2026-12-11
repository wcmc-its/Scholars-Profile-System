/**
 * `lib/edit/coi-office-params.ts` — the `/edit/coi` tab routing, the status
 * precedence, the open-age buckets, and the Suggestions URL round trip.
 */
import { describe, expect, it } from "vitest";

import {
  coiAgeBucket,
  DEFAULT_SUGGESTION_PARAMS,
  mostActionableStatus,
  parseCoiSuggestionParams,
  parseCoiTab,
  scholarsHref,
  suggestionsHref,
} from "@/lib/edit/coi-office-params";

describe("parseCoiTab", () => {
  it("defaults to Overview", () => {
    expect(parseCoiTab({})).toBe("overview");
  });
  it("honours an explicit tab", () => {
    expect(parseCoiTab({ tab: "suggestions" })).toBe("suggestions");
    expect(parseCoiTab(new URLSearchParams("tab=scholars"))).toBe("scholars");
  });
  it("sends a pre-tabs roster link (roster params, no tab) to Scholars", () => {
    expect(parseCoiTab({ gap: "has-coi" })).toBe("scholars");
    expect(parseCoiTab({ q: "smith" })).toBe("scholars");
    expect(parseCoiTab({ page: "2" })).toBe("scholars");
  });
  it("ignores an unknown tab value", () => {
    expect(parseCoiTab({ tab: "nosuchtab" })).toBe("overview");
  });
  it("knows Companies and Follow-through", () => {
    expect(parseCoiTab({ tab: "companies" })).toBe("companies");
    expect(parseCoiTab({ tab: "followthrough" })).toBe("followthrough");
  });
  it("knows Data quality", () => {
    expect(parseCoiTab({ tab: "dataquality" })).toBe("dataquality");
  });
});

describe("mostActionableStatus (new > acknowledged > dismissed > resolved)", () => {
  it("picks new over everything", () => {
    expect(mostActionableStatus(["resolved", "dismissed", "new", "acknowledged"])).toBe("new");
  });
  it("picks acknowledged over dismissed and resolved", () => {
    expect(mostActionableStatus(["resolved", "acknowledged", "dismissed"])).toBe("acknowledged");
  });
  it("picks dismissed over resolved", () => {
    expect(mostActionableStatus(["resolved", "dismissed"])).toBe("dismissed");
  });
  it("ranks an unknown value last, and returns null for none", () => {
    expect(mostActionableStatus(["mystery", "resolved"])).toBe("resolved");
    expect(mostActionableStatus([])).toBeNull();
  });
});

describe("coiAgeBucket", () => {
  it.each([
    [0, "0-30"],
    [30, "0-30"],
    [31, "31-90"],
    [90, "31-90"],
    [91, "91-365"],
    [365, "91-365"],
    [366, "gt365"],
    [-5, "0-30"],
  ])("%i days → %s", (days, bucket) => {
    expect(coiAgeBucket(days)).toBe(bucket);
  });
});

describe("Suggestions params", () => {
  it("defaults to open + High, newest paper first, page 1, students hidden", () => {
    expect(parseCoiSuggestionParams({ tab: "suggestions" })).toEqual(DEFAULT_SUGGESTION_PARAMS);
    expect(DEFAULT_SUGGESTION_PARAMS).toMatchObject({
      tier: "High",
      status: "new",
      sort: "newest",
      dir: "desc",
      includeStudents: false,
    });
  });

  it("drops invalid values back to the defaults", () => {
    const p = parseCoiSuggestionParams({
      tier: "Low",
      status: "open",
      sort: "evil",
      dir: "up",
      page: "-3",
      from: "19",
    });
    expect(p.tier).toBe("High");
    expect(p.status).toBe("new");
    expect(p.sort).toBe("newest");
    expect(p.dir).toBe("desc");
    expect(p.page).toBe(1);
    expect(p.yearFrom).toBeNull();
  });

  it("round-trips every filter through the href", () => {
    const want = {
      ...DEFAULT_SUGGESTION_PARAMS,
      tier: "all" as const,
      status: "dismissed" as const,
      reason: "invalid" as const,
      resolvedBy: null,
      age: "31-90" as const,
      unitValues: ["dept:D1"],
      company: "Acme 50%",
      companyKey: "Examplecorp & Co",
      yearFrom: 2019,
      yearTo: 2024,
      leadership: true,
      disclosures: "none" as const,
      includeStudents: true,
      sort: "days" as const,
      dir: "asc" as const,
      page: 3,
    };
    const href = suggestionsHref(want);
    expect(href.startsWith("/edit/coi?tab=suggestions")).toBe(true);
    const back = parseCoiSuggestionParams(new URLSearchParams(href.split("?")[1]));
    expect(back).toEqual(want);
  });

  it("disclosures is allowlisted: none | some, anything else is dropped", () => {
    expect(parseCoiSuggestionParams({ disclosures: "none" }).disclosures).toBe("none");
    expect(parseCoiSuggestionParams({ disclosures: "some" }).disclosures).toBe("some");
    expect(parseCoiSuggestionParams({ disclosures: "" }).disclosures).toBeNull();
    expect(parseCoiSuggestionParams({ disclosures: "all' OR 1=1" }).disclosures).toBeNull();
    expect(DEFAULT_SUGGESTION_PARAMS.disclosures).toBeNull();
    expect(suggestionsHref({ disclosures: "some" })).toBe(
      "/edit/coi?tab=suggestions&disclosures=some",
    );
  });

  it("omits defaults from the href", () => {
    expect(suggestionsHref()).toBe("/edit/coi?tab=suggestions");
  });

  it("the Scholars link hides students & alumni to match the Overview counts", () => {
    const u = new URL(scholarsHref({ gap: "has-coi", unit: "dept:D1" }), "http://x");
    expect(u.searchParams.get("tab")).toBe("scholars");
    expect(u.searchParams.get("hidden")).toBe("0");
    expect(u.searchParams.get("unit")).toBe("dept:D1");
  });
});

describe("parseCoiTab aliases", () => {
  it("reads a hyphenated or capitalised tab name, and still falls back to Overview", () => {
    expect(parseCoiTab({ tab: "follow-through" })).toBe("followthrough");
    expect(parseCoiTab({ tab: "Data_Quality" })).toBe("dataquality");
    expect(parseCoiTab({ tab: "nope" })).toBe("overview");
  });
});
