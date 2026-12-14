/**
 * Report 26's grants and clinical trials (plan
 * 2026-11-27-translational-portfolio-redesign-plan.md, PRs 4–6): counts and
 * lists. Trials carry a stage from their phase (`trialStageFromPhaseKey`);
 * grants from ReciterAI's reading of their abstract (`grantProjectStage`).
 * Shared by the report (`translational-portfolio-report.ts`)
 * and the one-scholar page (`translational-portfolio-scholar.ts`), so the two
 * count the same awards and trials. Rules decided with Paul on 2026-11-28:
 *
 * Grants
 *   - Leadership roles only: PI, Co-PI, PI-Subaward (`AREA_GRANT_ROLES`, the
 *     research-area pipeline's rule, as first or senior author is for papers).
 *   - Funding awards only: program type Grant, Career or Contract with funding,
 *     and not an agreement intake (material transfer, data use, confidentiality,
 *     consulting, service). InfoEd and RePORTER rows both count, as on the profile.
 *   - #160-suppressed rows are dropped (a suppression marks a wrong record). The
 *     profile's hide-section preference is not applied: this is an /edit report.
 *   - One award counts once, however many WCM investigators hold it: rows are
 *     grouped into funding projects with `groupGrantsByProject`, the key the
 *     Funding search tab, the unit pages and the topic feed use (NIH core project
 *     number, else the InfoEd account). Renewal years collapse into one project.
 *   - A project counts in every calendar year one of its rows was active.
 *   - A project's stage is its newest row's (latest end, then start) among the
 *     rows whose text has a displayed stage (`displayStage`, read off
 *     `area_signal_text`); none = No stage. Rows in scope only, like its areas.
 *
 * Clinical trials
 *   - The scholar is the trial's Principal Investigator (every link in prod is).
 *   - Statuses the profile hides (withdrawn, suspended) are dropped.
 *   - One trial counts once: grouped by NCT number, else protocol number.
 *   - A trial counts in every year it was active: from its CT.gov start (else
 *     the institutional open-to-accrual date, `trialDates`; else the status
 *     date) to its primary completion (else the status date once the study has
 *     closed; else this year, still running).
 *
 * Both: the unit and institution filters are report 8's who-filter
 * (`personFilterSql`) on the investigator, so a cross-department award counts
 * once in each department holding a row on it. A research area is the
 * ReciterAI area score of the grant or trial text (`area_text_key` →
 * `area_signal_topic`, the 0.3 floor). It exists for NCT trials started 2020
 * or later and for the grants `isAreaInputGrant` sends (every leadership-role
 * funding award active in 2020 or later, InfoEd or RePORTER, faculty only), so
 * under an area filter the others drop out (the page says so).
 *
 * Server-only (`@/lib/db`).
 */
import { loadEntitySuppressions } from "@/lib/api/manual-layer";
import { TOPIC_ACTIVITY_SCORE_FLOOR } from "@/lib/api/topic-activity";
import {
  AREA_GRANT_ROLES,
  AREA_SIGNAL_GRANT_EXCLUDED_TOPICS,
  AREA_TRIAL_PI_ROLE,
  GRANT_PROGRAM_TYPES,
  NON_FUNDING_INTAKE,
} from "@/lib/area-signals";
import { isHiddenTrialStatus } from "@/lib/clinical-trial-status";
import { db } from "@/lib/db";
import { phaseKey, phaseLabel } from "@/lib/edit/clinical-trials-report";
import { currentCenterMembershipSql, MANUAL_DIVISION_SOURCE, personFilterSql, utcToday } from "@/lib/edit/person-filter";
import { emptyT0Parts, t0PartOf, type T0Part, type T0PartCounts } from "@/lib/edit/t0-substage";
import { groupGrantsByProject } from "@/lib/funding-projection";
import { Prisma } from "@/lib/generated/prisma/client";
import { trialDates } from "@/lib/search-trial-evidence";
import {
  displayStage,
  emptyCounts,
  trialStageFromPhaseKey,
  type StageCounts,
  type TranslationalStage,
} from "@/lib/translational-stage";

