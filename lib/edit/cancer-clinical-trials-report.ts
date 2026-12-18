/**
 * Report 30 — "Cancer clinical trials". Five tabs on `?view=`; in this step
 * only Openings has data: the trials a unit's Principal Investigators lead, by
 * the year each first opened to accrual (`clinical_trial.first_ota_date`),
 * split by sponsor type and by phase. The other tabs wait for the protocol and
 * accrual tables.
 *
 * Whose trials (a trial belongs to the unit of its PI):
 *   - department / division: `person_clinical_trial` joined to active scholars
 *     in the unit, through `personFilterSql` (so a hand-kept division counts
 *     its hand-added members), any person type, and then only those who are
 *     current cancer center members. Scholars has no cancer flag on a trial
 *     yet, so membership stands in for it, as on report 5; the protocol table
 *     (disease teams) replaces this.
 *   - center: the trials of its current members, from report 5's own loader
 *     (`loadClinicalTrialsReport`), so the two reports agree on who a member is.
 * The weekly trials step lists the current PI only, and only PIs who are in
 * Scholars; a trial with no opening date on file is counted apart.
 *
 * Sponsor type and phase are report 5's (`lib/edit/clinical-trials-report.ts`).
 *
 * Gate: the unit gate, then the body's own flag and "View as" checks.
 * Server-only (`@/lib/db`).
 */
import { isCenterMembershipActive, todayIso } from "@/lib/api/center-member-count";
import { loadClinicalTrialsReport } from "@/lib/center-collaboration/clinical-trials-report";
import { db } from "@/lib/db";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import {
  PHASE_OPTIONS,
  phaseKey,
  phaseLabel,
  SPONSOR_TYPE_OPTIONS,
  sponsorTypeKey,
  sponsorTypeLabel,
  type SponsorTypeKey,
} from "@/lib/edit/clinical-trials-report";
import { personFilterSql, UNIT_KINDS } from "@/lib/edit/person-filter";

export const CANCER_TRIALS_VIEWS = [
  { key: "summary", label: "Summary" },
  { key: "accrual", label: "Accrual" },
  { key: "physicians", label: "Physicians" },
  { key: "open-trials", label: "Open trials" },
  { key: "openings", label: "Openings" },
] as const;
export type CancerTrialsView = (typeof CANCER_TRIALS_VIEWS)[number]["key"];

/** The tab a bare URL opens: the only one with data so far. */
export const CANCER_TRIALS_DEFAULT_VIEW: CancerTrialsView = "openings";

/** Which count's list is open: a year (or the trials with no date, or every
 *  year), optionally one sponsor type or one phase within it. */
export type OpeningsSelection = {
  year: number | "undated" | "all";
  by: "sponsor" | "phase" | null;
  key: string | null;
};

export type CancerClinicalTrialsParams = {
  view: CancerTrialsView;
  /** `?open=`, Openings only; null when absent or not understood. */
  open: OpeningsSelection | null;
};

const PI_ROLE = "principal investigator";

/** The center whose membership stands in for "a cancer trial" in a department
 *  or division view, until trials carry a disease team. */
export const CANCER_CENTER_CODE = "meyer_cancer_center";

/** `2024`, `undated`, `all`, then optionally `~sponsor~industry` or `~phase~1/2`. */
function parseOpen(raw: string | null): OpeningsSelection | null {
  if (!raw) return null;
  const [y, by, key, ...rest] = raw.split("~");
  if (rest.length > 0) return null;
  const year = y === "undated" || y === "all" ? y : /^\d{4}$/.test(y) ? Number(y) : null;
  if (year === null) return null;
  if (by === undefined) return { year, by: null, key: null };
  if (by === "sponsor" && SPONSOR_TYPE_OPTIONS.some((o) => o.value === key)) return { year, by, key };
  // A phase key is report 5's `phaseKey`: an option, or digits such as "1/3".
  if (by === "phase" && key && (PHASE_OPTIONS.some((o) => o.value === key) || /^[1-4](\/[1-4])*$/.test(key))) {
    return { year, by, key };
  }
  return null;
}

/** The `?open=` value for a selection. */
export function openingsOpenValue(s: OpeningsSelection): string {
  return s.by && s.key ? `${s.year}~${s.by}~${s.key}` : String(s.year);
}

/** One parser for the page (and, later, the download). An unknown tab is the
 *  default one; an unknown `open` opens nothing. */
