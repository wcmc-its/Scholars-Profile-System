/**
 * Report 27's Shared reach tab (`lib/edit/downstream-reach-shared.ts`, its
 * panel, its sheet, and its place in the page and the download): the pairing
 * rule (never co-authored; a document either scholar wrote, a systematic
 * review or an own trial never counts; one count per citing document), the
 * filters (both scholars in the unit, the authorship rule, the citing types,
 * the Person filter as whose pairs), THE RULE (every count opens exactly the
 * list it counts), the URL (old Connections links, threshold, focus), the
 * ceiling, and the export.
 *
 * `$queryRaw` is answered by a small model (`answer`) at the level of the
 * rows each query returns; the SQL of the link read is asserted on its text.
 * The report's own counts loader is mocked for the page (its SQL is
 * `downstream-reach-report.test.ts`). Fixture people, papers and documents are
 * invented.
 */
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  reach: vi.fn(),
  session: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw }, write: {} }, prisma: {} }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({
    roleCategories: [],
    departments: [],
    centers: [],
    institutions: [],
  })),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/downstream-reach-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/downstream-reach-report")>()),
  resolveReachParams: async (p: object) => ({ ...p, scope: null, docRefs: [] }),
  loadReach: h.reach,
  withReachPublicationDetails: async () => [],
  loadModalHidden: async () => new Set(),
  loadReachBaseline: async () => null,
  loadReachAreas: async () => [],
}));
vi.mock("@/lib/edit/bibliometrics-access", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/bibliometrics-access")>()),
  loadBibliometricsAccess: vi.fn(async () => new Set<string>()),
}));
vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: (p: { children: ReactNode }) => <span>{p.children}</span>,
}));
vi.mock("@/components/publication/publication-modal", () => ({
  PublicationModalProvider: (p: { children: ReactNode }) => <div>{p.children}</div>,
  usePublicationModal: () => ({ open: vi.fn(), close: vi.fn(), state: null }),
}));

import type { ReactNode } from "react";

import { GET as downloadGET } from "@/app/api/edit/reports/downstream-reach/route";
import { renderDownstreamReachReport } from "@/components/edit/reports/downstream-reach-body";
import {
  loadSharedTab,
  SharedReachPanel,
  type SharedTab,
} from "@/components/edit/reports/downstream-reach-shared";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import {
  loadReachLinkRows,
  parseReachParams,
  REACH_LEVELS,
  reachLinks,
  reachQueryString,
  reachTypeOfLevel,
  type ReachData,
  type ReachLinkRow,
  type ReachParams,
} from "@/lib/edit/downstream-reach-report";
import {
  coauthoredPairs,
  foldSharedPairs,
  foldSharedUnits,
  listSharedPairs,
  loadSharedReach,
  SHARED_REACH_PAPER_CEILING,
  sharedReachPapers,
  sharedReachSheet,
  type SharedPair,
} from "@/lib/edit/downstream-reach-shared";
import { viewerScopeSql } from "@/lib/edit/policy-citations-report";
import type { AdminReportProps } from "@/lib/edit/report-registry";
import { Prisma } from "@/lib/generated/prisma/client";

const parse = (qs = "") => parseReachParams(new URLSearchParams(qs));
const SUPER = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };
const BASE = "/edit/reports/27";

// ---------------------------------------------------------------------------
// The in-memory dataset
// ---------------------------------------------------------------------------

type Pos = "first" | "last" | "middle";
const SCHOLARS = [
  { cwid: "aaa1001", name: "Ada Example", dept: "N1", active: true },
  { cwid: "bbb1002", name: "Ben Sample", dept: "N1", active: true },
  { cwid: "ccc1003", name: "Cy Placeholder", dept: "N2", active: true },
  // Co-authored with Ada (paper 5).
  { cwid: "ddd1004", name: "Dot Instance", dept: "N1", active: true },
  // No longer active.
  { cwid: "eee1005", name: "Eve Former", dept: "N2", active: false },
];
/** [pmid, cwid, position]: confirmed authorships. */
const AUTH: [string, string, Pos][] = [
  ["1", "aaa1001", "first"],
  ["2", "bbb1002", "last"],
  ["3", "ccc1003", "first"],
  ["4", "ddd1004", "first"],
  // Ada and Dot wrote this one together, long ago: no citing document cites it.
  ["5", "aaa1001", "middle"],
  ["5", "ddd1004", "middle"],
  ["6", "eee1005", "first"],
  // Ben is a confirmed author of the clinical article 90000005, which cites Ada's, Ben's and Cy's papers.
  ["90000005", "bbb1002", "first"],
];
const TITLES: Record<string, string> = {
  "1": "Ada paper",
  "2": "Ben paper",
  "3": "Cy paper",
  "4": "Dot paper",
  "6": "Eve paper",
};