export const GRANT_RULE =
  "Grants: awards where the scholar is PI, Co-PI or subaward PI; program type Grant, Career or Contract with funding, not agreements (material transfer, data use, confidentiality, consulting, service). An award counts once however many WCM investigators hold it (renewal years are one award) and counts in every year it was active.";
export const TRIAL_RULE =
  "Clinical trials: studies where the scholar is the principal investigator, not withdrawn or suspended. A trial counts once and counts in every year from its start to its primary completion (still running: to this year). Its stage comes from its phase.";
export const ACTIVITY_AREA_RULE =
  "Under a research area filter, only grants and trials with a research area count: leadership-role grants active in 2020 or later and registered trials started 2020 or later.";

/** The filters grants and trials load under; the stage pick filters their lists, not these loads. */
export type ActivityScope = {
  from: number;
  to: number;
  /** Person types (`role_category`); none or absent = everyone. */
  types?: string[];
  units: string[];
  insts: string[];
  areas: string[];
  /** One scholar (their page). */
  cwid?: string | null;
};

export type PortfolioPerson = { cwid: string; role: string };

export type PortfolioGrant = {
  key: string;
  title: string;
  funder: string;
  awardNumber: string | null;
  /** The project's whole period, "YYYY-MM-DD" (earliest start, latest end). */
  start: string;
  end: string;
  /** Calendar years inside the window the project was active, ascending. */
  years: number[];
  /** One per investigator row in scope (a person may hold several rows). */
  people: PortfolioPerson[];
  deptCodes: string[];
  areas: string[];
  /** ReciterAI's stage of the project's newest staged row (`grantProjectStage`); null = no stage. */
  stage: TranslationalStage | null;
  /** The T0 part and "Tests a therapy" marker of the row the stage came from. Internal
   *  (`lib/edit/t0-substage.ts`): set only when the grants are loaded with `split`. */
  part?: T0Part | null;
  therapy?: boolean;
};

/** A group's T0 items by part and its "Tests a therapy" items at T0 and at T1. Internal, as above. */
export type T0Split = { parts: T0PartCounts; therapy: { T0: number; T1: number } };
export const emptyT0Split = (): T0Split => ({ parts: emptyT0Parts(), therapy: { T0: 0, T1: 0 } });

/** A raw label column as yes, no or not labelled (NULL). */
export const substageFlag = (v: unknown): boolean | null => (v == null ? null : Number(v) === 1);

/** Adds `n` items of one displayed stage and raw label pair to a split. A NULL
 *  label is "not labelled", never "no" (`t0PartOf`). */
export function addToT0Split(s: T0Split, stage: string | null, inVivo: unknown, therapy: unknown, n = 1): void {
  const part = t0PartOf(stage, substageFlag(inVivo));
  if (part) s.parts[part] += n;
  if ((stage === "T0" || stage === "T1") && substageFlag(therapy)) s.therapy[stage] += n;
}

export type PortfolioTrial = {
  key: string;
  protocolNumber: string;
  nct: string | null;
  title: string;
  /** "Phase 2", "Phase 1/2", "Not applicable"; null when none is recorded. */
  trialPhase: string | null;
  /** From the trial phase; null = no stage. */
  stage: TranslationalStage | null;
  status: string | null;
  startYear: number;
  /** Null while still running. */
  endYear: number | null;
  years: number[];
  people: PortfolioPerson[];
  deptCodes: string[];
  areas: string[];
};

/** Calendar years `start..end` clipped to `from..to`. */
export function yearsActive(start: number, end: number, from: number, to: number): number[] {
  const out: number[] = [];
  for (let y = Math.max(start, from); y <= Math.min(end, to); y++) out.push(y);
  return out;
}

const yearOf = (d: unknown): number | null => {
  if (d instanceof Date) return d.getUTCFullYear();
  const m = typeof d === "string" ? /^(\d{4})/.exec(d) : null;
  return m ? Number(m[1]) : null;
};
const isoDay = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? "").slice(0, 10));

