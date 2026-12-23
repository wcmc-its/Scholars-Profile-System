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
    expect(asDetail(STORED)).not.toHaveProperty("netidFits");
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
