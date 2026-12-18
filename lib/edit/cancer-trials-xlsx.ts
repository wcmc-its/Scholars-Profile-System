/**
 * Report 30's `.xlsx` (`app/api/edit/reports/cancer-clinical-trials/route.ts`):
 * the page's pure builders over one `loadAccrualData()`, for the params the
 * route parses with the page's own parsers.
 *
 * Sheets: Open trials (the Open trials tab's list), Unit totals (the Summary
 * tab), Departments (totals only, no names), Accrual by team (the Accrual tab,
 * a second table when someone is left out), Physicians (only while
 * REPORT_CANCER_TRIALS_PHYSICIANS is on; withheld above `SCHOLAR_EXPORT_CAP`,
 * never cut short), and Criteria, which names each sheet's rollup.
 *
 * The Openings tab (report 5's trials by PI) has its own report and is not here.
 */
import ExcelJS from "exceljs";

import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import {
  buildOpenTrialsView,
  scopeTrials,
  teamLabel,
  TREATMENT,
  type OpenTrialsParams,
} from "@/lib/edit/cancer-open-trials";
import {
  accrualCells,
  FIRST_YEAR,
  lastYear,
  NO_TEAM_TABLE,
  physicianName,
  physicianRows,
  sumCells,
  topPhysicians,
  type AccrualData,
  type AccrualParams,
  type Cell,
} from "@/lib/edit/cancer-trials-accrual";
import { buildSummary, departmentRows, summaryScope } from "@/lib/edit/cancer-trials-summary";
import { addCriteriaSheet, addListSheet, workbookBuffer } from "@/lib/edit/report-xlsx";

const FLAG_TEXT = {
  near: "At or near target",
  stall: "Open a year or more, none in 12 months",
  old: "Open a year or more",
} as const;
const ROLLUP_TRIAL = "the trial's department and division as the portfolio records them";
const ROLLUP_PHYSICIAN =
  "the treating physician's department or division in Scholars today, or the last one held by people who left";
const ROLLUP_TEAM = "the subject's disease team";
const ROLLUP_LEADER = "the award leader's department or division (current full-time faculty)";

function note(wb: ExcelJS.Workbook, name: string, text: string) {
  const ws = wb.addWorksheet(name);
  ws.addRow([text]);
  ws.getColumn(1).width = 120;
}