/** A study the institution has closed, or CT.gov calls finished. */
const hasEnded = (status: string | null, ctgov: string | null) =>
  /closure/i.test(status ?? "") || /^(COMPLETED|TERMINATED)$/.test(ctgov ?? "");

export type TrialDateFields = {
  startDate: string | null;
  startDateType: string | null;
  primaryCompletionDate: string | null;
  primaryCompletionDateType: string | null;
  firstOtaDate: Date | null;
  statusDate: Date | null;
  status: string | null;
  ctgovStatus: string | null;
};

/** A trial's first and last active year (module comment); null when nothing dates it. */
export function trialSpan(t: TrialDateFields): { startYear: number; endYear: number | null } | null {
  const d = trialDates(t);
  const statusYear = yearOf(t.statusDate);
  const startYear = d.startYear ?? statusYear;
  if (startYear === null) return null;
  const endYear = yearOf(d.endDate) ?? (hasEnded(t.status, t.ctgovStatus) ? statusYear : null);
  return { startYear, endYear: endYear === null ? null : Math.max(startYear, endYear) };
}

/** The trial phases behind each stage (`trialStageFromPhaseKey`), for Stage
 *  mix's trial bar and its legend (spec J4). No trial is T0. */
export const PHASE_OF_STAGE: Record<TranslationalStage, string> = {
  T0: "Before Phase 1",
  T1: "Phase 1",
  T2: "Phase 2 and 3",
  "T3-4": "Phase 4",
};

/** "Phase 2", "Phase 1/2", "Early phase 1", "Not applicable"; null when unrecorded. */
export function trialPhaseLabel(phase: string | null): string | null {
  const k = phaseKey(phase);
  return k === "nr" ? null : phaseLabel(k);
}

/** The research areas of each text key, at or over the floor. */
async function loadTextAreas(keys: string[]): Promise<Map<string, string[]>> {
  if (keys.length === 0) return new Map();
  const rows = await db.read.areaSignalTopic.findMany({
    where: { textKey: { in: [...new Set(keys)] }, score: { gte: TOPIC_ACTIVITY_SCORE_FLOOR } },
    select: { textKey: true, parentTopicId: true },
  });
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.textKey, [...(out.get(r.textKey) ?? []), r.parentTopicId]);
  return out;
}

/** The who-filter on the investigator's `scholar s` row. */
function whoSql(s: ActivityScope): Prisma.Sql {
  return Prisma.sql`${personFilterSql({ types: s.types ?? [], unitValues: s.units }, { scholar: "s" })} ${
    s.insts.length > 0 ? personFilterSql({ types: [], unitValues: s.insts.map((c) => `inst:${c}`) }, { scholar: "s" }) : Prisma.empty
  }`;
}

const inAreas = (areas: readonly string[], picked: readonly string[]) =>
  picked.length === 0 || areas.some((a) => picked.includes(a));

type GrantRaw = {
  id: string;
  cwid: string;
  title: string;
  role: string;
  funder: string;
  award_number: string | null;
  external_id: string | null;
  intake_type: string | null;
  start_date: unknown;
  end_date: unknown;
  area_text_key: string | null;
  /** The grant text's raw ReciterAI stage and confidence (`area_signal_text`); null when none. */
  stage: string | null;
  stage_confidence: string | null;
  /** The same text's T0 substage labels, read only with `split`. */
  iv?: unknown;
  ti?: unknown;
  dc: string | null;
};

/** The project-stage rule's view of one row. */
export type GrantStageRow = { start_date: unknown; end_date: unknown; stage: string | null; stage_confidence: string | null };

/** A grant project's stage: the newest row (latest end date, then start date)
 *  whose text has a displayed stage; a low-confidence, NA or title-only row
 *  never wins, so an older staged row does. Null when no row has one. */
export function grantProjectStage(rows: readonly GrantStageRow[]): TranslationalStage | null {
  return grantStageWinner(rows)?.stage ?? null;
}

