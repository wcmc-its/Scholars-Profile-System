/**
 * `lib/api/coi-office.ts` — the Suggestions grouping (one row per scholar +
 * company key, papers as evidence), the status precedence inside a group, the
 * Overview aggregation, and the SQL each loader sends (grouped and paged in
 * the database). Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

import {
  buildSuggestionGroups,
  foldAges,
  foldOpenCounts,
  foldOutcomes,
  loadCoiOverview,
  loadCoiSuggestions,
  sqlBool,
  suggestionOrderSql,
  suggestionWhereSql,
  type CoiEvidenceRow,
} from "@/lib/api/coi-office";
import { DEFAULT_SUGGESTION_PARAMS } from "@/lib/edit/coi-office-params";
import type { Prisma } from "@/lib/generated/prisma/client";

const NOW = new Date("2026-12-01T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function row(over: Partial<CoiEvidenceRow> = {}): CoiEvidenceRow {
  return {
    id: over.id ?? `id-${Math.random().toString(36).slice(2)}`,
    cwid: "zz0001",
    pmid: "100001",
    entity: "Examplecorp Inc.",
    normalizedEntity: "examplecorp",
    canonicalEntity: "Examplecorp",
    tier: "High",
    attribution: "scholar",
    sourceSentence: "Dr. Q reports consulting fees from Examplecorp Inc.",
    status: "new",
    feedbackReason: null,
    nearestDisclosedEntity: null,
    nearestDisclosedScore: null,
    openedAt: daysAgo(10),
    firstSeenAt: daysAgo(10),
    title: "A synthetic paper",
    year: 2025,
    pubDate: new Date("2025-03-04T00:00:00Z"),
    ...over,
  };
}

const WHO = new Map([
  [
    "zz0001",
    { name: "Test Scholar One", title: "Professor of Testing", dept: "Department of Examples" },
  ],
  ["zz0002", { name: "Test Scholar Two", title: null, dept: null }],
]);

describe("buildSuggestionGroups", () => {
  it("two papers, same scholar and company → one row with two papers, newest first", () => {
    const groups = buildSuggestionGroups(
      [
        row({ id: "a", pmid: "100001", year: 2021 }),
        row({ id: "b", pmid: "100002", year: 2024, entity: "EXAMPLECORP" }),
      ],
      WHO,
      NOW,
    );
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.evidence.map((e) => e.pmid)).toEqual(["100002", "100001"]);
    expect(g.scholarName).toBe("Test Scholar One");
    expect(g.entities).toEqual(["Examplecorp Inc.", "EXAMPLECORP"]);
    expect(g.canonicalEntity).toBe("Examplecorp");
    expect(g.companyKey).toBe("Examplecorp");
  });

  it("a NULL canonical entity falls back to the normalized entity as the key", () => {
    const groups = buildSuggestionGroups(
      [
        row({
          id: "a",
          pmid: "1",
          canonicalEntity: null,
          normalizedEntity: "othercorp",
          entity: "Othercorp",
        }),
        row({
          id: "b",
          pmid: "2",
          canonicalEntity: null,
          normalizedEntity: "othercorp",
          entity: "OtherCorp LLC",
        }),
        row({
          id: "c",
          pmid: "3",
          canonicalEntity: null,
          normalizedEntity: "thirdco",
          entity: "Thirdco",
        }),
      ],
      WHO,
      NOW,
    );
    expect(groups.map((g) => [g.companyKey, g.evidence.length])).toEqual([
      ["othercorp", 2],
      ["thirdco", 1],
    ]);
    expect(groups[0].canonicalEntity).toBeNull();
  });

  it("hasDisclosures comes from the scholar display; unknown counts as yes (no badge)", () => {
    const who = new Map([
      ["zz0001", { name: "Test Scholar One", title: null, dept: null, hasDisclosures: false }],
    ]);
    const groups = buildSuggestionGroups(
      [row({ id: "a" }), row({ id: "b", cwid: "zz0002" })],
      who,
      NOW,
    );
    expect(groups.map((g) => g.hasDisclosures)).toEqual([false, true]);
  });

  it("separates scholars and companies", () => {
    const groups = buildSuggestionGroups(
      [
        row({ id: "a" }),
        row({ id: "b", cwid: "zz0002" }),
        row({ id: "c", canonicalEntity: "Anotherco" }),
      ],
      WHO,
      NOW,
    );
    expect(groups).toHaveLength(3);
    expect(groups[1].scholarName).toBe("Test Scholar Two");
  });

  it("mixed statuses show the most actionable; tier is the max; reasons are listed", () => {
    const [g] = buildSuggestionGroups(
      [
        row({ id: "a", pmid: "1", status: "resolved", tier: "Medium" }),
        row({ id: "b", pmid: "2", status: "dismissed", feedbackReason: "invalid", tier: "High" }),
        row({
          id: "c",
          pmid: "3",
          status: "acknowledged",
          feedbackReason: "will_disclose",
          tier: "Medium",
        }),
      ],
      WHO,
      NOW,
    );
    expect(g.status).toBe("acknowledged");
    expect(g.tier).toBe("High");
    expect(g.feedbackReasons.sort()).toEqual(["invalid", "will_disclose"]);
    expect(g.daysOpen).toBeNull(); // nothing open
  });

  it("days open counts the oldest OPEN paper, preferring opened_at over first_seen_at", () => {
    const [g] = buildSuggestionGroups(
      [
        row({
          id: "a",
          pmid: "1",
          status: "new",
          openedAt: daysAgo(40),
          firstSeenAt: daysAgo(400),
        }),
        row({ id: "b", pmid: "2", status: "new", openedAt: null, firstSeenAt: daysAgo(100) }),
        row({ id: "c", pmid: "3", status: "resolved", openedAt: null, firstSeenAt: daysAgo(900) }),
      ],
      WHO,
      NOW,
    );
    expect(g.status).toBe("new");
    expect(g.daysOpen).toBe(100);
  });

  it("nearest disclosed is the highest-scoring paper's; attribution is scholar if any paper is", () => {
    const [g] = buildSuggestionGroups(
      [
        row({
          id: "a",
          pmid: "1",
          attribution: "unattributed",
          nearestDisclosedEntity: "Low",
          nearestDisclosedScore: 0.4,
        }),
        row({
          id: "b",
          pmid: "2",
          attribution: "scholar",
          nearestDisclosedEntity: "High",
          nearestDisclosedScore: 0.7,
        }),
      ],
      WHO,
      NOW,
    );
    expect(g.nearestDisclosedEntity).toBe("High");
    expect(g.nearestDisclosedScore).toBe(0.7);
    expect(g.attribution).toBe("scholar");
  });
});

describe("foldOutcomes / foldAges / sqlBool", () => {
  it("splits dismissed by reason and resolved by cause", () => {
    const o = foldOutcomes([
      {
        status: "acknowledged",
        feedbackReason: "will_disclose",
        resolvedByDisclosure: null,
        rows: 3,
      },
      { status: "dismissed", feedbackReason: "historical", resolvedByDisclosure: null, rows: 4 },
      { status: "dismissed", feedbackReason: "invalid", resolvedByDisclosure: null, rows: 5 },
      { status: "dismissed", feedbackReason: null, resolvedByDisclosure: null, rows: 6 },
      { status: "dismissed", feedbackReason: "weird", resolvedByDisclosure: null, rows: 1 },
      { status: "resolved", feedbackReason: null, resolvedByDisclosure: true, rows: 7 },
      { status: "resolved", feedbackReason: null, resolvedByDisclosure: false, rows: 8 },
      { status: "resolved", feedbackReason: null, resolvedByDisclosure: null, rows: 9 },
      { status: "resolved", feedbackReason: null, resolvedByDisclosure: null, rows: 1 },
    ]);
    expect(o).toEqual({
      acknowledged: 3,
      dismissed: { historical: 4, invalid: 5, none: 6, other: 1 },
      resolved: { disclosure: 7, other: 8, unknown: 10 },
    });
  });

  it("fills every age bucket in order, zero where missing", () => {
    expect(
      foldAges([
        { bucket: "gt365", rows: 5, pairs: 2 },
        { bucket: "0-30", rows: 1, pairs: 1 },
      ]),
    ).toEqual([
      { bucket: "0-30", rows: 1, pairs: 1 },
      { bucket: "31-90", rows: 0, pairs: 0 },
      { bucket: "91-365", rows: 0, pairs: 0 },
      { bucket: "gt365", rows: 5, pairs: 2 },
    ]);
  });

  it("reads MySQL booleans", () => {
    expect(sqlBool(null)).toBeNull();
    expect(sqlBool(1)).toBe(true);
    expect(sqlBool(BigInt(0))).toBe(false);
    expect(sqlBool(true)).toBe(true);
  });
});

/** A fake `$queryRaw` dispatching on the SQL text. */
function fakeClient(dispatch: (sql: string, values: unknown[]) => unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const $queryRaw = vi.fn(async (q: Prisma.Sql) => {
    calls.push({ sql: q.sql, values: q.values });
    return dispatch(q.sql, q.values);
  });
  return { client: { $queryRaw } as never, calls };
}

