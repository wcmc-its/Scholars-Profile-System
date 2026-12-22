import { describe, expect, it } from "vitest";
import { buildGrantPublicationRows } from "@/etl/reporter/publication-links";

const NOW = new Date("2026-12-21");
const OLD = new Date("2024-01-01");

function build(over: Partial<Parameters<typeof buildGrantPublicationRows>[0]>) {
  return buildGrantPublicationRows({
    grants: [{ id: "g1", cwid: "aaa1001", core: "R01CA000001" }],
    ourPmids: new Set(["1", "2", "3"]),
    authored: new Map([["aaa1001", new Set(["1", "2"])]]),
    listed: new Map(),
    pubmedLinks: [],
    firstSeen: new Map(),
    now: NOW,
    ...over,
  });
}
const tag = (pmid: number, core: string | null = "R01CA000001") => ({
  personIdentifier: "aaa1001",
  pmid,
  core_project_num: core,
  reciterdb_first_seen: OLD,
});

describe("buildGrantPublicationRows (#2182)", () => {
  it("marks a PubMed-tagged link as in RePORTER when RePORTER lists it", () => {
    expect(build({ listed: new Map([["R01CA000001", new Set(["1"])]]), pubmedLinks: [tag(1)] })).toEqual([
      {
        grantId: "g1",
        pmid: "1",
        sourceReporter: true,
        sourceReciterdb: true,
        reporterFirstSeen: NOW,
        reciterdbFirstSeen: OLD,
      },
    ]);
  });

  it("leaves a PubMed-only link unconfirmed", () => {
    const [row] = build({ listed: new Map([["R01CA000002", new Set(["1"])]]), pubmedLinks: [tag(1)] });
    expect(row).toMatchObject({ sourceReporter: false, sourceReciterdb: true, reporterFirstSeen: null });
  });

  it("adds a RePORTER-only link only for a paper the scholar wrote and we hold", () => {
    const rows = build({
      authored: new Map([["aaa1001", new Set(["1", "9"])]]),
      listed: new Map([["R01CA000001", new Set(["1", "3", "9"])]]),
    });
    expect(rows.map((r) => [r.pmid, r.sourceReporter, r.sourceReciterdb])).toEqual([["1", true, false]]);
  });

  it("gives duplicate grant rows for one award the same links", () => {
    const rows = build({
      grants: [
        { id: "g1", cwid: "aaa1001", core: "R01CA000001" },
        { id: "g2", cwid: "aaa1001", core: "R01CA000001" },
      ],
      listed: new Map([["R01CA000001", new Set(["1"])]]),
      pubmedLinks: [tag(1), tag(2, "r01ca000001")],
    });
    expect(rows.map((r) => `${r.grantId}|${r.pmid}`).sort()).toEqual(["g1|1", "g1|2", "g2|1", "g2|2"]);
  });

  it("keeps the date a link was first seen", () => {
    const [row] = build({
      listed: new Map([["R01CA000001", new Set(["1"])]]),
      firstSeen: new Map([["g1|1", OLD]]),
    });
    expect(row?.reporterFirstSeen).toEqual(OLD);
  });

  it("ignores a tag with no grant number or for a paper we do not hold", () => {
    expect(build({ pubmedLinks: [tag(1, null), tag(9)] })).toEqual([]);
  });
});
