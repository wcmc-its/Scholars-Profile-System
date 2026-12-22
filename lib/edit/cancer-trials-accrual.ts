/**
 * Report 30, Accrual and Physicians tabs. Both count subjects who went on a
 * treatment trial, by year, from the two hand-loaded accrual kinds
 * (`etl/cancer-trials/import.ts`), never summed together:
 *   - Accrual: team_accrual, by the subject's disease team. Subjects in the
 *     all-treatment file but in no team table (a team whose table was not
 *     sent) are the difference, per physician and year, and get their own row.
 *   - Physicians: physician_accrual, one row per treating physician, plus the
 *     share of current full-time faculty who never enrolled.
 * A unit view keeps the treating physician's department or division (today's,
 * or the last one for people who left), as the Summary tab does.
 *
 * Server-only (`@/lib/db`) for the loader; the rest is pure.
 */
import { db } from "@/lib/db";
import { givenFirst } from "@/lib/edit/cancer-open-trials";
import {
  loadSummaryData,
  type SummaryData,
  type SummaryScope,
} from "@/lib/edit/cancer-trials-summary";
import { recentAppointment } from "@/lib/wcm-appointments";

/** The first year either tab shows. Older years count only toward "ever". */
export const FIRST_YEAR = 2019;
/** The team key of subjects in the all-treatment file and in no team table. */
export const NO_TEAM_TABLE = "none";
/** MD, DO, MBBS, MBBCh, or a Bachelor of Medicine written MB or BM (Paul, 12-18). */
const MEDICAL = /\bM\.?D\b|MBBS|\bD\.?O\b|MBBCh|\bMB\b|\bBM\b/;
const FULL_TIME = "full_time_faculty";

export type TeamRow = {
  team: string;
  cwid: string | null;
  name: string | null;
  year: number;
  subjects: number;
};
export type PersonFacts = {
  /** Year of the earliest appointment start on file. */
  arrived: number | null;
  md: boolean;
  title: string | null;
  divName: string | null;
  /** `YYYY-MM` the last full-time faculty appointment ended (not current faculty). */
  left: string | null;
  /** `YYYY-MM` the last appointment ended, for someone never full-time. */
  ended: string | null;
};
export type AccrualData = SummaryData & {
  team: { dataDate: string; rows: TeamRow[] } | null;
  facts: Map<string, PersonFacts>;
};

/** A physician's key: the CWID, or the raw name the names file did not match.
 *  Null for the export's "#" row (no physician recorded). */
export const physicianKey = (r: { cwid: string | null; name: string | null }) =>
  r.cwid ?? (r.name ? `name:${r.name}` : null);

export function physicianName(d: AccrualData, key: string): string {
  return key.startsWith("name:") ? givenFirst(key.slice(5)) : (d.people.get(key)?.name ?? key);
}

const inScope = (d: AccrualData, s: SummaryScope, cwid: string | null) =>
  s.person(cwid ? d.people.get(cwid) : undefined);

/** The data date's year: the last (partial) year shown. */
export const lastYear = (d: AccrualData) => Number(d.accrual?.dataDate.slice(0, 4) ?? 0);

// ---------------------------------------------------------------------------
// Accrual: one cell per team, physician and year.

export type Cell = { team: string; key: string; year: number; n: number };

export function accrualCells(d: AccrualData, s: SummaryScope): Cell[] {
  if (!d.accrual || !d.team) return [];
  const last = lastYear(d);
  const keep = (r: { cwid: string | null; name: string | null; year: number }) =>
    r.year >= FIRST_YEAR && r.year <= last && physicianKey(r) !== null && inScope(d, s, r.cwid);
  const out: Cell[] = [];
  const teamSum = new Map<string, number>();
  for (const r of d.team.rows) {
    if (!keep(r) || r.subjects === 0) continue;
    const key = physicianKey(r)!;
    out.push({ team: r.team, key, year: r.year, n: r.subjects });
    teamSum.set(`${key}|${r.year}`, (teamSum.get(`${key}|${r.year}`) ?? 0) + r.subjects);
  }
  const all = new Map<string, number>();
  for (const r of d.accrual.rows) {
    if (!keep(r)) continue;
    const k = `${physicianKey(r)}|${r.year}`;
    all.set(k, (all.get(k) ?? 0) + r.subjects);
  }
  for (const [k, n] of all) {
    const rest = n - (teamSum.get(k) ?? 0);
    const i = k.lastIndexOf("|");
    // ponytail: a team total above the all-treatment total (not seen in the
    // 12-17 files) is not taken away from anyone; the tables then add up to more.
    if (rest > 0) out.push({ team: NO_TEAM_TABLE, key: k.slice(0, i), year: Number(k.slice(i + 1)), n: rest });
  }
  return out;
}

