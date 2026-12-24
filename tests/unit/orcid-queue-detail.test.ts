import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));

import { asDetail } from "@/lib/edit/orcid-queue.server";

const STORED = {
  names: {
    orcid: { credit: null, given: "Mara", family: "Quill", other: [] },
    givenAgrees: false,
    surnameRule: "exact",
  },
  institutions: [],
  shared: [],
};

describe("asDetail", () => {
  it("keeps the facts the card shows: our unit on a Cornell entry, and a NetID that fits", () => {
    expect(asDetail({ ...STORED, unitMatch: "Medicine", netidFits: true })).toMatchObject({
      unitMatch: "Medicine",
      netidFits: true,
    });
    expect(asDetail(STORED)).not.toHaveProperty("unitMatch");
    const unitEntry = { kind: "education", department: "Physics" };
    expect(asDetail({ ...STORED, unitEntry })).toMatchObject({ unitEntry });
    expect(asDetail({ ...STORED, unitEntry: { kind: "x", department: "Physics" } })).not.toHaveProperty("unitEntry");
    expect(asDetail(STORED)).not.toHaveProperty("netidFits");
  });

  it("keeps what the degrees say, and drops a shape it does not know", () => {
    const match = {
      orcid: { name: "Example College", title: "BS", end: 2012 },
      ours: { degree: "B.S.", institution: "Example College", year: 2012 },
    };
    expect(asDetail({ ...STORED, degrees: { match, conflict: {} } })?.degrees).toEqual({ match });
    expect(asDetail({ ...STORED, degrees: { match: "x" } })).not.toHaveProperty("degrees");
    expect(asDetail(STORED)).not.toHaveProperty("degrees");
  });

  it("keeps the early-works warning, and drops a shape it does not know", () => {
    const earlyWorks = { year: 1995, before: "doctorate" };
    expect(asDetail({ ...STORED, earlyWorks })?.earlyWorks).toEqual(earlyWorks);
    expect(asDetail({ ...STORED, earlyWorks: { year: 1995, before: "x" } })).not.toHaveProperty("earlyWorks");
    expect(asDetail(STORED)).not.toHaveProperty("earlyWorks");
  });

  it("keeps the record's education and jobs; an earlier run's row has none", () => {
    const affiliations = {
      total: 1,
      entries: [
        { name: "Example College", kind: "education", start: 2008, end: 2012, title: "BS", department: "Chemistry" },
      ],
    };
    expect(asDetail({ ...STORED, affiliations })?.affiliations).toEqual(affiliations);
    expect(asDetail({ ...STORED, affiliations: { entries: "x" } })).not.toHaveProperty("affiliations");
    expect(asDetail(STORED)).not.toHaveProperty("affiliations");
  });
});
