/**
 * Report 30, Summary tab: one unit's open cancer trials, treatment accrual by
 * year and active federal cancer awards, plus a comparison of all departments
 * (totals only, no names).
 *
 * Three rollups, never mixed:
 *   - Trials and their 12-month subjects: the department and division the
 *     portfolio records for the trial (as the Open trials tab,
 *     `lib/edit/cancer-open-trials.ts`).
 *   - Subjects by year: the treating physician's department or division, today's
 *     appointment, or the last one for people who left (`trial_accrual_count`,
 *     kind physician_accrual, treatment trials only).
 *   - Awards: the leader's department or division, current full-time faculty
 *     only (`cancer_center_funding_award`, the Table 2A review, so cancer
 *     center members only), active today, reviewed cancer-relevant share above
 *     0%, federal by `federalKind`, training, NSF GRFP and center core grants left out.
 *
 * Server-only (`@/lib/db`) for the loader; the rest is pure.
 */
import { db } from "@/lib/db";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import { CANCER_CENTER_CODE } from "@/lib/edit/cancer-clinical-trials-report";
import {
  loadOpenTrials,
  NO_DIVISION,
  openYearCut,
  TREATMENT,
  type OpenTrial,
  type OpenTrialsData,
} from "@/lib/edit/cancer-open-trials";
import { recentAppointment } from "@/lib/wcm-appointments";

/** Where the faculty counts are taken: Weill Cornell Medicine full-time faculty. */
const FACULTY_TYPE = "full_time_faculty";
const FACULTY_ORG = "WCMC";

// ---------------------------------------------------------------------------
// The federal rule (from the 12-18 analysis, with its fixes).

/** NIH institute codes that may follow the activity code. The list keeps
 *  internal numbers ("MSKCC 254279") and ARPA-H numbers from passing as NIH. */
const IC = "AA AG AI AR AT CA DA DC DE DK EB ES EY GM HD HG HL HS LM MD MH NR NS OD RR TR TW".split(
  " ",
);
/** Activity code (has a digit, so "VCUHS 242656" is not one) + institute + six digits. */
const NIH_NUMBER = new RegExp(
  `(?<![A-Z])(?=[A-Z]{0,2}\\d)([A-Z][A-Z0-9]{2})\\s?(${IC.join("|")})\\s?(\\d{6})`,
);
const NIH_SPONSOR =
  /^(National Cancer Institute|National Institutes? (of|on|for) |National Inst of|National Center for (Advancing|Complementary)|National Library of Medicine|National Eye Institute|National Human Genome|National Heart|National Institutes of Health)/i;
/** PCORI is not a federal agency. ARPA-H and ACL are (Paul, 12-18). */
const OTHER_FEDERAL_SPONSOR =
  /Agency for Healthcare Research|Centers for Disease Control|National Science Foundation|Department of Defense|Advanced Research Projects Agency for Health|Administration for Community Living/i;
/** DoD awards and NIH contracts that reach WCM through another institution. */
const VIA_NUMBER = /^(HT9425|W81XWH|75N9|HHSN)/;
/** Training, CTSA hub and center core mechanisms: left out. */
const LEFT_OUT = new Set("UL1 KL2 TL1 T32 T35 T90 R25 K12 P30 C06 U2C D43 R13 R38".split(" "));
/** Non-NIH fellowships, left out with the training codes (Paul, 12-18). The award
 *  file carries NSF GRFP under an internal number, so the program name in the
 *  title is the only mark; a bare "fellowship" title word is not used. */
const nonNihFellowship = (r: AwardFileRow) =>
  /National Science Foundation/i.test(r.sponsor) &&
  /\bGRFP\b|Graduate Research Fellowship/i.test(r.title);

/** The award's core number ("R01CA123456") and activity code, or the number as written. */
export function awardCore(projectNumber: string): { mech: string; core: string } {
  const m = NIH_NUMBER.exec(projectNumber.replace(/Al(?=\d{6})/g, "AI"));
  return m ? { mech: m[1], core: m[1] + m[2] + m[3] } : { mech: "", core: projectNumber.trim() };
}

export const FEDERAL_KINDS = ["nih", "via", "other"] as const;
export type FederalKind = (typeof FEDERAL_KINDS)[number];

