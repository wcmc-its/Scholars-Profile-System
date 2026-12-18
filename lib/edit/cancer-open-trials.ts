/**
 * Report 30, Open trials tab: the cancer center's open protocol portfolio
 * (`trial_protocol`, hand-loaded, see `etl/cancer-trials/import.ts`).
 *
 * Counted by the trial: its department and division are the ones the
 * portfolio records ("Medicine-Hematology and Medical Oncology"), its disease
 * team is its primary team, and its subjects are everyone on it. A department
 * view keeps the trials whose recorded department is the unit's name; a
 * division view, whose recorded division is. Every protocol carries a
 * department; only some carry a PI CWID, so the PI's appointment is not used.
 *
 * Every count on the tab is taken under the other picks, so it equals the
 * list its link opens (`buildOpenTrialsView`).
 *
 * Server-only (`@/lib/db`) for the loader; the rest is pure.
 */
import { db } from "@/lib/db";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";

/** The export writes teams in capitals; the report shows these. An unknown
 *  team shows as written. */
const TEAM_NAMES: Record<string, string> = {
  GU: "Genitourinary (GU)",
  BREAST: "Breast",
  "MYELOID DISORDERS (INCLUDES ALL)": "Myeloid and acute leukemia",
  "GI UPPER": "Upper GI",
  LYMPHOMA: "Lymphoma",
  "GI LOWER": "Lower GI",
  "MULTIPLE MYELOMA": "Myeloma",
  BMT: "Transplant and cell therapy",
  THORACIC: "Thoracic",
  "CUTANEOUS ONCOLOGY & MELANOMA": "Cutaneous and melanoma",
  "NEURO-ONCOLOGY": "Neuro-oncology",
  PEDIATRICS: "Pediatrics",
  "ENT ENDOCRINE": "Head, neck and endocrine",
  "PHASE I & DISEASE AGNOSTIC": "Phase 1 and disease agnostic",
  "GYNECOLOGIC ONCOLOGY": "Gynecologic oncology",
};
export const NO_TEAM = "No disease team recorded";
export const NO_DIVISION = "No division recorded";
export function teamLabel(raw: string | null): string {
  const t = raw?.trim();
  return t ? (TEAM_NAMES[t.toUpperCase()] ?? t) : NO_TEAM;
}

/** "Medicine-Hematology and Medical Oncology" → ["Medicine", "Hematology and Medical Oncology"]. */
export function splitDepartment(raw: string | null): { dept: string; div: string | null } {
  const s = raw?.trim() ?? "";
  const i = s.indexOf("-");
  if (i < 0) return { dept: s, div: null };
  return { dept: s.slice(0, i).trim(), div: s.slice(i + 1).trim() || null };
}

/** "Surname, Given[, Middle]" → "Given Middle Surname"; anything else as written. */
export function givenFirst(raw: string): string {
  const p = raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return p.length >= 2 ? [...p.slice(1), p[0]].join(" ") : raw.trim();
}

export type OpenTrial = {
  protocolNumber: string;
  nctId: string | null;
  title: string;
  type: string;
  sponsorType: string | null;
  team: string;
  dept: string;
  div: string | null;
  /** The PI's Scholars name, and CWID, when the names file matched and the
   *  person is in Scholars; otherwise the raw name, given name first. */
  pi: { name: string; cwid: string | null } | null;
  /** `YYYY-MM-DD`; null when the file has none. */
  opened: string | null;
  target: number | null;
  total: number;
  m12: number;
  m6: number;
  m1: number;
};

export type OpenTrialsData = { dataDate: string; trials: OpenTrial[] };

export const TREATMENT = "Treatment";
/** `?protocol=other`: every type but Treatment. */
export const OTHER_TYPES = "other";
export const typeMatches = (type: string, t: OpenTrial) =>
  !type || (type === OTHER_TYPES ? t.type !== TREATMENT : t.type === type);
export const SORTS = ["m12", "m6", "m1", "total", "target", "opened"] as const;
export type OpenTrialsSort = (typeof SORTS)[number];
export const FLAGS = ["near", "stall", "old"] as const;
export type OpenTrialsFlag = (typeof FLAGS)[number];

