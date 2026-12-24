/**
 * `lib/edit/orcid-coverage.ts` — the pure fold behind `/edit/orcid-coverage`
 * (role grouping, the NIH-funded facet, null role → Unclassified, the
 * department outreach sort), the params parser, and the CSV. Synthetic cwids
 * and departments only (public repo).
 */
import { describe, expect, it, vi } from "vitest";

const q = vi.hoisted(() => ({ best: vi.fn(async () => new Map()) }));
vi.mock("@/lib/edit/orcid-queue.server", () => ({ loadBestOpenSuggestions: q.best }));

import {
  orcidCoverageHrefFromQueue,
  buildOrcidCoverage,
  byEvidence,
  inferenceSourceCounts,
  isSuggestionWaiting,
  loadOrcidCoverage,
  lensUnits,
  orcidUnitLens,
  openAuthorshipImpact,
  CSV_WAITING_HEADER,
  OPEN_AUTHORSHIP_MAX_AGE_HOURS,
  neither,
  nihNoOrcid,
  orcidCoverageCriteria,
  orcidCoverageCsv,
  orcidCoverageExportCsv,
  orcidCoverageFilename,
  defaultCoverageTypes,
  whoThisCounts,
  loadStartWith,
  nextClassYear,
  orcidCoverageQuery,
  orcidCoverageRosterHref,
  orcidTiers,
  orcidVerdict,
  parseOrcidCoverageParams,
  parseScopedOrcidCoverageParams,
  unitInScope,
  SUGGEST_MIN_ACCEPTED,
  piNoEra,
  withoutDismissed,
  type CandidateRow,
  type OrcidCoverageClient,
  type OrcidLensInput,
  type OrcidTier,
  type ScholarRow,
} from "@/lib/edit/orcid-coverage";
import { orcidEvidenceLine } from "@/lib/edit/orcid";
import { orcidQueueFilterFromCoverage, orcidQueueHref, parseOrcidQueueFilter } from "@/lib/edit/orcid-queue";

const TODAY = new Date("2026-09-18T00:00:00Z");
const s = (
  cwid: string,
  roleCategory: string | null,
  primaryDepartment: string | null,
  orcid = false,
  confirmed = false,
): ScholarRow => ({
  cwid,
  roleCategory,
  primaryDepartment,
  orcid: orcid ? "0000-0002-1825-0097" : null,
  orcidConfirmedAt: confirmed ? new Date("2026-09-20T00:00:00Z") : null,
});
// Insertion order is deliberately ANTI-sorted (null role first, small departments
// before big ones, Dept B before Dept A) so every sort and tiebreak in the fold is
// load-bearing — a dropped sort must fail, not ride on Map insertion order.
const SCHOLARS: ScholarRow[] = [
  s("u1", null, "Dept B"),
  s("p1", "postdoc", "Dept B", true),
  s("p2", "postdoc", "Dept A"),
  s("f4", "full_time_faculty", null),
  s("f3", "full_time_faculty", "Dept B"),
  s("f1", "full_time_faculty", "Dept A", true),
  s("f2", "full_time_faculty", "Dept A", true, true),
  s("f5", "full_time_faculty", "Dept C"),
  s("f6", "full_time_faculty", "Dept C"),
];
// f2 is the one CONFIRMED iD (in /edit); p1 + f1 hold theirs from Identity, so a fold that
// ignored `orcidConfirmedAt` would count 3 confirmed where there is 1.
// NIH: u1 + f3 expired, f4 ends today, f2 + f5 current. f2 is the one NIH-funded person WITH
// an ORCID. u1 + f4 are non-PI (Co-I) — NIH-funded but never resolvable from RePORTER.
const NIH = [
  { cwid: "u1", pi: false },
  { cwid: "f3", pi: true },
  { cwid: "f4", pi: false },
  { cwid: "f2", pi: true },
  { cwid: "f5", pi: true },
];
const ERA = ["f1", "f3"];
/** What `fundingScholarWhere` would keep of the fixture: u1 + f3's awards have
 *  ended, f4's ends today. (The rule itself: tests/unit/funding-filter.test.ts.) */
const fundedFor = (nih: string): Set<string> | null =>
  nih === "all"
    ? null
    : nih === "ever"
      ? new Set(NIH.map((r) => r.cwid))
      : nih === "current"
        ? new Set(["f4", "f2", "f5"])
        : new Set(SCHOLARS.map((r) => r.cwid).filter((c) => !NIH.some((r) => r.cwid === c)));
// RPM candidates: f3 strong; f4 thin; f5 two candidate iDs; u1 contradicted; f6 admin-entered
// (asserted); p1 already asserted via Identity so its inference must not double count.
// Candidate iDs are opaque tokens ("iD-a", "iD-b"), never real ORCIDs. `(cwid, orcid, source)`
// is the table's PK: two rows for one cwid carry different tokens OR different sources (the
// RPM mirror and the registry mirror writing the same iD — the agreement case). Every
// fixture below is checked against that key so no test feeds a state the table cannot hold.
const pkValid = (rows: CandidateRow[]) =>
  new Set(rows.map((r) => `${r.cwid}|${r.orcid}|${r.source}`)).size === rows.length;
const cand = (
  cwid: string,
  source: string,
  articlesAccepted = 0,
  articlesRejected = 0,
  orcid = "iD-a",
): CandidateRow => ({
  cwid,
  orcid,
  source,
  articlesAccepted,
  articlesRejected,
});
const CANDIDATES: CandidateRow[] = [
  cand("f3", "rpm_inferred", 5),
  cand("f4", "rpm_inferred", 1),
  cand("f5", "rpm_inferred", 10),
  cand("f5", "rpm_inferred", 4, 0, "iD-b"),
  cand("u1", "rpm_inferred", 3, 1),
  cand("f6", "rpm_admin"),
  cand("p1", "rpm_inferred", 20),
];
const ALL = parseOrcidCoverageParams({ role: "all" });
const build = (params = ALL) => 
  buildOrcidCoverage(SCHOLARS, NIH, ERA, params, fundedFor(params.nih), CANDIDATES);

describe("orcidTiers", () => {
  it("an admin iD is a strong candidate, never asserted; strong inferred needs one candidate, ≥3 accepted, 0 rejected; everything else inferred is weak", () => {
    const rows = [
      ...CANDIDATES,
      cand("x1", "rpm_inferred", 3),
      cand("x2", "rpm_inferred", 2),
      cand("x3", "rpm_inferred", 30, 1),
      cand("x4", "rpm_admin"),
      cand("x4", "rpm_inferred", 1, 5, "iD-b"),
    ];
    expect(pkValid(rows)).toBe(true);
    const t = orcidTiers(rows);
    expect([...t]).toEqual(
      expect.arrayContaining([
        ["f3", "strong"],
        ["f4", "weak"],
        ["f5", "weak"],
        ["u1", "weak"],
        ["f6", "strong"],
        ["x1", "strong"],
        ["x2", "weak"],
        ["x3", "weak"],
        // The admin iD is strong; the inferred iD with rejections is not eligible, so no rival.
        ["x4", "strong"],
      ]),
    );
    expect(t.has("p2")).toBe(false);
  });

  // Registry-derived rows (etl/orcid-registry): orcid_email and orcid_works (≥3 shared works)
  // are strong on their own, orcid_name is only ever weak, and the fold re-checks the works
  // threshold rather than trusting the ETL's. Rows are listed weak-before-strong and
  // registry-before-RPM within a cwid so nothing rides on row order.
  it("registry rows: email or ≥3 shared works → strong; name-only or under-threshold works → weak", () => {
    const rows = [
      // orcid_name carrying ≥3 is the sweep's AMBIGUOUS case (another scholar shares ≥3
      // with the same iD) — the count must not promote it.
      cand("r7", "orcid_name", 5),
      cand("r4", "orcid_name", 2),
      cand("r3", "orcid_works", 2),
      cand("r2", "orcid_works", 3),
      cand("r1", "orcid_email"),
      // Two different registry iDs, each strong on its own — the person has two candidates,
      // which is exactly the ambiguity "strong" must not paper over.
      cand("r5", "orcid_works", 4, 0, "iD-b"),
      cand("r5", "orcid_works", 3),
      // A registry name match next to a strong sole RPM inference on a DIFFERENT iD: the
      // second candidate is not strong-eligible, so it does not demote (the page copy says
      // "two or more STRONG candidate ORCIDs", not "several candidates").
      cand("r6", "orcid_name", 1, 0, "iD-b"),
      cand("r6", "rpm_inferred", 5),
    ];
    expect(pkValid(rows)).toBe(true);
    const t = orcidTiers(rows);
    expect([...t]).toEqual(
      expect.arrayContaining([
        ["r1", "strong"],
        ["r2", "strong"],
        ["r3", "weak"],
        ["r4", "weak"],
        ["r5", "weak"],
        ["r6", "strong"],
        ["r7", "weak"],
      ]),
    );
    expect(t.size).toBe(7);
  });

  it("the RPM rule is unchanged: a second rpm_inferred iD demotes even a well-supported first one", () => {
    const t = orcidTiers([
      cand("m1", "rpm_inferred", 1, 0, "iD-b"),
      cand("m1", "rpm_inferred", 10),
    ]);
    expect(t.get("m1")).toBe("weak");
  });

  it("RPM and the registry agreeing on one iD is strong whatever the accepted counts — unless the RPM row has rejections; disagreeing is weak, an admin iD included", () => {
    // a1 is two rows on the SAME token under different sources — legal only because `source`
    // is in the PK; the RPM nightly and the registry weekly never overwrite each other.
    // a4: the RPM side saw the iD on articles the person REJECTED (a homonym's iD), and a
    // name-only registry hit on that iD is the same homonym — not a second witness.
    const rows = [
      cand("a4", "orcid_name", 0),
      cand("a4", "rpm_inferred", 1, 2),
      cand("a3", "orcid_email", 0, 0, "iD-b"),
      cand("a3", "rpm_admin"),
      cand("a2", "orcid_name", 0, 0, "iD-b"),
      cand("a2", "rpm_inferred", 1),
      cand("a1", "orcid_name", 0),
      cand("a1", "rpm_inferred", 1),
    ];
    expect(pkValid(rows)).toBe(true);
    const t = orcidTiers(rows);
    expect([...t]).toEqual(
      expect.arrayContaining([
        ["a1", "strong"],
        ["a2", "weak"],
        // An admin iD and an email-verified registry iD disagree: two strong iDs, so weak.
        ["a3", "weak"],
        ["a4", "weak"],
      ]),
    );
    expect(t.size).toBe(4);
  });
});

describe("buildOrcidCoverage", () => {
  it("the selection's counts and the sources follow every filter, person type included", () => {
    const everyone = build();
    // Asserted: p1/f1 (Identity) + f2 (confirmed). Strong: f3 + f6 (an admin iD is a
    // candidate). Weak: f4, f5, u1. None: p2.
    const c = {
      people: 9,
      orcid: 3,
      confirmed: 1,
      strong: 2,
      weak: 3,
      era: 2,
      both: 1,
      nihPeople: 5,
      nihOrcid: 1,
      nihStrong: 1,
      nihPi: 3,
      nihPiEra: 1,
    };
    expect(everyone.selected).toEqual(c);
    expect(neither(everyone.selected)).toBe(5);
    // f2 + f5 are PIs without an eRA row; u1/f4 are Co-Is and do NOT count as a resolver gap.
    expect(piNoEra(everyone.selected)).toBe(2);
    const fac = build(parseOrcidCoverageParams({ type: "full_time_faculty", nih: "all" }));
    expect(fac.selected).toEqual({ ...c, people: 6, orcid: 2, weak: 2, nihPeople: 4 });
    // f2, the confirmed one, is full-time AND NIH-funded.
    const nihFac = build(parseOrcidCoverageParams({ type: "full_time_faculty", nih: "ever" }));
    expect(nihFac.selected).toEqual({
      ...c,
      people: 4,
      orcid: 1,
      strong: 1,
      weak: 2,
      era: 1,
      both: 0,
      nihPeople: 4,
    });
    expect(nihNoOrcid(nihFac.selected)).toBe(3);
    for (const r of [everyone, fac, nihFac]) {
      expect(r.selected.people).toBe(r.people.length);
      expect(r.selected.people).toBe(r.byDept.reduce((n, x) => n + x.people, 0));
    }
    // A type nobody has: no source counts anyone.
    const none = build(parseOrcidCoverageParams({ type: "voluntary_faculty", nih: "all" }));
    expect(Object.values(none.sources).every((n) => n === 0)).toBe(true);
    expect(Object.values(everyone.sources).some((n) => n > 0)).toBe(true);
  });

  it("dismissed (cwid, iD) pairs count nowhere: not as a candidate row, not as scholar.orcid — and only that exact pair", () => {
    // Listed f6 → f2 (anti-sorted). f6's admin iD-a (a strong candidate) is dismissed, but f3's iD-a (another cwid,
    // same token) must survive; f5 dismissed its SECOND candidate, which leaves the first one
    // sole and strong; f2 dismissed the iD on its own scholar row (the contradiction
    // etl:orcid-push also refuses), so it is neither asserted nor confirmed.
    const dismissals = [
      { cwid: "f6", orcid: "iD-a" },
      { cwid: "f5", orcid: "iD-b" },
      { cwid: "f2", orcid: "0000-0002-1825-0097" },
    ];
    const r = buildOrcidCoverage(SCHOLARS, NIH, ERA, ALL, null, CANDIDATES, dismissals);
    expect(r.selected).toMatchObject({ people: 9, orcid: 2, confirmed: 0, strong: 2, weak: 2 });
    // Without the dismissals the same rows are 3 asserted / 1 confirmed / 2 strong / 3 weak.
    expect(build().selected).toMatchObject({ orcid: 3, confirmed: 1, strong: 2, weak: 3 });
  });

  it("groups by role_category, null → Unclassified, people desc; ignores `type`", () => {
    const r = build(parseOrcidCoverageParams({}));
    expect(r.byRole.map((x) => [x.key, x.label, x.people])).toEqual([
      ["full_time_faculty", "Full-time faculty", 6],
      ["postdoc", "Postdoc", 2],
      [null, "Unclassified", 1],
    ]);
  });

  it("department table: sorted by NIH-funded-without-ORCID, then people, then label", () => {
    const r = build(parseOrcidCoverageParams({ type: "full_time_faculty" }));
    expect(r.byDept.map((x) => [x.label, x.people, nihNoOrcid(x)])).toEqual([
      ["Dept C", 2, 1],
      ["Dept B", 1, 1],
      ["No department", 1, 1],
      ["Dept A", 2, 0],
    ]);
    const all = build();
    expect(all.byDept.find((x) => x.label === "Dept B")?.people).toBe(3);
  });

  it("the funding filter keeps exactly the people its rule matched", () => {
    const of = (nih: "ever" | "current" | "none") =>
      build(parseOrcidCoverageParams({ role: "all", nih })).byRole.reduce(
        (n, x) => n + x.people,
        0,
      );
    expect(of("ever")).toBe(5);
    expect(of("current")).toBe(3); // f4 (ends today) + f2 + f5 — u1/f3 expired
    expect(of("none")).toBe(4);
  });

  it("the unit match and `type` narrow both tables", () => {
    // The unit selection resolves (in SQL) to u1 / p1 / f3 — the fold only sees the cwid set.
    const unitMatch = new Set(["u1", "p1", "f3"]);
    const r = buildOrcidCoverage(
      SCHOLARS,
      NIH,
      ERA,
      parseOrcidCoverageParams({ type: "postdoc", unit: "dept:B" }),
      null,
      CANDIDATES,
      [],
      unitMatch,
    );
    expect(r.byRole.map((x) => [x.key, x.people])).toEqual([
      ["postdoc", 1],
    ]);
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([["Dept B", 1]]);
    expect(r.selected.people).toBe(1);
  });

  it("several types OR together; a null role_category never matches a type", () => {
    const r = build(parseOrcidCoverageParams({ type: ["postdoc", "full_time_faculty"] }));
    expect(r.byDept.reduce((n, x) => n + x.people, 0)).toBe(8); // all but u1 (null type)
  });

  it("legacy `role=X&dept=NAME` link: role reads as type=X, dept is ignored", () => {
    const r = build(parseOrcidCoverageParams({ role: "postdoc", dept: "Dept B" }));
    expect(r.byRole.map((x) => [x.key, x.people])).toEqual([["postdoc", 2]]);
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([
      ["Dept A", 1],
      ["Dept B", 1],
    ]);
  });
});

