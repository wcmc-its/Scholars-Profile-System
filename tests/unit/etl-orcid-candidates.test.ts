/**
 * `etl/orcid-candidates` — the pure transforms behind the RPM ORCID-candidate mirror:
 * malformed ORCIDs dropped, cwids normalised, only known scholars kept, and an admin row
 * winning over an inferred row for the same (cwid, orcid). Synthetic ids only.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  authorshipBylineCandidates,
  authorshipBylineDetail,
  isAuthorshipBylineEnabled,
  mergeForScholars,
  sourcesToPrune,
  toCandidates,
  type AuthorshipGroup,
} from "@/etl/orcid-candidates/index";
import { orcidEvidenceLine } from "@/lib/edit/orcid";
import { isAuthorshipBylineOnly, ORCID_SOURCE_LABEL } from "@/lib/edit/orcid-queue";

const GOOD = "0000-0002-1825-0097";
const GOOD_X = "0000-0002-1825-009X";

describe("toCandidates", () => {
  it("keeps well-formed ORCIDs (incl. the X check digit), trims + lowercases, counts the rest as invalid", () => {
    const { rows, invalid } = toCandidates(
      [
        {
          personIdentifier: " ABC1234 ",
          orcid: ` ${GOOD} `,
          articles_accepted: 5,
          articles_rejected: null,
          updated_at: "2026-02-17T02:49:22.000Z",
        },
        {
          personIdentifier: "abc1234",
          orcid: "0000-0002-1825-0097-",
          articles_accepted: 1,
          articles_rejected: 0,
          updated_at: null,
        },
        {
          personIdentifier: "abc1234",
          orcid: null,
          articles_accepted: 1,
          articles_rejected: 0,
          updated_at: null,
        },
      ],
      [
        { personIdentifier: "DEF5678", orcid: GOOD_X },
        { personIdentifier: "def5678", orcid: "not-an-orcid" },
      ],
    );
    expect(invalid).toBe(3);
    expect(rows).toEqual([
      {
        cwid: "abc1234",
        orcid: GOOD,
        source: "rpm_inferred",
        articlesAccepted: 5,
        articlesRejected: 0,
        sourceUpdatedAt: new Date("2026-02-17T02:49:22.000Z"),
      },
      {
        cwid: "def5678",
        orcid: GOOD_X,
        source: "rpm_admin",
        articlesAccepted: 0,
        articlesRejected: 0,
        sourceUpdatedAt: null,
      },
    ]);
  });
});

describe("mergeForScholars", () => {
  it("drops unknown cwids, dedupes on (cwid, orcid, source), and keeps an admin row AND an inferred row for the same iD either way round", () => {
    const inf = (cwid: string, orcid: string) => ({
      cwid,
      orcid,
      source: "rpm_inferred" as const,
      articlesAccepted: 4,
      articlesRejected: 0,
      sourceUpdatedAt: null,
    });
    const adm = (cwid: string, orcid: string) => ({
      cwid,
      orcid,
      source: "rpm_admin" as const,
      articlesAccepted: 0,
      articlesRejected: 0,
      sourceUpdatedAt: null,
    });
    const { keep, noScholar } = mergeForScholars(
      [
        inf("a1", GOOD),
        adm("a1", GOOD),
        adm("b2", GOOD_X),
        inf("b2", GOOD_X),
        inf("b2", GOOD),
        inf("zz", GOOD),
      ],
      new Set(["a1", "b2"]),
    );
    expect(noScholar).toBe(1);
    expect(keep.map((r) => [r.cwid, r.orcid, r.source])).toEqual([
      ["a1", GOOD, "rpm_inferred"],
      ["a1", GOOD, "rpm_admin"],
      ["b2", GOOD_X, "rpm_admin"],
      ["b2", GOOD_X, "rpm_inferred"],
      ["b2", GOOD, "rpm_inferred"],
    ]);
  });
});

describe("authorship_byline: iDs printed on publications waiting for review", () => {
  // Made-up iDs and ids; only the shape matters.
  const ID_A = "0000-0000-0000-0028";
  const ID_B = "0000-0000-0000-0036";
  const ID_C = "0000-0000-0000-0044";
  const g = (over: Partial<AuthorshipGroup>): AuthorshipGroup => ({
    orcid: ID_A,
    status: "open",
    resolution_cwid: null,
    top_cwid: null,
    top_given_match: null,
    n: 1,
    ...over,
  });

  it("rule A: the one person curators assigned rows with the iD to, whatever the open rows suggest", () => {
    const { rows } = authorshipBylineCandidates([
      g({ status: "assigned", resolution_cwid: "ABC1234", n: 2 }),
      g({ status: "accepted", resolution_cwid: " abc1234 ", n: BigInt(1) }),
      // The open rows' top candidate is someone else: rule A wins.
      g({ top_cwid: "zzz9999", top_given_match: "full", n: "4" }),
    ]);
    expect(rows).toEqual([
      {
        cwid: "abc1234",
        orcid: ID_A,
        source: "authorship_byline",
        articlesAccepted: 0,
        articlesRejected: 0,
        sourceUpdatedAt: null,
        sourceDetail:
          "on 3 publications a curator assigned to this person; 4 more waiting for review",
      },
    ]);
  });

  it("rule B: with no assigned row, the one top candidate of the open rows whose full given name matches", () => {
    const { rows } = authorshipBylineCandidates([
      g({ orcid: ` ${ID_B.toLowerCase()} `, top_cwid: "QZ11", top_given_match: "full", n: 2 }),
      // An initial-only match names nobody, and a closed row's top candidate is not read.
      g({ orcid: ID_B, top_cwid: "zzz9999", top_given_match: "initial" }),
      g({ orcid: ID_B, status: "dismissed", top_cwid: "yyy8888", top_given_match: "full" }),
    ]);
    expect(rows.map((r) => [r.cwid, r.orcid, r.articlesAccepted, r.sourceDetail])).toEqual([
      // 3 open rows carry the iD; only 2 of them are the full-name match.
      ["qz11", ID_B, 0, "on 3 publications waiting for review; the full given name matches on 2"],
    ]);
  });

  it("skips and counts an iD whose rows point at several people, by either rule", () => {
    const out = authorshipBylineCandidates([
      // Rule A names two people: skipped, with no fall back to rule B.
      g({ status: "assigned", resolution_cwid: "abc1234" }),
      g({ status: "accepted", resolution_cwid: "def5678" }),
      g({ top_cwid: "abc1234", top_given_match: "full" }),
      // Rule B names two people.
      g({ orcid: ID_B, top_cwid: "abc1234", top_given_match: "full" }),
      g({ orcid: ID_B, top_cwid: "def5678", top_given_match: "full" }),
      // Nobody: an initial-only match.
      g({ orcid: ID_C, top_cwid: "abc1234", top_given_match: "initial" }),
    ]);
    expect(out.rows).toEqual([]);
    expect(out.severalPeople).toBe(2);
    expect(out.noPerson).toBe(1);
  });

  it("skips an iD somebody already has on file, an iD on no open row, and a malformed iD", () => {
    const out = authorshipBylineCandidates(
      [
        g({ top_cwid: "abc1234", top_given_match: "full" }),
        // Assigned rows only: nothing is waiting, so there is nothing to suggest.
        g({ orcid: ID_B, status: "assigned", resolution_cwid: "def5678" }),
        g({ orcid: "not-an-orcid", top_cwid: "abc1234", top_given_match: "full" }),
        g({ orcid: null, top_cwid: "abc1234", top_given_match: "full" }),
      ],
      new Set([ID_A]),
    );
    expect(out.rows).toEqual([]);
    expect(out.alreadyOnFile).toBe(1);
    expect(out.invalid).toBe(2);
  });

  it("an assigned row counts only with a person on it and an assigned or accepted status", () => {
    const { rows } = authorshipBylineCandidates([
      g({ status: "rejected", resolution_cwid: "def5678" }),
      g({ status: "assigned", resolution_cwid: "" }),
      g({ top_cwid: "abc1234", top_given_match: "full" }),
    ]);
    expect(rows.map((r) => r.cwid)).toEqual(["abc1234"]);
  });

  it("the words fit the column and never read as a count of accepted papers", () => {
    expect(authorshipBylineDetail(1, 0)).toBe(
      "on 1 publication a curator assigned to this person; 0 more waiting for review",
    );
    expect(authorshipBylineDetail(0, 1)).toBe(
      "on 1 publication waiting for review, where the full given name matches",
    );
    // Fewer full-name matches than open rows: both numbers are said.
    expect(authorshipBylineDetail(0, 6, 1)).toBe(
      "on 6 publications waiting for review; the full given name matches on 1",
    );
    expect(authorshipBylineDetail(0, 2, 2)).toBe(authorshipBylineDetail(0, 2));
    expect(authorshipBylineDetail(99_999, 99_999).length).toBeLessThanOrEqual(100);
    expect(authorshipBylineDetail(0, 99_999, 9_999).length).toBeLessThanOrEqual(100);
  });

  it("has a plain label and a plain evidence line, with or without the counts", () => {
    expect(ORCID_SOURCE_LABEL.authorship_byline).toBe("Publications waiting for review");
    expect(isAuthorshipBylineOnly(["authorship_byline"])).toBe(true);
    expect(isAuthorshipBylineOnly(["authorship_byline", "orcid_name"])).toBe(false);
    expect(isAuthorshipBylineOnly([])).toBe(false);
    const line = (detail?: string) =>
      orcidEvidenceLine({ source: "authorship_byline", accepted: 0, rejected: 0, detail }, "Quinn");
    expect(line(authorshipBylineDetail(0, 2))).toBe(
      "Printed next to an author name on 2 publications waiting for review, where the full given name matches",
    );
    expect(line()).toBe("Printed next to an author name on publications waiting for review");
  });

  it("matches a scholar row on either campus; the Ithaca-only sources still match Ithaca rows only", () => {
    const row = (cwid: string, source: "authorship_byline" | "web_page_seed") => ({
      cwid,
      orcid: ID_A,
      source,
      articlesAccepted: 0,
      articlesRejected: 0,
      sourceUpdatedAt: null,
    });
    const { keep, noScholar } = mergeForScholars(
      [
        row("abc1234", "authorship_byline"),
        row("qz11", "authorship_byline"),
        row("nobody1", "authorship_byline"),
        row("abc1234", "web_page_seed"),
      ],
      new Set(["abc1234"]),
      new Set(["qz11"]),
    );
    expect(keep.map((r) => [r.cwid, r.source])).toEqual([
      ["abc1234", "authorship_byline"],
      ["qz11", "authorship_byline"],
    ]);
    expect(noScholar).toBe(2);
  });

  describe("the switch and the delete pass", () => {
    const before = process.env.ORCID_AUTHORSHIP_BYLINE;
    afterEach(() => {
      if (before === undefined) delete process.env.ORCID_AUTHORSHIP_BYLINE;
      else process.env.ORCID_AUTHORSHIP_BYLINE = before;
    });

    it('reads the source only when ORCID_AUTHORSHIP_BYLINE is exactly "on"', () => {
      delete process.env.ORCID_AUTHORSHIP_BYLINE;
      expect(isAuthorshipBylineEnabled()).toBe(false);
      for (const v of ["off", "ON", "true", "1", ""]) {
        process.env.ORCID_AUTHORSHIP_BYLINE = v;
        expect(isAuthorshipBylineEnabled()).toBe(false);
      }
      process.env.ORCID_AUTHORSHIP_BYLINE = "on";
      expect(isAuthorshipBylineEnabled()).toBe(true);
    });

    it("off: nothing is read, so no rows, and the delete pass covers the source", () => {
      expect(authorshipBylineCandidates([]).rows).toEqual([]);
      expect(sourcesToPrune(false)).toContain("authorship_byline");
    });

    it("the delete pass never covers a librarian's add from the look-up", () => {
      expect(sourcesToPrune(false)).not.toContain("librarian_lookup");
      expect(sourcesToPrune(true)).not.toContain("librarian_lookup");
    });

    it("source not ready: the delete pass leaves this source's rows and still covers the others", () => {
      const kept = sourcesToPrune(true);
      expect(kept).not.toContain("authorship_byline");
      expect(kept).toEqual([
        "rpm_inferred",
        "rpm_admin",
        "cornell_affiliation_manager",
        "web_page_seed",
        "rpm_proposal",
      ]);
    });
  });
});