export type OpenTrialsParams = {
  /** Department (center view) or division (department view); "" = all. */
  unit: string;
  /** Display team; "" = all. */
  team: string;
  /** Protocol type; "" = all. Default Treatment. */
  type: string;
  flag: OpenTrialsFlag | null;
  /** "before-2020" or a year; null = every year. */
  year: string | null;
  sort: OpenTrialsSort;
};

export function parseOpenTrialsParams(sp: URLSearchParams): OpenTrialsParams {
  const type = sp.get("protocol");
  const flag = sp.get("flag");
  const year = sp.get("year");
  const sort = sp.get("sort");
  return {
    unit: sp.get("subunit") ?? "",
    team: sp.get("team") ?? "",
    type: type === null ? TREATMENT : type === "all" ? "" : type,
    flag: FLAGS.find((f) => f === flag) ?? null,
    year: year === "before-2020" || (year && /^\d{4}$/.test(year)) ? year : null,
    sort: SORTS.find((s) => s === sort) ?? "m12",
  };
}

/** The query for a set of params, defaults left out. */
export function openTrialsQuery(p: OpenTrialsParams): string {
  const q = new URLSearchParams();
  if (p.unit) q.set("subunit", p.unit);
  if (p.team) q.set("team", p.team);
  if (p.type !== TREATMENT) q.set("protocol", p.type || "all");
  if (p.flag) q.set("flag", p.flag);
  if (p.year) q.set("year", p.year);
  if (p.sort !== "m12") q.set("sort", p.sort);
  return q.toString();
}

/** "Open a year or more": opened before the first of the month one year
 *  before the data date (data through 2026-10-14 → before 2025-10-01), so a
 *  trial counted has had a full 12-month window. */
export function openYearCut(dataDate: string): string {
  return `${Number(dataDate.slice(0, 4)) - 1}-${dataDate.slice(5, 7)}-01`;
}

export const nearTarget = (t: OpenTrial) =>
  t.target !== null && t.target > 0 && t.total * 10 >= t.target * 9;
export const yearOf = (t: OpenTrial) =>
  t.opened === null ? null : t.opened < "2020" ? "before-2020" : t.opened.slice(0, 4);

/** Which trials belong to the unit in view, and the unit filter's key within it. */
export function scopeTrials(
  trials: readonly OpenTrial[],
  kind: ReportableUnitKind,
  unitName: string,
): { trials: OpenTrial[]; unitOf: ((t: OpenTrial) => string) | null } {
  const same = (a: string | null, b: string) => (a ?? "").toLowerCase() === b.trim().toLowerCase();
  if (kind === "department") {
    return {
      trials: trials.filter((t) => same(t.dept, unitName)),
      unitOf: (t) => t.div ?? NO_DIVISION,
    };
  }
  if (kind === "division")
    return { trials: trials.filter((t) => same(t.div, unitName)), unitOf: null };
  return { trials: [...trials], unitOf: (t) => t.dept };
}

export type OpenTrialsView = {
  unitOptions: string[];
  teamOptions: string[];
  typeOptions: string[];
  /** Under the three filters (unit, team, type), before flag and year. */
  filtered: number;
  /** The list: the three filters, the flag and the year; sorted. */
  list: OpenTrial[];
  sums: { m12: number; m6: number; m1: number; total: number };
  /** Within the three filters and the year, before the flag. */
  inYear: number;
  near: number;
  old: number;
  stall: number;
  /** Within the three filters and the flag, before the year. */
  byYear: Array<{ year: string; count: number }>;
  /** Within unit, type, flag and year, before the team. */
  byTeam: Array<{ team: string; count: number; m12: number }>;
};

const sum = (L: readonly OpenTrial[], k: "m12" | "m6" | "m1" | "total") =>
  L.reduce((s, t) => s + t[k], 0);

