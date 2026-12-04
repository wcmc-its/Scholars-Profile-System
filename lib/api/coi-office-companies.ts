/**
 * The COI office company views (plan `2026-12-01-coi-office-dashboard-plan.md`,
 * PR 5): the Companies tab on `/edit/coi` and the company page
 * `/edit/coi/company/[key]`.
 *
 * A company is a company key, `COALESCE(canonical_entity, normalized_entity)`,
 * the same key the Suggestions queue groups by. Two sides meet on it:
 *
 *  - Suggestion side (`coi_gap_candidate`, ~300k open rows on staging): who
 *    has an open suggestion naming the company. Aggregated in the database.
 *  - Disclosure side (`coi_activity`, ~2.4k rows): who discloses it. Loaded
 *    whole once per request and keyed in TS with the pipeline's own rules
 *    (`disclosureCompanyKey`): the Self rows the pipeline matches against,
 *    `canonicalizeSponsor` falling back to `normalizeEntity`, after decoding
 *    the HTML entities WRG stores (`&amp;`) and trimming.
 *
 * The keys are compared folded (`foldCompanyKey`: case- and
 * accent-insensitive, trimmed), as MySQL's column collation compares them.
 *
 * PAGING. Sorting by "scholars who disclose it" needs the disclosure count of
 * every company, which only exists after the TS merge. So the database returns
 * one compact row per company (no names, no papers; a few thousand rows for
 * High), TS merges, sorts and pages, and only the page's companies are read in
 * detail: as-written variants and newest paper from the papers in the tier
 * filter, plus (High mode) a separate Medium count. The aggregate in the
 * default view (open High) reads only the ~15k open High rows through
 * `(status, tier)`, and so does the variants/newest read.
 *
 * Reads that cover every open Medium row (~290k on staging): the page's
 * Medium count in High mode, the aggregate for tier "any", and the aggregate
 * when sorting by Medium papers. They go through the `(company_key, status,
 * tier, cwid)` index (company_key is the generated key column, migration
 * `coi_gap_candidate_company_key`): the Medium count is the page's key ranges
 * and the aggregate a scan of the index alone, already in key order. The
 * variants/newest read is the page's key ranges too, plus each row's paper.
 * Measured on a staging-sized MySQL 8.0 copy (synthetic rows, a loaded
 * machine; `loadCoiCompanies`), before and after: default view 0.7-0.9 s to
 * 0.2-0.35 s, Medium sort 2.0-3.3 s to 0.55-0.75 s, tier "any" 3.3-3.9 s to
 * 1.3-1.6 s (left: the "any" variants/newest read of the page's ~100k rows).
 *
 * Scope: live WCM scholars, students and alumni left out (as on the Overview).
 * Authorization is the page's job (item-level only). Read-only.
 *
 * Server-only. Takes its client as a parameter (never `@/lib/db`).
 */
import "server-only";

import {
  COMPANY_KEY_INDEX_SQL,
  COMPANY_KEY_SQL,
  dateOrNull,
  isoDay,
  likeContains,
  num,
  scholarScopeSql,
  type CoiOfficeClient,
} from "@/lib/api/coi-office";
import { normalizeEntity } from "@/lib/coi-gap/pipeline";
import {
  COMPANIES_PAGE_SIZE,
  type CoiCompanyParams,
  type CompanySort,
  type SortDir,
} from "@/lib/edit/coi-office-params";
import { Prisma } from "@/lib/generated/prisma/client";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";
import { htmlToPlainText } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/**
 * A company key compared the way MySQL's column collation compares
 * `COALESCE(canonical_entity, normalized_entity)`: case- and
 * accent-insensitive, ignoring surrounding spaces. Only for matching keys;
 * never stored or shown.
 */
