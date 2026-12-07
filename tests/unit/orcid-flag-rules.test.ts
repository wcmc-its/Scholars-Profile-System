/**
 * "Flag for the library" (`unit_admin_flag`) asks a librarian to look; it is
 * never evidence. It must not make a pair look stronger anywhere, and on the
 * On file tab it is a reason only when newer than the confirm.
 */
import { describe, expect, it } from "vitest";

import { flaggedSince, recheckReasons, recheckSentence } from "@/lib/edit/orcid-confirmed";
import { orcidVerdict } from "@/lib/edit/orcid-coverage";
import { isAuthorshipBylineOnly, isNameOnly } from "@/lib/edit/orcid-queue";

const row = (
  source: string,
  extra: Partial<{ articlesAccepted: number; articlesRejected: number }> = {},
) => ({
  cwid: "abc1234",
  orcid: "0000-0000-0000-0044",
  source,
  articlesAccepted: 0,
  articlesRejected: 0,
  ...extra,
});

describe("a flag is not evidence", () => {
  it("leaves a name-only or byline-only pair as it was", () => {
    expect(isNameOnly(["orcid_name", "unit_admin_flag"])).toBe(true);
    expect(isAuthorshipBylineOnly(["authorship_byline", "unit_admin_flag"])).toBe(true);
    expect(isNameOnly(["unit_admin_flag"])).toBe(false);
  });

  it("gives no verdict on its own, and adds nothing to one", () => {
    expect(orcidVerdict([row("unit_admin_flag")]).tier).toBe("none");
    expect(orcidVerdict([row("infoed_biosketch_name"), row("unit_admin_flag")]).tier).toBe("weak");
  });
});

describe("On file: the flagged reason", () => {
  const confirmedAt = new Date("2026-12-01T00:00:00Z");
  const flagRow = (at: string, detail = "ua00001|Looks like someone else") => ({
    source: "unit_admin_flag",
    syncedAt: new Date(at),
    sourceDetail: detail,
  });

  it("counts only a flag made after the confirm, the newest one, with its note", () => {
    expect(flaggedSince([flagRow("2026-11-30T00:00:00Z")], confirmedAt)).toBeNull();
    expect(
      flaggedSince(
        [flagRow("2026-12-02T00:00:00Z", "a|old"), flagRow("2026-12-03T00:00:00Z", "b|")],
        confirmedAt,
      ),
    ).toEqual({ at: new Date("2026-12-03T00:00:00Z"), note: null });
    expect(flaggedSince([flagRow("2026-12-02T00:00:00Z")], null)?.note).toBe(
      "Looks like someone else",
    );
  });

  it("is the first reason, and does not hide 'no source left'", () => {
    const base = {
      band: "strong",
      competitor: false,
      nameOnly: false,
      rpmRejected: 0,
      bylineContested: false,
      otherStrong: true,
    };
    expect(recheckReasons({ ...base, sources: ["unit_admin_flag"], flagged: true }, true)).toEqual([
      "flagged",
      "other_strong",
      "no_candidate",
    ]);
    expect(recheckSentence("flagged", { flagNote: "Wrong person" }, null)).toBe(
      "A unit administrator flagged it: “Wrong person”",
    );
  });
});
