/** Report 27 (Downstream reach) and the T0 split (`lib/edit/t0-substage.ts`,
 *  INTERNAL ONLY): two stage-filter values for T0's parts, a "tests a therapy"
 *  filter, the part and the tag on a paper row, two download columns and the
 *  About entries. All of it only for a viewer who can see the split
 *  (`canSeeT0Substage`: the flag on and a WCM sign-in); for anyone else the
 *  params are dropped at parse time and every query is exactly as it was.
 *
 *  `$queryRaw` is answered by a few fixed rows; nothing here runs SQL, the
 *  text is asserted. Fixture people and papers are invented. */
import { createElement, Fragment } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type GateSession = { cwid: string; isSuperuser?: boolean };
vi.mock("@/lib/edit/report-audience", () => ({
  canRunEveryoneReports: async (s: GateSession) => Boolean(s.isSuperuser),
  EVERYONE_AUDIENCE: "Everyone with a console role",
  EVERYONE_RULE: "everyone rule",
}));

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      $queryRaw: h.queryRaw,
      topic: { findMany: vi.fn(async () => []) },
      suppression: { findMany: vi.fn(async () => []) },
      publicationAuthor: { findMany: vi.fn(async () => []) },
      reportMeta: { findMany: vi.fn(async () => []) },
    },
    write: {},
  },
}));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: vi.fn() }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/api/data-quality", () => ({
  loadDataQualityFacets: vi.fn(async () => ({ roleCategories: [], departments: [], centers: [], institutions: [] })),
}));
vi.mock("@/lib/edit/bibliometrics-access", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/bibliometrics-access")>()),
  loadBibliometricsAccess: vi.fn(async () => new Set<string>()),
}));

import { GET as PAPER_DOCS } from "@/app/api/edit/reports/downstream-reach/paper-docs/route";
import { GET as PAPERS } from "@/app/api/edit/reports/downstream-reach/papers/route";
import { GET as PERSON_PAPERS } from "@/app/api/edit/reports/downstream-reach/person-papers/route";
import { GET } from "@/app/api/edit/reports/downstream-reach/route";
import { renderDownstreamReachReport } from "@/components/edit/reports/downstream-reach-body";
import {
  DownstreamReachRail,
  reachActiveFilters,
  reachRailSummaries,
  reachScopeItems,
} from "@/components/edit/reports/downstream-reach-rail";
import {
  citedPaperSql,
  loadReachCitedOfTotal,
  parseReachParams,
  reachQueryString,
  reachStageParams,
} from "@/lib/edit/downstream-reach-report";
import type { AdminReportProps } from "@/components/edit/reports/report-registry";
import { Prisma } from "@/lib/generated/prisma/client";

const WCM = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };
/** A Cornell Ithaca partner session: never sees the split. */
const PARTNER = { cwid: "abc12@cornell.edu", isSuperuser: true, isCommsSteward: false };
const BASE = "/edit/reports/downstream-reach";
const LABELS = { units: new Map<string, string>(), people: new Map<string, string>(), areas: new Map<string, string>() };
const FACETS = { roleCategories: [], departments: [], centers: [], institutions: [] };

const parse = (qs = "") => parseReachParams(new URLSearchParams(qs));
/** As a viewer who can see the split reads the URL. */
const parseOn = (qs = "") => parseReachParams(new URLSearchParams(qs), { t0Substage: true });
const LABEL_SQL = /in_vivo|therapeutic_intervention|t0_animal/;

const flat = (sql: Prisma.Sql) => ({ text: sql.sql.replace(/\s+/g, " ").trim(), values: sql.values });
const calls = () =>
  h.queryRaw.mock.calls.map((c) => {
    const [strings, ...values] = c as [TemplateStringsArray, ...unknown[]];
    return flat(Prisma.sql(strings, ...values));
  });

/** Three cited T0 papers: an animal one that tests a therapy, a mechanism one
 *  that does not, and one with no label. The labels come back only when asked for. */