export function buildOpenTrialsView(
  scoped: readonly OpenTrial[],
  unitOf: ((t: OpenTrial) => string) | null,
  p: OpenTrialsParams,
  dataDate: string,
): OpenTrialsView {
  const cut = openYearCut(dataDate);
  const isOld = (t: OpenTrial) => t.opened !== null && t.opened < cut;
  const stall = (t: OpenTrial) => isOld(t) && t.m12 === 0;
  const F = (t: OpenTrial) =>
    !p.flag || (p.flag === "near" ? nearTarget(t) : p.flag === "stall" ? stall(t) : isOld(t));
  const Y = (t: OpenTrial) => !p.year || yearOf(t) === p.year;
  const uniq = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));

  const U = scoped.filter((t) => !unitOf || !p.unit || unitOf(t) === p.unit);
  const T = U.filter((t) => typeMatches(p.type, t));
  const B = T.filter((t) => !p.team || t.team === p.team);
  const By = B.filter(Y);
  const list = By.filter(F);
  const desc = (k: Exclude<OpenTrialsSort, "opened">) => (a: OpenTrial, b: OpenTrial) =>
    (b[k] ?? -1) - (a[k] ?? -1) || b.total - a.total;
  list.sort(
    p.sort === "opened"
      ? (a, b) => (b.opened ?? "").localeCompare(a.opened ?? "") || b.total - a.total
      : desc(p.sort),
  );

  const last = Number(dataDate.slice(0, 4));
  const years = [
    "before-2020",
    ...Array.from({ length: Math.max(0, last - 2019) }, (_, i) => String(2020 + i)),
  ];
  const Bf = B.filter(F);
  const old = By.filter(isOld);
  const teamRows = new Map<string, OpenTrial[]>();
  for (const t of T) if (!teamRows.has(t.team)) teamRows.set(t.team, []);
  for (const t of T.filter((x) => F(x) && Y(x))) teamRows.get(t.team)!.push(t);

  return {
    unitOptions: unitOf ? uniq(scoped.map(unitOf)) : [],
    teamOptions: uniq(U.map((t) => t.team)),
    typeOptions: uniq(scoped.map((t) => t.type)).filter((t) => t !== TREATMENT),
    filtered: B.length,
    list,
    sums: {
      m12: sum(list, "m12"),
      m6: sum(list, "m6"),
      m1: sum(list, "m1"),
      total: sum(list, "total"),
    },
    inYear: By.length,
    near: By.filter(nearTarget).length,
    old: old.length,
    stall: old.filter((t) => t.m12 === 0).length,
    byYear: years.map((year) => ({ year, count: Bf.filter((t) => yearOf(t) === year).length })),
    byTeam: [...teamRows]
      .map(([team, L]) => ({ team, count: L.length, m12: sum(L, "m12") }))
      .sort((a, b) => b.count - a.count || a.team.localeCompare(b.team)),
  };
}

/** The latest portfolio load, or null when none has run. */
export async function loadOpenTrials(): Promise<OpenTrialsData | null> {
  const load = await db.read.trialDataLoad.findFirst({
    where: { kind: "portfolio" },
    orderBy: [{ loadedAt: "desc" }, { id: "desc" }],
    select: { id: true, dataDate: true },
  });
  if (!load) return null;
  const rows = await db.read.trialProtocol.findMany({ where: { loadId: load.id } });
  const cwids = [...new Set(rows.flatMap((r) => (r.piCwid ? [r.piCwid] : [])))];
  const scholars = cwids.length
    ? await db.read.scholar.findMany({
        where: { cwid: { in: cwids }, deletedAt: null, status: "active" },
        select: { cwid: true, preferredName: true },
      })
    : [];
  const nameOf = new Map(scholars.map((s) => [s.cwid, s.preferredName]));
  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  return {
    dataDate: iso(load.dataDate)!,
    trials: rows.map((r) => {
      const { dept, div } = splitDepartment(r.department);
      const known = r.piCwid ? nameOf.get(r.piCwid) : undefined;
      return {
        protocolNumber: r.protocolNumber,
        nctId: r.nctId,
        title: r.title?.trim() || r.shortTitle?.trim() || r.protocolNumber,
        type: r.protocolType?.trim() || "Not recorded",
        sponsorType: r.dt4SponsorType,
        team: teamLabel(r.primaryDiseaseTeam),
        dept: dept || "Not recorded",
        div: r.division?.trim() || div,
        pi: known
          ? { name: known, cwid: r.piCwid }
          : r.piName
            ? { name: givenFirst(r.piName), cwid: null }
            : null,
        opened: iso(r.firstOpenDate),
        target: r.targetAccrual,
        total: r.accrualTotal ?? 0,
        m12: r.accrual12m ?? 0,
        m6: r.accrual6m ?? 0,
        m1: r.accrual1m ?? 0,
      };
    }),
  };
}