export async function buildCancerTrialsWorkbook(
  d: AccrualData,
  p: { subunit: string; open: OpenTrialsParams; accrual: AccrualParams },
  o: {
    kind: ReportableUnitKind;
    code: string;
    unitName: string;
    physiciansOn: boolean;
    generatedAt: Date;
  },
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = o.generatedAt;
  const sub = o.kind === "center" ? p.subunit : "";
  const scope = summaryScope(o.kind, o.code, o.unitName, sub);
  const here = sub || o.unitName;
  const criteria: Array<[string, string]> = [
    ["Report", "30. Cancer clinical trials"],
    ["Unit", o.unitName],
    ...(o.kind === "center"
      ? [["Department", sub || "Whole cancer center"] as [string, string]]
      : []),
  ];

  // Open trials.
  const op = p.open;
  if (d.portfolio) {
    const { trials, unitOf } = scopeTrials(d.portfolio.trials, o.kind, o.unitName);
    const v = buildOpenTrialsView(trials, unitOf, op, d.portfolio.dataDate);
    const ws = addListSheet(
      wb,
      "Open trials",
      [
        "Protocol number",
        "NCT number",
        "Title",
        "Protocol type",
        "Sponsor type",
        "Disease team",
        "Department",
        "Division",
        "Principal Investigator",
        "First opened",
        "Target",
        "Subjects, total",
        "Subjects, 12 months",
        "Subjects, 6 months",
        "Subjects, 1 month",
      ],
      [18, 14, 70, 16, 16, 26, 26, 30, 28, 12, 9, 10, 10, 10, 10],
    );
    for (const t of v.list)
      ws.addRow([
        t.protocolNumber,
        t.nctId ?? "",
        t.title,
        t.type,
        t.sponsorType ?? "",
        t.team,
        t.dept,
        t.div ?? "",
        t.pi?.name ?? "",
        t.opened ?? "",
        t.target ?? "",
        t.total,
        t.m12,
        t.m6,
        t.m1,
      ]);
    criteria.push(
      ["Open trials: counted by", ROLLUP_TRIAL],
      ["Open trials: portfolio data date", d.portfolio.dataDate],
      ...(unitOf
        ? [
            [
              o.kind === "center" ? "Open trials: department" : "Open trials: division",
              op.unit || "All",
            ] as [string, string],
          ]
        : []),
      ["Open trials: disease team", op.team || "All"],
      [
        "Open trials: protocol type",
        op.type === TREATMENT
          ? "Treatment"
          : op.type === "other"
            ? "All but Treatment"
            : op.type || "All",
      ],
      ["Open trials: flag", op.flag ? FLAG_TEXT[op.flag] : "None"],
      ["Open trials: year opened", op.year === "before-2020" ? "Before 2020" : (op.year ?? "All")],
      ["Open trials: rows", String(v.list.length)],
    );
  } else note(wb, "Open trials", "The open trial portfolio is not loaded yet.");

  // Unit totals and departments (Summary).
  const s = buildSummary(d, scope, o.kind === "center" && !sub);
  const tot = addListSheet(wb, "Unit totals", ["Measure", "Value", "Counted by"], [60, 12, 80]);
  if (s.trials) {
    const yr = d.portfolio!.dataDate.slice(0, 4);
    for (const [m, n] of [
      ["Open trials, all protocol types", s.trials.open],
      ["Open treatment trials", s.trials.tx],
      ["Open trials of other types", s.trials.other],
      ["Subjects in the last 12 months, treatment trials", s.trials.txM12],
      ["Subjects in the last 12 months, other trials", s.trials.otherM12],
      ["Treatment trials open a year or more", s.trials.old],
      ["  of them, no subject in 12 months", s.trials.stall],
      [`Treatment trials first opened in ${yr}`, s.trials.openedThisYear],
    ] as const)
      tot.addRow([m, n, ROLLUP_TRIAL]);
  }
  for (const a of s.accrual ?? [])
    tot.addRow([
      `Subjects on treatment trials, ${a.year}${a.year === lastYear(d) ? ` (through ${d.accrual!.dataDate})` : ""}`,
      a.n,
      ROLLUP_PHYSICIAN,
    ]);
  if (s.noPhysician > 0)
    tot.addRow(["Subjects with no physician recorded, all years", s.noPhysician, "in no unit"]);
  if (s.awards)
    for (const [m, n] of [
      ["Active federal cancer awards", s.awards.awards],
      ["  NIH", s.awards.nih],
      ["  Federal, through another institution", s.awards.via],
      ["  Other federal agency", s.awards.other],
      ["  Cancer-relevant share below 100%", s.awards.partial],
      ["Award leaders", s.awards.leaders],
    ] as const)
      tot.addRow([m, n, ROLLUP_LEADER]);
  tot.addRow(["Current full-time faculty", s.faculty, "primary department or division"]);
  criteria.push(["Unit totals: unit", here]);
  if (d.awards)
    criteria.push(["Awards: review cycle, active on", `${d.awards.cycle}, ${d.awards.asOf}`]);

  const dep = addListSheet(
    wb,
    "Departments",
    [
      "Department",
      "Open trials",
      "Treatment",
      "Other",
      "Subjects 12 months, treatment",
      "Subjects 12 months, other",
      "Full-time faculty",
      "Award leaders",
      "Federal cancer awards",
    ],
    [40, 12, 12, 10, 16, 16, 14, 14, 14],
  );
  for (const r of departmentRows(d))
    dep.addRow([
      r.dept,
      r.open,
      r.tx,
      r.other,
      r.txM12,
      r.otherM12,
      r.faculty,
      r.leaders,
      r.awards,
    ]);

  // Accrual by team.
  if (d.accrual && d.team) {
    const cells = accrualCells(d, scope);
    const last = lastYear(d);
    const years = Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
    const top = topPhysicians(cells);
    const leave = new Set(p.accrual.leave.filter((k) => top.some((t) => t.key === k)));
    const totals = new Map<string, number>();
    for (const c of cells) totals.set(c.team, (totals.get(c.team) ?? 0) + c.n);
    const teams = [...totals]
      .filter(([t]) => t !== NO_TEAM_TABLE)
      .sort((a, b) => b[1] - a[1] || teamLabel(a[0]).localeCompare(teamLabel(b[0])))
      .map(([t]) => t);
    if (totals.has(NO_TEAM_TABLE)) teams.push(NO_TEAM_TABLE);
    const ws = addListSheet(
      wb,
      "Accrual by team",
      ["Subject's disease team", ...years.map(String), "Total"],
      [36, ...years.map(() => 9), 10],
    );
    const table = (keep: (c: Cell) => boolean) => {
      const row = (label: string, f: (c: Cell) => boolean) =>
        ws.addRow([
          label,
          ...years.map((y) => sumCells(cells, (c) => keep(c) && f(c) && c.year === y)),
          sumCells(cells, (c) => keep(c) && f(c)),
        ]);
      for (const t of teams)
        row(t === NO_TEAM_TABLE ? "In no team table" : teamLabel(t), (c) => c.team === t);
      row("All treatment trials", () => true).font = { bold: true };
    };
    table(() => true);
    const who = [...leave].map((k) => physicianName(d, k)).join("; ");
    if (leave.size > 0) {
      ws.addRow([]);
      ws.addRow([`Leaving out ${who}`]).font = { bold: true };
      table((c) => !leave.has(c.key));
    }
    criteria.push(
      [
        "Accrual by team: counted by",
        `${ROLLUP_TEAM}, for treating physicians of ${here} (${ROLLUP_PHYSICIAN})`,
      ],
      ["Accrual by team: data date", d.team.dataDate],
      ["Accrual by team: left out", who || "None"],
    );
  } else note(wb, "Accrual by team", "Accrual data is not loaded yet.");

  // Physicians.
  if (o.physiciansOn && d.accrual) {
    const last = lastYear(d);
    const years = Array.from({ length: last - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
    const rows = physicianRows(d, scope);
    if (rows.length <= SCHOLAR_EXPORT_CAP) {
      const ws = addListSheet(
        wb,
        "Physicians",
        [
          "Treating physician",
          "CWID",
          "Department",
          "Division",
          "Full-time appointment ended",
          ...years.map(String),
          "Total",
        ],
        [30, 12, 30, 30, 14, ...years.map(() => 9), 10],
      );
      for (const r of rows)
        ws.addRow([
          r.name,
          r.cwid ?? "not matched",
          r.dept ?? "",
          r.div ?? "",
          r.left ?? "",
          ...r.years,
          r.total,
        ]);
    } else
      note(
        wb,
        "Physicians",
        `${rows.length.toLocaleString()} treating physicians in ${here}. A sheet of named physicians is withheld above ${SCHOLAR_EXPORT_CAP} people, never cut short; read them on the Physicians tab, or pick a smaller unit.`,
      );
    criteria.push(
      ["Physicians: counted by", ROLLUP_PHYSICIAN],
      [
        "Physicians: sheet",
        rows.length <= SCHOLAR_EXPORT_CAP
          ? `Included, ${rows.length} rows`
          : `Withheld: ${rows.length} people, above ${SCHOLAR_EXPORT_CAP}`,
      ],
    );
  }
  if (d.accrual) criteria.push(["Treating physician data date", d.accrual.dataDate]);

  criteria.push(
    [
      "Scope",
      "Treatment trials only in the accrual counts. People who left stay in the counts; a departure shows timing, not cause.",
    ],
    ["Generated", o.generatedAt.toISOString()],
  );
  addCriteriaSheet(wb, criteria);
  return workbookBuffer(wb);
}