/** The row `grantProjectStage` takes the stage from, with that stage. */
function grantStageWinner<R extends GrantStageRow>(rows: readonly R[]): { row: R; stage: TranslationalStage } | null {
  let best: { end: string; start: string; stage: TranslationalStage; row: R } | null = null;
  for (const r of rows) {
    const stage = displayStage(r.stage, r.stage_confidence);
    if (!stage) continue;
    const end = isoDay(r.end_date);
    const start = isoDay(r.start_date);
    if (!best || end > best.end || (end === best.end && start > best.start)) best = { end, start, stage, row: r };
  }
  return best;
}

/** `split`: also read each grant text's T0 substage labels (a viewer who can see the
 *  split, `canSeeT0Substage`); off, the query and the rows are as they were. */
export async function loadPortfolioGrants(s: ActivityScope, opts: { split?: boolean } = {}): Promise<PortfolioGrant[]> {
  const raw = await db.read.$queryRaw<GrantRaw[]>(Prisma.sql`
    SELECT g.id, g.cwid, g.title, g.role, g.funder, g.award_number, g.external_id, g.intake_type,
           g.start_date, g.end_date, g.area_text_key, s.dept_code AS dc,
           ast.translational_stage AS stage, ast.translational_stage_confidence AS stage_confidence${
             opts.split ? Prisma.sql`, ast.in_vivo AS iv, ast.therapeutic_intervention AS ti` : Prisma.empty
           }
      FROM \`grant\` g
      JOIN scholar s ON s.cwid = g.cwid
      LEFT JOIN area_signal_text ast ON ast.text_key = g.area_text_key
     WHERE s.deleted_at IS NULL AND s.status = 'active'
       AND g.role IN (${Prisma.join([...AREA_GRANT_ROLES])})
       AND g.program_type IN (${Prisma.join([...GRANT_PROGRAM_TYPES])})
       AND YEAR(g.start_date) <= ${s.to} AND YEAR(g.end_date) >= ${s.from}
       ${whoSql(s)}
       ${s.cwid ? Prisma.sql`AND g.cwid = ${s.cwid}` : Prisma.empty}`);
  const rows = raw.filter((r) => r.external_id && !NON_FUNDING_INTAKE.test(r.intake_type ?? ""));
  if (rows.length === 0) return [];
  const [suppressed, textAreas] = await Promise.all([
    loadEntitySuppressions("grant", rows.map((r) => r.external_id as string), db.read),
    loadTextAreas(rows.flatMap((r) => (r.area_text_key ? [r.area_text_key] : []))),
  ]);
  const projects = groupGrantsByProject(
    rows.map((r) => ({ ...r, externalId: r.external_id, awardNumber: r.award_number })),
    suppressed,
  );
  const out: PortfolioGrant[] = [];
  for (const [key, group] of projects) {
    const areas = [
      ...new Set(group.flatMap((r) => (r.area_text_key ? (textAreas.get(r.area_text_key) ?? []) : []))),
    ].filter((a) => !AREA_SIGNAL_GRANT_EXCLUDED_TOPICS.has(a));
    // ponytail: a project's areas pool every investigator's rows, while one scholar's page sees only
    // theirs; under an area filter the two can disagree when co-PI rows carry different text keys (rare:
    // multi-PI rows share one). Per-person areas if it shows up.
    if (!inAreas(areas, s.areas)) continue;
    const years = [
      ...new Set(group.flatMap((r) => yearsActive(yearOf(r.start_date) ?? 0, yearOf(r.end_date) ?? 0, s.from, s.to))),
    ].sort((a, b) => a - b);
    if (years.length === 0) continue;
    // The newest row names the project (titles drift across renewals).
    const lead = [...group].sort((a, b) => isoDay(b.start_date).localeCompare(isoDay(a.start_date)))[0];
    const win = grantStageWinner(group);
    out.push({
      key,
      title: lead.title,
      funder: lead.funder,
      awardNumber: lead.award_number,
      start: group.map((r) => isoDay(r.start_date)).sort()[0],
      end: group.map((r) => isoDay(r.end_date)).sort().at(-1)!,
      years,
      people: group.map((r) => ({ cwid: r.cwid, role: r.role })),
      deptCodes: [...new Set(group.flatMap((r) => (r.dc ? [r.dc] : [])))],
      areas,
      stage: win?.stage ?? null,
      // The labels of the row the stage came from, so a project's part goes with its stage.
      ...(opts.split ? { part: t0PartOf(win?.stage, substageFlag(win?.row.iv)), therapy: substageFlag(win?.row.ti) === true } : {}),
    });
  }
  return out.sort((a, b) => b.start.localeCompare(a.start) || a.key.localeCompare(b.key));
}

