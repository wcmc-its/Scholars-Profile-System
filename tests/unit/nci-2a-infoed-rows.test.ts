import { describe, expect, it } from "vitest";

import { isNihSponsorName, toImportRow, type InfoedAwardRecord } from "@/scripts/backfills/2026-12-05-nci-2a-infoed-rows";

const REC: InfoedAwardRecord = {
  inst: "230160",
  awardNumber: "5 R35 GM152012-03",
  submissionAwardNumber: "1 R35 GM152012-01",
  title: "Structure  and\nfunction",
  projectStart: new Date("2024-01-01T00:00:00Z"),
  projectEnd: "2028-12-31",
  periodType: "Continuation",
  directs: "335000.00",
  sponsor: "Icahn School of Medicine at Mount Sinai",
  origSponsor: "National Institute of General Medical Sciences",
  piLast: "Doe",
  piFirst: "Jane",
  piCwid: " abc1234 ",
};

describe("toImportRow", () => {
  it("maps an InfoEd award to an import row", () => {
    expect(toImportRow(REC, "infoed-2026-12-05")).toEqual({
      reportingCycle: "infoed-2026-12-05",
      institutionNumber: 230160,
      sourceAwardNumber: "5 R35 GM152012-03",
      pi: "Doe, Jane",
      specificFundingSource: "Icahn School of Medicine at Mount Sinai",
      projectNumber: "5 R35 GM152012-03",
      projectTitle: "Structure and function",
      projectStartDate: "2024-01-01",
      projectEndDate: "2028-12-31",
      annualProjectDirectCosts: 335000,
      nihActivityCode: "R35",
      nihAward: true,
      originatingSponsor: "National Institute of General Medical Sciences",
      isNce: false,
      piCwid: "abc1234",
    });
  });

  it("an Extension Without Funds period is an NCE at $0", () => {
    const row = toImportRow({ ...REC, periodType: "Extension Without Funds", directs: 1234 }, "c")!;
    expect(row.isNce).toBe(true);
    expect(row.annualProjectDirectCosts).toBe(0);
  });

  it("falls back to the submission's award number, then the institution number", () => {
    expect(toImportRow({ ...REC, awardNumber: null }, "c")!.projectNumber).toBe("1 R35 GM152012-01");
    expect(toImportRow({ ...REC, awardNumber: null, submissionAwardNumber: null }, "c")!.projectNumber).toBe("230160");
  });

  it("a direct award uses its sponsor as the originating sponsor", () => {
    const row = toImportRow({ ...REC, sponsor: "National Cancer Institute", origSponsor: null }, "c")!;
    expect(row.originatingSponsor).toBe("National Cancer Institute");
    expect(row.nihAward).toBe(true);
  });

  it("drops a record with no usable Institution Number or project period", () => {
    expect(toImportRow({ ...REC, inst: "ABC" }, "c")).toBeNull();
    expect(toImportRow({ ...REC, projectEnd: null }, "c")).toBeNull();
  });
});

describe("isNihSponsorName", () => {
  it.each([
    "National Cancer Institute",
    "National Inst of Arthritis & Musculoskeletal & Skin Diseases",
    "National Institute on Aging",
    "National Institutes of Health, Office of the Director",
    "Fogarty International Center",
    "National Center for Advancing Translational Sciences",
  ])("NIH: %s", (n) => expect(isNihSponsorName(n)).toBe(true));
  it.each([
    "National Institute of Standards & Technology",
    "National Institute for Occupational Safety & Health",
    "NIH Care Management Research and Educational Foundation",
    "National Institutes of Health, Clinical Center",
    "Agency for Healthcare Research & Quality",
    null,
  ])("not NIH: %s", (n) => expect(isNihSponsorName(n)).toBe(false));
});