describe("foldOpenCounts", () => {
  it("Medium = open − High; Medium and any-tier pairs are not counted", () => {
    const r = foldOpenCounts({
      scholarsAny: BigInt(11),
      rowsAny: "44",
      scholarsHigh: BigInt(4),
      rowsHigh: "14",
      pairsHigh: "6",
      scholarsMedium: "9",
      scholarsHighNoDisc: BigInt(2),
      rowsHighNoDisc: "5",
      pairsHighNoDisc: "3",
    });
    expect(r.open).toEqual({
      High: { rows: 14, pairs: 6, scholars: 4 },
      Medium: { rows: 30, pairs: null, scholars: 9 },
      any: { rows: 44, pairs: null, scholars: 11 },
    });
    expect(r.noDisclosures).toEqual({ rows: 5, pairs: 3, scholars: 2 });
  });

  it("no open rows: SUMs come back NULL, every count is zero", () => {
    const r = foldOpenCounts({
      scholarsAny: BigInt(0),
      rowsAny: null,
      scholarsHigh: BigInt(0),
      rowsHigh: null,
      pairsHigh: null,
      scholarsMedium: null,
      scholarsHighNoDisc: BigInt(0),
      rowsHighNoDisc: null,
      pairsHighNoDisc: null,
    });
    expect(r.open.High).toEqual({ rows: 0, pairs: 0, scholars: 0 });
    expect(r.open.Medium).toEqual({ rows: 0, pairs: null, scholars: 0 });
    expect(r.noDisclosures).toEqual({ rows: 0, pairs: 0, scholars: 0 });
    expect(foldOpenCounts(undefined).open.any).toEqual({ rows: 0, pairs: null, scholars: 0 });
  });
});