type TrialRaw = {
  protocol_number: string;
  nct_number: string | null;
  title: string;
  phase: string | null;
  status: string | null;
  status_date: Date | null;
  ctgov_status: string | null;
  start_date: string | null;
  start_date_type: string | null;
  primary_completion_date: string | null;
  primary_completion_date_type: string | null;
  first_ota_date: Date | null;
  area_text_key: string | null;
  cwid: string;
  role: string;
  dc: string | null;
};

export async function loadPortfolioTrials(s: ActivityScope, now = new Date()): Promise<PortfolioTrial[]> {
  const raw = await db.read.$queryRaw<TrialRaw[]>(Prisma.sql`
    SELECT t.protocol_number, t.nct_number, t.title, t.phase, t.status, t.status_date, t.ctgov_status,
           t.start_date, t.start_date_type, t.primary_completion_date, t.primary_completion_date_type,
           t.first_ota_date, t.area_text_key, pct.cwid, pct.role, s.dept_code AS dc
      FROM person_clinical_trial pct
      JOIN scholar s ON s.cwid = pct.cwid
      JOIN clinical_trial t ON t.protocol_number = pct.protocol_number
     WHERE s.deleted_at IS NULL AND s.status = 'active'
       AND pct.role = ${AREA_TRIAL_PI_ROLE}
       ${whoSql(s)}
       ${s.cwid ? Prisma.sql`AND pct.cwid = ${s.cwid}` : Prisma.empty}`);
  const rows = raw.filter((r) => r.protocol_number && !isHiddenTrialStatus(r.status));
  if (rows.length === 0) return [];
  const textAreas = await loadTextAreas(rows.flatMap((r) => (r.area_text_key ? [r.area_text_key] : [])));
  const byKey = new Map<string, TrialRaw[]>();
  for (const r of rows) {
    const k = r.nct_number?.trim() || r.protocol_number;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const thisYear = now.getUTCFullYear();
  const out: PortfolioTrial[] = [];
  for (const [key, group] of byKey) {
    const t = group[0];
    const span = trialSpan({
      startDate: t.start_date,
      startDateType: t.start_date_type,
      primaryCompletionDate: t.primary_completion_date,
      primaryCompletionDateType: t.primary_completion_date_type,
      firstOtaDate: t.first_ota_date,
      statusDate: t.status_date,
      status: t.status,
      ctgovStatus: t.ctgov_status,
    });
    if (!span) continue;
    const years = yearsActive(span.startYear, span.endYear ?? thisYear, s.from, s.to);
    const areas = [...new Set(group.flatMap((r) => (r.area_text_key ? (textAreas.get(r.area_text_key) ?? []) : [])))];
    if (years.length === 0 || !inAreas(areas, s.areas)) continue;
    // One person row per scholar (protocol rows sharing an NCT repeat them).
    const people = [...new Map(group.map((r) => [r.cwid, { cwid: r.cwid, role: r.role }])).values()];
    out.push({
      key,
      protocolNumber: t.protocol_number,
      nct: t.nct_number?.trim() || null,
      title: t.title,
      trialPhase: trialPhaseLabel(t.phase),
      stage: trialStageFromPhaseKey(phaseKey(t.phase)),
      status: t.status,
      startYear: span.startYear,
      endYear: span.endYear,
      years,
      people,
      deptCodes: [...new Set(group.flatMap((r) => (r.dc ? [r.dc] : [])))],
      areas,
    });
  }
  return out.sort((a, b) => b.startYear - a.startYear || a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------
// Tallies (pure).
// ---------------------------------------------------------------------------

type Item = { years: number[]; people: PortfolioPerson[]; deptCodes: string[]; areas: string[] };

/** Items per key, each item once per key it has. */
export function tally<T>(items: readonly T[], keysOf: (item: T) => Iterable<string | number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) for (const k of new Set(keysOf(it))) out.set(String(k), (out.get(String(k)) ?? 0) + 1);
  return out;
}

/** Stage counts per key, each item once per key it has. */
export function stageTally<T extends { stage: TranslationalStage | null }>(
  items: readonly T[],
  keysOf: (item: T) => Iterable<string | number>,
): Map<string, StageCounts> {
  const out = new Map<string, StageCounts>();
  for (const it of items)
    for (const k of new Set([...keysOf(it)].map(String))) {
      const c = out.get(k) ?? emptyCounts();
      c[it.stage ?? "none"] += 1;
      out.set(k, c);
    }
  return out;
}

/** T0 parts and "Tests a therapy" counts per key, each item once per key it has (`stageTally`'s twin). */
export function t0Tally<T extends { stage: TranslationalStage | null; part?: T0Part | null; therapy?: boolean }>(
  items: readonly T[],
  keysOf: (item: T) => Iterable<string | number>,
): Map<string, T0Split> {
  const out = new Map<string, T0Split>();
  for (const it of items)
    for (const k of new Set([...keysOf(it)].map(String))) {
      const s = out.get(k) ?? emptyT0Split();
      if (it.stage === "T0") s.parts[it.part ?? "unlabelled"] += 1;
      if ((it.stage === "T0" || it.stage === "T1") && it.therapy) s.therapy[it.stage] += 1;
      out.set(k, s);
    }
  return out;
}

/** One stage count over all the items. */
export const stageCountsOfItems = <T extends { stage: TranslationalStage | null }>(items: readonly T[]): StageCounts =>
  stageTally(items, () => ["all"]).get("all") ?? emptyCounts();

export type UnitGrouping = "dept" | "div" | "center" | "area";

/** The table grouping's keys for an item: department and research area off the
 *  item, division and center off the investigators' memberships. */
export function unitKeys(item: Item, by: UnitGrouping, memberships: ReadonlyMap<string, readonly string[]>): string[] {
  if (by === "dept") return item.deptCodes;
  if (by === "area") return item.areas;
  return item.people.flatMap((p) => memberships.get(p.cwid) ?? []);
}

export const peopleOf = (item: Item) => item.people.map((p) => p.cwid);

/** Division or center memberships for the given scholars, by report 8's unit
 *  rule (`groupSql` in the report: a division's hand-added members, current
 *  center members). */
export async function loadUnitMemberships(by: "div" | "center", cwids: readonly string[]): Promise<Map<string, string[]>> {
  if (cwids.length === 0) return new Map();
  const list = Prisma.join([...new Set(cwids)]);
  const rows =
    by === "div"
      ? await db.read.$queryRaw<{ cwid: string; g: string }[]>(Prisma.sql`
          SELECT cwid, div_code AS g FROM scholar WHERE div_code IS NOT NULL AND cwid IN (${list})
          UNION
          SELECT dm.cwid, dm.division_code FROM division_membership dm
            JOIN division d ON d.code = dm.division_code
           WHERE d.source = ${Prisma.raw(`'${MANUAL_DIVISION_SOURCE}'`)} AND dm.cwid IN (${list})`)
      : await db.read.$queryRaw<{ cwid: string; g: string }[]>(Prisma.sql`
          SELECT cm.cwid, cm.center_code AS g FROM center_membership cm
           WHERE cm.cwid IN (${list}) AND ${currentCenterMembershipSql("cm", utcToday())}`);
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.cwid, [...(out.get(r.cwid) ?? []), r.g]);
  return out;
}
