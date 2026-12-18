/**
 * Cancer center hand files -> rows for `trial_protocol` and
 * `trial_accrual_count` (report 30). Pure (no DB, no S3) so it is
 * unit-testable on synthetic workbooks.
 *
 * Three kinds of file, each loaded on its own:
 *   - portfolio: the active portfolio workbook, one sheet per disease team,
 *     a header row holding "Protocol Number" near the top.
 *   - physician_accrual: "Subjects by Treating Physician", all disease teams.
 *   - team_accrual: the same export filtered to one subject disease team, one
 *     file per team; the team is read from the "Applied filters" footer.
 * The two accrual kinds overlap (a team file is a slice of the all-teams
 * file), so each keeps its own load and the report never adds one to the other.
 */
import ExcelJS from "exceljs";

import { isCwid } from "../../lib/cwid";

export const LOAD_KINDS = ["portfolio", "physician_accrual", "team_accrual"] as const;
export type LoadKind = (typeof LOAD_KINDS)[number];

export type Sheet = { name: string; rows: unknown[][] };

export type ProtocolRow = {
  protocolNumber: string;
  nctId: string | null;
  title: string | null;
  shortTitle: string | null;
  protocolType: string | null;
  dt4ReportType: string | null;
  primaryDiseaseTeam: string | null;
  department: string | null;
  piName: string | null;
  piCwid: string | null;
  sponsor: string | null;
  dt4SponsorType: string | null;
  networkGroup: string | null;
  status: string | null;
  statusDate: Date | null;
  statusWcm: string | null;
  statusBrooklyn: string | null;
  statusQueens: string | null;
  firstOpenDate: Date | null;
  targetAccrual: number | null;
  accrualGoalLower: number | null;
  accrual12m: number | null;
  accrual6m: number | null;
  accrual1m: number | null;
  accrualTotal: number | null;
};

export type AccrualRow = {
  /// Null with a null `physicianName`: the export's "#" row (no physician recorded).
  physicianCwid: string | null;
  /// Raw "Surname, Given" only when the name is not in the names file.
  physicianName: string | null;
  subjectDiseaseTeam: string | null;
  year: number;
  subjects: number;
};

/** Reviewed name -> CWID pairs, keyed by normalized name. */
export type NameMap = ReadonlyMap<string, string>;

export const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** The names file: JSON `[[name, cwid], ...]` or `{ "name": "cwid" }`. Refuses a bad CWID. */
export function parseNames(json: string): NameMap {
  const raw: unknown = JSON.parse(json);
  const pairs = Array.isArray(raw) ? raw : Object.entries(raw as Record<string, unknown>);
  const out = new Map<string, string>();
  for (const p of pairs) {
    const [name, cwid] = p as [unknown, unknown];
    if (typeof name !== "string" || typeof cwid !== "string" || !isCwid(cwid))
      throw new Error(`names file: bad entry ${JSON.stringify(p)}`);
    const k = normName(name);
    if (out.has(k) && out.get(k) !== cwid) throw new Error(`names file: "${name}" maps to two CWIDs`);
    out.set(k, cwid);
  }
  return out;
}

/** Flatten an exceljs cell value (rich text, hyperlink, formula) to a primitive. */
function plain(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date || typeof v !== "object") return v;
  if ("result" in v) return plain(v.result as ExcelJS.CellValue);
  if ("richText" in v) return v.richText.map((t) => t.text).join("");
  if ("text" in v) return plain(v.text as ExcelJS.CellValue);
  return null;
}

/** Every sheet (visible or not) as rows of plain values, 0-based columns. */
export async function readSheets(bytes: ArrayBuffer | Uint8Array): Promise<Sheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const vals = (row.values as ExcelJS.CellValue[]).slice(1).map(plain);
      rows[n - 1] = vals;
    });
    return { name: ws.name, rows: Array.from(rows, (r) => r ?? []) };
  });
}

/** Text, with the export's blanks ("", "#", "NA", a bare 0) as null. */
function text(v: unknown): string | null {
  if (v === null || v === undefined || v === 0) return null;
  const s = (v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).trim();
  return s === "" || s === "#" || s === "NA" ? null : s;
}

/** A whole number, null for a blank cell; throws on anything else so no count is lost unseen. */
function int(v: unknown, where: string): number | null {
  if (v === null || v === undefined || String(v).trim() === "" || String(v).trim() === "#") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, "").trim());
  if (!Number.isInteger(n)) throw new Error(`${where}: not a whole number: ${JSON.stringify(v)}`);
  return n;
}