describe("parseOrcidCoverageParams / orcidCoverageQuery", () => {
  it("no type = the default, to be settled; `any` = every type; junk nih falls back to all", () => {
    const bare = { types: [], defaultTypes: true, units: [], nih: "all", ignoredLegacyDept: false };
    expect(parseOrcidCoverageParams({})).toEqual(bare);
    expect(parseOrcidCoverageParams(new URLSearchParams("nih=junk"))).toEqual(bare);
    const every = parseOrcidCoverageParams({ type: "any" });
    expect(every.types).toEqual([]);
    expect(every.defaultTypes).toBeUndefined();
  });

  it("repeated type / unit via the shared parser; a unit or funding filter keeps the default types", () => {
    expect(
      parseOrcidCoverageParams(
        new URLSearchParams("type=postdoc&type=full_time_faculty&unit=dept:AB1&unit=center:C9&nih=current"),
      ),
    ).toEqual({
      types: ["postdoc", "full_time_faculty"],
      units: ["dept:AB1", "center:C9"],
      nih: "current",
      ignoredLegacyDept: false,
    });
    expect(parseOrcidCoverageParams({ nih: "ever" }).defaultTypes).toBe(true);
    expect(parseOrcidCoverageParams({ unit: "div:X1" }).defaultTypes).toBe(true);
  });

  it("legacy dept=: ignored as a filter, but flagged for the page's notice", () => {
    const p = parseOrcidCoverageParams({ dept: "Dept A", nih: "ever" });
    expect(p.ignoredLegacyDept).toBe(true);
    expect(p.units).toEqual([]);
    expect(parseOrcidCoverageParams(new URLSearchParams("dept=Dept+A")).ignoredLegacyDept).toBe(
      true,
    );
    // The old form's empty "All departments" was never a filter.
    expect(parseOrcidCoverageParams({ dept: "" }).ignoredLegacyDept).toBe(false);
    expect(parseOrcidCoverageParams({ unit: "dept:AB1" }).ignoredLegacyDept).toBe(false);
  });

  it("legacy role: `role=X` → type X, `role=all` → every type, `type` wins over `role`", () => {
    expect(parseOrcidCoverageParams({ role: "postdoc" }).types).toEqual(["postdoc"]);
    expect(parseOrcidCoverageParams({ role: "all" })).toMatchObject({ types: [] });
    expect(parseOrcidCoverageParams({ role: "all" }).defaultTypes).toBeUndefined();
    expect(parseOrcidCoverageParams({ role: "postdoc", type: "fellow" }).types).toEqual(["fellow"]);
  });

  it("round-trips through the query string, including an empty type selection", () => {
    const p = { types: ["postdoc"], units: ["dept:AB1", "inst:WCM"], nih: "current" as const };
    expect(orcidCoverageQuery(p)).toBe("?type=postdoc&unit=dept%3AAB1&unit=inst%3AWCM&nih=current");
    expect(parseOrcidCoverageParams(new URLSearchParams(orcidCoverageQuery(p).slice(1)))).toEqual({
      ...p,
      ignoredLegacyDept: false,
    });
    const all = { types: [], units: [], nih: "all" as const };
    expect(orcidCoverageQuery(all)).toBe("?type=any&nih=all");
    // The default stays the default.
    expect(orcidCoverageQuery({ ...all, defaultTypes: true })).toBe("?nih=all");
    expect(parseOrcidCoverageParams(new URLSearchParams(orcidCoverageQuery(all).slice(1)))).toEqual(
      { ...all, ignoredLegacyDept: false },
    );
  });
});

describe("orcidCoverageCsv", () => {
  it("one aggregate row per department, derived columns computed, no per-person data", () => {
    const r = build();
    const csv = orcidCoverageCsv(r.byDept);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe(
      "Department,People,Asserted ORCID,Confirmed ORCID,Asserted %,Inferred ORCID (strong),Inferred ORCID (weak),eRA account (inferred),Both,Neither,NIH-funded,NIH-funded with asserted ORCID,NIH-funded without asserted ORCID,NIH-funded without asserted but strong inference,NIH PI,NIH PI without eRA account",
    );
    // Dept A: f2 confirmed, f1 from Identity → 2 asserted, 1 confirmed.
    expect(lines).toContain("Dept A,3,2,1,66.7,0,0,1,1,1,1,1,0,0,1,1");
    // Dept B: u1 is a Co-I (not a PI) so its missing eRA row is not a gap; f3 is a PI with one
    // and a strong inference; p1's inference doesn't count — Identity already asserts it.
    expect(lines).toContain("Dept B,3,1,0,33.3,1,1,1,0,1,2,0,2,1,1,0");
    expect(lines).toHaveLength(1 + r.byDept.length);
    expect(csv).not.toMatch(/f1|p1|0000-0002/);
  });
});

describe("orcid coverage export — criteria block + filename", () => {
  const at = new Date("2026-09-22T12:00:00Z");
  const labels = new Map([
    ["dept:AB1", "Medicine"],
    ["center:C9", "Cancer Center"],
  ]);

  it("criteria: report, generated-at, the shared who-filter rows, NIH — All when unset", () => {
    expect(orcidCoverageCriteria({ types: [], units: [], nih: "all" }, at)).toEqual([
      ["Report", "ORCID coverage by department"],
      ["Generated", "2026-09-22T12:00:00.000Z"],
      ["Person type", "All"],
      ["Department / division / center / institution", "All"],
      ["Funding", "Everyone"],
    ]);
    const c = orcidCoverageCriteria(
      { types: ["full_time_faculty"], units: ["dept:AB1", "center:C9", "inst:ZZ"], nih: "current" },
      at,
      labels,
    );
    expect(c).toContainEqual(["Department / division / center / institution", "Any of: Medicine; Cancer Center; inst:ZZ"]);
    expect(c).toContainEqual(["Funding", "Current NIH award"]);
    expect(c.find(([k]) => k === "Person type")?.[1]).not.toBe("All");
  });

  it("the CSV: Filter,Value block, ONE blank line, then the table byte-identical to orcidCoverageCsv", () => {
    const rows = build().byDept;
    const criteria = orcidCoverageCriteria({ types: [], units: ["dept:AB1"], nih: "ever" }, at, labels);
    const csv = orcidCoverageExportCsv(rows, criteria);
    const [head, table, ...rest] = csv.split("\r\n\r\n");
    expect(rest).toEqual([]);
    expect(`${table}`).toBe(orcidCoverageCsv(rows));
    const headLines = head.split("\r\n");
    expect(headLines[0]).toBe("Filter,Value");
    expect(headLines).toContain("Department / division / center / institution,Medicine");
    expect(headLines).toHaveLength(1 + criteria.length);
  });

  it("filename: a sanitized, bounded filter summary; 'all' when nothing is filtered", () => {
    expect(orcidCoverageFilename({ types: [], units: [], nih: "all" }, at)).toBe(
      "orcid-coverage-by-department-all-2026-09-22.csv",
    );
    expect(orcidCoverageFilename({ types: [], units: ["dept:AB1"], nih: "none" }, at, labels)).toBe(
      "orcid-coverage-by-department-medicine-no-nih-2026-09-22.csv",
    );
    const long = orcidCoverageFilename(
      { types: [], units: ['dept:"X";\r\nY', ...Array.from({ length: 20 }, (_, i) => `dept:LONGCODE${i}`)], nih: "current" },
      at,
    );
    const summary = long.slice("orcid-coverage-by-department-".length, -"-2026-09-22.csv".length);
    expect(summary).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(summary.length).toBeLessThanOrEqual(60);
  });
});

/** `orcidVerdict` — the per-cwid fold the home board's ORCID row shares with the console. */
describe("orcidVerdict", () => {
  it("empty → none", () => {
    expect(orcidVerdict([])).toEqual({ tier: "none", orcid: null, accepted: 0 });
  });

  it("a sole rpm_inferred iD at the threshold → strong, with that iD and its accepted count", () => {
    expect(orcidVerdict([cand("x", "rpm_inferred", 3, 0, "iD-a")])).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 3,
    });
  });

  it("under the threshold, or with a rejection, → weak with no iD", () => {
    expect(orcidVerdict([cand("x", "rpm_inferred", 2, 0, "iD-a")]).tier).toBe("weak");
    expect(orcidVerdict([cand("x", "rpm_inferred", 9, 1, "iD-a")])).toEqual({
      tier: "weak",
      orcid: null,
      accepted: 0,
    });
  });

  it("at the home row's bar (SUGGEST_MIN_ACCEPTED = 1) one accepted article is enough; a competing iD or a rejection still is not", () => {
    expect(SUGGEST_MIN_ACCEPTED).toBe(1);
    expect(orcidVerdict([cand("x", "rpm_inferred", 1, 0, "iD-a")], 1)).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 1,
    });
    expect(orcidVerdict([cand("x", "rpm_inferred", 1, 0, "iD-a")]).tier).toBe("weak"); // console default
    expect(orcidVerdict([cand("x", "rpm_inferred", 1, 1, "iD-a")], 1).tier).toBe("weak");
    expect(
      orcidVerdict([cand("x", "rpm_inferred", 5, 0, "iD-a"), cand("x", "rpm_inferred", 1, 0, "iD-b")], 1).tier,
    ).toBe("weak");
  });

  it("orcid_crossref is strong at STRONG_MIN_ACCEPTED papers, weak below", () => {
    expect(orcidVerdict([cand("x", "orcid_crossref", 3, 0, "iD-a")])).toEqual({ tier: "strong", orcid: "iD-a", accepted: 0 });
    expect(orcidVerdict([cand("x", "orcid_crossref", 2, 0, "iD-a")]).tier).toBe("weak");
  });

  it("two strong-eligible iDs → weak (no single answer to suggest)", () => {
    expect(
      orcidVerdict([cand("x", "orcid_email", 0, 0, "iD-a"), cand("x", "orcid_works", 5, 0, "iD-b")]).orcid,
    ).toBeNull();
  });

  it("registry-only strength carries accepted=0; RPM+registry agreement carries the RPM count", () => {
    expect(orcidVerdict([cand("x", "orcid_email", 0, 0, "iD-a")])).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 0,
    });
    expect(
      orcidVerdict([cand("x", "rpm_inferred", 1, 0, "iD-a"), cand("x", "orcid_name", 1, 0, "iD-a")]),
    ).toEqual({ tier: "strong", orcid: "iD-a", accepted: 1 });
  });

  it("an infoed_biosketch row is strong on its own; two biosketch iDs → weak", () => {
    expect(orcidVerdict([cand("x", "infoed_biosketch", 0, 0, "iD-a")])).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 0,
    });
    expect(
      orcidVerdict([cand("x", "infoed_biosketch", 0, 0, "iD-a"), cand("x", "infoed_biosketch", 0, 0, "iD-b")]).tier,
    ).toBe("weak");
  });

  it("authorship_byline: never strong, alone or beside a name-only biosketch, and never lowers a strong iD", () => {
    expect(orcidVerdict([cand("x", "authorship_byline", 0, 0, "iD-a")])).toEqual({
      tier: "weak",
      orcid: null,
      accepted: 0,
    });
    // Even a count in articles_accepted (the mirror always writes 0) is not read.
    expect(orcidVerdict([cand("x", "authorship_byline", 50, 0, "iD-a")], 1).tier).toBe("weak");
    expect(
      orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a"), cand("x", "authorship_byline", 0, 0, "iD-a")]).tier,
    ).toBe("weak");
    expect(
      orcidVerdict([cand("x", "rpm_admin", 0, 0, "iD-a"), cand("x", "authorship_byline", 0, 0, "iD-b")]),
    ).toEqual({ tier: "strong", orcid: "iD-a", accepted: 0 });
  });

  it("librarian_lookup: a librarian's add from the look-up is a candidate, never strong and never a second witness", () => {
    expect(orcidVerdict([cand("x", "librarian_lookup", 0, 0, "iD-a")])).toEqual({
      tier: "weak",
      orcid: null,
      accepted: 0,
    });
    // It does not turn a name-only biosketch into an iD the person is asked to confirm.
    expect(
      orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a"), cand("x", "librarian_lookup", 0, 0, "iD-a")]).tier,
    ).toBe("weak");
    // And it never lowers a strong iD.
    expect(
      orcidVerdict([cand("x", "rpm_admin", 0, 0, "iD-a"), cand("x", "librarian_lookup", 0, 0, "iD-b")]),
    ).toEqual({ tier: "strong", orcid: "iD-a", accepted: 0 });
    expect(orcidEvidenceLine({ source: "librarian_lookup", accepted: 0, rejected: 0 }, "Quinn")).toBe(
      "Added by a librarian after a look at the ORCID record",
    );
  });

  it("infoed_biosketch_name: weak alone or beside another name-only iD; strong when an independent source agrees", () => {
    expect(orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a")]).tier).toBe("weak");
    expect(
      orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a"), cand("x", "orcid_name", 0, 0, "iD-a")]).tier,
    ).toBe("weak");
    expect(
      orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a"), cand("x", "rpm_inferred", 1, 2, "iD-a")]).tier,
    ).toBe("weak");
    expect(
      orcidVerdict([cand("x", "infoed_biosketch_name", 0, 0, "iD-a"), cand("x", "rpm_inferred", 1, 0, "iD-a")]),
    ).toEqual({ tier: "strong", orcid: "iD-a", accepted: 1 });
  });

  it("an rpm_admin or identity row is a strong candidate, never asserted; a rival strong iD makes it weak", () => {
    expect(orcidVerdict([cand("x", "rpm_admin", 0, 0, "iD-a")])).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 0,
    });
    expect(orcidVerdict([cand("x", "identity", 0, 0, "iD-a")])).toEqual({
      tier: "strong",
      orcid: "iD-a",
      accepted: 0,
    });
    expect(
      orcidVerdict([cand("x", "rpm_inferred", 9, 0, "iD-b"), cand("x", "rpm_admin", 0, 0, "iD-a")]),
    ).toEqual({ tier: "weak", orcid: null, accepted: 0 });
  });

  it("orcidTiers is exactly the verdict tier per cwid", () => {
    const rows = [cand("x", "rpm_inferred", 3), cand("y", "rpm_inferred", 1), cand("z", "rpm_admin")];
    expect([...orcidTiers(rows)]).toEqual([
      ["x", "strong"],
      ["y", "weak"],
      ["z", "strong"],
    ]);
  });
});