describe("loadCoiOverview", () => {
  function overviewClient() {
    return fakeClient((sql) => {
      if (sql.includes("AS scholarsAny")) {
        return [
          {
            scholarsAny: BigInt(11),
            rowsAny: "44",
            scholarsHigh: BigInt(4),
            rowsHigh: "14",
            pairsHigh: "6",
            scholarsMedium: "9",
            scholarsHighNoDisc: BigInt(2),
            rowsHighNoDisc: "5",
            pairsHighNoDisc: "3",
          },
        ];
      }
      if (sql.includes("GROUP BY c.status")) {
        return [
          { status: "dismissed", reason: "invalid", byDisclosure: null, n: BigInt(2) },
          { status: "resolved", reason: null, byDisclosure: 1, n: BigInt(5) },
        ];
      }
      if (sql.includes("GROUP BY s.dept_code")) {
        return [
          {
            code: "D1",
            name: "Department of Examples",
            n: BigInt(9),
            pairs: BigInt(4),
            scholars: BigInt(3),
          },
        ];
      }
      if (sql.includes("GROUP BY t.bucket"))
        return [{ bucket: "31-90", n: BigInt(14), pairs: BigInt(6) }];
      throw new Error(`unexpected SQL: ${sql}`);
    });
  }

  it("assembles tier counts, no-disclosures, outcomes, departments and ages", async () => {
    const { client, calls } = overviewClient();
    const o = await loadCoiOverview(client, NOW);
    expect(o.open).toEqual({
      High: { rows: 14, pairs: 6, scholars: 4 },
      Medium: { rows: 30, pairs: null, scholars: 9 },
      any: { rows: 44, pairs: null, scholars: 11 },
    });
    expect(o.noDisclosures).toEqual({ rows: 5, pairs: 3, scholars: 2 });
    expect(o.outcomes.dismissed.invalid).toBe(2);
    expect(o.outcomes.resolved.disclosure).toBe(5);
    expect(o.departments).toEqual([
      { code: "D1", name: "Department of Examples", rows: 9, pairs: 4, scholars: 3 },
    ]);
    expect(o.ages.find((a) => a.bucket === "31-90")).toEqual({
      bucket: "31-90",
      rows: 14,
      pairs: 6,
    });
    expect(calls).toHaveLength(4);
    // Every read is scoped to live WCM scholars without students & alumni.
    for (const c of calls) {
      expect(c.sql).toContain("s.deleted_at IS NULL");
      expect(c.sql).toContain("s.role_category NOT IN");
      expect(c.values).toEqual(expect.arrayContaining(["doctoral_student", "affiliate_alumni"]));
    }
  });

  it("never groups every open paper by company: only High rows are read for pairs", async () => {
    const { client, calls } = overviewClient();
    await loadCoiOverview(client, NOW);
    const open = calls.find((c) => c.sql.includes("AS scholarsAny"))!.sql;
    // No per-tier grouping over all open rows (the 7-8 s shape).
    expect(open).not.toContain("GROUP BY c.tier");
    // The per-scholar open total reads cwid + status only (index-only).
    expect(open).toMatch(
      /SELECT c\.cwid AS cwid, COUNT\(\*\) AS n\s+FROM coi_gap_candidate c JOIN scholar s/,
    );
    // Pairs come from the High rows alone, distinct company key per scholar.
    expect(open).toMatch(
      /COUNT\(DISTINCT c\.company_key\) AS pairs\s+FROM coi_gap_candidate c\s+WHERE c\.status = 'new' AND c\.tier = 'High'/,
    );
    // No disclosures on file = no coi_activity row for the scholar at all.
    expect(open).toContain(
      "LEFT JOIN (SELECT DISTINCT cwid FROM coi_activity) a ON a.cwid = t.cwid",
    );
    // The department read starts from the open High rows, not every scholar.
    const dept = calls.find((c) => c.sql.includes("GROUP BY s.dept_code"))!.sql;
    expect(dept).toContain("SELECT STRAIGHT_JOIN");
    // ...and STRAIGHT_JOIN keeps that order: candidates first, then scholar.
    expect(dept).toMatch(/SELECT STRAIGHT_JOIN[\s\S]*?FROM coi_gap_candidate c\s+JOIN scholar s/);
    expect(dept).not.toMatch(/FROM scholar s/);
    // The outcome read starts from the closed candidate rows too.
    const outcomes = calls.find((c) => c.sql.includes("WHERE c.status <> 'new'"))!.sql;
    expect(outcomes).toContain("FROM coi_gap_candidate c STRAIGHT_JOIN scholar s");
  });
});