/** {@link day}, but a non-blank cell that is not a date throws. */
function strictDay(v: unknown, where: string): Date | null {
  if (text(v) === null) return null;
  const d = day(v);
  if (!d) throw new Error(`${where}: not a date (MM/DD/YYYY): ${JSON.stringify(v)}`);
  return d;
}

/** A date cell or "MM/DD/YYYY" text as a UTC midnight Date, or null. */
export function day(v: unknown): Date | null {
  if (v instanceof Date && !Number.isNaN(v.getTime()))
    return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  const m = typeof v === "string" ? /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(v) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3], +m[1] - 1, +m[2]));
  return d.getUTCMonth() === +m[1] - 1 ? d : null;
}

const PROTOCOL_HEADER = "Protocol Number";
/** Portfolio header -> ProtocolRow field. Headers are trimmed before lookup. */
const PORTFOLIO_COLS = {
  "PI Name": "piName",
  "Primary DMT": "primaryDiseaseTeam",
  Department: "department",
  Title: "title",
  "Short Title": "shortTitle",
  "Protocol Type": "protocolType",
  "DT4 Report Type": "dt4ReportType",
  "Principal Sponsor": "sponsor",
  "DT4 Sponsor Type Override": "dt4SponsorType",
  "Network Group": "networkGroup",
  "NCT Number": "nctId",
  "First Open To Accrual Date": "firstOpenDate",
  "WCM/NYP": "statusWcm",
  "Brooklyn MH": "statusBrooklyn",
  "NYP-Queens": "statusQueens",
  "Overall Protocol Status": "status",
  "Current Status Date": "statusDate",
  "Target Accrual": "targetAccrual",
  "RC Total Accrual Goal (Lower)": "accrualGoalLower",
  "12 Month Accrual": "accrual12m",
  "6 Month Accrual": "accrual6m",
  "1 Month Accrual": "accrual1m",
  "Overall Total Accruals": "accrualTotal",
} as const satisfies Record<string, keyof ProtocolRow>;
const DATE_FIELDS = new Set(["firstOpenDate", "statusDate"]);
const INT_FIELDS = new Set([
  "targetAccrual",
  "accrualGoalLower",
  "accrual12m",
  "accrual6m",
  "accrual1m",
  "accrualTotal",
]);

export type PortfolioResult = {
  protocols: ProtocolRow[];
  /// Sheets with no "Protocol Number" header in their first 12 rows (cover pages).
  skippedSheets: string[];
  /// A protocol on two sheets: the first wins. Listed so a real conflict is seen.
  duplicates: string[];
  unmatchedPis: string[];
};

export function parsePortfolio(sheets: Sheet[], names: NameMap): PortfolioResult {
  const protocols = new Map<string, ProtocolRow>();
  const res: PortfolioResult = { protocols: [], skippedSheets: [], duplicates: [], unmatchedPis: [] };
  for (const sheet of sheets) {
    const h = sheet.rows.slice(0, 12).findIndex((r) => r.some((c) => text(c) === PROTOCOL_HEADER));
    if (h < 0) {
      res.skippedSheets.push(sheet.name);
      continue;
    }
    const header = sheet.rows[h].map((c) => (typeof c === "string" ? c.trim() : null));
    const missing = [PROTOCOL_HEADER, ...Object.keys(PORTFOLIO_COLS)].filter((k) => !header.includes(k));
    if (missing.length) throw new Error(`portfolio sheet "${sheet.name}": missing columns ${missing.join(", ")}`);
    for (const r of sheet.rows.slice(h + 1)) {
      const pn = text(r[header.indexOf(PROTOCOL_HEADER)]);
      if (!pn) continue;
      const row = { protocolNumber: pn } as Record<string, unknown>;
      for (const [col, field] of Object.entries(PORTFOLIO_COLS)) {
        const v = r[header.indexOf(col)];
        const where = `portfolio sheet "${sheet.name}" ${pn} "${col}"`;
        row[field] = DATE_FIELDS.has(field)
          ? strictDay(v, where)
          : INT_FIELDS.has(field)
            ? int(v, where)
            : text(v);
      }
      const pi = row.piName as string | null;
      row.piCwid = pi ? (names.get(normName(pi)) ?? null) : null;
      if (pi && !row.piCwid && !res.unmatchedPis.includes(pi)) res.unmatchedPis.push(pi);
      if (protocols.has(pn)) res.duplicates.push(pn);
      else protocols.set(pn, row as ProtocolRow);
    }
  }
  res.protocols = [...protocols.values()];
  return res;
}

