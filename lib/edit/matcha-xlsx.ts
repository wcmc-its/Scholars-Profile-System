/**
 * The Matcha export workbook (`POST /api/edit/matcha/export`). One "Researchers" sheet built
 * from `buildMatchaRows`, so the columns cannot drift from the panel's mapping.
 *
 * - Header row bold, frozen at row 1, with an autofilter.
 * - Each column fits its longest value, clamped to 8..60 characters. A column whose longest
 *   value passes the cap wraps.
 * - Row heights are ESTIMATED: ExcelJS cannot measure text and Excel does not refit on open.
 *   Height = the most wrapped lines in any cell x 15pt. Excel's "AutoFit Row Height" corrects
 *   any drift (Mac Excel wraps a little differently).
 * - The Name cell links to the profile; the Profile URL column stays as text.
 * - Every cell is a string or number value, never a formula. `guardFormula` still runs on
 *   strings, as it does for CSV.
 *
 * Server-only (exceljs).
 */
import ExcelJS from "exceljs";

import { guardFormula } from "@/lib/csv";
import { TIER_GOOD, TIER_STRONG } from "@/lib/api/matcha-contract";
import { RESEARCH_TYPE_MIN_PUBS, RESEARCH_TYPE_YEARS } from "@/lib/research-type";
import {
  buildMatchaRows,
  buildMatchaSheetRows,
  MATCHA_LONG_TEXT_HEADERS,
  MATCHA_SHEET_COLUMNS,
  MATCHA_SHEET_RECORD_COLUMN,
  type MatchaExportOpts,
  type MatchaExportRow,
  type MatchaExportTable,
  type MatchaSheetRow,
} from "@/lib/edit/matcha-export";
import { boldRow, workbookBuffer } from "@/lib/edit/report-xlsx";

export const XLSX_MIN_WIDTH = 8;
export const XLSX_MAX_WIDTH = 60;
export const XLSX_LINE_HEIGHT_PT = 15;
/** Excel's own per-cell limit. */
const XLSX_CELL_MAX = 32767;

/** Lines a value takes in a column `width` characters wide (wrapped) or not (newlines only). */
export function wrappedLines(value: string, width: number, wrap: boolean): number {
  const parts = value.split(/\r?\n/);
  // Excel shows an unwrapped cell on one line whatever newlines it holds.
  if (!wrap) return 1;
  return parts.reduce((n, p) => n + Math.max(1, Math.ceil(p.length / width)), 0);
}

/** Longest single line, in characters. */
function longestLine(value: string): number {
  return value.split(/\r?\n/).reduce((m, p) => Math.max(m, p.length), 0);
}

function cellText(v: string | number): string {
  return typeof v === "number" ? String(v) : v;
}

function isWebUrl(s: string): boolean {
  return /^https?:\/\//i.test(s);
}

export async function buildMatchaWorkbook(
  rows: readonly MatchaExportRow[],
  opts: MatchaExportOpts,
  generatedAt: Date,
): Promise<Buffer> {
  return tableWorkbook(buildMatchaRows(rows, opts), generatedAt, {
    linkHeader: "Name",
    urls: rows.map((r) => r.profileUrl),
    about: opts.neutral ? MATCHA_ABOUT_ROWS.filter(([col]) => col !== "Fit") : MATCHA_ABOUT_ROWS,
  });
}

/** The compact sheet: one row per person with a drafted brief, fixed column widths, the
 *  Researcher column frozen beside the header. Same cell rules as the full export. */
export async function buildMatchaSheetWorkbook(
  rows: readonly MatchaSheetRow[],
  generatedAt: Date,
): Promise<Buffer> {
  const table = buildMatchaSheetRows(rows);
  const withRecord = table.header.length > MATCHA_SHEET_COLUMNS.length;
  return tableWorkbook(table, generatedAt, {
    linkHeader: "Researcher",
    urls: rows.map((r) => r.profileUrl),
    about: withRecord
      ? [...MATCHA_SHEET_ABOUT_ROWS, MATCHA_SHEET_RECORD_ABOUT_ROW]
      : MATCHA_SHEET_ABOUT_ROWS,
    fixedWidths: [
      ...MATCHA_SHEET_COLUMNS.map(([, w]) => w),
      ...(withRecord ? [MATCHA_SHEET_RECORD_COLUMN[1]] : []),
    ],
    freezeFirstColumn: true,
  });
}