/** `withoutDismissed` — the one filter every `orcid_candidate` reader applies. */
describe("withoutDismissed", () => {
  it("drops exactly the dismissed (cwid, iD) pairs, every source; another cwid's same iD and another iD survive", () => {
    const rows = [
      cand("y1", "rpm_admin", 0, 0, "iD-a"),
      cand("x1", "orcid_email", 0, 0, "iD-a"),
      cand("x1", "rpm_inferred", 3, 0, "iD-b"),
      cand("x1", "rpm_admin", 0, 0, "iD-a"),
    ];
    // Upper-case cwid on the dismissal: compared lowercase, like the ETLs.
    const kept = withoutDismissed(rows, [{ cwid: "X1", orcid: "iD-a" }]);
    expect(kept.map((r) => `${r.cwid}|${r.orcid}|${r.source}`)).toEqual([
      "y1|iD-a|rpm_admin",
      "x1|iD-b|rpm_inferred",
    ]);
    expect(withoutDismissed(rows, [])).toEqual(rows);
  });
});

/** `loadOrcidCoverage` — the reads reach the fold: `orcid_confirmed_at` and `orcid_dismissal`. */
describe("loadOrcidCoverage", () => {
  it("reads orcidConfirmedAt and the dismissals, and the fold applies both", async () => {
    const scholarFindMany = vi.fn().mockResolvedValue([
      s("f2", "full_time_faculty", "Dept A", true, true),
      s("f1", "full_time_faculty", "Dept A", true),
      s("f6", "full_time_faculty", "Dept C"),
    ]);
    const fake = {
      scholar: { findMany: scholarFindMany },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([cand("f6", "rpm_admin")]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: {
        findMany: vi.fn().mockResolvedValue([{ cwid: "f6", orcid: "iD-a" }]),
      },
    };
    const r = await loadOrcidCoverage(fake as unknown as OrcidCoverageClient, ALL);
    expect(scholarFindMany.mock.calls[0][0].select).toMatchObject({ orcidConfirmedAt: true });
    expect(r.selected).toMatchObject({ people: 3, orcid: 2, confirmed: 1, strong: 0, weak: 0 });
  });

  it("a unit selection is resolved by one cwid read through the roster's where; none → no read", async () => {
    // The unit read selects cwid alone; the population read selects the row.
    const findMany = vi.fn(async (args: { select: Record<string, unknown> }) =>
      Object.keys(args.select).length === 1
        ? [{ cwid: "f1" }]
        : [s("f1", "full_time_faculty", "Dept A", true), s("f6", "full_time_faculty", "Dept C")],
    );
    const fake = {
      scholar: { findMany },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const client = fake as unknown as OrcidCoverageClient;
    await loadOrcidCoverage(client, ALL);
    expect(findMany).toHaveBeenCalledTimes(1);

    const r = await loadOrcidCoverage(client, parseOrcidCoverageParams({ unit: "dept:AB1" }));
    expect(findMany).toHaveBeenCalledTimes(3);
    const unitRead = findMany.mock.calls[2][0] as unknown as { where: unknown };
    // The roster's rule (WCM rows, the unit) over the people counted here.
    expect(JSON.stringify(unitRead.where)).toContain('"deptCode":{"in":["AB1"]}');
    expect(JSON.stringify(unitRead.where)).toContain('"campus":"wcm"');
    expect(JSON.stringify(unitRead.where)).toContain('"status":"active"');
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([["Dept A", 1]]);
    expect(r.byRole.reduce((n, x) => n + x.people, 0)).toBe(1);
    expect(r.selected.people).toBe(1);
  });
});

describe("orcidVerdict: rpm_proposal", () => {
  it("a curator's Send to Scholars is not a second witness for a name-only registry hit", () => {
    expect(orcidVerdict([cand("r1", "rpm_proposal"), cand("r1", "orcid_name")])).toEqual({
      tier: "weak",
      orcid: null,
      accepted: 0,
    });
  });
});

describe("inferenceSourceCounts", () => {
  const row = (
    cwid: string,
    source: string,
    articlesAccepted = 0,
    articlesRejected = 0,
    orcid = `iD-${cwid}-${source}`,
  ): CandidateRow => ({ cwid, orcid, source, articlesAccepted, articlesRejected });

  it("counts distinct people per rule, overlapping, within the population only", () => {
    const candidates = [
      row("a1", "rpm_inferred", 5, 0), // rpm strong
      row("a1", "rpm_inferred", 1, 0, "iD-other"), // same person, second row: still one person
      row("a2", "rpm_inferred", 5, 1), // a rejection → weak
      row("a3", "rpm_inferred", 2, 0), // too few → weak
      row("a1", "orcid_email"), // registry strong (email); a1 also counted under RPM
      row("a4", "orcid_works", 3), // registry strong (works)
      row("a5", "orcid_works", 2), // under the bar → registry weak
      row("a6", "orcid_name"), // registry weak
      row("a4", "orcid_name"), // a4 already strong in the registry → not weak
      row("a8", "orcid_crossref", 4), // registry strong (Crossref)
      row("a8", "orcid_name"), // a8 strong via Crossref → not weak
      row("a9", "orcid_doi_search", 3), // registry strong (found by the person's DOIs)
      row("a7", "rpm_admin"), // typed in by an admin: not an inference
      row("gone", "orcid_email"), // not in the active population
    ];
    const population = new Set(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9"]);
    expect(inferenceSourceCounts(candidates, population)).toEqual({
      rpmStrong: 1,
      rpmWeak: 2,
      registryEmail: 1,
      registryWorks: 1,
      registryCrossref: 1,
      registryDoiSearch: 1,
      registryWeak: 2,
    });
  });

  it("rides on buildOrcidCoverage, after dismissals", () => {
    const scholars: ScholarRow[] = [
      {
        cwid: "b1",
        roleCategory: null,
        primaryDepartment: null,
        orcid: null,
        orcidConfirmedAt: null,
      },
    ];
    const cands = [row("b1", "orcid_email", 0, 0, "iD-x")];
    const today = new Date("2026-09-18T00:00:00Z");
    const params = parseOrcidCoverageParams({ nih: "all" });
    expect(buildOrcidCoverage(scholars, [], [], params, null, cands).sources.registryEmail).toBe(
      1,
    );
    expect(
      buildOrcidCoverage(scholars, [], [], params, null, cands, [{ cwid: "b1", orcid: "iD-x" }])
        .sources.registryEmail,
    ).toBe(0);
  });
});

describe("campus: WCM (default), Cornell Ithaca, both", () => {
  const ith = (cwid: string, roleCategory: string, dept: string | null, orcid = false): ScholarRow => ({
    ...s(cwid, roleCategory, dept, orcid, orcid),
    campus: "ithaca",
  });
  // Anti-sorted against ITHACA_ROLES, and the biggest role (grad students) is last in it.
  // "Dept A" also exists at WCM: the two must stay two rows.
  const ITHACA: ScholarRow[] = [
    ith("ig1", "ithaca_student_grad", "Physics"),
    ith("ig2", "ithaca_student_grad", "Physics"),
    ith("ig3", "ithaca_student_grad", "Dept A"),
    ith("ir1", "ithaca_researcher", "Physics"),
    ith("ip1", "ithaca_postdoc", "Physics", true),
    ith("ie1", "ithaca_emeritus", null),
    ith("it1", "ithaca_rte_faculty", "Dept A"),
    ith("if1", "ithaca_faculty", "Physics", true),
    ith("if2", "ithaca_faculty", "Dept A"),
  ];
  const WCM = SCHOLARS.map((r) => ({ ...r, campus: "wcm" }));
  // An Ithaca cwid string on a grant and an eRA row: nothing WCM-only may count it.
  const NIH_X = [...NIH, { cwid: "if1", pi: true }];
  const ERA_X = [...ERA, "if1"];
  const fold = (rows: ScholarRow[], raw: Record<string, string | string[]>, unit: Set<string> | null = null) =>
    buildOrcidCoverage(
      rows,
      NIH_X,
      ERA_X,
      parseOrcidCoverageParams(raw),
      fundedFor(parseOrcidCoverageParams(raw).nih),
      CANDIDATES,
      [],
      unit,
    );
  const strip = <T extends { campus?: string }>(rows: T[]) =>
    rows.map((r) => {
      const copy = { ...r };
      delete copy.campus;
      return copy;
    });

  it("parse: absent campus is exactly the pre-campus parse; ithaca and all opt in; unknown → WCM", () => {
    expect(parseOrcidCoverageParams({})).not.toHaveProperty("campus");
    expect(parseOrcidCoverageParams({ type: "postdoc", unit: "dept:AB1", nih: "ever" })).toEqual({
      types: ["postdoc"],
      units: ["dept:AB1"],
      nih: "ever",
      ignoredLegacyDept: false,
    });
    expect(parseOrcidCoverageParams({ campus: "all", nih: "ever" })).toMatchObject({
      campus: "all",
      nih: "ever",
      units: [],
      types: [],
    });
    // A unit names its own people: "both campuses" beside it is dropped.
    expect(parseOrcidCoverageParams({ campus: "all", nih: "ever", unit: "dept:AB1" })).toEqual({
      types: [],
      defaultTypes: true,
      units: ["dept:AB1"],
      nih: "ever",
      ignoredLegacyDept: false,
    });
    // NIH and unit are WCM concepts: an Ithaca-only view drops them.
    expect(parseOrcidCoverageParams({ campus: "ithaca", nih: "ever", unit: "dept:AB1" })).toEqual({
      types: [],
      defaultTypes: true,
      units: [],
      nih: "all",
      campus: "ithaca",
      ignoredLegacyDept: false,
    });
    for (const junk of ["mars", "ALL", "wcm", ""]) {
      const p = parseOrcidCoverageParams({ campus: junk, nih: "ever" });
      expect(p).not.toHaveProperty("campus");
      expect(p).toEqual(parseOrcidCoverageParams({ nih: "ever" }));
      expect(orcidCoverageQuery(p)).toBe("?nih=ever");
    }
    expect(parseOrcidCoverageParams(new URLSearchParams("campus=all")).campus).toBe("all");
  });

  it("query, criteria and filename carry the campus view", () => {
    const all = parseOrcidCoverageParams({ campus: "all", nih: "ever" });
    expect(orcidCoverageQuery(all)).toBe("?nih=ever&campus=all");
    expect(parseOrcidCoverageParams(new URLSearchParams(orcidCoverageQuery(all).slice(1)))).toMatchObject(all);
    const at = new Date("2026-11-18T12:00:00Z");
    expect(orcidCoverageCriteria(all, at).map(([k]) => k)).toEqual([
      ...orcidCoverageCriteria(parseOrcidCoverageParams({ nih: "ever" }), at).map(([k]) => k),
      "Campus",
      "Campus note",
    ]);
    expect(orcidCoverageFilename(all, at)).toBe(
      "orcid-coverage-by-department-nih-ever-both-campuses-2026-11-18.csv",
    );
  });

  it("no campus: the fold and the CSV carry no campus anything, whatever the rows say", () => {
    const before = build(parseOrcidCoverageParams({ nih: "ever" }));
    const tagged = fold(WCM, { nih: "ever" });
    expect(tagged).not.toHaveProperty("campuses");
    for (const r of [...tagged.byRole, ...tagged.byDept]) expect(r).not.toHaveProperty("campus");
    // `people` carries the raw scholar rows, which keep the `campus` the fixture gave them.
    const bare = (c: typeof tagged) => JSON.stringify({ ...c, people: c.people.map((p) => p.cwid), sources: 0 });
    expect(bare(tagged)).toBe(bare(before));
    expect(orcidCoverageCsv(tagged.byDept)).toBe(orcidCoverageCsv(before.byDept));
    expect(orcidCoverageCsv(tagged.byDept).startsWith("Department,People,")).toBe(true);
  });

  it("Cornell Ithaca: the six roles in roster order with their labels; departments by the Cornell department", () => {
    const r = fold(ITHACA, { campus: "ithaca" });
    expect(r.byRole.map((x) => [x.label, x.people])).toEqual([
      ["Cornell Ithaca faculty", 2],
      ["Cornell Ithaca RTE faculty", 1],
      ["Cornell Ithaca emeritus", 1],
      ["Cornell Ithaca postdoc", 1],
      ["Cornell Ithaca research staff", 1],
      ["Cornell Ithaca grad student", 3],
    ]);
    expect(r.byDept.map((x) => [x.label, x.people, x.orcid])).toEqual([
      ["Physics", 5, 2],
      ["Dept A", 3, 0],
      ["No department", 1, 0],
    ]);
    expect(r.selected).toMatchObject({ people: 9, orcid: 2, confirmed: 2 });
    // if1 sits on a grant and an eRA row by cwid string: still nothing WCM-only.
    for (const c of [r.selected, ...r.byRole, ...r.byDept]) {
      expect([c.era, c.both, c.nihPeople, c.nihOrcid, c.nihStrong, c.nihPi, c.nihPiEra]).toEqual([
        0, 0, 0, 0, 0, 0, 0,
      ]);
    }
    // `type` narrows both tables, as at WCM.
    const fac = fold(ITHACA, { campus: "ithaca", type: "ithaca_faculty" });
    expect(fac.byDept.map((x) => [x.label, x.people])).toEqual([
      ["Dept A", 1],
      ["Physics", 1],
    ]);
    expect(fac.byRole).toEqual(r.byRole.filter((x) => x.key === "ithaca_faculty"));
    // The Ithaca CSV keeps the one-campus columns.
    expect(orcidCoverageCsv(r.byDept).split("\r\n")[0]).toBe(orcidCoverageCsv([]).trimEnd());
  });

  it("both: each half is exactly its one-campus fold, and the totals are WCM + Ithaca", () => {
    const wcm = fold(WCM, {});
    const ithaca = fold(ITHACA, { campus: "ithaca" });
    const all = fold([...ITHACA, ...WCM], { campus: "all" });
    expect(all.campuses).toEqual([
      { campus: "wcm", label: "Weill Cornell Medicine", selected: wcm.selected },
      { campus: "ithaca", label: "Cornell Ithaca", selected: ithaca.selected },
    ]);
    expect(all.selected.people).toBe(WCM.length + ITHACA.length);
    // Person types: WCM's rows then Ithaca's, each tagged.
    expect(all.byRole.map((r) => r.campus)).toEqual([
      ...wcm.byRole.map(() => "wcm"),
      ...ithaca.byRole.map(() => "ithaca"),
    ]);
    expect(strip(all.byRole)).toEqual([...wcm.byRole, ...ithaca.byRole]);
    // `type` is literal: a WCM-only type leaves nobody on the Ithaca half.
    const fac = fold([...ITHACA, ...WCM], { campus: "all", type: "full_time_faculty" });
    const one = fold(WCM, { type: "full_time_faculty" });
    expect(fac.campuses!.map((c) => c.selected.people)).toEqual([one.selected.people, 0]);
    expect([...fac.byRole, ...fac.byDept].every((r) => r.campus === "wcm")).toBe(true);
    expect(strip(fac.byDept).sort((a, b) => a.label.localeCompare(b.label))).toEqual(
      [...one.byDept].sort((a, b) => a.label.localeCompare(b.label)),
    );
  });

  it("both: one department list, people desc, a same-named department once per campus", () => {
    const all = fold([...WCM, ...ITHACA], { campus: "all" });
    expect(all.byDept.map((r) => [r.campus, r.label, r.people])).toEqual([
      ["ithaca", "Physics", 5],
      ["wcm", "Dept A", 3],
      ["ithaca", "Dept A", 3],
      ["wcm", "Dept B", 3],
      ["wcm", "Dept C", 2],
      ["wcm", "No department", 1],
      ["ithaca", "No department", 1],
    ]);
  });

  it("both: the NIH and unit filters narrow the WCM half only", () => {
    const all = fold([...WCM, ...ITHACA], { campus: "all", nih: "current" }, new Set(["f2", "f5", "ig1"]));
    const [w, i] = all.campuses!;
    expect(all.byRole.filter((r) => r.campus === "ithaca").map((r) => r.people)).toEqual([
      2, 1, 1, 1, 1, 3,
    ]);
    // f2 + f5: current AND in the unit. Ithaca untouched.
    expect([w.selected.people, i.selected.people]).toEqual([2, 9]);
  });

  it("both CSV: a leading Campus column; Ithaca rows leave the eRA and NIH cells blank", () => {
    const all = fold([...WCM, ...ITHACA], { campus: "all" });
    const lines = orcidCoverageCsv(all.byDept, true).trimEnd().split("\r\n");
    expect(lines[0]).toBe(`Campus,${orcidCoverageCsv([]).trimEnd()}`);
    expect(lines).toContain("Cornell Ithaca,Physics,5,2,2,40.0,0,0,,,,,,,,,");
    expect(lines).toContain("Weill Cornell Medicine,Dept A,3,2,1,66.7,0,0,1,1,1,1,1,0,0,1,1");
    expect(lines).toHaveLength(1 + all.byDept.length);
    expect(lines.join("\n")).not.toMatch(/if1|ig1|0000-0002/);
    // Without the flag the same rows print the one-campus columns.
    expect(orcidCoverageCsv(all.byDept).startsWith("Department,")).toBe(true);
    const exported = orcidCoverageExportCsv(all.byDept, [["Campus", "Both"]], true);
    expect(exported).toBe(`Filter,Value\r\nCampus,Both\r\n\r\n${orcidCoverageCsv(all.byDept, true)}`);
  });

  it("loader: WCM and Ithaca reads are unchanged; all reads both populations plus campus", async () => {
    const findMany = vi.fn(async (args: { select: Record<string, unknown> }) =>
      Object.keys(args.select).length === 1 ? [{ cwid: "f1" }] : [...WCM, ...ITHACA],
    );
    const client = {
      scholar: { findMany },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as OrcidCoverageClient;
    const select = {
      cwid: true,
      roleCategory: true,
      primaryDepartment: true,
      orcid: true,
      orcidConfirmedAt: true,
    };
    await loadOrcidCoverage(client, parseOrcidCoverageParams({ nih: "all" }));
    expect(findMany.mock.calls[0][0]).toEqual({ where: { deletedAt: null, status: "active" }, select });
    await loadOrcidCoverage(client, parseOrcidCoverageParams({ campus: "ithaca" }));
    // calls[2]: the CWIDs whose NetID ED lists (`linkedNetids`), read for a view with Cornell rows.
    expect(findMany.mock.calls[1][0]).toEqual({
      where: { deletedAt: null, campus: "ithaca", status: "external" },
      select,
    });
    const r = await loadOrcidCoverage(client, parseOrcidCoverageParams({ campus: "all" }));
    expect(findMany.mock.calls[3][0]).toEqual({
      where: {
        deletedAt: null,
        OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
      },
      select: { ...select, campus: true },
    });
    expect(findMany).toHaveBeenCalledTimes(5);
    // The default leaves out u1 (no person type) and ie1 (emeritus).
    expect(r.campuses!.map((c) => c.selected.people)).toEqual([8, 8]);
    expect(r.leftOut).toEqual([
      { label: "Unclassified", people: 1 },
      { label: "Cornell Ithaca emeritus", people: 1 },
    ]);
    expect(r.affiliatedByDefault).toBe(false);
    // Nobody but affiliated faculty: they count without being asked for.
    findMany.mockResolvedValue([s("af1", "affiliated_faculty", "Dept A")]);
    const flag = async (q: Record<string, string>) =>
      (await loadOrcidCoverage(client, parseOrcidCoverageParams(q))).affiliatedByDefault;
    expect(await flag({})).toBe(true);
    expect(await flag({ type: "any" })).toBe(false);
  });
});

/** Open authorship rows waiting on an ORCID confirmation: `openAuthorshipImpact` (the
 *  staleness gate) and the fold's per-person sum over unconfirmed iDs. */
describe("open authorship rows waiting", () => {
  const NOW = new Date("2026-11-18T12:00:00Z");
  const FRESH = new Date("2026-11-18T03:00:00Z");
  const A = "0000-0002-1825-0097"; // the iD `s(…, true)` puts on scholar.orcid
  const B = "0000-0001-0000-000X";
  const C = "0000-0001-0000-0003";
  const D = "0000-0001-0000-0004";
  const E = "0000-0001-0000-0005";
  const open = (orcid: string, openRows: number, refreshedAt = FRESH) => ({
    orcid,
    openRows,
    refreshedAt,
  });
  const c = (cwid: string, orcid: string, source: string): CandidateRow => ({
    cwid,
    orcid,
    source,
    articlesAccepted: 5,
    articlesRejected: 0,
  });
  const PEOPLE: ScholarRow[] = [
    s("w1", "full_time_faculty", "Dept A", true, true), // confirmed A
    { ...s("w2", "full_time_faculty", "Dept A", true), orcid: E }, // holds E, unconfirmed (Identity)
    s("w3", "full_time_faculty", "Dept B"), // candidate B from two sources
    s("w4", "postdoc", "Dept B"), // candidates C (dismissed) and D
    s("w5", "postdoc", "Dept B"), // nothing on file
  ];
  const CANDS = [
    c("w1", B, "rpm_inferred"), // a second iD beside a confirmed one: still 0
    c("w3", B, "rpm_inferred"),
    c("W3", B.toLowerCase(), "orcid_works"), // same person, same iD, another source
    c("w4", C, "orcid_name"),
    c("w4", D, "orcid_email"),
  ];
  const DISMISSED = [{ cwid: "w4", orcid: C }];
  // A is w1's confirmed iD: its open rows wait on nobody.
  const IMPACT = openAuthorshipImpact(
    [open(A, 50), open(B, 7), open(C, 100), open(D, 2), open(E, 10)],
    NOW,
  )!;
  const ALL_TYPES = parseOrcidCoverageParams({ nih: "all" });
  const run = (
    impact: ReturnType<typeof openAuthorshipImpact>,
    params = ALL_TYPES,
    scholars = PEOPLE,
    dismissals = DISMISSED,
  ) => buildOrcidCoverage(scholars, [], [], params, null, CANDS, dismissals, null, impact);

  it("openAuthorshipImpact: an empty table or a copy older than 48 hours is nothing to show", () => {
    expect(openAuthorshipImpact([], NOW)).toBeNull();
    const hours = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
    expect(OPEN_AUTHORSHIP_MAX_AGE_HOURS).toBe(48);
    expect(openAuthorshipImpact([open(A, 1, hours(49))], NOW)).toBeNull();
    const edge = openAuthorshipImpact([open(A, 1, hours(48))], NOW);
    expect(edge?.refreshedAt).toEqual(hours(48));
    // The newest row dates the copy; iDs are keyed bare and upper-case.
    const mixed = openAuthorshipImpact(
      [open(A, 1, hours(60)), open(B.toLowerCase(), 3, hours(1))],
      NOW,
    );
    expect(mixed?.refreshedAt).toEqual(hours(1));
    expect([...mixed!.byOrcid]).toEqual([
      [A, 1],
      [B, 3],
    ]);
  });

  it("sums open rows over each person's unconfirmed iDs; a confirmed person contributes 0", () => {
    const r = run(IMPACT);
    const dept = Object.fromEntries(
      r.byDept.map((d) => [d.label, [d.waitingRows, d.waitingPeople]]),
    );
    // Dept A: w1 confirmed → 0 (its candidate B ignored too); w2 holds E unconfirmed → 10.
    expect(dept["Dept A"]).toEqual([10, 1]);
    // Dept B: w3 → B once (7, not 14); w4 → D only (2; C is dismissed); w5 → 0.
    expect(dept["Dept B"]).toEqual([9, 2]);
    const role = Object.fromEntries(r.byRole.map((d) => [d.key, [d.waitingRows, d.waitingPeople]]));
    expect(role).toEqual({ full_time_faculty: [17, 2], postdoc: [2, 1] });
    expect(r.impact).toEqual({ refreshedAt: FRESH, rows: 19, people: 3 });
  });

  it("a dismissed pair is excluded: as a candidate, and as scholar.orcid", () => {
    // Without the dismissal w4's C counts.
    expect(run(IMPACT, ALL_TYPES, PEOPLE, []).impact).toMatchObject({ rows: 119, people: 3 });
    // w2 dismissed the very iD on scholar.orcid: it counts nowhere.
    expect(
      run(IMPACT, ALL_TYPES, PEOPLE, [...DISMISSED, { cwid: "w2", orcid: E }]).impact,
    ).toMatchObject({
      rows: 9,
      people: 2,
    });
  });

  it("no impact data (empty or stale table): no waiting fields anywhere, and the result is what it was", () => {
    const without = buildOrcidCoverage(PEOPLE, [], [], ALL_TYPES, null, CANDS, DISMISSED);
    const stale = run(openAuthorshipImpact([open(A, 10, new Date("2026-11-15T00:00:00Z"))], NOW));
    expect(JSON.stringify(stale)).toBe(JSON.stringify(without));
    expect(stale).not.toHaveProperty("impact");
    for (const row of [...stale.byRole, ...stale.byDept, stale.selected]) {
      expect(row).not.toHaveProperty("waitingRows");
      expect(row).not.toHaveProperty("waitingPeople");
    }
    // Fresh data changes nothing but the added fields.
    const strip = (o: unknown) =>
      JSON.stringify(o, (k, v) =>
        k === "waitingRows" || k === "waitingPeople" || k === "impact" ? undefined : v,
      );
    expect(strip(run(IMPACT))).toBe(strip(without));
  });

  it("the tile follows every filter, person type included", () => {
    const post = run(IMPACT, parseOrcidCoverageParams({ type: "postdoc", nih: "all" }));
    expect(post.impact).toMatchObject({ rows: 2, people: 1 });
    expect(post.byDept.map((d) => [d.label, d.waitingRows])).toEqual([["Dept B", 2]]);
    const unit = buildOrcidCoverage(
      PEOPLE,
      [],
      [],
      ALL_TYPES,
      null,
      CANDS,
      DISMISSED,
      new Set(["w2"]),
      IMPACT,
    );
    expect(unit.impact).toMatchObject({ rows: 10, people: 1 });
  });

  it("an iD two people hold counts its rows once per line and once per total; both people count", () => {
    // Namesakes x1 (Dept A) and x2, x3 (Dept B) all carry B as a candidate: 7 open rows exist.
    const people = [
      s("x1", "full_time_faculty", "Dept A"),
      s("x2", "full_time_faculty", "Dept B"),
      s("x3", "postdoc", "Dept B"),
    ];
    const r = buildOrcidCoverage(
      people,
      [],
      [],
      ALL_TYPES,
      null,
      [c("x1", B, "orcid_name"), c("x2", B, "orcid_name"), c("x3", B, "orcid_name")],
      [],
      null,
      IMPACT,
    );
    expect(
      Object.fromEntries(r.byDept.map((d) => [d.label, [d.waitingRows, d.waitingPeople]])),
    ).toEqual({
      "Dept A": [7, 1],
      "Dept B": [7, 2],
    });
    expect(
      Object.fromEntries(r.byRole.map((d) => [d.key, [d.waitingRows, d.waitingPeople]])),
    ).toEqual({
      full_time_faculty: [7, 2],
      postdoc: [7, 1],
    });
    // Never more than the open rows that exist.
    expect(r.impact).toMatchObject({ rows: 7, people: 3 });
  });

  it("an iD anyone has confirmed waits on nobody: a namesake's candidate, or another campus's row", () => {
    // y1 confirmed A; y2 (a namesake) and the Ithaca row n1 hold A as a candidate.
    const y1 = s("y1", "full_time_faculty", "Dept A", true, true);
    const y2 = s("y2", "full_time_faculty", "Dept B");
    const n1 = { ...s("n1", "ithaca_faculty", "Physics"), campus: "ithaca" };
    const cands = [c("y2", A, "orcid_name"), c("n1", A, "cornell_affiliation_manager")];
    const fold = (rows: ScholarRow[], raw: Record<string, string>, impact = IMPACT) =>
      buildOrcidCoverage(
        rows,
        [],
        [],
        parseOrcidCoverageParams(raw),
        null,
        cands,
        [],
        null,
        impact,
      );
    expect(fold([y1, y2], { nih: "all" }).impact).toMatchObject({ rows: 0, people: 0 });
    const both = fold([y1, y2, n1], { campus: "all" });
    expect(both.campuses!.map((x) => [x.selected.waitingRows, x.selected.waitingPeople])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(both.impact).toMatchObject({ rows: 0, people: 0 });
    // Until y1 confirms, the rows do wait (once, though two WCM people and n1 hold the iD).
    const unconfirmed = fold([{ ...y1, orcidConfirmedAt: null }, y2, n1], { campus: "all" });
    expect(unconfirmed.impact).toMatchObject({ rows: 50, people: 3 });
    // The Ithaca-only view never loads y1: the loader hands the confirmed iDs to
    // openAuthorshipImpact, which leaves them out.
    expect(fold([n1], { campus: "ithaca" }).impact).toMatchObject({ rows: 50, people: 1 });
    const known = openAuthorshipImpact([open(A, 50), open(B, 7)], NOW, [
      `https://orcid.org/${A.toLowerCase()}`,
    ])!;
    expect([...known.byOrcid]).toEqual([[B, 7]]);
    expect(fold([n1], { campus: "ithaca" }, known).impact).toMatchObject({ rows: 0, people: 0 });
  });

  it("both campuses: each campus's subtotal carries its own rows; the total counts a shared iD once", () => {
    const ithaca: ScholarRow[] = [
      { ...s("n1", "ithaca_faculty", "Physics"), campus: "ithaca" },
      { ...s("n2", "ithaca_postdoc", "Physics", true, true), campus: "ithaca" },
    ];
    const r = buildOrcidCoverage(
      [...PEOPLE.map((p) => ({ ...p, campus: "wcm" })), ...ithaca],
      [],
      [],
      parseOrcidCoverageParams({ campus: "all", nih: "all" }),
      null,
      [
        ...CANDS,
        c("n1", D, "cornell_affiliation_manager"),
        c("n2", D, "cornell_affiliation_manager"),
      ],
      DISMISSED,
      null,
      IMPACT,
    );
    const [w, i] = r.campuses!;
    expect([w.selected.waitingRows, w.selected.waitingPeople]).toEqual([19, 3]);
    // n1 → D (2); n2 is confirmed → 0.
    expect([i.selected.waitingRows, i.selected.waitingPeople]).toEqual([2, 1]);
    // D is held on both campuses (w4, n1): 2 in each subtotal, once in the total.
    expect(r.impact).toMatchObject({ rows: 19, people: 4 });
    const one = buildOrcidCoverage(
      ithaca,
      [],
      [],
      parseOrcidCoverageParams({ campus: "ithaca" }),
      null,
      [c("n1", D, "cornell_affiliation_manager")],
      [],
      null,
      IMPACT,
    );
    expect(one.impact).toMatchObject({ rows: 2, people: 1 });
  });

  it("CSV: the column and the criteria date appear only with impact data; without, byte-identical", () => {
    const r = run(IMPACT);
    const plain = orcidCoverageCsv(r.byDept);
    expect(plain).toBe(
      orcidCoverageCsv(
        buildOrcidCoverage(PEOPLE, [], [], ALL_TYPES, null, CANDS, DISMISSED).byDept,
      ),
    );
    expect(plain.split("\r\n")[0]).not.toContain(CSV_WAITING_HEADER);
    const lines = orcidCoverageCsv(r.byDept, false, true).split("\r\n");
    expect(lines[0]).toBe(`${plain.split("\r\n")[0]},${CSV_WAITING_HEADER}`);
    const byLabel = Object.fromEntries(
      lines.slice(1).map((l) => [l.split(",")[0], l.split(",").at(-1)]),
    );
    expect(byLabel).toMatchObject({ "Dept A": "10", "Dept B": "9" });
    // Each data line is the plain line plus the one cell.
    plain
      .split("\r\n")
      .slice(1)
      .forEach((l, n) => {
        if (l !== "") expect(lines[n + 1].startsWith(`${l},`)).toBe(true);
      });
    const at = new Date("2026-11-18T12:00:00Z");
    expect(orcidCoverageCriteria(ALL_TYPES, at, new Map(), r.impact)).toEqual([
      ...orcidCoverageCriteria(ALL_TYPES, at),
      ["Open authorship rows as of", FRESH.toISOString()],
    ]);
    expect(orcidCoverageExportCsv(r.byDept, [], false, true)).toContain(CSV_WAITING_HEADER);
    expect(orcidCoverageExportCsv(r.byDept, [])).not.toContain(CSV_WAITING_HEADER);
    // campus=all: the cell is filled for Cornell Ithaca too (it is not a WCM-only fact).
    const both = orcidCoverageCsv(
      [{ ...r.byDept[0], campus: "ithaca", waitingRows: 4 }],
      true,
      true,
    ).split("\r\n");
    expect(both[0].startsWith("Campus,Department,")).toBe(true);
    expect(both[1].endsWith(",4")).toBe(true);
  });

  it("loadOrcidCoverage reads orcid_open_authorship; a failed read hides the numbers, not the page", async () => {
    // The second scholar read (every confirmed iD) happens only when there are counts.
    const confirmedIds = vi.fn().mockResolvedValue([] as { orcid: string }[]);
    const findMany = vi.fn((args: { where: Record<string, unknown> }) =>
      "orcidConfirmedAt" in args.where
        ? confirmedIds(args)
        : Promise.resolve([s("w2", "full_time_faculty", "Dept A", true)]),
    );
    const base = {
      scholar: { findMany },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const fresh = new Date(Date.now() - 3_600_000);
    const ok = await loadOrcidCoverage(
      {
        ...base,
        orcidOpenAuthorship: { findMany: vi.fn().mockResolvedValue([open(A, 6, fresh)]) },
      } as unknown as OrcidCoverageClient,
      ALL_TYPES,
    );
    expect(ok.impact).toEqual({ refreshedAt: fresh, rows: 6, people: 1 });
    expect(confirmedIds).toHaveBeenCalledWith({
      where: { deletedAt: null, orcid: { not: null }, orcidConfirmedAt: { not: null } },
      select: { orcid: true },
    });
    // Someone outside the counted people (another campus, say) confirmed that iD.
    confirmedIds.mockResolvedValueOnce([{ orcid: A }]);
    const settled = await loadOrcidCoverage(
      {
        ...base,
        orcidOpenAuthorship: { findMany: vi.fn().mockResolvedValue([open(A, 6, fresh)]) },
      } as unknown as OrcidCoverageClient,
      ALL_TYPES,
    );
    expect(settled.impact).toEqual({ refreshedAt: fresh, rows: 0, people: 0 });
    // An empty table: no second read at all.
    confirmedIds.mockClear();
    await loadOrcidCoverage(
      {
        ...base,
        orcidOpenAuthorship: { findMany: vi.fn().mockResolvedValue([]) },
      } as unknown as OrcidCoverageClient,
      ALL_TYPES,
    );
    expect(confirmedIds).not.toHaveBeenCalled();

    const old = await loadOrcidCoverage(
      {
        ...base,
        orcidOpenAuthorship: {
          findMany: vi.fn().mockResolvedValue([open(A, 6, new Date(Date.now() - 49 * 3_600_000))]),
        },
      } as unknown as OrcidCoverageClient,
      ALL_TYPES,
    );
    expect(old).not.toHaveProperty("impact");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = await loadOrcidCoverage(
      {
        ...base,
        orcidOpenAuthorship: { findMany: vi.fn().mockRejectedValue(new Error("no such table")) },
      } as unknown as OrcidCoverageClient,
      ALL_TYPES,
    );
    expect(failed).not.toHaveProperty("impact");
    expect(failed.selected.people).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

/** Unit mode: a department / division / center / institution admin's view. */
describe("unit mode", () => {
  const DEPT_ADMIN = {
    all: false as const,
    unitCodes: ["AB1", "AB2"], // department AB1 and its division AB2
    centerCodes: ["CC1"],
    institutionCodes: ["II1"],
  };

  it("unitInScope: only the viewer's own units, by kind; a site-wide scope takes anything", () => {
    for (const ok of ["dept:AB1", "div:AB2", "center:CC1", "inst:II1"]) {
      expect(unitInScope(ok, DEPT_ADMIN)).toBe(true);
    }
    for (const no of ["dept:ZZ9", "div:ZZ9", "center:AB1", "inst:CC1", "center:ZZ9", "junk", "dept:"]) {
      expect(unitInScope(no, DEPT_ADMIN)).toBe(false);
    }
    expect(unitInScope("dept:ZZ9", { all: true })).toBe(true);
  });

  it("params are clamped to the viewer's units; a site-wide viewer's parse is untouched", () => {
    const raw = { unit: ["dept:AB1", "dept:ZZ9", "center:ZZ9"], nih: "ever" };
    expect(parseScopedOrcidCoverageParams(raw, DEPT_ADMIN).units).toEqual(["dept:AB1"]);
    // Another unit alone: nothing of it survives, and the view is all their units.
    expect(parseScopedOrcidCoverageParams({ unit: "dept:ZZ9" }, DEPT_ADMIN).units).toEqual([]);
    expect(
      parseScopedOrcidCoverageParams(new URLSearchParams("unit=dept:ZZ9&unit=div:AB2"), DEPT_ADMIN).units,
    ).toEqual(["div:AB2"]);
    expect(parseScopedOrcidCoverageParams(raw, { all: true })).toEqual(parseOrcidCoverageParams(raw));
    expect(parseScopedOrcidCoverageParams({}, { all: true })).toEqual(parseOrcidCoverageParams({}));
  });

  it("a scoped bare visit counts every person type, and campus is ignored", () => {
    const bare = parseScopedOrcidCoverageParams({}, DEPT_ADMIN);
    expect(bare).toMatchObject({ types: [], units: [], nih: "all" });
    for (const campus of ["ithaca", "all"]) {
      const p = parseScopedOrcidCoverageParams({ campus, unit: "dept:AB1" }, DEPT_ADMIN);
      expect(p.campus).toBeUndefined();
      expect(p.units).toEqual(["dept:AB1"]);
    }
    // An explicit person type is still honoured.
    expect(parseScopedOrcidCoverageParams({ type: "postdoc" }, DEPT_ADMIN).types).toEqual(["postdoc"]);
  });

  it("the roster link carries the units and person types and no suppressed profile; none under a campus view", () => {
    const none = { types: [], units: [], nih: "all" as const };
    expect(orcidCoverageRosterHref({ ...none, units: ["dept:AB1", "div:AB2"] }, "missing")).toBe(
      "/edit/profiles?unit=dept%3AAB1&unit=div%3AAB2&orcid=missing&students=1&visibility=visible",
    );
    expect(orcidCoverageRosterHref({ ...none, types: ["postdoc"] }, "ask")).toBe(
      "/edit/profiles?type=postdoc&orcid=ask&students=1&visibility=visible",
    );
    expect(orcidCoverageRosterHref(none)).toBe("/edit/profiles?students=1&visibility=visible");
    expect(orcidCoverageRosterHref({ ...none, units: ["dept:AB1"], nih: "federal" }, "missing")).toBe(
      "/edit/profiles?unit=dept%3AAB1&nih=federal&orcid=missing&students=1&visibility=visible",
    );
    expect(orcidCoverageRosterHref({ ...none, campus: "ithaca" })).toBeNull();
    expect(orcidCoverageRosterHref({ ...none, campus: "all" })).toBeNull();
  });

  const reads = (unitCwids: string[], rows: ScholarRow[]) => {
    const findMany = vi.fn(async (args: { select: Record<string, unknown> }) =>
      Object.keys(args.select).length === 1 ? unitCwids.map((cwid) => ({ cwid })) : rows,
    );
    const client = {
      scholar: { findMany },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([cand("f6", "rpm_inferred", 5)]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
      divisionMembership: { findMany: vi.fn().mockResolvedValue([]) },
      centerMembership: { findMany: vi.fn().mockResolvedValue([]) },
      division: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as OrcidCoverageClient;
    const where = (call: number) =>
      JSON.stringify((findMany.mock.calls[call][0] as unknown as { where: unknown }).where);
    return { client, findMany, where };
  };
  const WCM_ROWS = [
    s("f1", "full_time_faculty", "Dept A", true, true),
    s("f2", "full_time_faculty", "Dept A"),
    s("f6", "full_time_faculty", "Dept C"),
    s("p9", "postdoc", "Dept C", true),
  ];

  it("a scoped viewer never gets a site-wide number: tiles, tables and sources are their people only", async () => {
    const scope = { all: false as const, unitCodes: ["AB1"], centerCodes: [], institutionCodes: [] };
    const { client, where } = reads(["f1", "f2"], WCM_ROWS);
    // No `unit` at all: the scope alone still narrows.
    const r = await loadOrcidCoverage(client, parseScopedOrcidCoverageParams({}, scope), scope);
    expect(where(1)).toContain('"deptCode":{"in":["AB1"]}');
    expect(r.selected).toMatchObject({ people: 2, orcid: 1, confirmed: 1 });
    expect(r.byRole.map((x) => [x.key, x.people])).toEqual([["full_time_faculty", 2]]);
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([["Dept A", 2]]);
    // f6 holds the only candidate, and is not theirs.
    expect(r.sources.rpmStrong).toBe(0);
    // The same read site-wide counts everyone.
    const all = await loadOrcidCoverage(reads([], WCM_ROWS).client, parseOrcidCoverageParams({ nih: "all" }));
    expect(all.selected.people).toBe(4);
    expect(all.sources.rpmStrong).toBe(1);
  });

  it("an institution admin is scoped to the institution's people", async () => {
    const scope = { all: false as const, unitCodes: [], centerCodes: [], institutionCodes: ["II1"] };
    const { client, where } = reads(["p9"], WCM_ROWS);
    const r = await loadOrcidCoverage(client, parseScopedOrcidCoverageParams({}, scope), scope);
    expect(where(1)).toContain('"primaryOrgCode":{"in":["II1"]}');
    expect(r.byRole.map((x) => [x.key, x.people, x.orcid])).toEqual([["postdoc", 1, 1]]);
    expect(r.selected.people).toBe(1);
  });

  it("inst:Cornell counts the Cornell Ithaca rows", async () => {
    const ithaca = (cwid: string, orcid = false): ScholarRow => ({
      ...s(cwid, "ithaca_faculty", "Physics", orcid),
      campus: "ithaca",
    });
    const rows = [...WCM_ROWS.map((r) => ({ ...r, campus: "wcm" })), ithaca("if1", true), ithaca("if2")];
    const { client, findMany, where } = reads(["if1", "if2"], rows);
    // A grant and an eRA row on an Ithaca id must not count: nothing WCM-only is tracked there.
    (client.grant.groupBy as ReturnType<typeof vi.fn>).mockResolvedValue([
      { cwid: "if1", role: "PI", _max: { endDate: new Date("2030-01-01T00:00:00Z") } },
    ]);
    (client.personNihProfile.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([{ cwid: "if1" }]);
    const r = await loadOrcidCoverage(client, parseOrcidCoverageParams({ unit: "inst:Cornell" }));
    // The population read admits the Ithaca rows (external, never active) and marks them.
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: {
        deletedAt: null,
        OR: [{ status: "active" }, { campus: "ithaca", status: "external" }],
      },
      select: { campus: true },
    });
    // The unit read is the roster's Cornell rule.
    expect(where(1)).toContain('{"campus":"ithaca","primaryOrgCode":"Cornell"}');
    expect(r.byRole.map((x) => [x.key, x.people, x.orcid, x.nihPeople, x.era])).toEqual([
      ["ithaca_faculty", 2, 1, 0, 0],
    ]);
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([["Physics", 2]]);
    expect(r.selected.people).toBe(2);
    // Any other unit leaves the reads as they were.
    const plain = reads(["f1"], WCM_ROWS);
    await loadOrcidCoverage(plain.client, parseOrcidCoverageParams({ unit: "inst:II1" }));
    expect(plain.findMany.mock.calls[0][0]).toMatchObject({ where: { deletedAt: null, status: "active" } });
    expect(plain.where(1)).toContain('"campus":"wcm"');
  });

  it("a scope with nothing in it matches nobody: zero rows, never the site-wide page", async () => {
    const scope = { all: false as const, unitCodes: [], centerCodes: [], institutionCodes: [] };
    // Whatever the unit read's fake answers, its where must match no one.
    const { client, where } = reads([], WCM_ROWS);
    const r = await loadOrcidCoverage(client, parseScopedOrcidCoverageParams({}, scope), scope);
    expect(where(1)).toContain('{"cwid":{"in":[]}}');
    expect(r.selected.people).toBe(0);
    expect(r.byRole).toEqual([]);
    expect(r.byDept).toEqual([]);
    expect(r.sources).toEqual({
      rpmStrong: 0,
      rpmWeak: 0,
      registryEmail: 0,
      registryWorks: 0,
      registryCrossref: 0,
      registryDoiSearch: 0,
      registryWeak: 0,
    });
  });

  it("droppedUnit says a requested unit was not the viewer's; absent site-wide", () => {
    expect(parseScopedOrcidCoverageParams({ unit: ["dept:AB1", "dept:ZZ9"] }, DEPT_ADMIN).droppedUnit).toBe(true);
    expect(parseScopedOrcidCoverageParams({ unit: "dept:ZZ9" }, DEPT_ADMIN).droppedUnit).toBe(true);
    expect(parseScopedOrcidCoverageParams({ unit: "dept:AB1" }, DEPT_ADMIN).droppedUnit).toBe(false);
    expect(parseScopedOrcidCoverageParams({}, DEPT_ADMIN).droppedUnit).toBe(false);
    expect(parseScopedOrcidCoverageParams({ unit: "dept:ZZ9" }, { all: true }).droppedUnit).toBeUndefined();
  });

  it("Cornell Ithaca rows beside WCM rows: tagged by campus, a shared department name stays two rows, eRA / NIH blank in the CSV", async () => {
    const scope = { all: false as const, unitCodes: ["AB1"], centerCodes: [], institutionCodes: ["Cornell"] };
    const rows: ScholarRow[] = [
      { ...s("f1", "full_time_faculty", "Physics", true), campus: "wcm" },
      { ...s("if1", "ithaca_faculty", "Physics", true), campus: "ithaca" },
      { ...s("if2", "ithaca_faculty", "Physics"), campus: "ithaca" },
    ];
    const { client } = reads(["f1", "if1", "if2"], rows);
    (client.orcidCandidate.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      cand("if2", "orcid_email", 0, 0, "iD-a"),
    ]);
    (client.personNihProfile.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { cwid: "f1" },
      { cwid: "if1" },
    ]);
    const r = await loadOrcidCoverage(client, parseScopedOrcidCoverageParams({}, scope), scope);
    expect(r.byDept.map((x) => [x.label, x.campus, x.people, x.era])).toEqual([
      ["Physics", "ithaca", 2, 0],
      ["Physics", "wcm", 1, 1],
    ]);
    expect(r.byRole.map((x) => [x.key, x.campus])).toEqual([
      ["ithaca_faculty", "ithaca"],
      ["full_time_faculty", "wcm"],
    ]);
    // The sources panel is about the people on screen, Ithaca rows included.
    expect(r.sources.registryEmail).toBe(1);
    const lines = orcidCoverageCsv(r.byDept, true).trimEnd().split("\r\n");
    expect(lines[1]).toBe("Cornell Ithaca,Physics,2,1,0,50.0,1,0,,,,,,,,,");
    expect(lines[2].startsWith("Weill Cornell Medicine,Physics,1,1,0,100.0,0,0,1,1,0,")).toBe(true);
    // Site-wide, the same unit is the same people.
    const site = reads(["if1", "if2"], rows);
    (site.client.orcidCandidate.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      cand("if2", "orcid_email", 0, 0, "iD-a"),
    ]);
    const all = await loadOrcidCoverage(site.client, parseOrcidCoverageParams({ unit: "inst:Cornell" }));
    expect(all.sources.registryEmail).toBe(1);
    expect(all.byDept.map((x) => [x.label, x.campus, x.people])).toEqual([["Physics", "ithaca", 2]]);
  });

  it("a Cornell University admin's scope reads the Ithaca rows with no unit in the URL", async () => {
    const scope = { all: false as const, unitCodes: [], centerCodes: [], institutionCodes: ["Cornell"] };
    const row: ScholarRow = { ...s("if1", "ithaca_student_grad", "Physics", true), campus: "ithaca" };
    const { client, findMany } = reads(["if1"], [...WCM_ROWS, row]);
    const r = await loadOrcidCoverage(client, parseScopedOrcidCoverageParams({}, scope), scope);
    expect(findMany.mock.calls[0][0]).toMatchObject({ select: { campus: true } });
    expect(r.byRole.map((x) => [x.key, x.people, x.orcid])).toEqual([["ithaca_student_grad", 1, 1]]);
  });
});

describe("queue <-> coverage links", () => {
  const SCOPE = { all: false as const, unitCodes: ["AA1"], centerCodes: ["CC1"], institutionCodes: [] };

  it("coverage -> queue: type/unit carry over, nih is dropped, campus maps (WCM absent, ithaca, all)", () => {
    const base = { types: ["postdoc"], units: ["dept:AA1", "bogus", "x:1"] };
    expect(orcidQueueFilterFromCoverage(base)).toEqual({
      types: ["postdoc"], units: ["dept:AA1"], sources: [], campuses: ["wcm"],
    });
    expect(orcidQueueFilterFromCoverage({ ...base, campus: "ithaca" }).campuses).toEqual(["ithaca"]);
    expect(orcidQueueFilterFromCoverage({ ...base, campus: "all" }).campuses).toEqual([]);
    // A unit administrator's coverage counts every campus in their units.
    expect(orcidQueueFilterFromCoverage(base, true).campuses).toEqual([]);
  });

  it("coverage -> queue: the href is the queue's own encoding, and round-trips through its parser", () => {
    const f = orcidQueueFilterFromCoverage({ types: ["postdoc"], units: ["center:CC1"] });
    const href = orcidQueueHref("/edit/orcid-queue", f);
    expect(href).toBe("/edit/orcid-queue?type=postdoc&unit=center%3ACC1&campus=wcm");
    const q = Object.fromEntries([...new URL(href, "http://x").searchParams.keys()].map((k) => [
      k, new URL(href, "http://x").searchParams.getAll(k),
    ]));
    expect(parseOrcidQueueFilter(q)).toEqual(f);
  });

  it("queue -> coverage: carries type/unit, drops units outside the scope, nih=all always set", () => {
    const f = { types: ["postdoc"], units: ["dept:AA1", "dept:ZZ9", "center:CC1"], campuses: [] };
    expect(orcidCoverageHrefFromQueue(f, SCOPE)).toBe(
      "/edit/orcid-coverage?type=postdoc&unit=dept%3AAA1&unit=center%3ACC1&nih=all",
    );
    expect(orcidCoverageHrefFromQueue({ ...f, types: [] }, SCOPE)).toContain("?type=any&");
    // The same URL parses to the same who-filter on the coverage side.
    const params = parseOrcidCoverageParams(
      new URL(orcidCoverageHrefFromQueue(f, SCOPE), "http://x").searchParams,
    );
    expect(params.types).toEqual(["postdoc"]);
    expect(params.units).toEqual(["dept:AA1", "center:CC1"]);
  });

  it("queue -> coverage: campus only for a site-wide viewer (WCM = absent, none or both = all)", () => {
    const f = { types: [], units: [] };
    const all = { all: true as const };
    expect(orcidCoverageHrefFromQueue({ ...f, campuses: ["wcm"] }, all)).toBe("/edit/orcid-coverage?type=any&nih=all");
    expect(orcidCoverageHrefFromQueue({ ...f, campuses: ["ithaca"] }, all)).toContain("campus=ithaca");
    expect(orcidCoverageHrefFromQueue({ ...f, campuses: [] }, all)).toContain("campus=all");
    expect(orcidCoverageHrefFromQueue({ ...f, campuses: ["wcm", "ithaca"] }, all)).toContain("campus=all");
    expect(orcidCoverageHrefFromQueue({ ...f, campuses: ["ithaca"] }, SCOPE)).not.toContain("campus");
    // Units name their own people, so no "both campuses" beside them.
    expect(orcidCoverageHrefFromQueue({ ...f, units: ["dept:AA1"], campuses: [] }, all)).not.toContain("campus");
  });
});

describe("unit lens", () => {
  const PROGRAMS = new Set(["dept:GS1", "div:GS2"]);
  const DEPT_OF = new Map([
    ["div:AA2", "dept:AA1"],
    ["div:BB2", "dept:BB1"],
    ["div:GS2", "dept:GS1"],
  ]);

  const lens = (shown: string[]) => {
    const units = lensUnits(shown, PROGRAMS, DEPT_OF, new Set(["dept:GS1"]));
    return [orcidUnitLens(units, PROGRAMS), units];
  };

  it("one unit on screen: its kind picks the breakdown", () => {
    expect(lens(["div:GS2"])[0]).toBe("program");
    expect(lens(["dept:GS1", "div:GS2"])[0]).toBe("program");
    expect(lens(["center:CC1"])[0]).toBe("center");
    expect(lens(["inst:Cornell"])[0]).toBe("college");
    expect(lens(["college:CVM"])[0]).toBe("college");
    expect(lens(["inst:II1"])[0]).toBe("role");
    expect(lens(["dept:AA1"])[0]).toBe("division");
    // A department's own divisions are in it, not beside it.
    expect(lens(["dept:AA1", "div:AA2"])).toEqual(["division", ["dept:AA1"]]);
    // A division alone is not its whole department.
    expect(lens(["div:AA2"])).toEqual(["unit", ["div:AA2"]]);
    expect(lens([])[0]).toBe("department");
  });

  it("several units: one row each, whatever their kinds", () => {
    for (const shown of [
      ["div:AA2", "div:BB2"],
      ["dept:AA1", "dept:BB1"],
      ["dept:AA1", "div:BB2"],
      ["center:CC1", "center:CC2"],
      ["inst:II1", "inst:II2"],
      ["inst:Cornell", "inst:II1"],
      ["dept:AA1", "center:CC1"],
      ["college:CVM", "dept:AA1"],
    ])
      expect(lens(shown)).toEqual(["unit", shown]);
    // Colleges alone: one row per college.
    expect(lens(["college:CVM", "college:JCB"])[0]).toBe("college");
    expect(lens(["dept:AA1", "div:AA2", "div:BB2"])).toEqual(["unit", ["dept:AA1", "div:BB2"]]);
  });

  it("several programs: one row each, and a school stands for the programs in it", () => {
    const programs = new Set(["dept:GS1", "div:GS2", "div:GS3", "dept:MP1"]);
    const deptOf = new Map([
      ["div:GS2", "dept:GS1"],
      ["div:GS3", "dept:GS1"],
      ["div:MP2", "dept:MP1"],
      ["div:MP3", "dept:MP1"],
    ]);
    const units = (shown: string[]) => lensUnits(shown, programs, deptOf, new Set(["dept:GS1"]));
    expect(units(["div:GS2", "dept:MP1"])).toEqual(["div:GS2", "dept:MP1"]);
    expect(units(["dept:GS1"])).toEqual(["div:GS2", "div:GS3"]);
    expect(units(["dept:GS1", "div:GS2", "div:GS3"])).toEqual(["div:GS2", "div:GS3"]);
    expect(orcidUnitLens(["div:GS2", "div:GS3"], programs)).toBe("unit");
    // The MD-PhD program has divisions too, and is still one program: class years.
    expect(units(["dept:MP1", "div:MP2", "div:MP3"])).toEqual(["dept:MP1"]);
    expect(orcidUnitLens(["dept:MP1"], programs)).toBe("program");
    // Beside a department of faculty it stays one row.
    expect(units(["dept:GS1", "dept:AA1"])).toEqual(["dept:GS1", "dept:AA1"]);
  });

  it("isSuggestionWaiting: a suggestion the queue lists, except beside an email-confirmed iD", () => {
    const at = new Date("2026-01-01T00:00:00Z");
    const p = (orcid: string | null, confirmedAt: Date | null, method: string | null) => ({
      orcid,
      orcidConfirmedAt: confirmedAt,
      orcidConfirmMethod: method,
    });
    expect(isSuggestionWaiting(p(null, null, null), true)).toBe(true);
    expect(isSuggestionWaiting(p(null, null, null), false)).toBe(false);
    expect(isSuggestionWaiting(p("iD-a", null, null), true)).toBe(true);
    expect(isSuggestionWaiting(p("iD-a", at, "librarian"), true)).toBe(true);
    expect(isSuggestionWaiting(p("iD-a", at, "email_verified"), true)).toBe(false);
    // Dismissed (orcid null): the method left on the row no longer matters.
    expect(isSuggestionWaiting(p(null, at, "email_verified"), true)).toBe(true);
  });

  const at = new Date("2026-09-20T00:00:00Z");
  const row = (cwid: string, role: string, over: Partial<ScholarRow> = {}): ScholarRow => ({
    cwid,
    roleCategory: role,
    primaryDepartment: "Dept A",
    orcid: null,
    orcidConfirmedAt: null,
    orcidConfirmMethod: null,
    ...over,
  });
  const ALL_TYPES = parseOrcidCoverageParams({ nih: "all" });
  const fold = (rows: ScholarRow[], lens: OrcidLensInput | null, nih: string[] = []) =>
    buildOrcidCoverage(
      rows,
      nih.map((cwid) => ({ cwid, pi: false })),
      [],
      ALL_TYPES,
      null,
      [],
      [],
      null,
      null,
      lens,
    );
  const ROWS = [
    row("abc0001", "full_time_faculty", { orcid: "iD-1", orcidConfirmedAt: at }),
    row("abc0002", "full_time_faculty"),
    row("abc0003", "postdoc", { primaryDepartment: "Dept B" }),
    row("abc0004", "full_time_faculty", { orcid: "iD-4", orcidConfirmedAt: at, orcidConfirmMethod: "email_verified" }),
  ];
  const SUGGESTED = new Set(["abc0002", "abc0003", "abc0004"]);

  it("division: rows by division, the department-level row for no division, most without an iD first", () => {
    const r = fold(
      ROWS,
      {
        kind: "division",
        keyOf: new Map([
          ["abc0001", "Div X"],
          ["abc0003", "Div Y"],
          ["abc0004", "Div Y"],
        ]),
        suggestions: SUGGESTED,
      },
    );
    expect(r.byDept.map((x) => [x.label, x.key, x.people, x.review])).toEqual([
      ["Div Y", "Div Y", 2, 1],
      ["Department level (no division)", null, 1, 1],
      ["Div X", "Div X", 1, 0],
    ]);
    expect(r.selected).toMatchObject({ people: 4, orcid: 2, suggested: 2 });
    // The people CSV still lists exactly the table's people.
    expect(r.people.length).toBe(r.byDept.reduce((n, x) => n + x.people, 0));
  });

  it("department: groups on primary department as site-wide, plus the lens counts", () => {
    const r = fold(ROWS, { kind: "department", keyOf: new Map(), suggestions: SUGGESTED });
    expect(r.byDept.map((x) => [x.label, x.people, x.suggested])).toEqual([
      ["Dept A", 3, 1],
      ["Dept B", 1, 1],
    ]);
  });

  it("program: class years earliest first, no class year last", () => {
    const r = fold(ROWS, {
      kind: "program",
      keyOf: new Map([
        ["abc0001", "2031"],
        ["abc0002", "2028"],
        ["abc0004", "2031"],
      ]),
      suggestions: SUGGESTED,
    });
    expect(r.byDept.map((x) => [x.label, x.people, x.orcid - x.confirmed])).toEqual([
      ["2028", 1, 0],
      ["2031", 2, 0],
      ["No class year", 1, 0],
    ]);
  });

  it("center: programs by people without an iD, desc; no program for the rest", () => {
    const r = fold(ROWS, {
      kind: "center",
      keyOf: new Map([
        ["abc0001", "P1"],
        ["abc0004", "P1"],
      ]),
      suggestions: SUGGESTED,
    });
    expect(r.byDept.map((x) => [x.label, x.people - x.orcid])).toEqual([
      ["No program", 2],
      ["P1", 0],
    ]);
  });

  it("college: colleges by people without an iD, grad students included", () => {
    const ith = (cwid: string, role: string, orcid = false): ScholarRow => ({
      ...row(cwid, role, { orcid: orcid ? `iD-${cwid}` : null }),
      campus: "ithaca",
    });
    const rows = [
      ith("ab1", "ithaca_faculty"),
      ith("ab2", "ithaca_rte_faculty"),
      ith("ab3", "ithaca_postdoc"),
      ith("ab4", "ithaca_researcher", true),
      ith("ab5", "ithaca_emeritus"),
      ith("ab6", "ithaca_researcher"),
      ith("ab7", "ithaca_student_grad"),
    ];
    const r = fold(rows, {
      kind: "college",
      keyOf: new Map([
        ["ab1", "College A"],
        ["ab2", "College A"],
        ["ab7", "College A"],
        ["ab3", "College B"],
        ["ab4", "College B"],
        ["ab5", "College B"],
      ]),
      suggestions: new Set(),
    });
    expect(r.byDept.map((x) => [x.label, x.campus, x.people - x.orcid])).toEqual([
      ["College A", "ithaca", 3],
      ["College B", "ithaca", 2],
      ["No college on file", "ithaca", 1],
    ]);
    expect(r.people.map((s) => s.cwid)).toContain("ab7");
  });

  it("unit: a person in two units counts in both rows and once in the total; someone in none gets a row", () => {
    const r = fold(ROWS, {
      kind: "unit",
      keyOf: new Map(),
      groups: [
        { value: "div:AA2", label: "Div X", cwids: new Set(["abc0001", "abc0002"]) },
        { value: "center:CC1", label: "Center Q", cwids: new Set(["abc0002", "abc0003"]) },
        { value: "center:CC9", label: "Empty", cwids: new Set() },
      ],
      suggestions: SUGGESTED,
    });
    expect(r.byDept.map((x) => [x.key, x.label, x.people, x.people - x.orcid, x.suggested])).toEqual([
      ["center:CC1", "Center Q", 2, 2, 2],
      ["div:AA2", "Div X", 2, 1, 1],
      [null, "None of these units", 1, 0, 0],
    ]);
    expect(r.selected).toMatchObject({ people: 4, orcid: 2, suggested: 2 });
    expect(r.people).toHaveLength(4);
  });

  it("no lens: rows carry no lens counts (site-wide)", () => {
    const r = fold(ROWS, null);
    for (const x of [...r.byDept, ...r.byRole, r.selected]) {
      expect(x.suggested).toBeUndefined();
      expect(x.ask).toBeUndefined();
    }
  });

  const client = (rows: ScholarRow[]) => {
    const scholarFind = vi.fn(async (args: { select: Record<string, unknown> }) =>
      Object.keys(args.select).length === 1 ? rows.map((r) => ({ cwid: r.cwid })) : rows,
    );
    const fake = {
      scholar: { findMany: scholarFind },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
      orcidOpenAuthorship: { findMany: vi.fn().mockResolvedValue([]) },
      divisionMembership: { findMany: vi.fn().mockResolvedValue([]) },
      centerMembership: {
        findMany: vi.fn().mockResolvedValue([
          { centerCode: "CC1", cwid: "abc0001", programCode: "P1", membershipType: "research", startDate: null, endDate: null, membershipRoleKey: null },
          { centerCode: "CC1", cwid: "abc0002", programCode: "P2", membershipType: "research", startDate: null, endDate: new Date("2000-01-01"), membershipRoleKey: null },
        ]),
      },
      division: { findMany: vi.fn().mockResolvedValue([{ code: "DX", name: "Div X" }]) },
      studentPhdProgram: {
        findMany: vi.fn().mockResolvedValue([
          { cwid: "abc0003", expectedGradYear: 2030 },
          // A faculty member's leftover program row: not a student, no class year.
          { cwid: "abc0001", expectedGradYear: 2015 },
        ]),
      },
    };
    return { db: fake as unknown as OrcidCoverageClient, fake, scholarFind };
  };
  const LROWS = [
    row("abc0001", "full_time_faculty", { divCode: "DX", collegeCode: null }),
    row("abc0002", "full_time_faculty", { divCode: null }),
    row("abc0003", "doctoral_student"),
  ];
  const SCOPE = { all: false as const, unitCodes: ["AA1"], centerCodes: ["CC1"], institutionCodes: [] };

  it("loader: the same unit reads and folds the same for a site-wide viewer as for its own administrator", async () => {
    q.best.mockResolvedValue(new Map([["abc0002", { orcid: "iD-x", band: "strong" }]]));
    const picked = parseOrcidCoverageParams({ unit: "dept:AA1", nih: "all" });
    const site = await loadOrcidCoverage(client(LROWS).db, picked, { all: true }, "division");
    const own = await loadOrcidCoverage(client(LROWS).db, picked, SCOPE, "division");
    expect(site).toEqual(own);
    expect(site.byDept.map((x) => x.label)).toContain("Div X");
  });

  const cu = (cwid: string, role: string, collegeCode: string | null, dept: string | null): ScholarRow => ({
    ...row(cwid, role, { collegeCode, primaryDepartment: dept }),
    campus: "ithaca",
  });

  it("loader: one college breaks down by Cornell department, grad students included", async () => {
    q.best.mockResolvedValue(new Map());
    const rows = [
      cu("cv1", "ithaca_faculty", "CVM", "Clinical Sciences"),
      cu("cv2", "ithaca_postdoc", "CVM", "Clinical Sciences"),
      cu("cv3", "ithaca_faculty", "CVM", "Microbiology"),
      cu("cv4", "ithaca_faculty", "CVM", null),
      cu("cv5", "ithaca_student_grad", "CVM", "Microbiology"),
    ];
    const c = client(rows);
    const r = await loadOrcidCoverage(c.db, { ...ALL_TYPES, units: ["college:CVM"] }, { all: true }, "college");
    expect(c.scholarFind.mock.calls[0][0].select).toMatchObject({ collegeCode: true, campus: true });
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([
      ["Clinical Sciences", 2],
      ["Microbiology", 2],
      ["No department", 1],
    ]);
    expect(r.selected.people).toBe(5);
    expect(r.urgent).toBeNull();
  });

  it("loader: several colleges, one row each; SC Johnson takes in the Johnson Graduate School (GM), Dyson and the Hotel School", async () => {
    q.best.mockResolvedValue(new Map());
    const rows = [
      cu("jb1", "ithaca_faculty", "JCB", "Accounting"),
      cu("jb2", "ithaca_faculty", "AEM", "Dyson"),
      cu("jb3", "ithaca_faculty", "SHA", "Hotel"),
      cu("jb4", "ithaca_faculty", "GM", "Johnson Graduate School"),
      cu("cv1", "ithaca_faculty", "CVM", "Microbiology"),
      cu("nc1", "ithaca_faculty", null, "Library"),
      // Codes that are not colleges: one row together, never the bare code.
      cu("lb1", "ithaca_faculty", "LIBR", "Mann Library"),
      cu("rs1", "ithaca_postdoc", "RSRCH", "Weill Institute"),
    ];
    const r = await loadOrcidCoverage(
      client(rows).db,
      { ...ALL_TYPES, units: ["college:JCB", "college:CVM", "college:OTHER", "college:NONE"] },
      { all: true },
      "college",
    );
    expect(r.byDept.map((x) => [x.label, x.people])).toEqual([
      ["Johnson College of Business", 4],
      ["Other Cornell units", 2],
      ["College of Veterinary Medicine", 1],
      ["No college on file", 1],
    ]);
    // Keyed by the College filter's label, so the page links the row to college:NONE.
    expect(r.byDept.at(-1)?.key).toBe("No college on file");
  });

  it("loader: a college beside other units is its own row, folded, and No college on file is one", async () => {
    q.best.mockResolvedValue(new Map());
    const rows = [
      cu("jb2", "ithaca_faculty", "AEM", "Dyson"),
      cu("nc1", "ithaca_faculty", null, "Library"),
      row("abc0003", "postdoc", { deptCode: "BB1" }),
    ];
    const units = ["college:JCB", "college:NONE", "dept:BB1"];
    const r = await loadOrcidCoverage(
      client(rows).db,
      { ...ALL_TYPES, units },
      { all: true },
      "unit",
      units.map((value) => ({ value, label: value })),
    );
    expect(Object.fromEntries(r.byDept.map((x) => [x.key, x.people]))).toEqual({
      "college:JCB": 1,
      "college:NONE": 1,
      "dept:BB1": 1,
    });
  });

  it("loader: the unit lens's rows are the roster's people for each unit", async () => {
    q.best.mockResolvedValue(new Map());
    const rows = [
      row("abc0001", "full_time_faculty", { divCode: "DX", deptCode: "AA1", primaryOrgCode: "II1" }),
      row("abc0002", "full_time_faculty", { divCode: "DY", deptCode: "AA1", primaryOrgCode: "II1" }),
      row("abc0003", "postdoc", { divCode: null, deptCode: "BB1", primaryOrgCode: "II2" }),
    ];
    const c = client(rows);
    // DX is a manual division with one hand-added member, abc0003.
    c.fake.division.findMany.mockResolvedValue([{ code: "DX", name: "Div X" }]);
    c.fake.divisionMembership.findMany.mockResolvedValue([{ divisionCode: "DX", cwid: "abc0003" }]);
    const units = ["div:DX", "div:DY", "dept:BB1", "inst:II1", "center:CC1"];
    const r = await loadOrcidCoverage(
      c.db,
      { ...ALL_TYPES, units },
      { all: true },
      "unit",
      units.map((value) => ({ value, label: value })),
    );
    expect(c.scholarFind.mock.calls[0][0].select).toMatchObject({
      deptCode: true,
      divCode: true,
      primaryOrgCode: true,
    });
    expect(c.fake.division.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { code: { in: ["DX", "DY"] }, source: "manual" } }),
    );
    // abc0002's center membership has ended (the client's fixture).
    expect(Object.fromEntries(r.byDept.map((x) => [x.key, x.people]))).toEqual({
      "div:DX": 2,
      "div:DY": 1,
      "dept:BB1": 1,
      "inst:II1": 2,
      "center:CC1": 1,
    });
    expect(r.selected.people).toBe(3);
  });

  it("loader: no lens reads without a lens (the CSVs); each lens reads only what it groups on", async () => {
    q.best.mockClear();
    const site = client(LROWS);
    const r0 = await loadOrcidCoverage(site.db, ALL_TYPES, { all: true });
    expect(q.best).not.toHaveBeenCalled();
    expect(r0.selected.ask).toBeUndefined();
    expect(site.scholarFind.mock.calls[0][0].select).not.toHaveProperty("orcidConfirmMethod");

    q.best.mockResolvedValue(new Map([["abc0002", { orcid: "iD-x", band: "strong" }]]));
    const div = client(LROWS);
    const r = await loadOrcidCoverage(div.db, ALL_TYPES, SCOPE, "division");
    expect(div.scholarFind.mock.calls[0][0].select).toMatchObject({ orcidConfirmMethod: true, divCode: true });
    expect(div.scholarFind.mock.calls[0][0].select).not.toHaveProperty("collegeCode");
    expect(div.fake.studentPhdProgram.findMany).not.toHaveBeenCalled();
    // The scope's own center read (the roster rule) runs; the lens's program read does not.
    const memberReads = div.fake.centerMembership.findMany.mock.calls as unknown as [{ select: object }][];
    expect(memberReads.some(([a]) => "programCode" in a.select)).toBe(false);
    expect(r.byDept.map((x) => [x.label, x.people, x.suggested])).toEqual([
      ["Department level (no division)", 2, 1],
      ["Div X", 1, 0],
    ]);

    const prog = client(LROWS);
    const p = await loadOrcidCoverage(prog.db, ALL_TYPES, SCOPE, "program");
    expect(prog.fake.studentPhdProgram.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "student:active" } }),
    );
    expect(prog.fake.division.findMany).not.toHaveBeenCalled();
    expect(p.byDept.map((x) => [x.label, x.people])).toEqual([
      ["2030", 1],
      ["No class year", 2],
    ]);

    const ctr = client(LROWS);
    const c = await loadOrcidCoverage(ctr.db, ALL_TYPES, SCOPE, "center");
    expect(ctr.fake.centerMembership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { centerCode: { in: ["CC1"] } } }),
    );
    // abc0002's membership has ended: no program.
    expect(c.byDept.map((x) => [x.label, x.people])).toEqual([
      ["No program", 2],
      ["P1", 1],
    ]);

    const col = client([
      { ...row("ab1", "ithaca_faculty", { collegeCode: "AEM" }), campus: "ithaca" },
      { ...row("ab2", "ithaca_faculty", { collegeCode: "JCB" }), campus: "ithaca" },
      { ...row("ab3", "ithaca_faculty", { collegeCode: "EN" }), campus: "ithaca" },
    ]);
    const cornell = { all: false as const, unitCodes: [], centerCodes: [], institutionCodes: ["Cornell"] };
    const k = await loadOrcidCoverage(col.db, ALL_TYPES, cornell, "college");
    expect(col.scholarFind.mock.calls[0][0].select).toMatchObject({ collegeCode: true });
    // Dyson folds into the SC Johnson College of Business.
    expect(k.byDept.map((x) => [x.label, x.people])).toEqual([
      ["Johnson College of Business", 2],
      ["College of Engineering", 1],
    ]);
  });

  it("have an iD, ask and review add up to everyone; a competing suggestion stays under have an iD", () => {
    const held = row("abc0005", "postdoc", { orcid: "iD-5", orcidConfirmedAt: at, orcidConfirmMethod: "librarian" });
    const r = fold([...ROWS, held, row("abc0006", "postdoc")], {
      kind: "department",
      keyOf: new Map(),
      suggestions: new Set([...SUGGESTED, "abc0005"]),
      urgent: { group: { kind: "nih" }, cwids: new Set(["abc0001", "abc0003", "abc0006"]) },
    });
    // abc0005 is in the queue but not "to review"; abc0001 is urgent but has an iD.
    expect(r.selected).toMatchObject({ people: 6, orcid: 3, ask: 1, review: 2, suggested: 3, urgent: 2 });
    for (const x of [...r.byRole, ...r.byDept]) expect(x.orcid + x.ask! + x.review!).toBe(x.people);
    expect(r.missing?.map(({ cwid, urgent, review }) => ({ cwid, urgent, review }))).toEqual([
      { cwid: "abc0002", urgent: false, review: true },
      { cwid: "abc0003", urgent: true, review: true },
      { cwid: "abc0006", urgent: true, review: false },
    ]);
  });

  it("the comparison counts WCM outside the selection under the same types and funding, dismissed iDs not held", () => {
    const elsewhere = [
      row("zz1", "postdoc", { orcid: "iD-a" }),
      row("zz2", "postdoc", { orcid: "iD-b" }), // removed that iD
      row("zz3", "postdoc"), // not funded
      row("zz4", "full_time_faculty", { orcid: "iD-c" }), // another type
      row("zz5", "postdoc", { orcid: "iD-d", campus: "ithaca" }),
    ];
    const of = (lens: Partial<OrcidLensInput>) =>
      buildOrcidCoverage(
        ROWS, [], [], { types: ["postdoc"], units: ["dept:AA1"], nih: "federal" },
        new Set(["abc0003", "zz1", "zz2", "zz4", "zz5"]), [], [{ cwid: "zz2", orcid: "iD-b" }], null, null,
        { kind: "division", keyOf: new Map(), suggestions: new Set(), ...lens },
      ).elsewhere;
    expect(of({ elsewhere })).toEqual({ people: 2, orcid: 1 });
    expect(of({})).toBeUndefined();
    expect(of({ elsewhere: [] })).toBeUndefined();
  });

  it("loader: the comparison is everyone outside the unit, only when asked for and only with a unit", async () => {
    q.best.mockResolvedValue(new Map());
    const params = { ...ALL_TYPES, units: ["dept:AA1"] };
    const load = async (p: typeof params, compare: boolean) => {
      const c = client(LROWS);
      c.scholarFind.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        Object.keys(args.select).length === 1 ? [{ cwid: "abc0001" }] : LROWS,
      );
      return loadOrcidCoverage(c.db, p, { all: true }, "division", [], { compare });
    };
    expect((await load(params, true)).elsewhere).toEqual({ people: 2, orcid: 0 });
    expect((await load(params, false)).elsewhere).toBeUndefined();
    expect((await load({ ...params, units: [] }, true)).elsewhere).toBeUndefined();
  });

  it("loader: a unit with people outside the selection is marked, so its count is not linked", async () => {
    q.best.mockResolvedValue(new Map());
    const rows = [row("abc0001", "postdoc", { divCode: "DX" }), row("abc0002", "postdoc", { divCode: "DY" })];
    const c = client(rows);
    c.fake.divisionMembership.findMany.mockResolvedValue([{ divisionCode: "DX", cwid: "abc0009" }]);
    c.scholarFind.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      Object.keys(args.select).length === 1
        ? rows.map((r) => ({ cwid: r.cwid }))
        : [...rows, row("abc0009", "postdoc")],
    );
    const r = await loadOrcidCoverage(
      c.db, { ...ALL_TYPES, units: ["dept:AA1"] }, { all: true }, "division",
      [{ value: "div:DX", label: "Div X" }, { value: "div:DY", label: "Div Y" }],
    );
    expect(r.byDept.map((x) => [x.key, x.people, x.partial ?? false])).toEqual([
      ["div:DX", 1, true],
      ["div:DY", 1, false],
    ]);
  });
});