export type AccrualFileResult = {
  rows: AccrualRow[];
  /// The subject disease team from the footer, or null when the file is not filtered by team.
  team: string | null;
  /// The footer's filter lines apart from the team line; every file of one load must agree.
  filters: string;
  unmatched: string[];
};

/**
 * One "Subjects by Treating Physician" export: physician rows ("Surname, Given",
 * or "#" for none recorded) by year column. Year columns are the 4-digit
 * headers; range and "Total" columns are ignored. Spellings that map to one
 * CWID are summed.
 */
export function parseAccrualFile(sheet: Sheet, names: NameMap): AccrualFileResult {
  const foot = sheet.rows
    .map((r) => r[0])
    .find((c): c is string => typeof c === "string" && c.startsWith("Applied filters"));
  if (!foot) throw new Error(`sheet "${sheet.name}": no "Applied filters" footer; not a treating-physician export`);
  const lines = foot.split("\n").map((l) => l.trim()).filter(Boolean).slice(1);
  const teamLine = lines.find((l) => l.startsWith("Subject Oncology Group is "));
  const team = teamLine ? teamLine.slice("Subject Oncology Group is ".length).trim() : null;
  const filters = lines.filter((l) => l !== teamLine).join("\n");

  const years = (sheet.rows[0] ?? []).map((c) => {
    const y = /^\d{4}$/.test(String(c ?? "").trim()) ? Number(String(c).trim()) : null;
    return y && y >= 1990 && y <= 2100 ? y : null;
  });
  if (!years.some(Boolean)) throw new Error(`sheet "${sheet.name}": no year columns in the first row`);
  const totalCol = (sheet.rows[0] ?? []).findIndex((c) => String(c ?? "").trim() === "Total");

  const sums = new Map<string, AccrualRow>();
  const unmatched: string[] = [];
  for (const r of sheet.rows.slice(1)) {
    const name = r[0] === null || r[0] === undefined ? "" : String(r[0]).trim();
    if (name === "" || name === "Treating Physician" || name.startsWith("Applied filters")) continue;
    if (name !== "#" && !name.includes(","))
      throw new Error(`sheet "${sheet.name}": row "${name}" is not "Surname, Given" or "#"`);
    const cwid = name === "#" ? null : (names.get(normName(name)) ?? null);
    const raw = name === "#" || cwid ? null : name;
    let rowSum = 0;
    years.forEach((year, i) => {
      if (!year) return;
      const n = int(r[i], `sheet "${sheet.name}" "${name}" ${year}`);
      if (n === null || n === 0) return;
      rowSum += n;
      if (n < 0) throw new Error(`sheet "${sheet.name}": negative count for "${name}" in ${year}`);
      if (raw && !unmatched.includes(raw)) unmatched.push(raw);
      const k = `${cwid ?? (raw ? normName(raw) : "#")}|${year}`;
      const cur = sums.get(k);
      if (cur) cur.subjects += n;
      else sums.set(k, { physicianCwid: cwid, physicianName: raw, subjectDiseaseTeam: team, year, subjects: n });
    });
    const total = totalCol >= 0 ? int(r[totalCol], `sheet "${sheet.name}" "${name}" Total`) : null;
    if (total !== null && total !== rowSum)
      throw new Error(`sheet "${sheet.name}": "${name}" years add to ${rowSum}, its Total says ${total}`);
  }
  return { rows: [...sums.values()], team, filters, unmatched };
}

/**
 * Several exports of one load. Refuses two files for one team, a team file in
 * a physician_accrual load (and the reverse), and files whose other filters differ.
 */
export function parseAccrualLoad(kind: "physician_accrual" | "team_accrual", sheets: Sheet[], names: NameMap) {
  const files = sheets.map((s) => parseAccrualFile(s, names));
  const teams = files.map((f) => f.team);
  if (kind === "physician_accrual" && (files.length !== 1 || teams[0] !== null))
    throw new Error("physician_accrual takes exactly one file with no disease team filter");
  if (kind === "team_accrual") {
    if (teams.some((t) => t === null)) throw new Error("team_accrual: a file has no Subject Oncology Group filter");
    const dup = teams.find((t, i) => teams.indexOf(t) !== i);
    if (dup) throw new Error(`team_accrual: two files for team ${dup}`);
  }
  const filters = new Set(files.map((f) => f.filters));
  if (filters.size !== 1) throw new Error(`files disagree on their filters:\n${[...filters].join("\n--\n")}`);
  return {
    rows: files.flatMap((f) => f.rows),
    filters: files[0].filters,
    teams: teams.filter((t): t is string => t !== null),
    unmatched: [...new Set(files.flatMap((f) => f.unmatched))],
  };
}