type Doc = {
  id: number;
  level: string;
  dedup: string;
  source: string;
  ext: string;
  year: number;
  title: string;
};
const DOCS: Doc[] = [
  {
    id: 1,
    level: "clinical",
    dedup: "c1",
    source: "pubmed",
    ext: "90000001",
    year: 2024,
    title: "Clinical study one",
  },
  // Two records of one trial: one citing document.
  {
    id: 2,
    level: "trial",
    dedup: "NCT01",
    source: "ctgov",
    ext: "NCT01",
    year: 2023,
    title: "Trial one",
  },
  {
    id: 3,
    level: "trial",
    dedup: "NCT01",
    source: "ctgov",
    ext: "NCT01B",
    year: 2023,
    title: "Trial one, again",
  },
  {
    id: 4,
    level: "review",
    dedup: "r4",
    source: "pubmed",
    ext: "90000004",
    year: 2024,
    title: "A systematic review",
  },
  {
    id: 5,
    level: "clinical",
    dedup: "c5",
    source: "pubmed",
    ext: "90000005",
    year: 2025,
    title: "Clinical study by Ben",
  },
  {
    id: 6,
    level: "trial",
    dedup: "NCT02",
    source: "ctgov",
    ext: "NCT02",
    year: 2022,
    title: "Ada's own trial",
  },
  {
    id: 7,
    level: "patent",
    dedup: "fam7",
    source: "ros",
    ext: "US1234567",
    year: 2024,
    title: "An invention",
  },
  {
    id: 8,
    level: "guideline",
    dedup: "g8",
    source: "pubmed",
    ext: "90000008",
    year: 2024,
    title: "A guideline",
  },
];
/** [pmid, doc id, own]. */
const LINKS: [string, number, boolean][] = [
  ["1", 1, false],
  ["2", 1, false],
  ["3", 1, false],
  ["1", 2, false],
  ["2", 3, false],
  ["1", 4, false],
  ["2", 4, false],
  ["1", 5, false],
  ["2", 5, false],
  ["3", 5, false],
  // Ada's paper cites into her own trial: flagged.
  ["1", 6, true],
  ["3", 6, false],
  ["1", 7, false],
  ["4", 7, false],
  ["3", 8, false],
  ["6", 8, false],
];
const doc = (id: number) => DOCS.find((d) => d.id === id)!;
const rep = (d: Doc) => `0${d.year}${String(d.id).padStart(10, "0")}`;
const scholar = (c: string) => SCHOLARS.find((s) => s.cwid === c);

/** The params of the call being answered. */
let cur: ReachParams = parse();
/** `policyScopeSql` on one authorship. */
const eligible = (cwid: string, pos: Pos, p: ReachParams) => {
  const s = scholar(cwid);
  return (
    !!s &&
    s.active &&
    (p.scope === null || p.scope.includes(`dept:${s.dept}`)) &&
    (p.units.length === 0 || p.units.includes(`dept:${s.dept}`)) &&
    (p.people.length === 0 || p.people.includes(cwid)) &&
    (p.positions.length === 0 || p.positions.includes(pos))
  );
};
const inScope = (pmid: string, p: ReachParams) =>
  AUTH.some(([m, c, pos]) => m === pmid && eligible(c, pos, p));

function answer(text: string, values: unknown[]): unknown[] {
  const p = cur;
  if (text.includes("AS external_id, ")) {
    // `loadReachLinkRows`, under the levels and the Person filter its SQL
    // carries: the pair read has none, the shared-reviews read the scholars in pairs.
    const cwids = SCHOLARS.map((s) => s.cwid).filter((c) => values.includes(c));
    const who = { ...p, people: text.includes("AND s.cwid IN (") ? cwids : [] };
    const levels: string[] = Object.values(REACH_LEVELS)
      .flat()
      .filter((l) => values.includes(l));
    return LINKS.filter(
      ([m, id, own]) => inScope(m, who) && levels.includes(doc(id).level) && (p.includeOwn || !own),
    ).map(([m, id, own]) => {
      const d = doc(id);
      return {
        pmid: m,
        id,
        level: d.level,
        unit: d.level === "clinical" ? String(d.id) : d.dedup,
        rep: rep(d),
        source: d.source,
        external_id: d.ext,
        own: own ? 1 : 0,
      };
    });
  }
  if (
    text.includes("FROM publication_author pa JOIN scholar s ON s.cwid = pa.cwid WHERE pa.pmid IN")
  ) {
    // The Person filter applies only if the SQL carries it (`AND s.cwid IN`): the loader must not.
    const who = text.includes("AND s.cwid IN (") ? p : { ...p, people: [] };
    return AUTH.filter(([m, c, pos]) => values.includes(m) && eligible(c, pos, who)).map(
      ([pmid, cwid]) => ({ pmid, cwid }),
    );
  }
  if (text.includes("WHERE pa.is_confirmed = 1 AND pa.pmid IN")) {
    return AUTH.filter(([m]) => values.includes(m)).map(([pmid, cwid]) => ({ pmid, cwid }));
  }
  if (text.includes("WHERE pa.cwid IN")) {
    return AUTH.filter(([, c]) => values.includes(c)).map(([pmid, cwid]) => ({ pmid, cwid }));
  }
  if (text.includes("s.primary_department FROM scholar s WHERE s.cwid IN")) {
    // Not deleted (no one is, here) and in the viewer's units, as the SQL says.
    if (!text.includes("AND s.deleted_at IS NULL")) throw new Error("names without deleted_at");
    return SCHOLARS.filter(
      (s) => values.includes(s.cwid) && (p.scope === null || p.scope.includes(`dept:${s.dept}`)),
    ).map((s) => ({
      cwid: s.cwid,
      preferred_name: s.name,
      primary_department: s.dept === "N1" ? "Department of Examples" : "Department of Samples",
    }));
  }
  // Everyone in the model is full-time faculty: no one is outside the type filter.
  if (text.includes("SELECT s.cwid FROM scholar s WHERE s.cwid IN") && text.includes("role_category NOT IN")) return [];
  if (text.includes("SELECT s.cwid, s.preferred_name FROM scholar s WHERE s.cwid IN")) {
    return SCHOLARS.filter((s) => values.includes(s.cwid)).map((s) => ({
      cwid: s.cwid,
      preferred_name: s.name,
    }));
  }
  if (text.includes("ROW_NUMBER() OVER (ORDER BY")) {
    // The notable order, for the model: the type order, then the newest.
    const ids = DOCS.filter((d) => values.includes(d.id));
    const order = ["policy", "trial", "patent", "clinical", "review"];
    return ids
      .sort(
        (x, y) =>
          order.indexOf(reachTypeOfLevel(x.level)!) - order.indexOf(reachTypeOfLevel(y.level)!) ||
          y.year - x.year ||
          y.id - x.id,
      )
      .map((d, i) => ({ id: d.id, rk: i + 1 }));
  }
  if (text.includes("SELECT d.id, d.title, d.url, d.level")) {
    return DOCS.filter((d) => values.includes(d.id)).map((d) => ({
      id: d.id,
      title: d.title,
      url: `https://example.org/doc/${d.id}`,
      level: d.level,
      external_id: d.ext,
      journal: "Journal of Examples",
      journal_abbrev: null,
      issuing_body: null,
      phase: null,
      status: null,
    }));
  }
  if (text.includes("SELECT p.pmid, p.title FROM publication p")) {
    return Object.entries(TITLES)
      .filter(([m]) => values.includes(m))
      .map(([pmid, title]) => ({ pmid, title }));
  }
  if (text.includes("AS n_clinical")) {
    // `loadReachCounts` off the rollups: each paper in scope with its citing documents per type, own work left out.
    const who = text.includes("AND s.cwid IN (") ? p : { ...p, people: [] };
    return Object.keys(TITLES)
      .filter((m) => inScope(m, who))
      .map((m) => {
        const n = (t: string) =>
          new Set(
            LINKS.filter(
              ([x, id, own]) => x === m && !own && reachTypeOfLevel(doc(id).level) === t,
            ).map(([, id]) => doc(id).dedup),
          ).size;
        return {
          pmid: m,
          year: 2024,
          stage: "T0",
          confidence: "high",
          n_clinical: n("clinical"),
          n_trial: n("trial"),
          n_policy: n("policy"),
          n_review: n("review"),
          n_patent: n("patent"),
        };
      });
  }
  throw new Error(`unmodelled query: ${text.slice(0, 200)}`);
}