/** NIH paid directly, another federal agency, a federal award through another
 *  institution (by its number), or null: not federal. */
export function federalKind(sponsor: string, projectNumber: string): FederalKind | null {
  if (NIH_SPONSOR.test(sponsor)) return "nih";
  if (OTHER_FEDERAL_SPONSOR.test(sponsor)) return "other";
  if (awardCore(projectNumber).mech || VIA_NUMBER.test(projectNumber.trim())) return "via";
  return null;
}

/** Titles the award file uses for a subproject; a real one is taken from
 *  another row of the same award and leader when there is one. */
const placeholderTitle = (t: string) =>
  t.startsWith("Subproject for Institution #") ||
  t === "Project 2" ||
  t === "CTIC-Core Budget" ||
  t.includes("TBD");

export type AwardFileRow = {
  projectNumber: string;
  cwid: string | null;
  sponsor: string;
  /** `YYYY-MM-DD` */
  start: string;
  end: string;
  pct: number | null;
  /** "human" when the cancer center reviewed the share. */
  pctSource: string;
  title: string;
};

export type Award = {
  core: string;
  cwid: string;
  sponsor: string;
  kind: FederalKind;
  pct: number;
  reviewed: boolean;
  title: string;
  /** Latest end year over the award's rows for this leader. */
  endYear: string;
};

/** One row per award and leader: active on `asOf`, share above 0%, federal,
 *  not training, core or a non-NIH fellowship, led by one of `faculty`. */
export function qualifyingAwards(
  rows: readonly AwardFileRow[],
  asOf: string,
  faculty: ReadonlySet<string>,
): Award[] {
  const all = new Map<string, AwardFileRow[]>();
  const key = (r: AwardFileRow) => `${awardCore(r.projectNumber).core}|${r.cwid}`;
  for (const r of rows) if (r.cwid) all.set(key(r), [...(all.get(key(r)) ?? []), r]);
  const out = new Map<string, Award>();
  for (const r of rows) {
    if (!r.cwid || !faculty.has(r.cwid) || out.has(key(r))) continue;
    const { mech, core } = awardCore(r.projectNumber);
    // CTSA hub components carry no award number, only the sponsor.
    if (LEFT_OUT.has(mech) || (!mech && /Advancing Translational/.test(r.sponsor))) continue;
    if (nonNihFellowship(r)) continue;
    const kind = federalKind(r.sponsor, r.projectNumber);
    if (!kind || r.pct === null || r.pct <= 0 || r.start > asOf || r.end < asOf) continue;
    const mine = all.get(key(r))!;
    const real = mine
      .filter((x) => x.title.trim() && !placeholderTitle(x.title))
      .sort((a, b) => a.start.localeCompare(b.start) || a.title.length - b.title.length)[0];
    out.set(key(r), {
      core,
      cwid: r.cwid,
      sponsor: r.sponsor,
      kind,
      pct: r.pct,
      reviewed: r.pctSource === "human",
      title: placeholderTitle(r.title) ? (real?.title ?? r.title) : r.title,
      endYear: mine.reduce((m, x) => (x.end > m ? x.end : m), r.end).slice(0, 4),
    });
  }
  return [...out.values()].sort(
    (a, b) => a.core.localeCompare(b.core) || a.cwid.localeCompare(b.cwid),
  );
}

// ---------------------------------------------------------------------------
// Scope and the numbers.

export type Person = {
  cwid: string;
  name: string;
  deptName: string | null;
  deptCode: string | null;
  divCode: string | null;
};
export type AccrualRow = {
  cwid: string | null;
  name: string | null;
  year: number;
  subjects: number;
};

export type SummaryData = {
  portfolio: OpenTrialsData | null;
  accrual: { dataDate: string; rows: AccrualRow[] } | null;
  awards: { cycle: string; asOf: string; list: Award[] } | null;
  /** Current full-time faculty. */
  faculty: Person[];
  /** Faculty, and the treating physicians who are not. */
  people: Map<string, Person>;
};

export type SummaryScope = {
  trial: (t: OpenTrial) => boolean;
  /** undefined = a physician name the names file did not match. */
  person: (p: Person | undefined) => boolean;
  /** Trials split by the portfolio's division (a department in view). */
  byDivision: boolean;
};