const ROWS = [
  { pmid: "201", t0_animal: 1, therapy: 1 },
  { pmid: "202", t0_animal: 0, therapy: 0 },
  { pmid: "203", t0_animal: null, therapy: null },
];
function answer(text: string): unknown[] {
  if (text.includes("MAX(p.translational_stage) AS stage")) {
    return ROWS.map((r) => ({
      pmid: r.pmid,
      year: 2021,
      stage: "T0",
      confidence: "high",
      n_clinical: 1,
      n_trial: 0,
      n_policy: 0,
      n_review: 0,
      n_patent: 0,
      ...(text.includes("t0_animal") ? { t0_animal: r.t0_animal, therapy: r.therapy } : {}),
    }));
  }
  if (text.includes("COUNT(DISTINCT p.pmid) AS n")) return [{ n: 5 }];
  if (text.includes("SELECT COUNT(*) AS n FROM (SELECT DISTINCT l.citing_document_id")) return [{ n: 0 }];
  return [];
}

async function page(query: Record<string, string | string[]>, session: typeof WCM) {
  const props = { n: "27", session, searchParams: query, basePath: BASE };
  const out = await renderDownstreamReachReport(props as unknown as AdminReportProps);
  return render(
    createElement(
      Fragment,
      null,
      createElement("div", { "data-testid": "aside" }, out.aside),
      createElement("div", { "data-testid": "about" }, out.about),
      out.main,
    ),
  );
}

async function download(qs: string, session: typeof WCM) {
  h.session.mockResolvedValue(session);
  const res = await GET(new Request(`https://scholars.example/api/edit/reports/downstream-reach?${qs}`));
  expect(res.status).toBe(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  const pubs = (wb.getWorksheet("Publications")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => r.slice(1));
  const criteria = new Map(
    (wb.getWorksheet("Criteria")!.getSheetValues() as unknown[][]).filter(Boolean).map((r) => [String(r[1]), String(r[2])]),
  );
  return { header: pubs[0] as string[], rows: pubs.slice(1), criteria };
}

beforeEach(() => {
  h.queryRaw.mockReset().mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) =>
    answer(flat(Prisma.sql(strings, ...values)).text),
  );
  h.session.mockReset();
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the URL", () => {
  it("drops the parts and the therapy filter for a viewer who cannot see the split", () => {
    // Read as any stray value is: no stage named, so the default, and nothing echoed.
    const p = parse("stage=T0-mech&therapy=1");
    expect(p).toEqual(parse("stage=bogus&bogus=1"));
    expect("substage" in p).toBe(false);
    expect(p.stages).toEqual(["T0", "T1"]);
    expect(reachQueryString(p)).not.toMatch(/T0-|therapy/);
    // Beside a real stage, the stage stands and the part is dropped.
    expect(parse("stage=T1&stage=T0-animal").stages).toEqual(["T1"]);
    // Both parts are plain T0 for anyone (the rail's own URL, shared): no part, nothing echoed.
    const both = parse("stage=T0-mech&stage=T0-animal&therapy=1");
    expect(both).toEqual(parse("stage=T0"));
    expect(parse("stage=T0-mech&stage=T0-animal&stage=T1")).toEqual(parse("stage=T0&stage=T1"));
    expect(reachQueryString(both)).not.toMatch(/T0-|therapy/);
  });

  it("reads one part as T0 narrowed, and plain T0 or both parts as all of T0", () => {
    expect(parseOn("stage=T0-mech")).toMatchObject({ stages: ["T0"], substage: { part: "mech", therapy: false } });
    expect(parseOn("stage=T1&stage=T0-animal")).toMatchObject({ stages: ["T0", "T1"], substage: { part: "animal" } });
    for (const qs of ["stage=T0", "stage=T0-mech&stage=T0-animal", "stage=T0&stage=T0-animal"]) {
      expect(parseOn(qs), qs).toMatchObject({ stages: ["T0"], substage: { part: null } });
      expect(new URLSearchParams(reachQueryString(parseOn(qs))).getAll("stage"), qs).toEqual(["T0"]);
    }
    // The defaults, and every existing URL, mean what they did.
    expect(parseOn("")).toEqual({ ...parse(""), substage: { part: null, therapy: false } });
    expect(reachQueryString(parseOn(""))).toBe(reachQueryString(parse("")));
    // Every stage with T0 narrowed is still a filter, not "all stages".
    expect(parseOn("stage=T0-animal&stage=T1&stage=T2&stage=T3-4&stage=none").stages).toHaveLength(5);
  });

  it("round-trips a part and the therapy filter, and never carries T0 beside a part", () => {
    for (const qs of ["stage=T0-mech", "stage=T0-animal&stage=T1&therapy=1", "stage=any&therapy=1", "stage=T2&therapy=1"]) {
      const out = reachQueryString(parseOn(qs));
      expect(parseOn(out), qs).toEqual(parseOn(qs));
      expect(reachQueryString(parseOn(out)), qs).toBe(out);
      const stages = new URLSearchParams(out).getAll("stage");
      expect(stages.includes("T0") && stages.some((s) => s.startsWith("T0-")), qs).toBe(false);
    }
    expect(new URLSearchParams(reachQueryString(parseOn("stage=T0-animal&stage=T1&therapy=1"))).getAll("stage")).toEqual([
      "T0-animal",
      "T1",
    ]);
    expect(new URLSearchParams(reachQueryString(parseOn("stage=T1&therapy=1"))).get("therapy")).toBe("1");
    // A part means nothing once T0 is not picked.
    expect(reachQueryString({ ...parseOn("stage=T0-animal"), stages: [] })).toContain("stage=any");
  });

  it("reachStageParams narrows to one stage-filter value, and its link reads back", () => {
    const p = reachStageParams(parseOn(""), "T0-animal");
    expect(p).toMatchObject({ stages: ["T0"], substage: { part: "animal", therapy: false } });
    expect(parseOn(reachQueryString(p))).toEqual(p);
    expect(reachStageParams(parseOn("stage=T0-mech"), "T1")).toMatchObject({ stages: ["T1"], substage: { part: null } });
    expect("substage" in reachStageParams(parse(""), "T1")).toBe(false);
  });
});

