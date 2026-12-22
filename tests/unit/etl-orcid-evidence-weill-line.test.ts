/**
 * The Weill Cornell line rule for scholars (`ORCID_WEILL_LINE_BAND`): which lines
 * count, the date test, and the band it gives. Synthetic data only.
 */
import { describe, expect, it } from "vitest";

import {
  isUniqueNameStrong,
  isWeillLineStrong,
  rowBand,
  uniqueNameShift,
  wantsNameCount,
  weillLineOf,
} from "@/etl/orcid-evidence/index";
import type { OrcidEvidenceDetail, OrcidInstitutionPair } from "@/lib/edit/orcid-queue";

const pair = (name: string, ours: string, start: number | null, end: number | null) =>
  ({
    orcid: { name, kind: "employment", start, end },
    ours: { name: ours, source: "wcm" },
  }) as OrcidInstitutionPair;

const row = (over: Partial<Parameters<typeof rowBand>[0]> = {}, detail: object = {}) => ({
  emailVerified: false,
  instMatch: true,
  historyMatch: false,
  shared: 0,
  competitor: false,
  nameAgrees: true,
  ...over,
  evidenceDetail: {
    names: { orcid: { credit: null, given: "Ada", family: "Example", other: [] } },
    sources: ["orcid_name"],
    nameOnly: true,
    rpmRejected: 0,
    weillLine: { dates: true },
    ...detail,
  } as unknown as OrcidEvidenceDetail,
});
const ON = { weillLineBand: true, nameOnlyCap: true };

describe("weillLineOf", () => {
  const stints = [{ start: 2015, end: null }];
  it("is undefined without a Weill Cornell line: plain Cornell does not count", () => {
    expect(weillLineOf([pair("Cornell University", "Cornell University", 2015, null)], stints, 2026)).toBeUndefined();
    expect(weillLineOf([], stints, 2026)).toBeUndefined();
  });
  it("matches a start or end within a year; a current appointment ends this year", () => {
    const wcm = (s: number | null, e: number | null) => [pair("Weill Cornell Medicine", "Weill Cornell Medicine", s, e)];
    expect(weillLineOf(wcm(2016, null), stints, 2026)).toEqual({ dates: true });
    expect(weillLineOf(wcm(2010, 2025), stints, 2026)).toEqual({ dates: true });
    expect(weillLineOf(wcm(2010, 2020), stints, 2026)).toEqual({ dates: false });
    expect(weillLineOf(wcm(null, null), stints, 2026)).toEqual({ dates: false });
    expect(weillLineOf(wcm(2016, null), [], 2026)).toEqual({ dates: false });
  });
  it("counts a former name matched as Cornell University", () => {
    expect(
      weillLineOf([pair("Cornell University Medical College", "Cornell University", 2015, null)], stints, 2026),
    ).toEqual({ dates: true });
  });
});

describe("the Weill Cornell line band", () => {
  it("dates or one shared paper make a clean pair Strong, past the name-only cap", () => {
    expect(rowBand(row(), ON)).toBe("strong");
    expect(rowBand(row({ shared: 1 }, { weillLine: { dates: false } }), ON)).toBe("strong");
    expect(rowBand(row({}, { weillLine: { dates: false } }), ON)).toBe("weak");
    expect(rowBand(row({}, { weillLine: undefined }), ON)).toBe("weak");
  });
  it("flag off: the band does not move", () => {
    expect(rowBand(row(), { nameOnlyCap: true })).toBe("weak");
  });
  it("not with a name that disagrees, a competitor or a ReCiter rejection", () => {
    expect(isWeillLineStrong(row({ nameAgrees: false }))).toBe(false);
    expect(isWeillLineStrong(row({ competitor: true }))).toBe(false);
    expect(isWeillLineStrong(row({}, { rpmRejected: 1 }))).toBe(false);
    expect(rowBand(row({}, { rpmRejected: 1 }), ON)).toBe("weak");
  });
  it("a verified email stays email_verified", () => {
    expect(rowBand(row({ emailVerified: true }), ON)).toBe("email_verified");
  });
});

describe("the unique-name band", () => {
  const UNIQUE = { uniqueNameBand: true, nameOnlyCap: true };
  const line = { weillLine: { dates: false } };
  it("a Weill Cornell line and a name count of 1 make a clean pair Strong", () => {
    expect(rowBand(row({}, { ...line, nameCount: 1 }), UNIQUE)).toBe("strong");
    expect(rowBand(row({}, { ...line, nameCount: 2 }), UNIQUE)).toBe("weak");
    expect(rowBand(row({}, line), UNIQUE)).toBe("weak");
    expect(rowBand(row({}, { weillLine: undefined, nameCount: 1 }), UNIQUE)).toBe("weak");
    expect(rowBand(row({}, { ...line, nameCount: 1 }), { nameOnlyCap: true })).toBe("weak");
  });
  it("not with a name that disagrees, a competitor or a ReCiter rejection", () => {
    const d = { ...line, nameCount: 1 };
    expect(isUniqueNameStrong(row({ nameAgrees: false }, d))).toBe(false);
    expect(isUniqueNameStrong(row({ competitor: true }, d))).toBe(false);
    expect(isUniqueNameStrong(row({}, { ...d, rpmRejected: 2 }))).toBe(false);
    expect(rowBand(row({ emailVerified: true }, d), UNIQUE)).toBe("email_verified");
  });
  it("any Cornell line counts only with the Cornell flag on", () => {
    const plain = { weillLine: undefined, nameCount: 1 };
    const CORNELL = { ...UNIQUE, uniqueNameCornell: true };
    expect(rowBand(row({}, plain), CORNELL)).toBe("strong");
    expect(rowBand(row({}, plain), UNIQUE)).toBe("weak");
    expect(rowBand(row({ instMatch: false }, plain), CORNELL)).toBe("weak");
    expect(rowBand(row({}, { ...plain, nameCount: 2 }), CORNELL)).toBe("weak");
    expect(rowBand(row({ competitor: true }, plain), CORNELL)).not.toBe("strong");
    expect(rowBand(row({}, plain), { uniqueNameCornell: true, nameOnlyCap: true })).toBe("weak");
  });
  it("wantsNameCount: only pairs the rule could move, with a name to ask with", () => {
    const r = (band: string, over = {}, detail: object = line) =>
      ({ ...row(over, detail), band }) as Parameters<typeof wantsNameCount>[0];
    expect(wantsNameCount(r("weak"))).toBe(true);
    expect(wantsNameCount(r("strong"))).toBe(false);
    expect(wantsNameCount(r("weak", { competitor: true }))).toBe(false);
    // Any Cornell line gets a count, so the run can log the wider rule's moves.
    expect(wantsNameCount(r("weak", {}, { weillLine: undefined }))).toBe(true);
    expect(wantsNameCount(r("weak", { instMatch: false }, { weillLine: undefined }))).toBe(false);
    expect(
      wantsNameCount(r("weak", {}, { ...line, names: { orcid: { given: "Ada", family: null } } })),
    ).toBe(false);
  });
  it("uniqueNameShift counts the moves whatever the flag", () => {
    const rows = [row({}, { ...line, nameCount: 1 }), row({}, { ...line, nameCount: 5 })];
    expect(uniqueNameShift(rows as never, { nameOnlyCap: true })).toEqual({ "weak->strong": 1 });
  });
});