const same = (a: string | null | undefined, b: string) =>
  (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

/** The unit in view; in the center view, `subunit` narrows to one department
 *  by name (the portfolio's department, the people's department). */
export function summaryScope(
  kind: ReportableUnitKind,
  code: string,
  unitName: string,
  subunit: string,
): SummaryScope {
  if (kind === "department")
    return {
      trial: (t) => same(t.dept, unitName),
      person: (p) => p?.deptCode === code,
      byDivision: true,
    };
  if (kind === "division")
    return {
      trial: (t) => same(t.div, unitName),
      person: (p) => p?.divCode === code,
      byDivision: false,
    };
  if (subunit)
    return {
      trial: (t) => same(t.dept, subunit),
      person: (p) => same(p?.deptName, subunit),
      byDivision: false,
    };
  return { trial: () => true, person: () => true, byDivision: false };
}

const sumBy = <T>(L: readonly T[], f: (x: T) => number) => L.reduce((s, x) => s + f(x), 0);

export type Summary = {
  trials: {
    open: number;
    tx: number;
    other: number;
    txM12: number;
    otherM12: number;
    /** Treatment trials open a year or more, and of them none in 12 months. */
    old: number;
    stall: number;
    /** Treatment trials opened in the data date's year. */
    openedThisYear: number;
    byType: Array<{ type: string; n: number; m12: number }>;
    byDivision: Array<{ div: string; n: number; tx: number }>;
  } | null;
  /** Subjects on treatment trials by year, 2019 to the data date's year. */
  accrual: Array<{ year: number; n: number }> | null;
  /** Subjects with no physician recorded (whole center only). */
  noPhysician: number;
  awards: {
    list: Award[];
    leaders: number;
    awards: number;
    nih: number;
    via: number;
    other: number;
    partial: number;
  } | null;
  faculty: number;
};

const distinct = (L: readonly Award[], f: (a: Award) => boolean = () => true) =>
  new Set(L.filter(f).map((a) => a.core)).size;

export function buildSummary(d: SummaryData, s: SummaryScope, whole: boolean): Summary {
  let trials: Summary["trials"] = null;
  if (d.portfolio) {
    const L = d.portfolio.trials.filter(s.trial);
    const tx = L.filter((t) => t.type === TREATMENT);
    const other = L.filter((t) => t.type !== TREATMENT);
    const cut = openYearCut(d.portfolio.dataDate);
    const old = tx.filter((t) => t.opened !== null && t.opened < cut);
    const year = d.portfolio.dataDate.slice(0, 4);
    const types = new Map<string, OpenTrial[]>();
    for (const t of L) types.set(t.type, [...(types.get(t.type) ?? []), t]);
    const divs = new Map<string, OpenTrial[]>();
    for (const t of L)
      divs.set(t.div ?? NO_DIVISION, [...(divs.get(t.div ?? NO_DIVISION) ?? []), t]);
    trials = {
      open: L.length,
      tx: tx.length,
      other: other.length,
      txM12: sumBy(tx, (t) => t.m12),
      otherM12: sumBy(other, (t) => t.m12),
      old: old.length,
      stall: old.filter((t) => t.m12 === 0).length,
      openedThisYear: tx.filter((t) => t.opened?.startsWith(year)).length,
      byType: [...types]
        .map(([type, x]) => ({ type, n: x.length, m12: sumBy(x, (t) => t.m12) }))
        .sort((a, b) => b.n - a.n || a.type.localeCompare(b.type)),
      byDivision: s.byDivision
        ? [...divs]
            .map(([div, x]) => ({
              div,
              n: x.length,
              tx: x.filter((t) => t.type === TREATMENT).length,
            }))
            .sort((a, b) => b.n - a.n || a.div.localeCompare(b.div))
        : [],
    };
  }

  let accrual: Summary["accrual"] = null;
  let noPhysician = 0;
  if (d.accrual) {
    const last = Number(d.accrual.dataDate.slice(0, 4));
    const by = new Map<number, number>();
    for (let y = 2019; y <= last; y++) by.set(y, 0);
    for (const r of d.accrual.rows) {
      if (!r.cwid && !r.name) {
        if (whole) noPhysician += r.subjects;
        continue;
      }
      if (!by.has(r.year) || !s.person(r.cwid ? d.people.get(r.cwid) : undefined)) continue;
      by.set(r.year, by.get(r.year)! + r.subjects);
    }
    accrual = [...by].map(([year, n]) => ({ year, n }));
  }

  let awards: Summary["awards"] = null;
  if (d.awards) {
    const list = d.awards.list.filter((a) => s.person(d.people.get(a.cwid)));
    awards = {
      list,
      leaders: new Set(list.map((a) => a.cwid)).size,
      awards: distinct(list),
      nih: distinct(list, (a) => a.kind === "nih"),
      via: distinct(list, (a) => a.kind === "via"),
      other: distinct(list, (a) => a.kind === "other"),
      partial: distinct(list, (a) => a.pct < 100),
    };
  }

  return {
    trials,
    accrual,
    noPhysician,
    awards,
    faculty: d.faculty.filter((p) => s.person(p)).length,
  };
}

export type DepartmentRow = {
  dept: string;
  open: number;
  tx: number;
  other: number;
  txM12: number;
  otherM12: number;
  faculty: number;
  leaders: number;
  awards: number;
};

/** Every department with an open trial, a qualifying award or a treatment
 *  subject since 2019. Totals only. */
export function departmentRows(d: SummaryData): DepartmentRow[] {
  const names = new Map<string, string>();
  const add = (n: string | null | undefined) => {
    if (n?.trim() && !names.has(n.trim().toLowerCase()))
      names.set(n.trim().toLowerCase(), n.trim());
  };
  for (const t of d.portfolio?.trials ?? []) add(t.dept);
  for (const a of d.awards?.list ?? []) add(d.people.get(a.cwid)?.deptName);
  for (const r of d.accrual?.rows ?? [])
    if (r.cwid && r.subjects > 0) add(d.people.get(r.cwid)?.deptName);
  return [...names.values()]
    .map((dept) => {
      const x = buildSummary(d, summaryScope("center", "", "", dept), false);
      return {
        dept,
        open: x.trials?.open ?? 0,
        tx: x.trials?.tx ?? 0,
        other: x.trials?.other ?? 0,
        txM12: x.trials?.txM12 ?? 0,
        otherM12: x.trials?.otherM12 ?? 0,
        faculty: x.faculty,
        leaders: x.awards?.leaders ?? 0,
        awards: x.awards?.awards ?? 0,
      };
    })
    .sort((a, b) => b.open - a.open || b.awards - a.awards || a.dept.localeCompare(b.dept));
}

// ---------------------------------------------------------------------------
// Params.

export const AWARD_FILTERS = ["nih", "via", "other", "partial"] as const;
export type AwardFilter = (typeof AWARD_FILTERS)[number];
export const awardFilterMatches = (f: AwardFilter | null, a: Award) =>
  !f || (f === "partial" ? a.pct < 100 : a.kind === f);

/** `subunit` (center view: a department by name) and `award`. `type` and
 *  `unit` are the person filter's. */
export function parseSummaryParams(sp: URLSearchParams): {
  subunit: string;
  award: AwardFilter | null;
} {
  const award = sp.get("award");
  return {
    subunit: sp.get("subunit") ?? "",
    award: AWARD_FILTERS.find((a) => a === award) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Loader.

const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function loadSummaryData(today: string = iso(new Date())): Promise<SummaryData> {
  const [portfolio, accrualLoad, faculty] = await Promise.all([
    loadOpenTrials(),
    db.read.trialDataLoad.findFirst({
      where: { kind: "physician_accrual" },
      orderBy: [{ loadedAt: "desc" }, { id: "desc" }],
      select: { id: true, dataDate: true },
    }),
    db.read.scholar.findMany({
      where: {
        deletedAt: null,
        status: "active",
        roleCategory: FACULTY_TYPE,
        primaryOrgCode: FACULTY_ORG,
      },
      select: {
        cwid: true,
        preferredName: true,
        deptCode: true,
        divCode: true,
        department: { select: { name: true } },
      },
    }),
  ]);

  const accrualRows = accrualLoad
    ? await db.read.trialAccrualCount.groupBy({
        by: ["physicianCwid", "physicianName", "year"],
        where: { loadId: accrualLoad.id },
        _sum: { subjects: true },
      })
    : [];

  const cycle = await db.read.$queryRaw<Array<{ c: string }>>`
    SELECT reporting_cycle c FROM cancer_center_funding_award WHERE center_code = ${CANCER_CENTER_CODE}
     GROUP BY reporting_cycle ORDER BY MAX(created_at) DESC LIMIT 1`;
  const awardRows = cycle[0]
    ? await db.read.cancerCenterFundingAward.findMany({
        where: { centerCode: CANCER_CENTER_CODE, reportingCycle: cycle[0].c },
        select: {
          projectNumber: true,
          grantCwid: true,
          specificFundingSource: true,
          projectStartDate: true,
          projectEndDate: true,
          cancerRelevantPercent: true,
          cancerRelevantPercentSource: true,
          projectTitle: true,
        },
      })
    : [];

  const people = new Map<string, Person>(
    faculty.map((f) => [
      f.cwid,
      {
        cwid: f.cwid,
        name: f.preferredName,
        deptName: f.department?.name ?? null,
        deptCode: f.deptCode,
        divCode: f.divCode,
      },
    ]),
  );
  // Treating physicians who are not current faculty: their Scholars record,
  // else their last appointment (people who left).
  const others = [
    ...new Set(
      accrualRows.flatMap((r) =>
        r.physicianCwid && !people.has(r.physicianCwid) ? [r.physicianCwid] : [],
      ),
    ),
  ];
  if (others.length > 0) {
    const [scholars, appts, depts] = await Promise.all([
      db.read.scholar.findMany({
        where: { cwid: { in: others } },
        select: { cwid: true, preferredName: true, deptCode: true, divCode: true },
      }),
      db.read.wcmAppointment.findMany({
        where: { cwid: { in: others }, deptCode: { not: null }, ...recentAppointment },
        select: {
          cwid: true,
          givenName: true,
          surname: true,
          deptCode: true,
          divCode: true,
          endDate: true,
        },
      }),
      db.read.department.findMany({ select: { code: true, name: true } }),
    ]);
    const deptName = new Map(depts.map((x) => [x.code, x.name]));
    const last = new Map<string, (typeof appts)[number]>();
    for (const a of appts) {
      const prev = last.get(a.cwid);
      // An open-ended appointment is the latest.
      if (!prev || (prev.endDate !== null && (a.endDate === null || a.endDate > prev.endDate)))
        last.set(a.cwid, a);
    }
    const sch = new Map(scholars.map((x) => [x.cwid, x]));
    for (const cwid of others) {
      const s = sch.get(cwid);
      const a = last.get(cwid);
      const deptCode = s?.deptCode ?? a?.deptCode ?? null;
      people.set(cwid, {
        cwid,
        name: s?.preferredName ?? [a?.givenName, a?.surname].filter(Boolean).join(" "),
        deptName: deptCode ? (deptName.get(deptCode) ?? null) : null,
        deptCode,
        divCode: s?.deptCode ? s.divCode : (a?.divCode ?? null),
      });
    }
  }

  return {
    portfolio,
    accrual: accrualLoad
      ? {
          dataDate: iso(accrualLoad.dataDate),
          rows: accrualRows.map((r) => ({
            cwid: r.physicianCwid,
            name: r.physicianName,
            year: r.year,
            subjects: r._sum.subjects ?? 0,
          })),
        }
      : null,
    awards: cycle[0]
      ? {
          cycle: cycle[0].c,
          asOf: today,
          list: qualifyingAwards(
            awardRows.map((r) => ({
              projectNumber: r.projectNumber,
              cwid: r.grantCwid,
              sponsor: r.specificFundingSource,
              start: iso(r.projectStartDate),
              end: iso(r.projectEndDate),
              pct: r.cancerRelevantPercent === null ? null : Number(r.cancerRelevantPercent),
              pctSource: r.cancerRelevantPercentSource,
              title: r.projectTitle,
            })),
            today,
            new Set(faculty.map((f) => f.cwid)),
          ),
        }
      : null,
    faculty: faculty.map((f) => people.get(f.cwid)!),
    people,
  };
}
