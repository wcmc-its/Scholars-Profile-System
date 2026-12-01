/**
 * `lib/api/coi-office-companies.ts` — the Companies tab and company page:
 * disclosures keyed through the pipeline's canonicalizer (with the
 * `normalizeEntity` fallback, HTML entities decoded, trailing spaces trimmed),
 * the merge with the suggestion-side aggregate, the sort allowlist, paging,
 * and the SQL each loader sends. Synthetic data only: the canonical sponsor
 * lookup is replaced by a synthetic one.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sponsor-canonicalize", () => ({
  // Synthetic lookup: every spelling of Examplecorp (and its subsidiary
  // Samplegen) is the canonical "Examplecorp"; nothing else is known.
  canonicalizeSponsor: (raw: string | null | undefined) => {
    const t = (raw ?? "").trim().toLowerCase();
    return /^(examplecorp|samplegen)( holdings)?(,? inc\.?)?$/.test(t) ? "Examplecorp" : null;
  },
}));

import {
  applyCompanyDetail,
  buildCompanyHeader,
  companyAggregateSql,
  disclosureCompanyKey,
  disclosuresFor,
  foldCompanyKey,
  groupDisclosures,
  keyDisclosures,
  loadCoiCompanies,
  mergeCompanies,
  sortCompanies,
  type CoiCompanyRow,
  type CompanyAggRow,
} from "@/lib/api/coi-office-companies";
import { suggestionWhereSql } from "@/lib/api/coi-office";
import {
  COMPANY_SORTS,
  DEFAULT_COMPANY_PARAMS,
  DEFAULT_SUGGESTION_PARAMS,
  type CoiCompanyParams,
} from "@/lib/edit/coi-office-params";
import type { Prisma } from "@/lib/generated/prisma/client";

function fakeClient(dispatch: (sql: string, values: unknown[]) => unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const $queryRaw = vi.fn(async (q: Prisma.Sql) => {
    calls.push({ sql: q.sql, values: q.values });
    return dispatch(q.sql, q.values);
  });
  return { client: { $queryRaw } as never, calls };
}

function act(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `a-${Math.random().toString(36).slice(2)}`,
    cwid: "zz0001",
    entity: "Examplecorp",
    activity_type: "Consulting",
    activity_group: "Consulting",
    value: "0-$4,999",
    activity_relates_to: "Self",
    preferred_name: "Test Scholar One",
    dept_name: "Department of Examples",
    ...over,
  };
}

describe("disclosureCompanyKey — the pipeline's key for a disclosed company", () => {
  it("goes through the canonicalizer first", () => {
    expect(disclosureCompanyKey("Samplegen Holdings, Inc.")).toBe("Examplecorp");
  });

  it("trailing spaces don't change the key", () => {
    expect(disclosureCompanyKey("Examplecorp   ")).toBe("Examplecorp");
    expect(disclosureCompanyKey("Widgetworks Therapeutics ")).toBe(
      disclosureCompanyKey("Widgetworks Therapeutics"),
    );
  });

  it("falls back to normalizeEntity, after decoding HTML entities", () => {
    // `&amp;` decoded to `&` first, so it keys like the paper's "&".
    expect(disclosureCompanyKey("Foo &amp; Bar Labs LLC ")).toBe("foo and bar labs");
    expect(disclosureCompanyKey("Foo &amp; Bar Labs LLC ")).toBe(
      disclosureCompanyKey("Foo & Bar Labs LLC"),
    );
    expect(disclosureCompanyKey("Foo &amp; Bar")).not.toContain("amp");
  });

  it("is null for a blank or punctuation-only company", () => {
    expect(disclosureCompanyKey(null)).toBeNull();
    expect(disclosureCompanyKey("   ")).toBeNull();
    expect(disclosureCompanyKey(" -- ")).toBeNull();
  });

  it("folds keys as the column collation compares them", () => {
    expect(foldCompanyKey(" ÉXAMPLECORP ")).toBe(foldCompanyKey("examplecorp"));
  });
});

describe("keyDisclosures / groupDisclosures", () => {
  it("keeps Self (or unset) rows with a company, decoded and keyed", () => {
    const rows = keyDisclosures([
      act({ id: "1", entity: "Examplecorp " }),
      act({ id: "2", entity: "Foo &amp; Bar Labs", activity_relates_to: null }),
      act({ id: "3", entity: "Examplecorp", activity_relates_to: "Spouse" }),
      act({ id: "4", entity: "  " }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["1", "2"]);
    expect(rows[1].entity).toBe("Foo & Bar Labs");
    expect(rows[1].companyKey).toBe("foo and bar labs");
    expect(rows[0]).toMatchObject({ scholarName: "Test Scholar One", companyKey: "Examplecorp" });
  });

  it("groups by folded key, counting distinct scholars, most common spelling first", () => {
    const g = groupDisclosures(
      keyDisclosures([
        act({ cwid: "zz0001", entity: "Examplecorp" }),
        act({ cwid: "zz0001", entity: "Samplegen" }),
        act({ cwid: "zz0002", entity: "Samplegen Inc." }),
        act({ cwid: "zz0003", entity: "Samplegen" }),
      ]),
    );
    const e = g.get(foldCompanyKey("Examplecorp"))!;
    expect(e.cwids.size).toBe(3);
    expect(e.canonical).toBe(true);
    expect(e.variants[0]).toBe("Samplegen");
  });

  it("disclosuresFor matches the company key folded", () => {
    const all = keyDisclosures([
      act({ id: "1", entity: "Foo &amp; Bar Labs" }),
      act({ id: "2", entity: "Examplecorp" }),
    ]);
    expect(disclosuresFor(all, "FOO AND BAR LABS").map((d) => d.id)).toEqual(["1"]);
  });
});

function agg(over: Partial<CompanyAggRow> & { companyKey: string }): CompanyAggRow {
  return { undisclosed: 1, highRows: 1, highPairs: 1, mediumRows: 0, ...over };
}

const P: CoiCompanyParams = DEFAULT_COMPANY_PARAMS;

describe("mergeCompanies", () => {
  const disclosed = groupDisclosures(
    keyDisclosures([
      act({ cwid: "zz0001", entity: "Samplegen" }),
      act({ cwid: "zz0002", entity: "Examplecorp " }),
      act({ cwid: "zz0003", entity: "Quietco &amp; Sons" }),
    ]),
  );

  it("joins the disclosure count to the aggregate's key, across case", () => {
    const rows = mergeCompanies(
      [agg({ companyKey: "EXAMPLECORP", undisclosed: BigInt(4), highRows: "9" })],
      disclosed,
      P,
      false,
    );
    const ex = rows.find((r) => r.companyKey === "EXAMPLECORP")!;
    expect(ex).toMatchObject({ disclosers: 2, undisclosed: 4, highPapers: 9, mediumPapers: null });
  });

  it("adds disclosure-only companies with zero suggestions, unless undisclosed-only", () => {
    const all = mergeCompanies([agg({ companyKey: "Examplecorp" })], disclosed, P, false);
    const quiet = all.find((r) => r.companyKey === "quietco and sons")!;
    expect(quiet).toMatchObject({ disclosers: 1, undisclosed: 0, name: "Quietco & Sons" });
    // Medium unknown in High mode until the page's detail read.
    expect(quiet.mediumPapers).toBeNull();
    const only = mergeCompanies(
      [agg({ companyKey: "Examplecorp" })],
      disclosed,
      { ...P, undisclosedOnly: true },
      false,
    );
    expect(only.map((r) => r.companyKey)).toEqual(["Examplecorp"]);
  });

  it("a search keeps disclosure-only companies whose key or spelling contains it", () => {
    const rows = mergeCompanies([], disclosed, { ...P, q: "quietco &" }, false);
    expect(rows.map((r) => r.companyKey)).toEqual(["quietco and sons"]);
  });

  it("default order: most undisclosed scholars first, then company", () => {
    const rows = mergeCompanies(
      [
        agg({ companyKey: "beta", undisclosed: 2 }),
        agg({ companyKey: "alpha", undisclosed: 2 }),
        agg({ companyKey: "gamma", undisclosed: 7 }),
      ],
      new Map(),
      P,
      true,
    );
    expect(rows.map((r) => r.companyKey)).toEqual(["gamma", "alpha", "beta"]);
  });
});

function crow(over: Partial<CoiCompanyRow> & { companyKey: string }): CoiCompanyRow {
  return {
    name: over.companyKey,
    variants: [],
    disclosers: 0,
    undisclosed: 0,
    highPapers: 0,
    highPairs: 0,
    mediumPapers: 0,
    newest: null,
    newestDate: null,
    newestYear: null,
    canonical: false,
    ...over,
  };
}

describe("sortCompanies — allowlisted keys", () => {
  const rows = [
    crow({
      companyKey: "b",
      disclosers: 3,
      undisclosed: 1,
      highPapers: 5,
      highPairs: 2,
      mediumPapers: null,
      newestYear: 2020,
    }),
    crow({
      companyKey: "a",
      disclosers: 1,
      undisclosed: 4,
      highPapers: 1,
      highPairs: 1,
      mediumPapers: 8,
      newestDate: new Date("2024-02-01"),
    }),
    crow({
      companyKey: "c",
      disclosers: 2,
      undisclosed: 2,
      highPapers: 3,
      highPairs: 3,
      mediumPapers: 2,
      newestDate: new Date("2025-01-01"),
    }),
  ];
  it.each([
    ["undisclosed", "desc", ["a", "c", "b"]],
    ["disclosers", "desc", ["b", "c", "a"]],
    ["disclosers", "asc", ["a", "c", "b"]],
    ["company", "asc", ["a", "b", "c"]],
    ["high", "desc", ["b", "c", "a"]],
    ["pairs", "desc", ["c", "b", "a"]],
    // NULL Medium sorts last both ways.
    ["medium", "desc", ["a", "c", "b"]],
    ["medium", "asc", ["c", "a", "b"]],
    ["newest", "desc", ["c", "a", "b"]],
  ] as const)("%s %s", (sort, dir, want) => {
    expect(sortCompanies(rows, sort, dir).map((r) => r.companyKey)).toEqual(want);
  });

  it("covers every allowlisted sort", () => {
    for (const s of COMPANY_SORTS) expect(() => sortCompanies(rows, s, "asc")).not.toThrow();
  });

  it("an unknown sort can't reach a column: it falls back to undisclosed", () => {
    expect(sortCompanies(rows, "evil" as never, "desc").map((r) => r.companyKey)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });
});

describe("companyAggregateSql", () => {
  it("default: open High rows only, no publication join, no HAVING", () => {
    const q = companyAggregateSql(P);
    expect(q.sql).toContain("c.status = 'new'");
    expect(q.sql).toContain("c.tier = 'High' AND");
    expect(q.sql).not.toContain("publication");
    expect(q.sql).not.toContain("HAVING");
    expect(q.sql).toContain("GROUP BY COALESCE(c.canonical_entity, c.normalized_entity)");
    expect(q.values).toContain("doctoral_student");
  });

  it("any tier reads every open row; newest adds the publication join", () => {
    const any = companyAggregateSql({ ...P, tier: "all" });
    expect(any.sql).not.toContain("c.tier = 'High' AND");
    const newest = companyAggregateSql({ ...P, sort: "newest" });
    expect(newest.sql).toContain("LEFT JOIN publication p");
  });

  it("Medium sort in High mode reads every open row but keeps only High companies", () => {
    const q = companyAggregateSql({ ...P, sort: "medium" });
    expect(q.sql).not.toContain("c.tier = 'High' AND");
    expect(q.sql).toContain("HAVING SUM(c.tier = 'High') > 0");
  });

  it("binds and escapes the company search", () => {
    const q = companyAggregateSql({ ...P, q: "50%_off'" });
    expect(q.sql).not.toContain("50%");
    expect(q.values).toContain("%50\\%\\_off'%");
    expect(q.sql).toContain("HAVING");
  });
});

describe("Suggestions ?ckey= (the Companies counts' target)", () => {
  it("filters to exactly one company key, bound, compared under the column collation", () => {
    const w = suggestionWhereSql(
      { ...DEFAULT_SUGGESTION_PARAMS, companyKey: "foo' and bar" },
      new Date(),
    );
    expect(w.sql).toContain("COALESCE(c.canonical_entity, c.normalized_entity) = ?");
    expect(w.values).toContain("foo' and bar");
    expect(w.sql).not.toContain("foo'");
    expect(suggestionWhereSql(DEFAULT_SUGGESTION_PARAMS, new Date()).sql).not.toContain(
      "c.normalized_entity) = ?",
    );
  });
});

describe("loadCoiCompanies", () => {
  it("merges, sorts and pages in TS, then reads detail for the page's companies only", async () => {
    const { client, calls } = fakeClient((sql) => {
      if (sql.includes("FROM coi_activity a")) {
        return [
          act({ cwid: "zz0001", entity: "Examplecorp" }),
          act({ cwid: "zz0002", entity: "Quietco &amp; Sons " }),
          act({ cwid: "zz0003", entity: "Quietco & Sons" }),
        ];
      }
      if (sql.includes("GROUP BY COALESCE(c.canonical_entity, c.normalized_entity), c.entity")) {
        return [
          {
            companyKey: "Examplecorp",
            entity: "Samplegen Inc.",
            canonical: "Examplecorp",
            n: 3,
            mediumRows: 5,
            newestDate: new Date("2025-05-01"),
            newestYear: 2025,
          },
          {
            companyKey: "examplecorp",
            entity: "Examplecorp",
            canonical: null,
            n: 1,
            mediumRows: 1,
            newestDate: null,
            newestYear: 2024,
          },
        ];
      }
      if (sql.includes("AS undisclosed")) {
        return [
          agg({ companyKey: "Examplecorp", undisclosed: 6 }),
          agg({ companyKey: "widgetworks", undisclosed: 2 }),
          agg({ companyKey: "tinyco", undisclosed: 1 }),
        ];
      }
      throw new Error(`unexpected SQL: ${sql}`);
    });
    const r = await loadCoiCompanies(client, { ...P, sort: "disclosers" }, 2);
    expect(r.total).toBe(4);
    expect(r.totalPages).toBe(2);
    // Disclosers desc: quietco (2), Examplecorp (1), then the zeros.
    expect(r.rows.map((x) => x.companyKey)).toEqual(["quietco and sons", "Examplecorp"]);
    const detail = calls.find((c) => c.sql.includes(", c.entity"))!;
    expect(detail.values).toEqual(expect.arrayContaining(["quietco and sons", "Examplecorp"]));
    expect(detail.values).not.toContain("widgetworks");
    const ex = r.rows[1];
    expect(ex).toMatchObject({
      name: "Examplecorp",
      canonical: true,
      variants: ["Samplegen Inc."],
      mediumPapers: 6,
      newest: "2025-05-01",
    });
    // Quietco has no open papers: zero Medium, name from the disclosure.
    expect(r.rows[0]).toMatchObject({ name: "Quietco & Sons", mediumPapers: 0, disclosers: 2 });
  });
});

describe("applyCompanyDetail / buildCompanyHeader", () => {
  it("a non-canonical company is named by its most common spelling", () => {
    const [row] = applyCompanyDetail(
      [crow({ companyKey: "widgetworks", mediumPapers: null })],
      [
        {
          companyKey: "widgetworks",
          entity: "WidgetWorks",
          canonical: null,
          n: 1,
          mediumRows: 0,
          newestDate: null,
          newestYear: null,
        },
        {
          companyKey: "widgetworks",
          entity: "Widgetworks Inc",
          canonical: null,
          n: 4,
          mediumRows: 2,
          newestDate: null,
          newestYear: null,
        },
      ],
    );
    expect(row.name).toBe("Widgetworks Inc");
    expect(row.variants).toEqual(["WidgetWorks"]);
    expect(row.mediumPapers).toBe(2);
  });

  it("header: null when the key names nothing in scope", () => {
    expect(buildCompanyHeader("nothing", [], [])).toBeNull();
  });

  it("header: canonical name, spellings from papers and disclosures, no duplicates", () => {
    const disclosed = keyDisclosures([act({ entity: "Samplegen " })]);
    const h = buildCompanyHeader(
      "Examplecorp",
      [
        { entity: "Examplecorp Inc.", canonical: "Examplecorp", n: 3 },
        { entity: "SAMPLEGEN", canonical: "Examplecorp", n: 1 },
      ],
      disclosed,
    )!;
    expect(h.name).toBe("Examplecorp");
    expect(h.canonical).toBe(true);
    expect(h.variants).toEqual(["Examplecorp Inc.", "SAMPLEGEN"]);
  });

  it("header: a disclosure-only company still has a page", () => {
    const h = buildCompanyHeader(
      "quietco and sons",
      [],
      keyDisclosures([act({ entity: "Quietco &amp; Sons" })]),
    )!;
    expect(h.name).toBe("Quietco & Sons");
  });
});
