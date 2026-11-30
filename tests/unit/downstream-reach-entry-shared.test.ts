/**
 * The Bibliometrics tab's Shared reach box (`loadScholarSharedReach` in
 * `downstream-reach-entry.ts`): report 27's Shared reach pairs that include
 * one scholar, as that scholar's colleagues. Its colleague count is the length
 * of the list its link opens (report 27's own loader, under the params the
 * link carries); each row is report 27's pair row; the viewer gate is the old
 * "Within WCM" line's (flag, report 27 access, active scholar inside the
 * viewer's units).
 *
 * `$queryRaw` is answered by a small model of the rows each query returns, as
 * in `downstream-reach-shared.test.tsx` (same invented people, papers and
 * documents). The model reads the params of the call (`cur`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), manageable: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw }, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.manageable }));

import { loadSharedTab } from "@/components/edit/reports/downstream-reach-shared";
import {
  loadScholarSharedReach,
  REACH_REPORT_PATH,
  scholarSharedParams,
} from "@/lib/edit/downstream-reach-entry";
import {
  DEFAULT_STAGES,
  parseReachParams,
  REACH_LEVELS,
  reachTypeOfLevel,
  resolveReachParams,
  type ReachParams,
} from "@/lib/edit/downstream-reach-report";
import { sharedReachDefinition } from "@/lib/edit/downstream-reach-shared";
import { DEFAULT_FROM } from "@/lib/edit/policy-citations-report";
import { Prisma } from "@/lib/generated/prisma/client";

const SUPER = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };
const ADMIN = { cwid: "adm0001", isSuperuser: false, isCommsSteward: false };
const ADA = "aaa1001";

type Pos = "first" | "last" | "middle";
const SCHOLARS = [
  { cwid: "aaa1001", name: "Ada Example", dept: "N1", active: true },
  { cwid: "bbb1002", name: "Ben Sample", dept: "N1", active: true },
  { cwid: "ccc1003", name: "Cy Placeholder", dept: "N2", active: true },
  // Co-authored with Ada (paper 5).
  { cwid: "ddd1004", name: "Dot Instance", dept: "N1", active: true },
  { cwid: "eee1005", name: "Eve Former", dept: "N2", active: false },
];
const AUTH: [string, string, Pos][] = [
  ["1", "aaa1001", "first"],
  ["2", "bbb1002", "last"],
  ["3", "ccc1003", "first"],
  ["4", "ddd1004", "first"],
  ["5", "aaa1001", "middle"],
  ["5", "ddd1004", "middle"],
  ["6", "eee1005", "first"],
  // Ben wrote the clinical article 90000005.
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

let cur: ReachParams = parseReachParams(new URLSearchParams());
const inViewer = (dept: string, p: ReachParams) =>
  p.scope === null || p.scope.includes(`dept:${dept}`);
const eligible = (cwid: string, pos: Pos, p: ReachParams) => {
  const s = scholar(cwid);
  return (
    !!s &&
    s.active &&
    inViewer(s.dept, p) &&
    (p.units.length === 0 || p.units.includes(`dept:${s.dept}`)) &&
    (p.people.length === 0 || p.people.includes(cwid)) &&
    (p.positions.length === 0 || p.positions.includes(pos))
  );
};
const inScope = (pmid: string, p: ReachParams) =>
  AUTH.some(([m, c, pos]) => m === pmid && eligible(c, pos, p));
const withPeople = (text: string, values: unknown[], p: ReachParams): ReachParams =>
  text.includes("AND s.cwid IN (")
    ? { ...p, people: SCHOLARS.map((s) => s.cwid).filter((c) => values.includes(c)) }
    : { ...p, people: [] };

function answer(text: string, values: unknown[]): unknown[] {
  const p = cur;
  if (text.includes("SELECT s.cwid, s.slug FROM scholar s WHERE s.cwid = ")) {
    // The gate: active, not deleted, inside the viewer's units (the SQL says all three).
    if (!text.includes("s.deleted_at IS NULL AND s.status = 'active'"))
      throw new Error("gate without the active test");
    return SCHOLARS.filter((s) => values.includes(s.cwid) && s.active && inViewer(s.dept, p)).map(
      (s) => ({
        cwid: s.cwid,
        slug: s.name.toLowerCase().replace(/ /g, "-"),
      }),
    );
  }
  if (text.includes("SELECT s.cwid, s.slug FROM scholar s WHERE s.cwid IN (")) {
    return SCHOLARS.filter((s) => values.includes(s.cwid)).map((s) => ({
      cwid: s.cwid,
      slug: s.name.toLowerCase().replace(/ /g, "-"),
    }));
  }
  if (text.includes("AS external_id, ")) {
    const who = withPeople(text, values, p);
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
    return SCHOLARS.filter((s) => values.includes(s.cwid) && inViewer(s.dept, p)).map((s) => ({
      cwid: s.cwid,
      preferred_name: s.name,
      primary_department: s.dept === "N1" ? "Department of Examples" : "Department of Samples",
    }));
  }
  if (text.includes("ROW_NUMBER() OVER (ORDER BY")) {
    const order = ["policy", "trial", "patent", "clinical", "review"];
    return DOCS.filter((d) => values.includes(d.id))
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
const units = (codes: string[]) => ({
  departments: codes.map((code) => ({ code })),
  divisions: [],
  centers: [],
  cores: [],
  institutions: [],
  total: 0,
});
async function box(cwid: string, session: typeof SUPER = SUPER) {
  cur = await resolveReachParams(scholarSharedParams(cwid)!, session);
  return loadScholarSharedReach(cwid, session);
}

beforeEach(() => {
  h.queryRaw
    .mockReset()
    .mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      return answer(sql.sql.replace(/\s+/g, " "), sql.values);
    });
  h.manageable.mockReset().mockResolvedValue(units([]));
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
});
afterEach(() => vi.unstubAllEnvs());

describe("the box's scope", () => {
  it("is report 27's defaults but any person type, with this scholar as the Person filter, on the Shared reach view", () => {
    const p = scholarSharedParams(ADA)!;
    expect(p).toMatchObject({
      view: "shared",
      people: [ADA],
      focus: null,
      stages: [...DEFAULT_STAGES],
      from: DEFAULT_FROM,
      to: null,
      minShared: 1,
      ctypes: [],
      // Any person type, not report 27's full-time faculty default.
      types: [],
    });
  });
});

describe("the colleagues", () => {
  it("are report 27's pairs with this scholar, in its order: the count is the length of the list the link opens", async () => {
    const s = (await box(ADA))!;
    expect(s.tooWide).toBe(false);
    expect(s.rows.map((r) => [r.name, r.orgUnit, r.shared])).toEqual([
      ["Ben Sample", "Department of Examples", 2],
      ["Cy Placeholder", "Department of Samples", 2],
    ]);
    // The link: report 27 by number, this scholar, the Shared reach view.
    expect(s.href.startsWith(`${REACH_REPORT_PATH}?`)).toBe(true);
    const sp = new URLSearchParams(s.href.split("?")[1]);
    expect(sp.getAll("person")).toEqual([ADA]);
    expect(sp.get("view")).toBe("shared");
    expect(sp.getAll("type")).toEqual(["any"]);
    // What the report lists under that link is these rows.
    const linked = await resolveReachParams(parseReachParams(sp), SUPER);
    cur = linked;
    const tab = await loadSharedTab(linked, 0, 0, 100);
    if (tab.status !== "ok") throw new Error(tab.status);
    expect(tab.total).toBe(s.rows.length);
    expect(tab.rows.map((r) => r.pair.b)).toEqual(s.rows.map((r) => r.cwid));
    expect(tab.rows.map((r) => r.pair.shared)).toEqual(s.rows.map((r) => r.shared));
  });

  it("each row is report 27's: chips per counted type that sum to the count, reviews apart, an example, the papers cited", async () => {
    const [ben, cy] = (await box(ADA))!.rows;
    expect(ben.profileHref).toBe("/ben-sample");
    expect(ben.groups.map((g) => [g.type, g.label, g.docs.length])).toEqual([
      ["trial", "1 trial", 1],
      ["clinical", "1 clinical study", 1],
    ]);
    expect(ben.groups.reduce((n, g) => n + g.docs.length, 0)).toBe(ben.shared);
    // The shared review is shown, not counted.
    expect(ben.reviews).toMatchObject({ type: "review", label: "also 1 systematic review" });
    expect(ben.reviews!.docs.map((d) => d.title)).toEqual(["A systematic review"]);
    // The example is report 27's pick (the type order first): the trial.
    expect(ben.example).toMatchObject({
      kind: "Registered trial",
      title: "Trial one",
      url: "https://example.org/doc/2",
    });
    // Each document names the papers it cites by each of the two, with titles.
    const clinical = ben.groups[1].docs[0];
    expect(clinical).toMatchObject({
      title: "Clinical study one",
      mine: [{ pmid: "1", title: "Ada paper" }],
      theirs: [{ pmid: "2", title: "Ben paper" }],
    });
    // Ben wrote the other clinical study: it counts for Ada and Cy, not for Ben.
    // Within a type, report 27's notable order (here the newest first).
    expect(cy.groups.map((g) => [g.type, g.docs.map((d) => d.title)])).toEqual([
      ["clinical", ["Clinical study by Ben", "Clinical study one"]],
    ]);
    expect(cy.reviews).toBeNull();
  });

  it("the definition is report 27's, with the threshold and the scope", async () => {
    const s = (await box(ADA))!;
    expect(s.minShared).toBe(1);
    expect(s.definition).toBe(
      `${sharedReachDefinition(["clinical", "trial", "policy", "review", "patent"])} At least 1 shared document. Counted over papers staged T0 or T1, published ${DEFAULT_FROM} or later.`,
    );
  });

  it("a co-author is never a colleague here; with none at the threshold, no rows and still the link", async () => {
    const s = (await box("ddd1004"))!;
    expect(s.rows).toEqual([]);
    expect(s.tooWide).toBe(false);
    expect(s.href).toContain("person=ddd1004");
    // No pair, so no document facts are read.
    expect(calls().some((c) => c.text.includes("SELECT d.id, d.title, d.url, d.level"))).toBe(
      false,
    );
  });
});

describe("the viewer gate (it names colleagues)", () => {
  it("with the flag off: no box, nothing read", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    expect(await loadScholarSharedReach(ADA, SUPER)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("a viewer who cannot open report 27: no box, nothing read", async () => {
    expect(await loadScholarSharedReach(ADA, ADMIN)).toBeNull();
    expect(h.queryRaw).not.toHaveBeenCalled();
  });

  it("an inactive scholar, or one outside the viewer's units: no box, and no pair query", async () => {
    expect(await box("eee1005")).toBeNull();
    h.manageable.mockResolvedValue(units(["N2"]));
    h.queryRaw.mockClear();
    expect(await box(ADA, ADMIN)).toBeNull();
    expect(calls().map((c) => c.text.trim().slice(0, 39))).toEqual([
      "SELECT s.cwid, s.slug FROM scholar s WH",
    ]);
    // Inside their units: the box, with partners inside their units too (report 27's rule).
    const cy = (await box("ccc1003", ADMIN))!;
    expect(cy.rows).toEqual([]);
  });
});