export const sumCells = (cells: readonly Cell[], f: (c: Cell) => boolean = () => true) =>
  cells.reduce((s, c) => (f(c) ? s + c.n : s), 0);

/** The three physicians with the most subjects in view, for "Leave out". */
export function topPhysicians(cells: readonly Cell[], n = 3): Array<{ key: string; n: number }> {
  const by = new Map<string, number>();
  for (const c of cells) by.set(c.key, (by.get(c.key) ?? 0) + c.n);
  return [...by]
    .map(([key, v]) => ({ key, n: v }))
    .sort((a, b) => b.n - a.n || a.key.localeCompare(b.key))
    .slice(0, n);
}

// ---------------------------------------------------------------------------
// Physicians: one row per treating physician with a subject since FIRST_YEAR.

export type PhysicianRow = {
  key: string;
  cwid: string | null;
  name: string;
  dept: string | null;
  div: string | null;
  /** FIRST_YEAR to the last year, in order. */
  years: number[];
  total: number;
  left: string | null;
  ended: string | null;
};

export function physicianRows(d: AccrualData, s: SummaryScope): PhysicianRow[] {
  if (!d.accrual) return [];
  const last = lastYear(d);
  const by = new Map<string, PhysicianRow>();
  for (const r of d.accrual.rows) {
    const key = physicianKey(r);
    if (!key || r.year < FIRST_YEAR || r.year > last || !inScope(d, s, r.cwid)) continue;
    let row = by.get(key);
    if (!row) {
      const p = r.cwid ? d.people.get(r.cwid) : undefined;
      const f = r.cwid ? d.facts.get(r.cwid) : undefined;
      row = {
        key,
        cwid: r.cwid,
        name: physicianName(d, key),
        dept: p?.deptName ?? null,
        div: f?.divName ?? null,
        years: Array.from({ length: last - FIRST_YEAR + 1 }, () => 0),
        total: 0,
        left: f?.left ?? null,
        ended: f?.ended ?? null,
      };
      by.set(key, row);
    }
    row.years[r.year - FIRST_YEAR] += r.subjects;
    row.total += r.subjects;
  }
  return [...by.values()]
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Never enrolled: current full-time faculty of the unit.

export type FacultyRow = {
  cwid: string;
  name: string;
  title: string | null;
  arrived: number | null;
  md: boolean;
  /** Enrolled in any year of the file, since three years before the last, in the last. */
  ever: boolean;
  recent: boolean;
  thisYear: boolean;
};

export function facultyRows(d: AccrualData, s: SummaryScope): FacultyRow[] {
  const last = lastYear(d);
  const enrolled = new Map<string, Set<number>>();
  for (const r of d.accrual?.rows ?? [])
    if (r.cwid && r.subjects > 0)
      enrolled.set(r.cwid, (enrolled.get(r.cwid) ?? new Set()).add(r.year));
  return d.faculty
    .filter((p) => s.person(p))
    .map((p) => {
      const ys = [...(enrolled.get(p.cwid) ?? [])];
      const f = d.facts.get(p.cwid);
      return {
        cwid: p.cwid,
        name: p.name,
        title: f?.title ?? null,
        arrived: f?.arrived ?? null,
        md: f?.md ?? false,
        ever: ys.length > 0,
        recent: ys.some((y) => y >= last - 3),
        thisYear: ys.includes(last),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The earliest year in the physician file, for "ever". */
export const firstFileYear = (d: AccrualData) =>
  Math.min(...(d.accrual?.rows ?? []).map((r) => r.year), lastYear(d));

// ---------------------------------------------------------------------------
// Params. `type` and `unit` are the person filter's.

export const PHYS_FILTERS = ["left", "um"] as const;
export const NEVER_KEYS = ["all", "ever", "recent", "year"] as const;
export type NeverKey = (typeof NEVER_KEYS)[number];
export const ARRIVAL_KEYS = ["any", "new", "old"] as const;
export type ArrivalKey = (typeof ARRIVAL_KEYS)[number];

export type AccrualParams = {
  subunit: string;
  /** Physician keys left out of the second figure. */
  leave: string[];
  /** The open list: a team key or "all", optionally a year, a physician, and
   *  whether the left-out physicians are dropped. Null = no list. */
  list: { team: string; year: number | null; key: string | null; without: boolean } | null;
};

const year = (v: string | null) => (v && /^\d{4}$/.test(v) ? Number(v) : null);

export function parseAccrualParams(sp: URLSearchParams): AccrualParams {
  const team = sp.get("lt");
  return {
    subunit: sp.get("subunit") ?? "",
    leave: [...new Set(sp.getAll("leave").filter(Boolean))].slice(0, 3),
    list: team
      ? { team, year: year(sp.get("ly")), key: sp.get("lp") || null, without: sp.get("lw") === "1" }
      : null,
  };
}

export type PhysiciansParams = {
  subunit: string;
  /** "" all, "left", "um" (names not matched), or a year. */
  phys: string;
  who: "md" | "all";
  arrive: number | null;
  names: { key: NeverKey; arrival: ArrivalKey } | null;
};

export function parsePhysiciansParams(sp: URLSearchParams): PhysiciansParams {
  const phys = sp.get("phys") ?? "";
  const [k, a] = (sp.get("names") ?? "").split("~");
  return {
    subunit: sp.get("subunit") ?? "",
    phys: PHYS_FILTERS.some((f) => f === phys) || /^\d{4}$/.test(phys) ? phys : "",
    who: sp.get("who") === "all" ? "all" : "md",
    arrive: year(sp.get("arrive")),
    names:
      NEVER_KEYS.some((x) => x === k) && ARRIVAL_KEYS.some((x) => x === a)
        ? { key: k as NeverKey, arrival: a as ArrivalKey }
        : null,
  };
}

/** REPORT_CANCER_TRIALS_PHYSICIANS === "on". Off: no Physicians tab (per-
 *  physician counts wait for an answer on who may see them). */
export function isCancerTrialsPhysiciansEnabled(): boolean {
  return process.env.REPORT_CANCER_TRIALS_PHYSICIANS === "on";
}

// ---------------------------------------------------------------------------
// Loader.

const ym = (d: Date) => d.toISOString().slice(0, 7);

export async function loadAccrualData(): Promise<AccrualData> {
  const [base, teamLoad] = await Promise.all([
    loadSummaryData(),
    db.read.trialDataLoad.findFirst({
      where: { kind: "team_accrual" },
      orderBy: [{ loadedAt: "desc" }, { id: "desc" }],
      select: { id: true, dataDate: true },
    }),
  ]);
  const cwids = [...base.people.keys()];
  const faculty = new Set(base.faculty.map((p) => p.cwid));
  const [teamRows, appts, scholars, divs] = await Promise.all([
    teamLoad
      ? db.read.trialAccrualCount.groupBy({
          by: ["subjectDiseaseTeam", "physicianCwid", "physicianName", "year"],
          where: { loadId: teamLoad.id },
          _sum: { subjects: true },
        })
      : [],
    db.read.wcmAppointment.findMany({
      where: { cwid: { in: cwids }, ...recentAppointment },
      select: { cwid: true, personType: true, startDate: true, endDate: true },
    }),
    db.read.scholar.findMany({
      where: { cwid: { in: [...faculty] } },
      select: { cwid: true, postnominal: true, primaryTitle: true },
    }),
    db.read.division.findMany({ select: { code: true, name: true } }),
  ]);

  const divName = new Map(divs.map((x) => [x.code, x.name]));
  const sch = new Map(scholars.map((x) => [x.cwid, x]));
  const byCwid = new Map<string, typeof appts>();
  for (const a of appts) byCwid.set(a.cwid, [...(byCwid.get(a.cwid) ?? []), a]);
  const today = new Date();
  /** When every appointment in `L` has ended: the latest end. */
  const endOf = (L: typeof appts) =>
    L.length > 0 && L.every((a) => a.endDate !== null && a.endDate <= today)
      ? ym(L.reduce((m, a) => (a.endDate! > m ? a.endDate! : m), L[0].endDate!))
      : null;

  const facts = new Map<string, PersonFacts>();
  for (const cwid of cwids) {
    const L = byCwid.get(cwid) ?? [];
    const starts = L.flatMap((a) => (a.startDate ? [a.startDate.getUTCFullYear()] : []));
    const current = faculty.has(cwid);
    const ft = L.filter((a) => a.personType === FULL_TIME);
    const left = current ? null : endOf(ft);
    const divCode = base.people.get(cwid)?.divCode;
    facts.set(cwid, {
      arrived: starts.length > 0 ? Math.min(...starts) : null,
      md: MEDICAL.test(sch.get(cwid)?.postnominal ?? ""),
      title: sch.get(cwid)?.primaryTitle ?? null,
      divName: divCode ? (divName.get(divCode) ?? null) : null,
      left,
      ended: current || left || ft.length > 0 ? null : endOf(L),
    });
  }

  return {
    ...base,
    team: teamLoad
      ? {
          dataDate: teamLoad.dataDate.toISOString().slice(0, 10),
          rows: teamRows.flatMap((r) =>
            r.subjectDiseaseTeam
              ? [
                  {
                    team: r.subjectDiseaseTeam,
                    cwid: r.physicianCwid,
                    name: r.physicianName,
                    year: r.year,
                    subjects: r._sum.subjects ?? 0,
                  },
                ]
              : [],
          ),
        }
      : null,
    facts,
  };
}