const calls = () =>
  h.queryRaw.mock.calls.map((c) => {
    const [strings, ...values] = c as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    return { text: sql.sql.replace(/\s+/g, " "), values: sql.values };
  });

const at = (qs: string): ReachParams => (cur = { ...parse(qs), scope: null, docRefs: [] });
const names = (pairs: SharedPair[], people: Map<string, { name: string }>) =>
  pairs.map((x) => `${people.get(x.a)!.name} + ${people.get(x.b)!.name}: ${x.shared}`);
async function listed(qs: string) {
  const p = at(qs);
  const s = await loadSharedReach(p);
  return names(listSharedPairs(s, p), s.people);
}
const reachData = (over: Partial<ReachData> = {}): ReachData => ({
  scopeTotal: 6,
  typePapers: { clinical: 3, trial: 3, policy: 2, review: 2, patent: 2 },
  groups: { reach: 5, reviews: 0, none: 1 },
  subs: { gtp: 3, clinical: 2 },
  pubTotal: 5,
  pubMatched: 5,
  pubs: [],
  docTotal: null,
  docTypes: null,
  docAll: null,
  docs: [],
  docsWithheld: null,
  people: null,
  peopleTotal: null,
  peopleByType: null,
  byYear: null,
  young: null,
  ...over,
});

beforeEach(() => {
  cur = parse();
  h.queryRaw
    .mockReset()
    .mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      return answer(sql.sql.replace(/\s+/g, " "), sql.values);
    });
  h.reach.mockReset().mockResolvedValue(reachData());
  h.session.mockReset().mockResolvedValue(SUPER);
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------