describe("the stage filter's SQL", () => {
  const sql = (p: ReturnType<typeof parse>) => flat(citedPaperSql(p));

  it("is unchanged for a viewer who cannot see the split, whatever the URL says", () => {
    expect(sql(parse("stage=T0-mech&therapy=1"))).toEqual(sql(parse("stage=bogus&bogus=1")));
    expect(sql(parse("stage=T0-animal&therapy=1")).text).not.toMatch(LABEL_SQL);
  });

  it("is unchanged for all of T0 without the therapy filter", () => {
    for (const qs of ["", "stage=T0", "stage=any", "stage=T0&stage=none", "stage=T0-mech&stage=T0-animal&stage=T1"]) {
      expect(sql(parseOn(qs)).text, qs).not.toMatch(LABEL_SQL);
    }
    expect(sql(parseOn("stage=T0&stage=T1"))).toEqual(sql(parse("stage=T0&stage=T1")));
  });

  it("Animal models is displayed-stage T0 with the label set", () => {
    const { text, values } = sql(parseOn("stage=T0-animal"));
    expect(text).toMatch(/AND \(\(p\.translational_stage = \? AND .+ AND p\.in_vivo = 1\)\)/);
    expect(values).toContain("T0");
    expect(text).not.toContain("IS NULL)");
  });

  it("Mechanism and discovery takes the unlabelled T0 papers too: NULL is not labelled, never no", () => {
    const { text } = sql(parseOn("stage=T0-mech"));
    expect(text).toMatch(/AND \(\(p\.translational_stage = \? AND .+ AND \(p\.in_vivo = 0 OR p\.in_vivo IS NULL\)\)\)/);
  });

  it("a part sits beside the other stages picked", () => {
    const { text, values } = sql(parseOn("stage=T0-animal&stage=T1&stage=none"));
    expect(text).toMatch(/\(p\.translational_stage IN \(\?\) AND .+\) OR \(p\.translational_stage = \? AND .+p\.in_vivo = 1\) OR /);
    expect(values).toEqual(expect.arrayContaining(["T1", "T0"]));
  });

  it("the therapy filter narrows whatever stages are picked, every stage included", () => {
    const THERAPY = "AND p.therapeutic_intervention = 1";
    // The stage filter as it was, then the narrowing.
    expect(sql(parseOn("stage=T0&stage=T1&therapy=1")).text).toBe(`${sql(parse("stage=T0&stage=T1")).text} ${THERAPY}`);
    expect(sql(parseOn("stage=T0-animal&therapy=1")).text).toMatch(/p\.in_vivo = 1\)\) AND p\.therapeutic_intervention = 1/);
    const any = sql(parseOn("stage=any&therapy=1")).text;
    expect(any).toContain(THERAPY);
    expect(any).not.toContain("translational_stage");
  });
});