export function foldCompanyKey(key: string): string {
  return key.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

/** A WRG company string as text: HTML entities decoded (`&amp;` → `&`), trimmed. */
export function disclosureText(raw: string | null | undefined): string {
  if (!raw) return "";
  return htmlToPlainText(raw, Number.POSITIVE_INFINITY).trim();
}

/**
 * The company key of a disclosed company, by the pipeline's rule for a
 * candidate's key (`lib/coi-gap/pipeline.ts`): `canonicalizeSponsor`, else
 * `normalizeEntity`. Null when nothing is left (blank, or only punctuation).
 */
export function disclosureCompanyKey(raw: string | null | undefined): string | null {
  const text = disclosureText(raw);
  if (!text) return null;
  return canonicalizeSponsor(text) ?? (normalizeEntity(text) || null);
}

/**
 * The disclosures the pipeline matches suggestions against: Self (or no
 * relates-to recorded). Same test as `lib/coi-gap/compute.ts`.
 */
export function isSelfDisclosure(relatesTo: string | null | undefined): boolean {
  return relatesTo === null || relatesTo === undefined || /self/i.test(relatesTo);
}

// ---------------------------------------------------------------------------
// Disclosure side
// ---------------------------------------------------------------------------

/** One Self disclosure (`coi_activity` row) of an in-scope scholar, keyed. */
export type CoiCompanyDisclosure = {
  id: string;
  cwid: string;
  scholarName: string;
  deptName: string | null;
  /** As written, decoded and trimmed. */
  entity: string;
  companyKey: string;
  activityType: string | null;
  activityGroup: string | null;
  value: string | null;
};

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** Key raw `coi_activity` rows: Self only, a company key, in input order. Pure. */
export function keyDisclosures(rows: readonly Record<string, unknown>[]): CoiCompanyDisclosure[] {
  const out: CoiCompanyDisclosure[] = [];
  for (const r of rows) {
    if (!isSelfDisclosure(r.activity_relates_to as string | null)) continue;
    const companyKey = disclosureCompanyKey(r.entity as string | null);
    if (!companyKey) continue;
    out.push({
      id: String(r.id),
      cwid: String(r.cwid),
      scholarName: text(r.preferred_name) ?? String(r.cwid),
      deptName: text(r.dept_name),
      entity: disclosureText(r.entity as string),
      companyKey,
      activityType: text(r.activity_type),
      activityGroup: text(r.activity_group),
      value: text(r.value),
    });
  }
  return out;
}

/** Every in-scope Self disclosure, keyed (one small read: ~2.4k rows). */
export async function loadCoiCompanyDisclosures(
  client: CoiOfficeClient,
): Promise<CoiCompanyDisclosure[]> {
  const rows = await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT a.id, a.cwid, a.entity, a.activity_type, a.activity_group, a.value,
      a.activity_relates_to, s.preferred_name, COALESCE(d.name, dv.name) AS dept_name
    FROM coi_activity a
    JOIN scholar s ON s.cwid = a.cwid
    LEFT JOIN department d ON d.code = s.dept_code
    LEFT JOIN division dv ON dv.code = s.div_code
    WHERE a.entity IS NOT NULL AND ${scholarScopeSql(false)}`);
  return keyDisclosures(rows);
}

/** The disclosures of one company key (folded match), by scholar name. Pure. */
export function disclosuresFor(
  all: readonly CoiCompanyDisclosure[],
  key: string,
): CoiCompanyDisclosure[] {
  const f = foldCompanyKey(key);
  return all
    .filter((d) => foldCompanyKey(d.companyKey) === f)
    .sort(
      (a, b) =>
        a.scholarName.localeCompare(b.scholarName) ||
        a.cwid.localeCompare(b.cwid) ||
        (a.activityType ?? "").localeCompare(b.activityType ?? "") ||
        a.id.localeCompare(b.id),
    );
}

type DisclosedCompany = {
  key: string;
  /** Whether the key is a canonical sponsor name (else a normalized one). */
  canonical: boolean;
  cwids: Set<string>;
  /** As written, most frequent first. */
  variants: string[];
};

/** Disclosures by folded company key. Pure. */
export function groupDisclosures(
  all: readonly CoiCompanyDisclosure[],
): Map<string, DisclosedCompany> {
  const counts = new Map<string, Map<string, number>>();
  const out = new Map<string, DisclosedCompany>();
  for (const d of all) {
    const f = foldCompanyKey(d.companyKey);
    let g = out.get(f);
    if (!g) {
      g = {
        key: d.companyKey,
        canonical: canonicalizeSponsor(d.entity) !== null,
        cwids: new Set(),
        variants: [],
      };
      out.set(f, g);
      counts.set(f, new Map());
    }
    g.cwids.add(d.cwid);
    const c = counts.get(f)!;
    c.set(d.entity, (c.get(d.entity) ?? 0) + 1);
  }
  for (const [f, g] of out) {
    g.variants = [...counts.get(f)!.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([e]) => e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Companies tab
// ---------------------------------------------------------------------------

/** One company as the aggregate read returns it (raw SQL values). */
export type CompanyAggRow = {
  companyKey: string;
  undisclosed: unknown;
  highRows: unknown;
  highPairs: unknown;
  mediumRows: unknown;
  newestDate?: unknown;
  newestYear?: unknown;
};

/** One Companies row. */
export type CoiCompanyRow = {
  companyKey: string;
  /** Canonical name, else the most common as-written name, else the key. */
  name: string;
  /** Up to three other as-written names. */
  variants: string[];
  /** Scholars with a Self disclosure of the company. */
  disclosers: number;
  /** Scholars with an open suggestion (in the tier filter) naming it. */
  undisclosed: number;
  /** Open High papers (candidate rows) and (scholar, company) pairs. */
  highPapers: number;
  highPairs: number;
  /** Open Medium papers; null only before the page's detail read. */
  mediumPapers: number | null;
  /** Newest open paper (in the tier filter): ISO day, else year, else null. */
  newest: string | null;
  /** Sort keys for `newest`. */
  newestDate: Date | null;
  newestYear: number | null;
  /** Display name and variants come from the detail read (page only). */
  canonical: boolean;
};

export type CoiCompaniesResult = {
  rows: CoiCompanyRow[];
  total: number;
  page: number;
  totalPages: number;
};

/**
 * Merge the aggregate (suggestion side) with the disclosure side, filter and
 * sort. Pure. A company present only in disclosures has zero suggestion
 * counts and drops out under "undisclosed only".
 *
 * With a company search, the aggregate is already filtered in SQL (any open
 * paper's as-written, normalized or canonical name contains the text), and a
 * disclosure-only company is kept when its key or an as-written disclosure
 * name contains it.
 */
export function mergeCompanies(
  agg: readonly CompanyAggRow[],
  disclosed: ReadonlyMap<string, DisclosedCompany>,
  params: Pick<CoiCompanyParams, "q" | "undisclosedOnly" | "sort" | "dir" | "tier">,
  mediumKnown: boolean,
): CoiCompanyRow[] {
  const byFold = new Map<string, CoiCompanyRow>();
  // High mode sorted by Medium papers: the aggregate also returns companies
  // with open Medium papers and no open High one. They are listed only when
  // disclosed (below), carrying their Medium count.
  const mediumOnly = new Map<string, number>();
  for (const r of agg) {
    const f = foldCompanyKey(r.companyKey);
    if (params.tier === "High" && num(r.highRows) === 0) {
      mediumOnly.set(f, (mediumOnly.get(f) ?? 0) + num(r.mediumRows));
      continue;
    }
    const date = dateOrNull(r.newestDate);
    const year = r.newestYear === null || r.newestYear === undefined ? null : num(r.newestYear);
    byFold.set(f, {
      companyKey: r.companyKey,
      name: r.companyKey,
      variants: [],
      disclosers: disclosed.get(f)?.cwids.size ?? 0,
      undisclosed: num(r.undisclosed),
      highPapers: num(r.highRows),
      highPairs: num(r.highPairs),
      mediumPapers: mediumKnown ? num(r.mediumRows) : null,
      newest: isoDay(date) ?? (year !== null ? String(year) : null),
      newestDate: date,
      newestYear: year,
      canonical: false,
    });
  }
  if (!params.undisclosedOnly) {
    const q = foldCompanyKey(params.q);
    for (const [f, d] of disclosed) {
      if (byFold.has(f)) continue;
      if (q && !f.includes(q) && !d.variants.some((v) => foldCompanyKey(v).includes(q))) continue;
      const name = d.canonical ? d.key : (d.variants[0] ?? d.key);
      byFold.set(f, {
        companyKey: d.key,
        name,
        variants: d.variants.filter((v) => foldCompanyKey(v) !== foldCompanyKey(name)).slice(0, 3),
        disclosers: d.cwids.size,
        undisclosed: 0,
        highPapers: 0,
        highPairs: 0,
        // Known only when the aggregate counted Medium rows; else the detail read.
        mediumPapers: mediumKnown ? (mediumOnly.get(f) ?? 0) : null,
        newest: null,
        newestDate: null,
        newestYear: null,
        canonical: d.canonical,
      });
    }
  }
  const rows = [...byFold.values()].filter((r) => !params.undisclosedOnly || r.undisclosed > 0);
  return sortCompanies(rows, params.sort, params.dir);
}

/** Each sort's value; null sorts last in both directions. */
const SORT_VALUE: Record<CompanySort, (r: CoiCompanyRow) => number | string | null> = {
  undisclosed: (r) => r.undisclosed,
  disclosers: (r) => r.disclosers,
  company: (r) => foldCompanyKey(r.companyKey),
  high: (r) => r.highPapers,
  pairs: (r) => r.highPairs,
  medium: (r) => r.mediumPapers,
  // One scale: a year with no date counts as 1 January of that year.
  newest: (r) =>
    r.newestDate
      ? r.newestDate.getTime()
      : r.newestYear !== null
        ? Date.UTC(r.newestYear, 0, 1)
        : null,
};

/** Sort by an allowlisted key; NULLs last; ties by company key. Pure. */
export function sortCompanies(
  rows: readonly CoiCompanyRow[],
  sort: CompanySort,
  dir: SortDir,
): CoiCompanyRow[] {
  const value = SORT_VALUE[sort] ?? SORT_VALUE.undisclosed;
  const sign = dir === "asc" ? 1 : -1;
  const tie = (a: CoiCompanyRow, b: CoiCompanyRow) =>
    foldCompanyKey(a.companyKey).localeCompare(foldCompanyKey(b.companyKey));
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null && vb === null) return tie(a, b);
    if (va === null) return 1;
    if (vb === null) return -1;
    const c = typeof va === "string" ? va.localeCompare(String(vb)) : va - (vb as number);
    return c !== 0 ? sign * c : tie(a, b);
  });
}

/** The tier condition a counted paper meets, as SQL. */
function tierOkSql(tier: CoiCompanyParams["tier"]): Prisma.Sql {
  return tier === "High" ? Prisma.sql`c.tier = 'High'` : Prisma.sql`TRUE`;
}

/**
 * The aggregate read: one row per company with an open suggestion counted.
 * Exported for tests.
 *
 *  - High (the default): reads only open High rows (`(status, tier)`), unless
 *    the sort is Medium papers, which needs every open row. Then companies
 *    with no open High paper come back too (High counts 0), so that a
 *    disclosed company's Medium count is known; `mergeCompanies` lists them
 *    only when disclosed. A search does not filter those out in SQL (it is
 *    matched on the disclosure names in TS).
 *  - Any tier: every open row.
 *  - The publication join only when sorting by newest paper.
 *
 * Candidate rows first (`STRAIGHT_JOIN`; see `FROM_CANDIDATES_FIRST_SQL`).
 * Every open row (any tier, or the Medium sort) is read index-only through
 * `(company_key, status, tier, cwid)`, already in key order (forced: MySQL
 * would read and sort every row). Not with the newest sort, which needs each
 * row's paper, nor with a search, whose HAVING reads each row's names: either
 * way the rows themselves are read, and through this index that would be one
 * primary-key lookup per open row in key order, so the plan is left to MySQL.
 */
export function companyAggregateSql(params: CoiCompanyParams): Prisma.Sql {
  const allTiers = params.tier === "all" || params.sort === "medium";
  const withNewest = params.sort === "newest";
  const tierOk = tierOkSql(params.tier);
  const like = params.q ? likeContains(params.q) : null;
  const having: Prisma.Sql[] = [];
  if (like) {
    const matches = Prisma.sql`SUM(${tierOk} AND (c.entity LIKE ${like} OR c.normalized_entity LIKE ${like} OR c.canonical_entity LIKE ${like})) > 0`;
    having.push(
      allTiers && params.tier === "High"
        ? Prisma.sql`(SUM(c.tier = 'High') = 0 OR ${matches})`
        : matches,
    );
  }
  return Prisma.sql`
    SELECT ${COMPANY_KEY_SQL} AS companyKey,
      COUNT(DISTINCT CASE WHEN ${tierOk} THEN c.cwid END) AS undisclosed,
      SUM(c.tier = 'High') AS highRows,
      COUNT(DISTINCT CASE WHEN c.tier = 'High' THEN c.cwid END) AS highPairs,
      SUM(c.tier = 'Medium') AS mediumRows
      ${
        withNewest
          ? Prisma.sql`, MAX(CASE WHEN ${tierOk} THEN p.date_added_to_entrez END) AS newestDate,
      MAX(CASE WHEN ${tierOk} THEN p.year END) AS newestYear`
          : Prisma.empty
      }
    FROM coi_gap_candidate c ${allTiers && !withNewest && !like ? COMPANY_KEY_INDEX_SQL : Prisma.empty}
    STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
    ${withNewest ? Prisma.sql`LEFT JOIN publication p ON p.pmid = c.pmid` : Prisma.empty}
    WHERE c.status = 'new' AND ${allTiers ? Prisma.empty : Prisma.sql`c.tier = 'High' AND`} ${scholarScopeSql(false)}
    GROUP BY ${COMPANY_KEY_SQL}
    ${having.length ? Prisma.sql`HAVING ${Prisma.join(having, " AND ")}` : Prisma.empty}`;
}

/** One (company, as-written name) of the page's companies. */
type DetailRow = {
  companyKey: string;
  entity: string;
  canonical: unknown;
  n: unknown;
  mediumRows: unknown;
  newestDate: unknown;
  newestYear: unknown;
};

/**
 * Fill the page's rows from the detail read: name and variants, Medium papers,
 * newest paper (in the tier filter). Pure. Rows with no detail, or only a
 * Medium count (disclosure only), keep their name and variants.
 */
export function applyCompanyDetail(
  rows: readonly CoiCompanyRow[],
  detail: readonly DetailRow[],
): CoiCompanyRow[] {
  type Acc = {
    names: Map<string, number>;
    canonical: string | null;
    medium: number;
    date: Date | null;
    year: number | null;
  };
  const by = new Map<string, Acc>();
  for (const d of detail) {
    const f = foldCompanyKey(d.companyKey);
    let a = by.get(f);
    if (!a) {
      a = { names: new Map(), canonical: null, medium: 0, date: null, year: null };
      by.set(f, a);
    }
    const n = num(d.n);
    if (n > 0) a.names.set(d.entity, (a.names.get(d.entity) ?? 0) + n);
    if (d.canonical !== null && d.canonical !== undefined) a.canonical = String(d.canonical);
    a.medium += num(d.mediumRows);
    const date = dateOrNull(d.newestDate);
    if (date && (!a.date || date > a.date)) a.date = date;
    const year = d.newestYear === null || d.newestYear === undefined ? null : num(d.newestYear);
    if (year !== null && (a.year === null || year > a.year)) a.year = year;
  }
  return rows.map((r) => {
    const a = by.get(foldCompanyKey(r.companyKey));
    if (!a) return { ...r, mediumPapers: r.mediumPapers ?? 0 };
    // Only a Medium count (no papers in the tier filter): keep the name and
    // variants the row already has (from its disclosures).
    if (a.names.size === 0) return { ...r, mediumPapers: r.mediumPapers ?? a.medium };
    const names = [...a.names.entries()]
      .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
      .map(([e]) => e);
    const canonical = a.canonical !== null;
    const name = canonical ? r.companyKey : (names[0] ?? r.companyKey);
    const newestDate = r.newestDate ?? a.date;
    const newestYear = r.newestYear ?? a.year;
    return {
      ...r,
      name,
      canonical,
      variants: names.filter((e) => foldCompanyKey(e) !== foldCompanyKey(name)).slice(0, 3),
      mediumPapers: r.mediumPapers ?? a.medium,
      newestDate,
      newestYear,
      newest: r.newest ?? isoDay(newestDate) ?? (newestYear !== null ? String(newestYear) : null),
    };
  });
}

/**
 * One page of the Companies tab: the aggregate and the disclosures, merged,
 * sorted and paged here, then the detail reads for the page's companies
 * (variants and newest paper; Medium count in High mode), in parallel.
 */
export async function loadCoiCompanies(
  client: CoiOfficeClient,
  params: CoiCompanyParams,
  pageSize: number = COMPANIES_PAGE_SIZE,
): Promise<CoiCompaniesResult> {
  const merged = await mergedCompanies(client, params);
  const total = merged.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(params.page, totalPages);
  const slice = merged.slice((page - 1) * pageSize, page * pageSize);
  return { rows: await withCompanyDetail(client, params, slice), total, page, totalPages };
}

/**
 * Every Companies row under the filters, in the tab's order (the export).
 * Refuses rather than truncates: over `maxRows` companies it returns the
 * count and no rows, before any detail read.
 */
export async function loadAllCoiCompanies(
  client: CoiOfficeClient,
  params: CoiCompanyParams,
  maxRows: number,
): Promise<{ total: number; rows: CoiCompanyRow[] | null }> {
  const merged = await mergedCompanies(client, params);
  if (merged.length > maxRows) return { total: merged.length, rows: null };
  return { total: merged.length, rows: await withCompanyDetail(client, params, merged) };
}

/** The aggregate and the disclosures, merged and sorted (no detail yet). */
async function mergedCompanies(
  client: CoiOfficeClient,
  params: CoiCompanyParams,
): Promise<CoiCompanyRow[]> {
  const mediumKnown = params.tier === "all" || params.sort === "medium";
  const [agg, disclosures] = await Promise.all([
    client.$queryRaw<CompanyAggRow[]>(companyAggregateSql(params)),
    loadCoiCompanyDisclosures(client),
  ]);
  return mergeCompanies(agg, groupDisclosures(disclosures), params, mediumKnown);
}

/**
 * The detail reads for `rows`, in parallel. Variants and newest paper: the
 * rows with open papers in the tier filter (a disclosure-only company has
 * none). Medium count: the rows that don't have it yet (High mode, not sorted
 * by Medium).
 */
async function withCompanyDetail(
  client: CoiOfficeClient,
  params: CoiCompanyParams,
  slice: readonly CoiCompanyRow[],
): Promise<CoiCompanyRow[]> {
  const namedKeys = slice.filter((r) => r.undisclosed > 0).map((r) => r.companyKey);
  const mediumKeys = slice.filter((r) => r.mediumPapers === null).map((r) => r.companyKey);
  const [named, medium] = await Promise.all([
    namedKeys.length > 0
      ? client.$queryRaw<DetailRow[]>(companyDetailSql(params, namedKeys))
      : Promise.resolve([] as DetailRow[]),
    mediumKeys.length > 0
      ? client.$queryRaw<{ companyKey: string; mediumRows: unknown }[]>(
          companyMediumSql(mediumKeys),
        )
      : Promise.resolve([]),
  ]);
  const detail: DetailRow[] = [
    ...named,
    ...medium.map((m) => ({
      companyKey: m.companyKey,
      entity: "",
      canonical: null,
      n: 0,
      mediumRows: m.mediumRows,
      newestDate: null,
      newestYear: null,
    })),
  ];
  return applyCompanyDetail(slice, detail);
}

/**
 * The page's variants and newest paper, over the open papers in the tier
 * filter: the page's keys' ranges of `(company_key, status, tier, cwid)`.
 * Medium rows are counted only when the tier filter includes them. Exported
 * for tests.
 */
export function companyDetailSql(params: CoiCompanyParams, keys: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT ${COMPANY_KEY_SQL} AS companyKey, MAX(c.entity) AS entity,
      MAX(c.canonical_entity) AS canonical, COUNT(*) AS n,
      SUM(c.tier = 'Medium') AS mediumRows,
      MAX(p.date_added_to_entrez) AS newestDate,
      MAX(p.year) AS newestYear
    FROM coi_gap_candidate c ${COMPANY_KEY_INDEX_SQL}
    STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
    LEFT JOIN publication p ON p.pmid = c.pmid
    WHERE c.status = 'new' AND ${tierOkSql(params.tier)} AND ${scholarScopeSql(false)}
      AND ${COMPANY_KEY_SQL} IN (${Prisma.join([...keys])})
    GROUP BY ${COMPANY_KEY_SQL}, c.entity`;
}

/**
 * Open Medium papers of the page's companies (no publication join): index-only
 * ranges of `(company_key, status, tier, cwid)`. Exported for tests.
 */
export function companyMediumSql(keys: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT ${COMPANY_KEY_SQL} AS companyKey, COUNT(*) AS mediumRows
    FROM coi_gap_candidate c ${COMPANY_KEY_INDEX_SQL}
    STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
    WHERE c.status = 'new' AND c.tier = 'Medium' AND ${scholarScopeSql(false)}
      AND ${COMPANY_KEY_SQL} IN (${Prisma.join([...keys])})
    GROUP BY ${COMPANY_KEY_SQL}`;
}

// ---------------------------------------------------------------------------
// Company page
// ---------------------------------------------------------------------------

export type CoiCompanyHeader = {
  companyKey: string;
  name: string;
  /** Whether the key is a canonical sponsor name. */
  canonical: boolean;
  /** Other names it is written as (papers and disclosures), most common first. */
  variants: string[];
};

/**
 * The company page's header, or null when the key names no in-scope
 * suggestion (any status) and no in-scope disclosure: the page 404s.
 */
export async function loadCoiCompanyHeader(
  client: CoiOfficeClient,
  key: string,
  disclosures: readonly CoiCompanyDisclosure[],
): Promise<CoiCompanyHeader | null> {
  const rows = await client.$queryRaw<{ entity: string; canonical: unknown; n: unknown }[]>(
    Prisma.sql`
    SELECT c.entity AS entity, MAX(c.canonical_entity) AS canonical, COUNT(*) AS n
    FROM coi_gap_candidate c
    STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
    WHERE ${COMPANY_KEY_SQL} = ${key} AND ${scholarScopeSql(false)}
    GROUP BY c.entity
    ORDER BY n DESC, entity ASC
    LIMIT 25`,
  );
  return buildCompanyHeader(key, rows, disclosuresFor(disclosures, key));
}

/** Pure half of `loadCoiCompanyHeader`. */
export function buildCompanyHeader(
  key: string,
  rows: readonly { entity: string; canonical: unknown; n: unknown }[],
  disclosed: readonly CoiCompanyDisclosure[],
): CoiCompanyHeader | null {
  if (rows.length === 0 && disclosed.length === 0) return null;
  const canonicalRow = rows.find((r) => r.canonical !== null && r.canonical !== undefined);
  const disclosedCanonical = disclosed.some((d) => canonicalizeSponsor(d.entity) !== null);
  const canonical = canonicalRow !== undefined || disclosedCanonical;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const n of [...rows.map((r) => r.entity), ...disclosed.map((d) => d.entity)]) {
    const f = foldCompanyKey(n);
    if (!seen.has(f)) {
      seen.add(f);
      names.push(n);
    }
  }
  const name = canonical ? key : (names[0] ?? key);
  return {
    companyKey: key,
    name,
    canonical,
    variants: names.filter((n) => foldCompanyKey(n) !== foldCompanyKey(name)),
  };
}