describe("suggestion SQL", () => {
  it("the default where is open + High, students & alumni out", () => {
    const w = suggestionWhereSql(DEFAULT_SUGGESTION_PARAMS, NOW);
    expect(w.sql).toContain("c.tier = ?");
    expect(w.sql).toContain("c.status = ?");
    expect(w.values).toEqual(expect.arrayContaining(["High", "new", "doctoral_student"]));
  });

  it("binds every filter (never interpolates user text) and escapes LIKE wildcards", () => {
    const w = suggestionWhereSql(
      {
        ...DEFAULT_SUGGESTION_PARAMS,
        tier: "all",
        status: "all",
        company: "50%_off'",
        yearFrom: 2020,
        yearTo: 2022,
        leadership: true,
        unitValues: ["dept:D1"],
        includeStudents: true,
      },
      NOW,
    );
    expect(w.sql).not.toContain("50%");
    expect(w.values).toContain("%50\\%\\_off'%");
    expect(w.values).toEqual(expect.arrayContaining([2020, 2022, "D1"]));
    expect(w.sql).toContain("s.roster_leadership_tier < ?");
    expect(w.sql).not.toContain("c.tier = ?");
    expect(w.sql).not.toContain("role_category NOT IN");
  });

  it("reason none, resolved cause and age bucket", () => {
    const w = suggestionWhereSql(
      {
        ...DEFAULT_SUGGESTION_PARAMS,
        status: "all",
        reason: "none",
        resolvedBy: "disclosure",
        age: "gt365",
      },
      NOW,
    );
    expect(w.sql).toContain("c.feedback_reason IS NULL");
    expect(w.sql).toContain("c.resolved_by_disclosure = TRUE");
    expect(w.sql).toContain("TIMESTAMPDIFF(DAY, COALESCE(c.opened_at, c.first_seen_at)");
    expect(w.sql).toContain("c.status = 'new'");
  });

  it("disclosures none / some is an anti-join / semi-join on coi_activity(cwid)", () => {
    const has = "EXISTS (SELECT 1 FROM coi_activity a WHERE a.cwid = c.cwid)";
    const none = suggestionWhereSql({ ...DEFAULT_SUGGESTION_PARAMS, disclosures: "none" }, NOW);
    expect(none.sql).toContain(`NOT ${has}`);
    const some = suggestionWhereSql({ ...DEFAULT_SUGGESTION_PARAMS, disclosures: "some" }, NOW);
    expect(some.sql).toContain(has);
    expect(some.sql).not.toContain(`NOT ${has}`);
    expect(suggestionWhereSql(DEFAULT_SUGGESTION_PARAMS, NOW).sql).not.toContain("coi_activity");
  });

  it("days open inverts the date order; NULLs always sort last", () => {
    expect(suggestionOrderSql("days", "desc").sql).toContain("g.oldestOpenAt ASC");
    expect(suggestionOrderSql("days", "asc").sql).toContain("g.oldestOpenAt DESC");
    const newest = suggestionOrderSql("newest", "desc").sql;
    expect(newest).toContain("(g.newestYear IS NULL) ASC, g.newestYear DESC");
    expect(newest).toContain("g.newestDate DESC");
  });
});