export function parseCancerClinicalTrialsParams(sp: URLSearchParams): CancerClinicalTrialsParams {
  const raw = sp.get("view");
  const view = CANCER_TRIALS_VIEWS.find((v) => v.key === raw)?.key ?? CANCER_TRIALS_DEFAULT_VIEW;
  return { view, open: view === "openings" ? parseOpen(sp.get("open")) : null };
}

/** One PI-to-trial link as the loaders read it. */
export type OpeningsLink = {
  cwid: string;
  name: string;
  protocolNumber: string;
  nctNumber: string | null;
  title: string;
  phase: string | null;
  principalSponsor: string | null;
  sponsorClass: string | null;
  status: string | null;
  firstOtaDate: Date | null;
};

export type TrialPi = { cwid: string; name: string };

/** One trial (one protocol number) with its PIs in the unit. */
export type OpenedTrial = {
  protocolNumber: string;
  nctNumber: string | null;
  title: string;
  sponsor: string | null;
  sponsorType: SponsorTypeKey;
  phaseKey: string;
  status: string | null;
  /** First open to accrual, `YYYY-MM-DD`; null when not on file. */
  opened: string | null;
  year: number | null;
  pis: TrialPi[];
};

/** Fold the links into one trial per protocol number: newest opening first,
 *  undated last, then by title. */
export function groupOpenings(links: readonly OpeningsLink[]): OpenedTrial[] {
  const byProtocol = new Map<string, OpenedTrial>();
  for (const l of links) {
    let t = byProtocol.get(l.protocolNumber);
    if (!t) {
      const opened = l.firstOtaDate ? l.firstOtaDate.toISOString().slice(0, 10) : null;
      t = {
        protocolNumber: l.protocolNumber,
        nctNumber: l.nctNumber,
        title: l.title,
        sponsor: l.principalSponsor,
        sponsorType: sponsorTypeKey(l.sponsorClass),
        phaseKey: phaseKey(l.phase),
        status: l.status,
        opened,
        year: opened ? Number(opened.slice(0, 4)) : null,
        pis: [],
      };
      byProtocol.set(l.protocolNumber, t);
    }
    if (!t.pis.some((p) => p.cwid === l.cwid)) t.pis.push({ cwid: l.cwid, name: l.name });
  }
  return [...byProtocol.values()].sort(
    (a, b) =>
      (b.opened ?? "").localeCompare(a.opened ?? "") ||
      a.title.localeCompare(b.title) ||
      a.protocolNumber.localeCompare(b.protocolNumber),
  );
}

/** One row of a split table: a sponsor type or a phase, its count per year
 *  (dated trials only) and across every trial, undated included. */
export type OpeningsSplitRow = { key: string; label: string; byYear: Record<number, number>; total: number };

export type OpeningsSummary = {
  total: number;
  /** Every year from the first opening to the last, oldest first; empty years are 0. */
  years: Array<{ year: number; count: number }>;
  /** Trials with no opening date on file. */
  undated: number;
  bySponsor: OpeningsSplitRow[];
  byPhase: OpeningsSplitRow[];
};

function split(
  trials: readonly OpenedTrial[],
  keyOf: (t: OpenedTrial) => string,
  order: readonly string[],
  labelOf: (key: string) => string,
): OpeningsSplitRow[] {
  const rows = new Map<string, OpeningsSplitRow>();
  for (const t of trials) {
    const key = keyOf(t);
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { key, label: labelOf(key), byYear: {}, total: 0 }));
    row.total++;
    if (t.year !== null) row.byYear[t.year] = (row.byYear[t.year] ?? 0) + 1;
  }
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  return [...rows.values()].sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
}

export function summarizeOpenings(trials: readonly OpenedTrial[]): OpeningsSummary {
  const dated = trials.flatMap((t) => (t.year === null ? [] : [t.year]));
  const years: OpeningsSummary["years"] = [];
  if (dated.length > 0) {
    for (let y = Math.min(...dated); y <= Math.max(...dated); y++) {
      years.push({ year: y, count: dated.filter((d) => d === y).length });
    }
  }
  return {
    total: trials.length,
    years,
    undated: trials.length - dated.length,
    bySponsor: split(
      trials,
      (t) => t.sponsorType,
      SPONSOR_TYPE_OPTIONS.map((o) => o.value),
      (k) => sponsorTypeLabel(k as SponsorTypeKey),
    ),
    byPhase: split(
      trials,
      (t) => t.phaseKey,
      PHASE_OPTIONS.map((o) => o.value),
      phaseLabel,
    ),
  };
}