describe("the page, the download and the lazy lists follow the viewer", () => {
  const ASK = "stage=T0-animal&therapy=1&basis=cy";
  const PLAIN = "bogus=1&basis=cy";

  it("flag off, or a partner session: the request is today's, in every query and on the sheet", async () => {
    const plain = await download(PLAIN, WCM);
    const plainCalls = calls();
    for (const [flag, session] of [["off", WCM], ["on", PARTNER]] as const) {
      vi.stubEnv("REPORT_T0_SUBSTAGE", flag);
      h.queryRaw.mockClear();
      const got = await download(ASK, session);
      expect(calls(), flag).toEqual(plainCalls);
      expect(calls().some((c) => LABEL_SQL.test(c.text)), flag).toBe(false);
      expect(got.header, flag).toEqual(plain.header);
      expect(got.rows, flag).toEqual(plain.rows);
      expect([...got.criteria.keys()], flag).toEqual([...plain.criteria.keys()]);
      expect(got.criteria.get("Translational stage of the cited paper"), flag).toBe("T0 · Basic research; T1 · Early clinical research");
    }
    expect(plain.header).not.toContain("T0 part");
  });

  it("flag on, a WCM sign-in: every scope query carries the filter, and the sheet the two columns", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    const got = await download(ASK, WCM);
    const scoped = calls().filter((c) => c.text.includes("p.translational_stage = ?"));
    expect(scoped.length).toBeGreaterThan(1);
    for (const c of scoped) expect(c.text).toMatch(/p\.in_vivo = 1\)\) AND p\.therapeutic_intervention = 1/);
    // The scope total (the rate's denominator) is one of them.
    expect(scoped.some((c) => c.text.includes("COUNT(DISTINCT p.pmid) AS n"))).toBe(true);
    expect(got.header.slice(4, 7)).toEqual(["Stage", "T0 part", "Tests a therapy"]);
    expect(got.rows.map((r) => [r[0], r[5] ?? null, r[6] ?? null])).toEqual([
      ["201", "Animal models", "Y"],
      ["202", "Mechanism and discovery", "N"],
      ["203", "Not labelled", null],
    ]);
    expect(got.criteria.get("Translational stage of the cited paper")).toBe("T0 Animal models");
    expect(got.criteria.get("Tests a therapy")).toBe("Only papers that test a therapy");
    expect(got.criteria.get("T0 parts")).toContain("Animal work the abstract does not mention is missed.");
  });

  it("the lazy-list routes read the viewer too", async () => {
    const routes: [string, (r: Request) => Promise<Response>, string][] = [
      ["papers", PAPERS, ""],
      ["person-papers", PERSON_PAPERS, "&person=abc1001&cby=clinical"],
      ["paper-docs", PAPER_DOCS, "&pmid=201"],
    ];
    for (const [name, route, extra] of routes) {
      const url = `https://scholars.example/api/edit/reports/downstream-reach/${name}?${ASK}${extra}`;
      for (const [flag, session, seen] of [["off", WCM, false], ["on", PARTNER, false], ["on", WCM, true]] as const) {
        vi.stubEnv("REPORT_T0_SUBSTAGE", flag);
        h.session.mockResolvedValue(session);
        h.queryRaw.mockClear();
        const res = await route(new Request(url));
        expect(res.status, name).toBe(200);
        expect(calls().some((c) => LABEL_SQL.test(c.text)), `${name} ${flag} ${session.cwid}`).toBe(seen);
        // The lists' rows carry neither label.
        expect(await res.text(), name).not.toMatch(/"part"|"therapy"/);
      }
    }
  });

  it("a T0 row shows its part after the stage tag, and the therapy tag when marked", async () => {
    vi.stubEnv("REPORT_T0_SUBSTAGE", "on");
    const view = await page({ stage: "T0", basis: "cy" }, WCM);
    const rows = view.getAllByTestId("downstream-reach-pub-row");
    const stage = (row: HTMLElement) => row.querySelector('[data-testid="pub-row-stage"]')!.textContent;
    const therapy = (row: HTMLElement) => row.querySelector('[data-testid="pub-row-therapy"]')?.textContent ?? null;
    expect(rows.map((r) => [stage(r), therapy(r)])).toEqual([
      ["T0Basic research · Animal models", "Tests a therapy"],
      ["T0Basic research · Mechanism and discovery", null],
      // Not labelled: the plain tag, as it was.
      ["T0Basic research", null],
    ]);
    const about = view.getByTestId("about").textContent!;
    for (const text of [
      "Mechanism and discovery",
      "T0 work that includes an experiment in a living animal.",
      "The work tests a drug, device, procedure or other intervention, at any stage.",
      "Animal work the abstract does not mention is missed.",
      "For staff use. These labels are not shown on public pages.",
    ]) {
      expect(about).toContain(text);
    }
  });

  it("without the split the page is as it was: no part, no tag, no control, no About entry", async () => {
    for (const [flag, session] of [["off", WCM], ["on", PARTNER]] as const) {
      vi.stubEnv("REPORT_T0_SUBSTAGE", flag);
      h.queryRaw.mockClear();
      const view = await page({ stage: ["T0-animal"], therapy: "1", basis: "cy" }, session as typeof WCM);
      expect(calls().some((c) => LABEL_SQL.test(c.text)), flag).toBe(false);
      const text = view.container.textContent!;
      for (const gone of ["Animal models", "Mechanism and discovery", "Tests a therapy", "For staff use"]) {
        expect(text, `${flag} ${gone}`).not.toContain(gone);
      }
      expect(view.container.querySelector('input[name="therapy"]'), flag).toBeNull();
      expect(view.container.querySelector('input[value^="T0-"]'), flag).toBeNull();
      expect(view.container.innerHTML, flag).not.toMatch(/T0-animal|therapy=1/);
      cleanup();
    }
  });

  it("loadReachCitedOfTotal counts cited beyond reviews of the papers in scope, under the params given", async () => {
    expect(await loadReachCitedOfTotal(reachStageParams(parseOn(""), "T0-mech"))).toEqual({ cited: 3, total: 5 });
    expect(calls().every((c) => c.text.includes("(p.in_vivo = 0 OR p.in_vivo IS NULL)"))).toBe(true);
  });
});