describe("defaults and names", () => {
  const of = (o: Record<string, number>) =>
    Object.entries(o).flatMap(([t, n]) =>
      Array.from({ length: n }, () => ({ roleCategory: t === "null" ? null : t })),
    );

  it("affiliated and emeritus faculty are left out and named, unless they are most of a unit", () => {
    expect(defaultCoverageTypes(of({ full_time_faculty: 5, postdoc: 1, affiliated_faculty: 2, emeritus: 1 }), true)).toEqual({
      types: ["full_time_faculty", "postdoc"],
      leftOut: [
        { label: "Affiliated faculty", people: 2 },
        { label: "Faculty emeritus", people: 1 },
      ],
    });
    const mostly = of({ full_time_faculty: 2, affiliated_faculty: 3 });
    expect(defaultCoverageTypes(mostly, true)).toEqual({ types: [], leftOut: [] });
    // Site-wide they stay out even when they are the majority.
    expect(defaultCoverageTypes(mostly, false).types).toEqual(["full_time_faculty"]);
    expect(defaultCoverageTypes(of({ postdoc: 2 }), true)).toEqual({ types: [], leftOut: [] });
    expect(defaultCoverageTypes([], true)).toEqual({ types: [], leftOut: [] });
    expect(defaultCoverageTypes(of({ affiliated_faculty: 2 }), false).types).toEqual([]);
  });

  it("the next class is this year's until June ends", () => {
    const years = [2025, 2026, 2027, 2029];
    expect(nextClassYear(years, new Date("2026-06-30T12:00:00Z"))).toBe(2026);
    expect(nextClassYear(years, new Date("2026-07-01T12:00:00Z"))).toBe(2027);
    expect(nextClassYear([2025], new Date("2026-07-01T12:00:00Z"))).toBeNull();
  });

  it("at most ten names: the urgent group first, then class year, then surname", async () => {
    const person = (cwid: string, preferredName: string) => ({
      cwid, preferredName, roleCategory: "doctoral_student", primaryDepartment: "Program P", division: null,
    });
    const people = [
      person("ab1", "Ann Zeta"),
      person("ab2", "Zed Alpha"),
      person("ab3", "Moe Beta"),
      ...Array.from({ length: 10 }, (_, i) => person(`zz${i}`, `Late Yy${i}`)),
    ];
    const db = {
      scholar: {
        findMany: vi.fn(async (a: { where: { cwid: { in: string[] } } }) =>
          people.filter((p) => a.where.cwid.in.includes(p.cwid)),
        ),
      },
      studentPhdProgram: {
        findMany: vi.fn().mockResolvedValue([
          { cwid: "ab1", expectedGradYear: 2027 },
          { cwid: "ab2", expectedGradYear: 2029 },
          { cwid: "ab3", expectedGradYear: 2028 },
        ]),
      },
    } as unknown as Parameters<typeof loadStartWith>[0];
    const missing = people.map((p) => ({
      cwid: p.cwid,
      urgent: p.cwid === "ab1",
      review: p.cwid === "ab2",
      tier: (p.cwid === "ab2" ? "strong" : "none") as OrcidTier,
      sources: p.cwid === "ab2" ? 2 : 0,
      accepted: 0,
    }));
    const r = await loadStartWith(db, { missing }, true);
    expect(r).toHaveLength(10);
    // Evidence first; the urgent group (next class) only breaks ties.
    expect(r.slice(0, 4).map((p) => [p.cwid, p.year, p.urgent, p.review])).toEqual([
      ["ab2", 2029, false, true],
      ["ab1", 2027, true, false],
      ["ab3", 2028, false, false],
      ["zz0", null, false, false],
    ]);
    expect(await loadStartWith(db, { missing: [] })).toEqual([]);
  });
});