async function tableWorkbook(
  { header, body }: MatchaExportTable,
  generatedAt: Date,
  o: {
    /** The column whose cells link to `urls` (one per body row). */
    linkHeader: string;
    urls: readonly string[];
    about: readonly (readonly [string, string])[];
    fixedWidths?: readonly number[];
    freezeFirstColumn?: boolean;
  },
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.created = generatedAt;
  const ws = wb.addWorksheet("Researchers", {
    views: [{ state: "frozen", ySplit: 1, ...(o.freezeFirstColumn ? { xSplit: 1 } : {}) }],
  });

  ws.addRow(header);
  boldRow(ws, 1);
  for (const r of body)
    ws.addRow(r.map((v) => (typeof v === "number" ? v : guardFormula(v.slice(0, XLSX_CELL_MAX - 1)))));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: header.length } };

  // Widths from the header and every value; a column over the cap wraps.
  const widths: number[] = [];
  const wraps: boolean[] = [];
  header.forEach((h, i) => {
    const longest = Math.max(h.length, ...body.map((r) => longestLine(cellText(r[i]))));
    const width =
      o.fixedWidths?.[i] ?? Math.min(XLSX_MAX_WIDTH, Math.max(XLSX_MIN_WIDTH, longest + 2));
    const wrap = longest + 2 > width || MATCHA_LONG_TEXT_HEADERS.has(h);
    widths.push(width);
    wraps.push(wrap);
    ws.getColumn(i + 1).width = width;
  });

  // Top-aligned so a one-line cell sits beside the first line of a wrapped one; heights
  // estimated per row, header included.
  ws.eachRow((row) => {
    let lines = 1;
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      cell.alignment = wraps[c - 1] ? { wrapText: true, vertical: "top" } : { vertical: "top" };
      const v = cell.value;
      const text = typeof v === "string" || typeof v === "number" ? String(v) : "";
      lines = Math.max(lines, wrappedLines(text, widths[c - 1], wraps[c - 1]));
    });
    row.height = lines * XLSX_LINE_HEIGHT_PT;
  });

  // The Name cell links to the profile. Only an http(s) URL: the rows come from the browser.
  const nameCol = header.indexOf(o.linkHeader) + 1;
  body.forEach((r, i) => {
    const url = o.urls[i] ?? "";
    if (!isWebUrl(url)) return;
    const cell = ws.getCell(i + 2, nameCol);
    cell.value = { text: guardFormula(cellText(r[nameCol - 1])), hyperlink: url };
    cell.font = { color: { argb: "FF0563C1" }, underline: true };
  });

  addAboutSheet(wb, o.urls, o.about);
  return workbookBuffer(wb);
}

/** Second sheet: what the judgement columns mean, for a reader who only has the file. The
 *  link is absolute, from the origin of the profile URLs (the panel builds those from the
 *  page origin); with no usable URL the sheet names the page instead. */
function addAboutSheet(
  wb: ExcelJS.Workbook,
  urls: readonly string[],
  about: readonly (readonly [string, string])[],
): void {
  const ws = wb.addWorksheet("About these columns");
  const first = urls.find(isWebUrl);
  const docs = first ? `${new URL(first).origin}/about#research-type` : "";
  ws.addRow(["Column", "What it means"]);
  boldRow(ws, 1);
  for (const [col, text] of about) ws.addRow([col, text]);
  ws.addRow([]);
  const link = ws.addRow(["Full definitions", docs || "Scholars, About page, Researcher type"]);
  if (docs) {
    link.getCell(2).value = { text: docs, hyperlink: docs };
    link.getCell(2).font = { color: { argb: "FF0563C1" }, underline: true };
  }
  ws.getColumn(1).width = 20;
  ws.getColumn(2).width = 90;
  ws.eachRow((row) => {
    row.eachCell((cell) => (cell.alignment = { wrapText: true, vertical: "top" }));
    const text = row.getCell(2).text;
    row.height = wrappedLines(text, 90, true) * XLSX_LINE_HEIGHT_PT;
  });
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
export const MATCHA_ABOUT_ROWS: readonly (readonly [string, string])[] = [
  ["Fit", `How close this person is to the best match in this search, not an absolute score. Strong fit is at least ${pct(TIER_STRONG)} of the third-best score and Good fit at least ${pct(TIER_GOOD)}; below that is Weak fit. Strong fit also needs a research award as PI or a CTL technology; without either it reads Good fit.`],
  ["Laboratory or clinical researcher", `Laboratory researcher and Clinical researcher: at least ${RESEARCH_TYPE_MIN_PUBS} first or last author research articles of that kind in the last ${RESEARCH_TYPE_YEARS} years, as classified by NIH iCite. A person can show both. Blank means the papers do not show it yet, not that the person does no research.`],
  ["Researcher type", "One type per person, from whether they are a laboratory or clinical researcher, whether they hold a medical degree, and whether they lead a research award: Physician-scientist, Basic scientist, Clinical or population researcher, Funded investigator, Clinician, Trainee, Research staff or Unclassified."],
];

const MATCHA_SHEET_RECORD_ABOUT_ROW: readonly [string, string] = [
  MATCHA_SHEET_RECORD_COLUMN[0],
  "The researcher's papers that patents cite, with the years those papers were published. Older papers have had longer to be cited, so do not compare researchers on this count. Blank means none on this topic or none on record yet, not a weaker match.",
];

/** The compact sheet's notes: the shared Fit and Researcher type rows, plus its own columns. */
export const MATCHA_SHEET_ABOUT_ROWS: readonly (readonly [string, string])[] = [
  ...MATCHA_ABOUT_ROWS.filter(([col]) => col === "Fit" || col === "Researcher type"),
  ["Angle", "Drafted by AI from the researcher's records on file and fact-checked against them, or your own edit when you changed it. Read it before you send it."],
  ["Next step", "Blank. Yours to fill in."],
  ["Emerging work", "Conference abstracts and preprints from the last 2 years that match the ask, at most 3 per researcher."],
  ["Need to verify", "Statements the fact-check could not support from the researcher's records. They were removed from the draft and are not established. Check each with the researcher before relying on it."],
];