describe("loadCoiSuggestions", () => {
  it("groups and pages in the database, then folds the page's papers in the page's order", async () => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("SELECT COUNT(*) AS n FROM (")) return [{ n: BigInt(120) }];
      if (sql.includes("FROM coi_activity a WHERE a.cwid IN")) return [{ cwid: "zz0001" }];
      if (sql.includes("SELECT g.* FROM (")) {
        return [
          {
            cwid: "zz0002",
            companyKey: "othercorp",
            scholarName: "Test Scholar Two",
            scholarTitle: null,
            deptName: null,
            papers: BigInt(1),
          },
          {
            cwid: "zz0001",
            companyKey: "Examplecorp",
            scholarName: "Test Scholar One",
            scholarTitle: "Professor",
            deptName: "Dept",
            papers: BigInt(2),
          },
        ];
      }
      return [
        {
          id: "a",
          cwid: "zz0001",
          pmid: "1",
          entity: "Examplecorp",
          normalized_entity: "examplecorp",
          canonical_entity: "Examplecorp",
          tier: "High",
          attribution: "scholar",
          source_sentence: "s1",
          status: "new",
          feedback_reason: null,
          nearest_disclosed_entity: null,
          nearest_disclosed_score: null,
          opened_at: daysAgo(5),
          first_seen_at: daysAgo(5),
          title: "T1",
          year: 2024,
          date_added_to_entrez: null,
          page_idx: 1,
        },
        {
          id: "b",
          cwid: "zz0001",
          pmid: "2",
          entity: "Examplecorp",
          normalized_entity: "examplecorp",
          canonical_entity: "Examplecorp",
          tier: "High",
          attribution: "scholar",
          source_sentence: "s2",
          status: "new",
          feedback_reason: null,
          nearest_disclosed_entity: "Exampl Co",
          nearest_disclosed_score: "0.610",
          opened_at: daysAgo(9),
          first_seen_at: daysAgo(9),
          title: "T2",
          year: 2023,
          date_added_to_entrez: null,
          page_idx: 1,
        },
        // Matched to no page key (the SQL would not return it): dropped.
        {
          id: "c",
          cwid: "zz0001",
          pmid: "3",
          entity: "Offpage",
          normalized_entity: "offpage",
          canonical_entity: null,
          tier: "High",
          attribution: "scholar",
          source_sentence: "s3",
          status: "new",
          feedback_reason: null,
          nearest_disclosed_entity: null,
          nearest_disclosed_score: null,
          opened_at: daysAgo(1),
          first_seen_at: daysAgo(1),
          title: "T3",
          year: 2022,
          date_added_to_entrez: null,
          page_idx: null,
        },
        {
          id: "d",
          cwid: "zz0002",
          pmid: "4",
          entity: "Othercorp",
          normalized_entity: "othercorp",
          canonical_entity: null,
          tier: "High",
          attribution: "scholar",
          source_sentence: "s4",
          status: "new",
          feedback_reason: null,
          nearest_disclosed_entity: null,
          nearest_disclosed_score: null,
          opened_at: daysAgo(2),
          first_seen_at: daysAgo(2),
          title: "T4",
          year: 2025,
          date_added_to_entrez: null,
          page_idx: 0,
        },
      ];
    });
    const r = await loadCoiSuggestions(client, { ...DEFAULT_SUGGESTION_PARAMS, page: 2 }, NOW, 50);
    expect(r.total).toBe(120);
    expect(r.totalPages).toBe(3);
    expect(r.page).toBe(2);
    expect(r.groups.map((g) => [g.cwid, g.companyKey, g.evidence.length])).toEqual([
      ["zz0002", "othercorp", 1],
      ["zz0001", "Examplecorp", 2],
    ]);
    expect(r.groups[1].nearestDisclosedScore).toBe(0.61);
    expect(r.groups[1].daysOpen).toBe(9);
    // Disclosures on file, read for the page's scholars only.
    expect(r.groups.map((g) => [g.cwid, g.hasDisclosures])).toEqual([
      ["zz0002", false],
      ["zz0001", true],
    ]);
    const disc = calls.find((c) => c.sql.includes("FROM coi_activity a WHERE a.cwid IN"))!;
    expect(disc.sql).toContain("SELECT DISTINCT a.cwid AS cwid");
    expect([...disc.values].sort()).toEqual(["zz0001", "zz0002"]);

    const grouped = calls.find((c) => c.sql.includes("SELECT g.* FROM ("))!;
    expect(grouped.sql).toContain("GROUP BY c.cwid, c.company_key");
    // No company filter: MySQL picks the join order.
    expect(grouped.sql).toContain("FROM coi_gap_candidate c\n  JOIN scholar s");
    expect(grouped.sql).toMatch(/LIMIT \? OFFSET \?/);
    expect(grouped.values.slice(-2)).toEqual([50, 50]);
    const detail = calls.at(-1)!;
    expect(detail.values).toEqual(expect.arrayContaining(["zz0002", "zz0001"]));
  });

  it("keeps every paper SQL grouped together when the keys differ only in case", async () => {
    // Paper A has canonical "Examplecorp"; paper B has no canonical and the
    // normalized "examplecorp". Under the column collation they are one GROUP
    // BY group (COUNT 2) and SQL returns the key "Examplecorp"; the papers read
    // matches both to that key, so the row keeps both papers.
    const paper = (id: string, canonical: string | null) => ({
      id,
      cwid: "zz0001",
      pmid: id === "a" ? "11" : "12",
      entity: id === "a" ? "Examplecorp Inc." : "Examplecorp Pharmaceuticals",
      normalized_entity: "examplecorp",
      canonical_entity: canonical,
      tier: "High",
      attribution: "scholar",
      source_sentence: `sentence ${id}`,
      status: "new",
      feedback_reason: null,
      nearest_disclosed_entity: null,
      nearest_disclosed_score: null,
      opened_at: daysAgo(id === "a" ? 3 : 40),
      first_seen_at: daysAgo(40),
      title: `T-${id}`,
      year: 2024,
      date_added_to_entrez: new Date("2024-05-01T00:00:00Z"),
      page_idx: BigInt(0),
    });
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("SELECT COUNT(*) AS n FROM (")) return [{ n: BigInt(1) }];
      if (sql.includes("SELECT g.* FROM (")) {
        return [
          {
            cwid: "zz0001",
            companyKey: "Examplecorp",
            scholarName: "Test Scholar One",
            scholarTitle: null,
            deptName: null,
            papers: BigInt(2),
          },
        ];
      }
      return [paper("a", "Examplecorp"), paper("b", null)];
    });
    const r = await loadCoiSuggestions(client, DEFAULT_SUGGESTION_PARAMS, NOW, 50);
    expect(r.groups).toHaveLength(1);
    const [g] = r.groups;
    expect(g.companyKey).toBe("Examplecorp");
    expect(g.evidence.map((e) => e.id).sort()).toEqual(["a", "b"]);
    expect(g.entities).toEqual(
      expect.arrayContaining(["Examplecorp Inc.", "Examplecorp Pharmaceuticals"]),
    );
    expect(g.daysOpen).toBe(40);

    // The papers read matches papers to page keys in SQL (column collation):
    // a join to the page's key list, which says which page group each paper
    // belongs to. No per-key OR / CASE over every paper.
    const detail = calls.at(-1)!;
    expect(detail.sql).toContain("m.idx AS page_idx");
    expect(detail.sql).toContain("SELECT ? AS cwid, ? AS k, ? AS idx");
    expect(detail.sql).toMatch(
      /JOIN \(SELECT \? AS cwid[\s\S]*\) m\s+ON c\.cwid = m\.cwid COLLATE utf8mb4_unicode_ci\s+AND c\.company_key = m\.k COLLATE utf8mb4_unicode_ci/,
    );
    expect(detail.sql).not.toContain("CASE WHEN c.cwid");
    // The page's scholars, repeated as a range hint on c.
    expect(detail.sql).toMatch(/AND c\.cwid IN \(\?\)\s*$/);
    expect(detail.values.slice(0, 3)).toEqual(["zz0001", "Examplecorp", 0]);
  });

  it("buildSuggestionGroups groups by the SQL page key over the exact strings", () => {
    const groups = buildSuggestionGroups(
      [
        row({ id: "a", canonicalEntity: "Examplecorp", pageKey: "Examplecorp" }),
        row({
          id: "b",
          pmid: "100002",
          canonicalEntity: null,
          normalizedEntity: "examplecorp",
          pageKey: "Examplecorp",
        }),
      ],
      WHO,
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].evidence).toHaveLength(2);
  });

  it("returns nothing without reading rows when no group matches", async () => {
    const { client, calls } = fakeClient(() => [{ n: BigInt(0) }]);
    const r = await loadCoiSuggestions(client, DEFAULT_SUGGESTION_PARAMS, NOW);
    expect(r).toEqual({ groups: [], total: 0, page: 1, totalPages: 1 });
    expect(calls).toHaveLength(1);
  });

  it("clamps a page past the end to the last page", async () => {
    const { client, calls } = fakeClient((sql) =>
      sql.includes("COUNT(*) AS n FROM (") ? [{ n: BigInt(3) }] : [],
    );
    const r = await loadCoiSuggestions(client, { ...DEFAULT_SUGGESTION_PARAMS, page: 9 }, NOW, 50);
    expect(r.page).toBe(1);
    expect(calls[1].values.slice(-2)).toEqual([50, 0]);
  });
});