// Paul, 12-18: "Start with these" ranks on the queue's evidence.
describe("byEvidence", () => {
  const m = (tier: OrcidTier, sources = 0, accepted = 0, urgent = false) => ({ tier, sources, accepted, urgent });
  it("strong, then more sources, then more accepted articles, then NIH / next class", () => {
    const list = [
      m("none", 0, 0, true),
      m("weak", 1, 9),
      m("strong", 1, 3),
      m("strong", 2, 0),
      m("strong", 1, 3, true),
    ];
    expect([...list].sort(byEvidence)).toEqual([
      m("strong", 2, 0),
      m("strong", 1, 3, true),
      m("strong", 1, 3),
      m("weak", 1, 9),
      m("none", 0, 0, true),
    ]);
  });
});

describe("buildOrcidCoverage missing evidence", () => {
  it("carries tier, sources agreeing on one iD and accepted articles; a unit admin flag is not evidence", () => {
    const r = buildOrcidCoverage(
      [s("a1", "full_time_faculty", "D"), s("a2", "full_time_faculty", "D"), s("a3", "full_time_faculty", "D")],
      [],
      [],
      ALL,
      null,
      [
        cand("a1", "rpm_admin", 4),
        cand("a1", "orcid_works", 2),
        cand("a1", "orcid_name", 0, 0, "iD-b"),
        cand("a3", "unit_admin_flag"),
      ],
      [],
      null,
      null,
      { kind: "department", keyOf: new Map(), suggestions: new Set(["a1"]), urgent: null },
    );
    const by = new Map((r.missing ?? []).map((x) => [x.cwid, x]));
    expect(by.get("a1")).toMatchObject({ tier: "strong", sources: 2, accepted: 4, review: true });
    expect(by.get("a2")).toMatchObject({ tier: "none", sources: 0, accepted: 0 });
    expect(by.get("a3")).toMatchObject({ sources: 0 });
  });
});