/** The trials one count counts. */
export function selectOpenings(trials: readonly OpenedTrial[], s: OpeningsSelection): OpenedTrial[] {
  return trials.filter(
    (t) =>
      (s.year === "all" || (s.year === "undated" ? t.year === null : t.year === s.year)) &&
      (s.by === null || (s.by === "sponsor" ? t.sponsorType : t.phaseKey) === s.key),
  );
}

/** "2024, Industry", "No opening date on file", "All years, Phase 2". */
export function openingsSelectionLabel(s: OpeningsSelection): string {
  const when = s.year === "all" ? "All years" : s.year === "undated" ? "No opening date on file" : String(s.year);
  if (!s.by || !s.key) return when;
  return `${when}, ${s.by === "sponsor" ? sponsorTypeLabel(s.key as SponsorTypeKey) : phaseLabel(s.key)}`;
}

/** The unit's trials, one per protocol number, for the Openings tab. A core
 *  has no roster, so none. */
export async function loadTrialOpenings(kind: ReportableUnitKind, code: string): Promise<OpenedTrial[]> {
  if (kind === "core") return [];
  if (kind === "center") {
    // Report 5's scoping: current members, as that report lists them.
    const rows = (await loadClinicalTrialsReport(db.read, code)).filter((r) => r.role.toLowerCase() === PI_ROLE);
    if (rows.length === 0) return [];
    const dates = await db.read.clinicalTrial.findMany({
      where: { protocolNumber: { in: [...new Set(rows.map((r) => r.protocolNumber))] } },
      select: { protocolNumber: true, firstOtaDate: true },
    });
    const openedBy = new Map(dates.map((d) => [d.protocolNumber, d.firstOtaDate]));
    return groupOpenings(
      rows.map((r) => ({
        cwid: r.cwid,
        name: r.personName,
        protocolNumber: r.protocolNumber,
        nctNumber: r.nctNumber,
        title: r.title,
        phase: r.phase,
        principalSponsor: r.principalSponsor,
        sponsorClass: r.sponsorClass,
        status: r.status,
        firstOtaDate: openedBy.get(r.protocolNumber) ?? null,
      })),
    );
  }
  const inUnit = personFilterSql({ types: [], unitValues: [`${UNIT_KINDS[kind].prefix}:${code}`] }, { scholar: "s" });
  const rows = await db.read.$queryRaw<
    Array<{
      cwid: string;
      preferred_name: string;
      protocol_number: string;
      nct_number: string | null;
      title: string;
      phase: string | null;
      principal_sponsor: string | null;
      sponsor_class: string | null;
      status: string | null;
      first_ota_date: Date | null;
    }>
  >`
    SELECT s.cwid, s.preferred_name, t.protocol_number, t.nct_number, t.title, t.phase,
           t.principal_sponsor, t.sponsor_class, t.status, t.first_ota_date
      FROM person_clinical_trial pct
      JOIN scholar s ON s.cwid = pct.cwid
      JOIN clinical_trial t ON t.protocol_number = pct.protocol_number
     WHERE s.deleted_at IS NULL AND s.status = 'active'
       AND LOWER(pct.role) = ${PI_ROLE} ${inUnit}`;
  if (rows.length === 0) return [];
  const today = todayIso();
  const members = new Set(
    (
      await db.read.centerMembership.findMany({
        where: { centerCode: CANCER_CENTER_CODE, cwid: { in: [...new Set(rows.map((r) => r.cwid))] } },
        select: { cwid: true, startDate: true, endDate: true, membershipRoleKey: true },
      })
    )
      .filter((m) => isCenterMembershipActive(m, today))
      .map((m) => m.cwid),
  );
  return groupOpenings(
    rows.filter((r) => members.has(r.cwid)).map((r) => ({
      cwid: r.cwid,
      name: r.preferred_name,
      protocolNumber: r.protocol_number,
      nctNumber: r.nct_number,
      title: r.title,
      phase: r.phase,
      principalSponsor: r.principal_sponsor,
      sponsorClass: r.sponsor_class,
      status: r.status,
      firstOtaDate: r.first_ota_date,
    })),
  );
}
