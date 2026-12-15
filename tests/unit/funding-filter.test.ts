import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/edit/orcid-queue.server", () => ({
  loadBestOpenSuggestions: async () => new Map([["abc0002", { orcid: "iD-x", band: "strong" }]]),
}));

import {
  FEDERAL_SPONSORS,
  fundingApplies,
  fundingOptions,
  fundingScholarWhere,
  parseFunding,
} from "@/lib/edit/funding-filter";
import { resolveCandidateWhere } from "@/lib/api/data-quality";
import {
  orcidCoverageHrefFromQueue,
  orcidCoverageRosterHref,
  parseOrcidCoverageParams,
} from "@/lib/edit/orcid-coverage";
import {
  isEmptyOrcidQueueFilter,
  orcidQueueFilterFromCoverage,
  orcidQueueHref,
  parseOrcidQueueFilter,
} from "@/lib/edit/orcid-queue";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";

/** `lib/edit/funding-filter.ts`: the rule coverage, Profiles and the queue share. */
const NOW = new Date("2026-12-15T22:30:00Z");
const TODAY = { gte: new Date("2026-12-15T00:00:00Z") };

describe("fundingScholarWhere", () => {
  it("everyone is no condition", () => {
    expect(fundingScholarWhere("all", NOW)).toBeNull();
  });

  it("current NIH: one award that is both NIH and ends today or later", () => {
    expect(fundingScholarWhere("current", NOW)).toEqual({
      campus: "wcm",
      grants: { some: { endDate: TODAY, nihIc: { not: null } } },
    });
  });

  it("federal: the prime sponsor, or an NIH institute, or a RePORTER award; and current", () => {
    const w = fundingScholarWhere("federal", NOW) as {
      grants: { some: { endDate: unknown; OR: unknown[] } };
    };
    expect(w.grants.some.endDate).toEqual(TODAY);
    expect(w.grants.some.OR).toEqual([
      { primeSponsor: { in: [...FEDERAL_SPONSORS] } },
      { nihIc: { not: null } },
      { source: "RePORTER" },
    ]);
  });

  it("the two no-award choices are the exact complements, so Cornell Ithaca people pass them", () => {
    expect(fundingScholarWhere("none", NOW)).toEqual({ NOT: fundingScholarWhere("ever", NOW) });
    expect(fundingScholarWhere("unfunded", NOW)).toEqual({ NOT: fundingScholarWhere("any", NOW) });
  });
});

describe("federal sponsors", () => {
  it("institutes and agencies are in; PCORI and foundations are not", () => {
    for (const s of ["NIH", "NCI", "NSF", "DOD", "CDC", "VA", "ARPA-H"])
      expect(FEDERAL_SPONSORS).toContain(s);
    for (const s of ["PCORI", "AHA", "Pfizer"]) expect(FEDERAL_SPONSORS).not.toContain(s);
  });

  it("the names InfoEd uses for federal sponsors resolve to a federal one", () => {
    for (const raw of [
      "National Inst of Arthritis & Musculoskeletal & Skin Diseases",
      "National Inst on Deafness & Other Communication Disorders",
      "National Institutes of Health, Clinical Center",
      "Advanced Research Projects Agency for Health",
      "Administration for Community Living",
      "Department of Health and Human Services (HHS)",
      "Office of Population Affairs",
      "National Institute of Standards and Technology",
      "Uniformed Services University of Health Sciences",
      "United States Food & Drug Administration",
    ])
      expect([raw, FEDERAL_SPONSORS.includes(canonicalizeSponsor(raw) ?? "")]).toEqual([raw, true]);
    for (const raw of ["New York State Department of Health", "National Multiple Sclerosis Society"])
      expect(canonicalizeSponsor(raw)).toBeNull();
  });
});

describe("the filter's choices", () => {
  it("an unknown value is everyone; the older link's choice is offered only when chosen", () => {
    expect(parseFunding("bogus")).toBe("all");
    expect(parseFunding(undefined)).toBe("all");
    expect(parseFunding("none")).toBe("none");
    expect(fundingOptions("all").map((o) => o.value)).not.toContain("none");
    expect(fundingOptions("none").map((o) => o.value)).toContain("none");
  });

  it("not offered to a viewer whose only unit is Cornell University", () => {
    const inst = (value: string) => ({ value, label: value, count: 1 });
    const none = { departments: [], centers: [] };
    expect(fundingApplies({ ...none, institutions: [inst("inst:Cornell")] })).toBe(false);
    expect(fundingApplies({ ...none, institutions: [inst("inst:Cornell"), inst("inst:II1")] })).toBe(true);
  });
});

describe("one rule on every page", () => {
  it("Profiles adds the same condition; `ask` is no iD and nobody with an open suggestion", async () => {
    const client = {} as Parameters<typeof resolveCandidateWhere>[1];
    const where = await resolveCandidateWhere(
      { scope: { all: true }, funding: "federal", orcid: "ask" },
      client,
    );
    expect(where.orcid).toBeNull();
    expect(where.AND).toEqual([
      { cwid: { notIn: ["abc0002"] } },
      fundingScholarWhere("federal"),
    ]);
  });

  it("coverage's links carry it to Profiles and the queue, and the queue's link carries it back", () => {
    const p = parseOrcidCoverageParams({ unit: "dept:AA1", nih: "federal" });
    expect(orcidCoverageRosterHref(p)).toContain("nih=federal");
    const href = orcidQueueHref("/q", orcidQueueFilterFromCoverage(p, true));
    expect(href).toBe("/q?unit=dept%3AAA1&nih=federal");
    const f = parseOrcidQueueFilter({ unit: "dept:AA1", nih: "federal" });
    expect(f.funding).toBe("federal");
    expect(isEmptyOrcidQueueFilter(parseOrcidQueueFilter({ nih: "federal" }))).toBe(false);
    expect(orcidCoverageHrefFromQueue(f, { all: true })).toContain("nih=federal");
    expect("funding" in parseOrcidQueueFilter({ nih: "all" })).toBe(false);
  });
});