describe("the rail", () => {
  const rail = (p: ReturnType<typeof parse>) =>
    render(<DownstreamReachRail basePath={BASE} params={p} facets={FACETS} labels={LABELS} areas={[]} resetHref={null} />);
  const stageBoxes = (view: ReturnType<typeof rail>) =>
    [...view.getByTestId("downstream-reach-stage").querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((b) => [
      b.name,
      b.value,
      b.checked,
    ]);
  const sent = (view: ReturnType<typeof rail>) =>
    new FormData(view.getByTestId("downstream-reach-filters") as HTMLFormElement).getAll("stage");

  it("is the plain stage list without the split", () => {
    const view = rail(parse("stage=T0&stage=T1"));
    expect(stageBoxes(view)).toEqual([
      ["stage", "T0", true],
      ["stage", "T1", true],
      ["stage", "T2", false],
      ["stage", "T3-4", false],
      ["stage", "none", false],
    ]);
  });

  it("lists T0's two parts under it and the therapy box below; the parts carry T0's value", () => {
    const view = rail(parseOn("stage=T0&stage=T1"));
    expect(stageBoxes(view)).toEqual([
      ["", "on", true],
      ["stage", "T0-mech", true],
      ["stage", "T0-animal", true],
      ["stage", "T1", true],
      ["stage", "T2", false],
      ["stage", "T3-4", false],
      ["stage", "none", false],
      ["therapy", "1", false],
    ]);
    const labels = [...view.getByTestId("downstream-reach-stage").querySelectorAll("label")].map((l) => l.textContent);
    expect(labels.slice(0, 3)).toEqual(["T0 · Basic research", "Mechanism and discovery", "Animal models"]);
    expect(labels.at(-1)).toBe("Tests a therapy only");
    // The hidden `any` still rides, and both parts read back as all of T0.
    expect(sent(view)).toEqual(["any", "T0-mech", "T0-animal", "T1"]);
    expect(parseOn(new URLSearchParams(sent(view).map((v) => ["stage", String(v)])).toString())).toMatchObject({
      stages: ["T0", "T1"],
      substage: { part: null },
    });
  });

  it("a part alone ticks T0 and its own box; the therapy filter ticks its box", () => {
    const view = rail(parseOn("stage=T0-animal&therapy=1"));
    expect(stageBoxes(view).filter((b) => b[2])).toEqual([
      ["", "on", true],
      ["stage", "T0-animal", true],
      ["therapy", "1", true],
    ]);
  });

  it("ticking T0 ticks both parts, unticking it clears them, and a part sets T0", () => {
    // What each auto-submit sends: read as the form submits, after the boxes are set.
    const submitted: FormDataEntryValue[][] = [];
    vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (this: HTMLFormElement) {
      submitted.push(new FormData(this).getAll("stage"));
    });
    const view = rail(parseOn("stage=T1"));
    const t0 = view.getByTestId("stage-t0") as HTMLInputElement;
    const part = (v: string) => view.container.querySelector<HTMLInputElement>(`input[value="${v}"]`)!;
    expect(t0.checked).toBe(false);
    fireEvent.click(t0);
    expect([part("T0-mech").checked, part("T0-animal").checked]).toEqual([true, true]);
    // Unticking one part narrows to the other.
    fireEvent.click(part("T0-mech"));
    expect(t0.checked).toBe(true);
    expect(sent(view)).toEqual(["any", "T0-animal", "T1"]);
    fireEvent.click(part("T0-animal"));
    expect(t0.checked).toBe(false);
    expect(sent(view)).toEqual(["any", "T1"]);
    fireEvent.click(part("T0-mech"));
    expect(t0.checked).toBe(true);
    fireEvent.click(t0);
    expect([part("T0-mech").checked, part("T0-animal").checked]).toEqual([false, false]);
    expect(submitted).toEqual([
      ["any", "T0-mech", "T0-animal", "T1"],
      ["any", "T0-animal", "T1"],
      ["any", "T1"],
      ["any", "T0-mech", "T1"],
      ["any", "T1"],
    ]);
  });

  it("the chip and the summary name the part, and the therapy filter has a chip that takes it off", () => {
    const p = parseOn("stage=T0-animal&stage=T1&therapy=1&basis=cy&type=any");
    const chips = reachScopeItems(p, LABELS, (q) => q);
    expect(chips.map((c) => `${c.group}: ${c.value}`)).toEqual([
      "Stage: T0 Animal models; T1 · Early clinical research",
      "Tests a therapy: Only",
    ]);
    const off = new URLSearchParams(chips[1].removeHref!);
    expect([off.get("therapy"), off.getAll("stage")]).toEqual([null, ["T0-animal", "T1"]]);
    const sum = reachRailSummaries(p, LABELS).papers;
    expect(sum.summary).toBe("Any author position · any year · stage T0 Animal models, T1 · tests a therapy");
    expect(sum.changed).toBe(true);
    // A part is a changed stage filter, though the stages picked are the default's.
    const part = parseOn("stage=T0-mech&stage=T1");
    expect(reachActiveFilters(part)).toBe(reachActiveFilters(parseOn("stage=T0&stage=T1")) + 1);
    expect(reachActiveFilters({ ...part, substage: { part: "mech", therapy: true } })).toBe(reachActiveFilters(part) + 1);
  });
});
