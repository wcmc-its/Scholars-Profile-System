/**
 * Matcha Press possible-conflicts rollup: one name per company across spellings, foundations and
 * agencies dropped (`conflictCompany`), and the per-company rollup (`rollupConflicts`).
 * Names are invented.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { conflictCompany } from "@/lib/api/matcha-person-facts";
import { rollupConflicts, type MatchaInferredConflict } from "@/lib/edit/matcha-person-facts";

describe("conflictCompany", () => {
  it("reconciles abbreviations to one full name", () => {
    expect(conflictCompany("BMS", null)).toBe("Bristol-Myers Squibb");
    expect(conflictCompany("Bristol Myers Squibb Inc.", null)).toBe("Bristol-Myers Squibb");
    expect(conflictCompany("BI", null)).toBe("Boehringer Ingelheim");
  });
  it("drops foundations and agencies", () => {
    expect(conflictCompany("Leukemia & Lymphoma Society", null)).toBeNull();
    expect(conflictCompany("Example Colitis Foundation", null)).toBeNull();
    expect(conflictCompany("NCI", null)).toBeNull();
  });
  it("keeps a company outside the lookup verbatim", () => {
    expect(conflictCompany(" Acmegen Therapeutics ", null)).toBe("Acmegen Therapeutics");
  });
});

const item = (
  pmid: string,
  year: number | null,
  companies: string[],
  kinds: string[],
): MatchaInferredConflict => ({ pmid, year, title: null, sourceSentence: "s", companies, kinds });

describe("rollupConflicts", () => {
  it("is empty while the rollup is off (no companies on the items)", () => {
    expect(rollupConflicts([{ pmid: "1", year: 2020, title: null, sourceSentence: "s" }])).toEqual(
      [],
    );
  });
  it("counts papers per company, unions kinds, spans years, most papers first", () => {
    const out = rollupConflicts([
      item("1", 2019, ["Acmegen", "Zetabio"], ["consulting"]),
      item("2", 2023, ["Acmegen"], ["advisory", "consulting"]),
      item("2", 2023, ["Acmegen"], ["honoraria"]), // second sentence, same paper
    ]);
    expect(out).toEqual([
      {
        company: "Acmegen",
        kinds: ["consulting", "advisory", "honoraria"],
        papers: 2,
        years: "2019 to 2023",
      },
      { company: "Zetabio", kinds: ["consulting"], papers: 1, years: "2019" },
    ]);
  });
});