describe("the pairing rule", () => {
  it("never co-authored, never a document either wrote, never an own trial, one count per citing document", async () => {
    // Ada + Ben: clinical study 1 and trial NCT01 (two records, one trial); study 5 is Ben's own, the review does not count.
    // Ada + Cy: studies 1 and 5 (Ben wrote 5, neither of them). Ben + Cy: study 1 only.
    // Not Ada + Cy through trial NCT02 (Ada's own trial), not Ada + Dot (co-authors), not Eve (inactive).
    expect(await listed("view=shared")).toEqual([
      "Ada Example + Ben Sample: 2",
      "Ada Example + Cy Placeholder: 2",
      "Ben Sample + Cy Placeholder: 1",
    ]);
    // Including the authors' own work counts nothing either of them wrote: the own trial still does not count.
    expect(await listed("view=shared&own=in")).toEqual(await listed("view=shared"));
  });

  it("systematic reviews show but never count, and a pair sharing only reviews is no pair", async () => {
    const p = at("view=shared");
    const s = await loadSharedReach(p);
    const ab = s.pairs.find((x) => x.key === "aaa1001|bbb1002")!;
    expect(ab.counts).toMatchObject({ clinical: 1, trial: 1, review: 1 });
    expect(ab.shared).toBe(2);
    // Only reviews ticked: nothing to share, and nothing is read.
    h.queryRaw.mockClear();
    expect(await listed("view=shared&ctype=review")).toEqual([]);
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("the fold, on its own: authors of a document are taken out before pairing; co-authors are dropped", () => {
    const link = (pmid: string, docId: number, over: Partial<ReachLinkRow> = {}): ReachLinkRow => ({
      pmid,
      docId,
      level: "clinical",
      unit: String(docId),
      rep: `02024${String(docId).padStart(10, "0")}`,
      source: "pubmed",
      externalId: `9${docId}`,
      own: false,
      ...over,
    });
    const authorsOf = new Map([
      ["1", ["a"]],
      ["2", ["b"]],
      ["3", ["c"]],
    ]);
    const units = foldSharedUnits(
      [link("1", 1), link("2", 1), link("3", 1)],
      authorsOf,
      new Map([["91", new Set(["c"])]]),
    );
    expect(units.map((u) => [...u.papers.keys()].sort())).toEqual([["a", "b"]]);
    const pairs = foldSharedPairs(units, ["clinical"]);
    expect([...pairs.keys()]).toEqual(["a|b"]);
    expect(
      coauthoredPairs(
        [
          { pmid: "9", cwid: "a" },
          { pmid: "9", cwid: "b" },
        ],
        new Set(pairs.keys()),
      ),
    ).toEqual(new Set(["a|b"]));
    // A unit cited through one scholar only makes no pair.
    expect(foldSharedUnits([link("1", 2), link("1", 2)], authorsOf, new Map())).toEqual([]);
  });

  it("every sidebar filter applies: both scholars in the unit, the authorship rule, the citing types", async () => {
    // Cy is in N2: in N1, only Ada + Ben (Ada + Dot co-authored).
    expect(await listed("view=shared&unit=dept:N1")).toEqual(["Ada Example + Ben Sample: 2"]);
    // First authors only: Ben (last author) is out.
    expect(await listed("view=shared&pos=first")).toEqual(["Ada Example + Cy Placeholder: 2"]);
    // Trials only: Ada + Ben through NCT01.
    expect(await listed("view=shared&ctype=trial")).toEqual(["Ada Example + Ben Sample: 1"]);
  });

  it("the threshold, the Person filter, a clicked name, the cited-by filter and the search", async () => {
    expect(await listed("view=shared&min=2")).toEqual([
      "Ada Example + Ben Sample: 2",
      "Ada Example + Cy Placeholder: 2",
    ]);
    expect(await listed("view=shared&min=3")).toEqual([]);
    // A clicked name: that person's pairs, them first.
    expect(await listed("view=shared&focus=ccc1003")).toEqual([
      "Cy Placeholder + Ada Example: 2",
      "Cy Placeholder + Ben Sample: 1",
    ]);
    // The Person filter opens the tab on that person: their pairs, partners from anywhere.
    expect(await listed("view=shared&person=ccc1003")).toEqual([
      "Cy Placeholder + Ada Example: 2",
      "Cy Placeholder + Ben Sample: 1",
    ]);
    expect(await listed("view=shared&cby=trial")).toEqual(["Ada Example + Ben Sample: 2"]);
    // Sort by: most clinical studies first (Ada + Cy share two), then most shared.
    expect(await listed("view=shared&xsort=clinical")).toEqual([
      "Ada Example + Cy Placeholder: 2",
      "Ada Example + Ben Sample: 2",
      "Ben Sample + Cy Placeholder: 1",
    ]);
    // Under a cited-by filter, its type unless the Sort by says otherwise; reviews (not counted) sort by the count.
    expect(await listed("view=shared&cby=clinical")).toEqual(
      await listed("view=shared&xsort=clinical"),
    );
    expect(await listed("view=shared&cby=clinical&xsort=shared")).toEqual(
      await listed("view=shared"),
    );
    expect(await listed("view=shared&cby=review")).toEqual(["Ada Example + Ben Sample: 2"]);
    expect(await listed("view=shared&q=placeholder")).toEqual([
      "Ada Example + Cy Placeholder: 2",
      "Ben Sample + Cy Placeholder: 1",
    ]);
  });

  it("no pair has ever co-authored, and no count includes a review or a document either wrote", async () => {
    const p = at("view=shared");
    const s = await loadSharedReach(p);
    for (const x of s.pairs) {
      expect(
        AUTH.some(([m, c]) => c === x.a && AUTH.some(([m2, c2]) => m2 === m && c2 === x.b)),
        x.key,
      ).toBe(false);
      const counted = x.units.filter((u) => u.type !== "review");
      expect(counted).toHaveLength(x.shared);
      for (const u of counted) {
        const wrote = AUTH.filter(([m]) => m === u.externalId).map(([, c]) => c);
        expect(wrote).not.toContain(x.a);
        expect(wrote).not.toContain(x.b);
      }
    }
  });
});

describe("what is read", () => {
  const linkReads = () => calls().filter((c) => c.text.includes("AS external_id, "));

  it("pairs are found from the counted types alone; shared reviews are read after, for the scholars in pairs only", async () => {
    const s = await loadSharedReach(at("view=shared"));
    const [pairRead, reviewRead, ...rest] = linkReads();
    expect(rest).toEqual([]);
    expect(pairRead.values).not.toContain("review");
    expect(pairRead.text).not.toContain("AND s.cwid IN (");
    expect(reviewRead.values).toContain("review");
    expect(reviewRead.values).not.toContain("clinical");
    // Ada, Ben and Cy are in pairs; Dot (co-author of Ada) and Eve (inactive) are not, so none of theirs is read.
    expect(reviewRead.values).toEqual(expect.arrayContaining(["aaa1001", "bbb1002", "ccc1003"]));
    expect(reviewRead.values).not.toContain("ddd1004");
    expect(reviewRead.values).not.toContain("eee1005");
    expect(s.pairs.find((x) => x.key === "aaa1001|bbb1002")!.counts.review).toBe(1);
    // Reviews not ticked: one read; no pair at all: no review read.
    h.queryRaw.mockClear();
    await loadSharedReach(at("view=shared&ctype=clinical&ctype=trial"));
    expect(linkReads()).toHaveLength(1);
    h.queryRaw.mockClear();
    await loadSharedReach(at("view=shared&min=3"));
    expect(linkReads()).toHaveLength(1);
  });

  it("names only scholars the viewer may see: an anchor from the URL outside their units is not named", async () => {
    const p = { ...at("view=shared&focus=ccc1003"), scope: ["dept:N1"] };
    cur = p;
    const s = await loadSharedReach(p);
    expect(s.people.has("ccc1003")).toBe(false);
    expect(s.pairs).toEqual([]);
    const names = calls().find((c) => c.text.includes("s.primary_department FROM scholar s"))!;
    expect(names.text).toContain("AND s.deleted_at IS NULL");
    const scopeSql = viewerScopeSql(p);
    expect(names.text).toContain(scopeSql.sql.replace(/\s+/g, " ").trim());
    expect(names.values).toEqual(expect.arrayContaining(scopeSql.values));
    // In their units, the same anchor is named.
    cur = { ...at("view=shared&focus=aaa1001"), scope: ["dept:N1"] };
    expect((await loadSharedReach(cur)).people.get("aaa1001")?.name).toBe("Ada Example");
  });
});

describe("the SQL", () => {
  it("the link read starts from the papers in scope and reads the links by primary key, under the own-work rule", async () => {
    await loadReachLinkRows({ ...parse("view=shared"), scope: null }, [
      "clinical",
      "trial",
      "review",
    ]);
    const { text, values } = calls()[0];
    expect(text).toMatch(/^ ?SELECT STRAIGHT_JOIN l\.pmid AS pmid/);
    expect(text).toContain(
      "FROM (SELECT STRAIGHT_JOIN p.pmid FROM publication p JOIN publication_author pa ON pa.pmid = p.pmid",
    );
    expect(text).toContain("JOIN publication_citing_document l ON l.pmid = ok.pmid");
    expect(text).toContain("AND NOT ((d.level = 'clinical'");
    expect(values).toEqual(expect.arrayContaining(["clinical", "trial", "review"]));
    expect(values).not.toContain("patent");
  });

  it("the Person filter does not narrow who can be a partner", async () => {
    await loadSharedReach(at("view=shared&person=ccc1003"));
    const linkRead = calls().find((c) => c.text.includes("AS external_id, "))!;
    expect(linkRead.values).not.toContain("ccc1003");
  });
});

describe("the ceiling", () => {
  it("is read on who can be a partner: the Person filter does not narrow it", async () => {
    // No Person filter: the header's own count, and nothing is read.
    expect(await sharedReachPapers(at("view=shared"), 7)).toBe(7);
    expect(h.queryRaw).not.toHaveBeenCalled();
    // With one: everyone's papers cited beyond reviews (Ada's, Ben's, Cy's, Dot's; not Eve's), not Cy's alone.
    expect(await sharedReachPapers(at("view=shared&person=ccc1003"), 1)).toBe(4);
    expect(calls()[0].values).not.toContain("ccc1003");
  });
});

describe("the URL", () => {
  it("an old Connections link opens Shared reach on its person, and its pairs-list params are dropped", () => {
    const p = parse("view=connections&person=aaa1001&stage=any&with=bbb1002&dir=cites");
    expect(p).toMatchObject({ view: "shared", people: ["aaa1001"], stages: [] });
    expect(reachQueryString(p)).toBe("type=full_time_faculty&person=aaa1001&stage=any&basis=cy&view=shared");
  });

  it("a paper filter is not carried: one paper leaves only its co-authors, who are never a pair", () => {
    expect(parse("view=shared&pmid=1").pmid).toBeNull();
    expect(parse("pmid=1").pmid).toBe("1");
  });

  it("a focus the rail sends is dropped when the Person filter it was clicked under changed", () => {
    expect(parse("view=shared&focus=aaa1001&fp=").focus).toBe("aaa1001");
    expect(parse("view=shared&focus=aaa1001&fp=&person=bbb1002").focus).toBeNull();
    expect(
      parse("view=shared&focus=aaa1001&fp=bbb1002,ccc1003&person=ccc1003&person=bbb1002").focus,
    ).toBe("aaa1001");
    expect(parse("view=shared&focus=aaa1001&fp=bbb1002").focus).toBeNull();
    // A link (no `fp`) keeps its focus; `fp` is view state, never written back.
    expect(parse("view=shared&focus=aaa1001&person=bbb1002").focus).toBe("aaa1001");
    expect(reachQueryString(parse("view=shared&focus=aaa1001&fp="))).not.toContain("fp=");
    expect(parse("view=shared&fp=").from).toBe(parse("view=shared").from);
  });

  it("Sort by (xsort) rides on Shared reach only, takes a ticked counted type or most shared, and round-trips", () => {
    const qs = "type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020&view=shared&xsort=clinical";
    expect(parse(qs).pairSort).toBe("clinical");
    expect(reachQueryString(parse(qs))).toBe(qs);
    expect(parse("view=shared&xsort=shared").pairSort).toBe("shared");
    expect(parse("view=shared&xsort=review").pairSort).toBeNull();
    expect(parse("view=shared&xsort=trial&ctype=clinical").pairSort).toBeNull();
    expect(parse("xsort=clinical").pairSort).toBeNull();
    // `psort` is the People tab's order, never the pair sort: the two ride together.
    expect(parse("view=shared&psort=clinical")).toMatchObject({ pairSort: null, peopleSort: "clinical" });
    const both = "type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020&view=shared&xsort=trial&psort=clinical";
    expect(parse(both)).toMatchObject({ pairSort: "trial", peopleSort: "clinical" });
    expect(reachQueryString(parse(both))).toBe(both);
  });

  it("threshold, focus and cited-by ride on Shared reach only, and round-trip", () => {
    const qs = "type=full_time_faculty&stage=T0&stage=T1&basis=cy&from=2020&view=shared&cby=trial&min=2&focus=aaa1001";
    const p = parse(qs);
    expect(p).toMatchObject({ minShared: 2, focus: "aaa1001", cby: "trial" });
    expect(reachQueryString(p)).toBe(qs);
    expect(parse("view=shared&min=7&focus=no%20cwid")).toMatchObject({ minShared: 1, focus: null });
    expect(parse("min=2&focus=aaa1001")).toMatchObject({ minShared: 1, focus: null });
    expect(reachQueryString({ ...p, view: "people" })).not.toMatch(/min=|focus=|xsort=/);
    // The cited-by filter rides on every tab (spec G), People included.
    expect(reachQueryString({ ...p, view: "people" })).toContain("cby=trial");
    // The tab opens with no focus, at the threshold chosen.
    const tab = parse(reachLinks(p).view("shared"));
    expect(tab).toMatchObject({ view: "shared", focus: null, minShared: 2 });
  });
});

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

async function page(query: Record<string, string | string[]>) {
  cur = {
    ...parseReachParams(new URLSearchParams(query as Record<string, string>)),
    scope: null,
    docRefs: [],
  };
  const out = await renderDownstreamReachReport({
    n: "27",
    session: SUPER,
    searchParams: query,
    basePath: BASE,
  } as unknown as AdminReportProps);
  return render(
    <>
      <div data-testid="aside">{out.aside}</div>
      <div data-testid="menu">{out.menu}</div>
      {out.main}
    </>,
  );
}

describe("the tab", () => {
  it("replaces Connections: one tab, no count, loaded only when open", async () => {
    const view = await page({ view: "publications" });
    expect(view.getByTestId("downstream-reach-view-shared").textContent).toBe("Shared reach");
    expect(view.queryByTestId("downstream-reach-view-connections")).toBeNull();
    expect(calls().filter((c) => c.text.includes("AS external_id, "))).toEqual([]);
    expect(view.getByTestId("menu").textContent).toContain("People and Criteria sheets");
  });

  it("each row: both names with org units, the shared count, chips in the type order, an example document", async () => {
    const view = await page({ view: "shared" });
    expect(view.getByTestId("downstream-reach-shared-definition").textContent).toBe(
      "Pairs of WCM scholars who have never co-authored, whose papers are cited by the same clinical studies, trials, guidelines or patents. A document either of them wrote does not count.",
    );
    const rows = view.getAllByTestId("downstream-reach-shared-pair");
    expect(
      rows.map((r) =>
        within(r)
          .getAllByTestId("downstream-reach-shared-person")
          .map((e) => e.textContent),
      ),
    ).toEqual([
      ["Ada Example", "Ben Sample"],
      ["Ada Example", "Cy Placeholder"],
      ["Ben Sample", "Cy Placeholder"],
    ]);
    expect(rows[0].textContent).toContain("Department of Examples");
    const ab = within(rows[0]);
    expect(ab.getByTestId("downstream-reach-shared-pair-shared").textContent).toBe("2shared");
    // Two names fill two lines: the chips keep the full width (the one-name layout is the tab's).
    expect(ab.getByTestId("downstream-reach-shared-pair-shared").className).not.toContain("row-span-2");
    expect(ab.getByTestId("downstream-reach-shared-pair-chips").className).toContain("col-span-2");
    // The type order: trials before clinical studies; the review chip last, dashed, and not in the count.
    expect(ab.getAllByRole("button", { name: /shared by/ }).map((b) => b.textContent)).toEqual([
      "1 trial",
      "1 clinical study",
      "also 1 systematic review",
    ]);
    // The example: a trial beats a clinical study.
    expect(ab.getByTestId("downstream-reach-shared-pair-example").textContent).toContain(
      "Trial one",
    );
    expect(view.getByTestId("downstream-reach-shared-pager").textContent).toContain("1–3 of 3");
    expect(view.getByTestId("menu").textContent).toContain("Shared reach and Criteria sheets");
  });

  it("every count opens exactly the documents it counts, by keyboard-reachable toggles", async () => {
    const view = await page({ view: "shared" });
    let seen = 0;
    for (const row of view.getAllByTestId("downstream-reach-shared-pair")) {
      const r = within(row);
      const toggles = r
        .getAllByRole("button")
        .filter(
          (b) =>
            /^(also )?\d/.test(b.textContent ?? "") ||
            /^\d+shared$/.test(b.textContent ?? "") ||
            /^Show all/.test(b.textContent ?? ""),
        );
      for (const b of toggles) {
        const n = Number((b.textContent ?? "").match(/\d+/)![0]);
        expect(b.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(b);
        expect(b.getAttribute("aria-expanded")).toBe("true");
        const docs = within(r.getByTestId("downstream-reach-shared-pair-docs")).getAllByTestId(
          "downstream-reach-shared-doc",
        );
        expect(docs, b.textContent!).toHaveLength(n);
        // Each document names the paper it cites from each scholar.
        for (const d of docs) expect(d.textContent).toMatch(/Cites .+: .+; .+: .+/);
        fireEvent.click(b);
        expect(r.queryByTestId("downstream-reach-shared-pair-docs")).toBeNull();
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(6);
    // Every digit in the list sits in a link or a button.
    const walker = document.createTreeWalker(
      view.getByTestId("downstream-reach-shared-list"),
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/\d/.test(node.textContent ?? "") || node.parentElement!.closest("[data-not-a-count]"))
        continue;
      expect(node.parentElement!.closest("a, button"), node.textContent!).not.toBeNull();
    }
  });

  it("a name shows that person's pairs, them first, with a Showing … · Clear note", async () => {
    const view = await page({ view: "shared" });
    const cy = view
      .getAllByTestId("downstream-reach-shared-person")
      .find((e) => e.textContent === "Cy Placeholder")!;
    const href = cy.getAttribute("href")!;
    expect(parse(href.split("?")[1])).toMatchObject({ view: "shared", focus: "ccc1003" });
    cleanup();
    const focused = await page(Object.fromEntries(new URLSearchParams(href.split("?")[1])));
    const note = focused.getByTestId("downstream-reach-shared-showing");
    expect(note.textContent).toBe("Showing Cy Placeholder’s shared reach · Clear");
    expect(parse(within(note).getByRole("link").getAttribute("href")!.split("?")[1])).toMatchObject(
      { view: "shared", focus: null },
    );
    const first = focused
      .getAllByTestId("downstream-reach-shared-pair")
      .map((r) => within(r).getAllByTestId("downstream-reach-shared-person")[0].textContent);
    expect(first).toEqual(["Cy Placeholder", "Cy Placeholder"]);
    expect(
      focused
        .getAllByRole("link", { name: "Show Cy Placeholder’s shared reach" })[0]
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("the header's cited-by filter stays on the tab and lists the pairs sharing that type", async () => {
    const view = await page({ view: "shared" });
    const trial = view.getByTestId("downstream-reach-cited-by-trial");
    expect(parse(trial.getAttribute("href")!.split("?")[1])).toMatchObject({
      view: "shared",
      cby: "trial",
    });
    cleanup();
    const filtered = await page({ view: "shared", cby: "trial" });
    expect(filtered.getAllByTestId("downstream-reach-shared-pair")).toHaveLength(1);
    expect(filtered.getByTestId("downstream-reach-shared-showing").textContent).toContain(
      "pairs sharing trials",
    );
  });

  it("on this tab each Cited by chip counts the pairs its link lists, not papers", async () => {
    const view = await page({ view: "shared" });
    const chips = view
      .getAllByRole("link")
      .filter((a) => a.getAttribute("data-testid")?.startsWith("downstream-reach-cited-by-"))
      .map((a) => ({
        n: Number(a.querySelector("b")!.textContent!.replace(/,/g, "")),
        href: a.getAttribute("href")!,
        label: a.getAttribute("aria-label")!,
      }));
    expect(chips).toHaveLength(5);
    expect(view.getByTestId("downstream-reach-cited-by").getAttribute("aria-label")).toBe(
      "Filter Shared reach pairs by citing type",
    );
    // In the type order (patents above clinical studies, 2026-11-30): guidelines 0 (Eve is inactive),
    // trials 1, patents 0 (Ada and Dot co-authored), clinical studies 3, reviews 1.
    expect(chips.map((c) => c.n)).toEqual([0, 1, 0, 3, 1]);
    expect(chips[1].label).toBe("Show the 1 pair sharing trials");
    for (const c of chips) {
      cleanup();
      const opened = await page(Object.fromEntries(new URLSearchParams(c.href.split("?")[1])));
      expect(opened.queryAllByTestId("downstream-reach-shared-pair"), c.href).toHaveLength(c.n);
    }
    // On Publications the chips count papers and open Publications (People
    // and Citing documents count their own lists, spec G).
    cleanup();
    const pubs = await page({ view: "publications" });
    const trial = pubs.getByTestId("downstream-reach-cited-by-trial");
    expect(trial.querySelector("b")!.textContent).toBe("3");
    expect(parse(trial.getAttribute("href")!.split("?")[1])).toMatchObject({
      view: "publications",
      cby: "trial",
    });
  });

  it("Sort by: most shared documents or one counted type, the cited-by filter's by default", async () => {
    const view = await page({ view: "shared", cby: "clinical" });
    const select = view.getByRole("combobox", { name: "Sort by" }) as HTMLSelectElement;
    expect(select.name).toBe("xsort");
    expect(select.value).toBe("clinical");
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Most shared documents",
      "Guidelines or policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
    ]);
    // The toolbar form does not send a second xsort of its own.
    const form = view.getByTestId("downstream-reach-shared-toolbar");
    expect(form.querySelectorAll('[name="xsort"]')).toHaveLength(1);
    cleanup();
    const plain = await page({ view: "shared" });
    expect((plain.getByRole("combobox", { name: "Sort by" }) as HTMLSelectElement).value).toBe(
      "shared",
    );
  });

  it("Clear undoes a clicked name and the cited-by filter, never the sidebar's Person filter", async () => {
    // A Person filter alone: the note names it, and offers no Clear (the sidebar removes it).
    const byFilter = await page({ view: "shared", person: "ccc1003" });
    const note = byFilter.getByTestId("downstream-reach-shared-showing");
    expect(note.textContent).toBe("Showing pairs with Cy Placeholder");
    expect(within(note).queryByRole("link")).toBeNull();
    cleanup();
    // A name clicked under it: Clear goes back to the Person filter's pairs.
    const clicked = await page({
      view: "shared",
      person: "ccc1003",
      focus: "aaa1001",
      cby: "trial",
    });
    const clear = within(clicked.getByTestId("downstream-reach-shared-showing")).getByRole("link");
    expect(parse(clear.getAttribute("href")!.split("?")[1])).toMatchObject({
      view: "shared",
      people: ["ccc1003"],
      focus: null,
      cby: null,
    });
  });

  it("the sidebar form carries a focus with the Person filter it was clicked under", async () => {
    const view = await page({ view: "shared", focus: "ccc1003", min: "2", xsort: "clinical" });
    // The rail's form: the one carrying the view.
    const form = view.container
      .querySelector('input[type="hidden"][name="view"]')!
      .closest("form")!;
    const hidden = (n: string) =>
      [...form.querySelectorAll(`input[type="hidden"][name="${n}"]`)].map(
        (i) => (i as HTMLInputElement).value,
      );
    expect(hidden("focus")).toEqual(["ccc1003"]);
    expect(hidden("fp")).toEqual([""]);
    expect(hidden("min")).toEqual(["2"]);
    expect(hidden("xsort")).toEqual(["clinical"]);
  });

  it("a person with no pair is still named, never shown as a CWID", async () => {
    const view = await page({ view: "shared", focus: "ddd1004" });
    expect(view.getByTestId("downstream-reach-shared-showing").textContent).toBe(
      "Showing Dot Instance\u2019s shared reach · Clear",
    );
    expect(view.getByTestId("downstream-reach-shared-empty")).toBeTruthy();
  });

  it("a cited paper opens alone on Publications, without the Person filter that names the other scholar", async () => {
    const view = await page({ view: "shared", person: "ccc1003" });
    const row = view.getAllByTestId("downstream-reach-shared-pair")[0];
    fireEvent.click(within(row).getByTestId("downstream-reach-shared-pair-shared"));
    const ada = within(row).getAllByRole("link", { name: "Ada paper" })[0];
    expect(parse(ada.getAttribute("href")!.split("?")[1])).toMatchObject({
      view: "publications",
      pmid: "1",
      people: [],
    });
  });

  it("empty: no pairs at this threshold, with the next steps", async () => {
    const view = await page({ view: "shared", min: "3" });
    expect(view.getByTestId("downstream-reach-shared-empty").textContent).toBe(
      "No pairs at this threshold. Try “At least 1 shared document”, or widen the stage or year filters in the sidebar.",
    );
    expect((view.getByTestId("downstream-reach-shared-min") as HTMLSelectElement).value).toBe("3");
  });

  it("too wide: a message, its one number a link to the papers it counts, and no pair query", async () => {
    const reach = SHARED_REACH_PAPER_CEILING + 1;
    h.reach.mockResolvedValue(reachData({ groups: { reach, reviews: 0, none: 0 } }));
    const view = await page({ view: "shared", stage: "any" });
    const msg = view.getByTestId("downstream-reach-shared-too-wide");
    expect(msg.textContent).toContain(
      `It covers ${reach.toLocaleString()} papers cited beyond systematic reviews`,
    );
    expect(parse(within(msg).getByRole("link").getAttribute("href")!.split("?")[1])).toMatchObject({
      view: "publications",
      grp: "reach",
    });
    expect(calls().filter((c) => c.text.includes("AS external_id, "))).toEqual([]);
  });
});

describe("the panel's loader", () => {
  it("pages the listed pairs: the pages together are the list", async () => {
    const p = at("view=shared");
    const all = await loadSharedTab(p, 5, 0, 50);
    if (all.status !== "ok") throw new Error(all.status);
    const pages: string[] = [];
    for (let off = 0; off < all.total; off += 2) {
      const pg = (await loadSharedTab(p, 5, off, 2)) as Extract<SharedTab, { status: "ok" }>;
      pages.push(...pg.rows.map((r) => r.pair.key));
    }
    expect(pages).toEqual(all.rows.map((r) => r.pair.key));
    // Rendered with no rows of its own, the panel still says what the tab is.
    const view = render(
      <SharedReachPanel
        tab={{ status: "types" }}
        params={p}
        basePath={BASE}
        href={(q) => q}
        pageSize={50}
        names={new Map()}
      />,
    );
    expect(view.getByTestId("downstream-reach-shared-types").textContent).toMatch(
      /other than systematic reviews/,
    );
  });
});

describe("the download", () => {
  const rowsOf = (ws: ExcelJS.Worksheet) =>
    ws
      .getSheetValues()
      .slice(2)
      .map((r) => (r as unknown[]).slice(1));
  async function workbook(qs: string) {
    cur = { ...parse(qs), scope: null, docRefs: [] };
    const res = await downloadGET(
      new Request(`https://example.org/api/edit/reports/downstream-reach?${qs}`),
    );
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    return wb;
  }

  it("from the Shared reach tab: a Shared reach sheet in Connections' place, names and CWIDs only", async () => {
    const wb = await workbook("view=shared");
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Publications",
      "Citing documents",
      "People",
      "Shared reach",
      "Criteria",
    ]);
    const ws = wb.getWorksheet("Shared reach")!;
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual([
      "Scholar A",
      "CWID A",
      "Scholar B",
      "CWID B",
      "Shared documents",
      "Guidelines and policy",
      "Registered trials",
      "Patents",
      "Clinical studies",
      "Also shared systematic reviews (not counted)",
      "Shared document identifiers",
    ]);
    const rows = rowsOf(ws);
    expect(rows.map((r) => [r[0], r[2], r[4], r[9], r[10]])).toEqual([
      ["Ada Example", "Ben Sample", 2, 1, "NCT01; PMID 90000001"],
      ["Ada Example", "Cy Placeholder", 2, 0, "PMID 90000001; PMID 90000005"],
      ["Ben Sample", "Cy Placeholder", 1, 0, "PMID 90000001"],
    ]);
    // The count is the identifiers listed beside it.
    for (const r of rows) expect(String(r[10]).split("; ")).toHaveLength(r[4] as number);
    expect(JSON.stringify(rows)).not.toMatch(/@|mail|phone|Department/i);
    const criteria = new Map(rowsOf(wb.getWorksheet("Criteria")!).map((r) => [r[0], r[1]]));
    expect(String(criteria.get("Shared reach sheet"))).toContain("exempt from the 50-person limit");
    expect(String(criteria.get("Shared reach rule"))).toContain("share no publication");
  });

  it("above the 50-scholar cap the sheet still lists every pair; too wide, a note and no pair query", () => {
    const n = SCHOLAR_EXPORT_CAP + 10;
    const pairs: SharedPair[] = Array.from({ length: n }, (_, i) => ({
      a: `zza${String(i).padStart(4, "0")}`,
      b: `zzb${String(i).padStart(4, "0")}`,
      key: `k${i}`,
      units: [],
      counts: { clinical: 1, trial: 0, policy: 0, review: 0, patent: 0 },
      shared: 1,
    }));
    const p = parse("view=shared");
    const wb = new ExcelJS.Workbook();
    sharedReachSheet(p, { pairs, people: new Map() }).addSheet(wb);
    expect(rowsOf(wb.getWorksheet("Shared reach")!)).toHaveLength(n);
    const wide = sharedReachSheet(p, { withheld: SHARED_REACH_PAPER_CEILING + 1 });
    const wb2 = new ExcelJS.Workbook();
    wide.addSheet(wb2);
    expect(String(rowsOf(wb2.getWorksheet("Shared reach")!)[0][0])).toMatch(
      /^Not listed: this selection is too wide/,
    );
    expect(new Map(wide.criteria).get("Shared reach sheet")).toMatch(/^Not listed/);
  });

  it("only systematic reviews ticked: no Shared reach sheet, and the download note does not promise one", async () => {
    const wb = await workbook("view=shared&ctype=review");
    expect(wb.worksheets.map((w) => w.name)).not.toContain("Shared reach");
    const view = await page({ view: "shared", ctype: "review" });
    expect(view.getByTestId("downstream-reach-download-note").textContent).toMatch(
      /^Publications, Citing documents, People and Criteria sheets/,
    );
  });

  it("from any other tab: no Shared reach sheet and no pair query", async () => {
    const wb = await workbook("view=people");
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Publications",
      "Citing documents",
      "People",
      "Criteria",
    ]);
    expect(calls().filter((c) => c.text.includes("AS external_id, "))).toEqual([]);
  });
});