describe("loadOrcidCoverage rank types", () => {
  it("counts instructor and lecturer as full-time faculty, in the total and the person-type table", async () => {
    const fake = {
      scholar: {
        findMany: vi.fn().mockResolvedValue([
          s("f1", "full_time_faculty", "D"),
          s("i1", "instructor", "D"),
          s("l1", "lecturer", "D"),
        ]),
      },
      grant: { groupBy: vi.fn().mockResolvedValue([]) },
      personNihProfile: { findMany: vi.fn().mockResolvedValue([]) },
      orcidCandidate: { findMany: vi.fn().mockResolvedValue([]) },
      scholarIdentityLink: { findMany: vi.fn().mockResolvedValue([]) },
      orcidDismissal: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const picked = parseOrcidCoverageParams({ type: "full_time_faculty" });
    const r = await loadOrcidCoverage(fake as unknown as OrcidCoverageClient, picked);
    expect(r.selected.people).toBe(3);
    expect(r.byRole.map((x) => [x.key, x.people])).toEqual([["full_time_faculty", 3]]);
  });
});

describe("whoThisCounts: the page says who it counts (Paul, 12-18)", () => {
  const WCM_DEFAULT = ["doctoral_student", "doctoral_student_md", "fellow", "full_time_faculty", "part_time_faculty", "postdoc"];
  it("names the types in career order, sharing the faculty noun, with where and status", () => {
    expect(whoThisCounts({ types: WCM_DEFAULT, where: null, nih: "all" })).toBe(
      "Full-time and part-time faculty, postdocs, fellows, doctoral students and MD students at Weill Cornell Medicine.",
    );
  });
  it("every type is Everyone; units name themselves; funding narrows the sentence", () => {
    expect(whoThisCounts({ types: [], where: ["Anesthesiology"], nih: "federal" })).toBe(
      "Everyone in Anesthesiology with a current federal award.",
    );
    expect(whoThisCounts({ types: ["any"], where: null, nih: "all", campus: "all" })).toBe(
      "Everyone at Weill Cornell Medicine and Cornell Ithaca.",
    );
    expect(whoThisCounts({ types: [], where: Array.from({ length: 9 }, (_, i) => `U${i}`), nih: "all" })).toBe(
      "Everyone in 9 units.",
    );
  });
  it("Cornell Ithaca: no campus prefix on its own page, no funding", () => {
    expect(
      whoThisCounts({
        types: ["ithaca_faculty", "ithaca_postdoc", "ithaca_researcher", "ithaca_rte_faculty", "ithaca_student_grad"],
        where: null,
        nih: "current",
        campus: "ithaca",
      }),
    ).toBe("Faculty, RTE faculty, postdocs, research staff and graduate students at Cornell Ithaca.");
    expect(whoThisCounts({ types: ["full_time_faculty", "ithaca_faculty"], where: null, nih: "all", campus: "all" })).toBe(
      "Full-time faculty and Cornell Ithaca faculty at Weill Cornell Medicine and Cornell Ithaca.",
    );
  });
});
