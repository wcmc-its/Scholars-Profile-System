/**
 * The unit view of Funding Opportunities as an `.xlsx`: Matches, Grants, About. It is built from the
 * page's own `UnitView`, so the page's rules hold. Only matches with a written reason go in: the
 * others are weaker matches nobody has read closely. No email addresses, and no turned-down matches.
 */
import ExcelJS from "exceljs";

import { addListSheet, boldRow, workbookBuffer } from "@/lib/edit/report-xlsx";
import type { UnitGrant, UnitMatch, UnitView } from "@/lib/funding/unit-view";

export type MatchRow = { g: UnitGrant; m: UnitMatch; fit: "Strong fit" | "Worth a look" };

/** One for each person and grant with a reason: by last name, broad calls last, strong fits first. */
export function matchRows({ grants, people }: Pick<UnitView, "grants" | "people">): MatchRow[] {
  const rows = grants.flatMap((g) => [
    ...g.strong.map((m): MatchRow => ({ g, m, fit: "Strong fit" })),
    ...g.look.map((m): MatchRow => ({ g, m, fit: "Worth a look" })),
  ]);
  // The sort is stable, so the grants stay soonest first.
  return rows
    .filter((r) => r.m.why)
    .sort(
      (a, b) =>
        people[a.m.cwid].sort.localeCompare(people[b.m.cwid].sort) ||
        a.m.cwid.localeCompare(b.m.cwid) ||
        Number(a.g.broad) - Number(b.g.broad) ||
        a.fit.localeCompare(b.fit),
    );
}

/** The page's words for what the date is. */
function dateIsFor(g: UnitGrant): string {
  if (g.allYear) return "Open all year";
  if (!g.due) return "No date: see the call";
  if (g.dueKind === "closing") return "Listing closes: confirm the deadline";
  return `${g.dueKind === "letter of intent" ? "Letter of intent" : "Application"}${g.forecast ? ", expected" : ""}`;
}

const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`) : null);
const link = (url: string | null) => (url ? { text: url, hyperlink: url } : null);

/** Wrapped text, dates, dollars, links and CWIDs, by header. */
function format(ws: ExcelJS.Worksheet, header: string[]): void {
  for (const [i, h] of header.entries()) {
    const column = ws.getColumn(i + 1);
    if (h === "Due" || h.endsWith("deadline")) column.numFmt = "yyyy-mm-dd";
    if (h === "Top amount") column.numFmt = "$#,##0";
    column.eachCell((cell, row) => {
      cell.alignment = { vertical: "top", wrapText: h !== "Link" };
      if (row === 1) return;
      if (h === "CWID") cell.font = { name: "Courier New" };
      if (h === "Link" && cell.value) cell.font = { color: { argb: "FF0563C1" }, underline: true };
    });
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: header.length } };
}

export async function buildMatchesWorkbook(view: UnitView, rows: readonly MatchRow[], now: Date): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  const head = [
    "Name", "CWID", "Title", "Department", "Division", "Grant", "Funder", "Due", "Date is for", "Top amount", "Fit", "Section",
    "Reason", "Career stage", "Who may apply", "Link",
  ];
  const matches = addListSheet(wb, "Matches", head, [24, 11, 36, 28, 24, 52, 30, 12, 22, 13, 13, 12, 62, 34, 40, 44]);
  for (const { g, m, fit } of rows) {
    const p = view.people[m.cwid];
    matches.addRow([
      p.name, m.cwid, p.title, p.department, p.division, g.title, g.sponsor, day(g.due), dateIsFor(g), g.amount, fit,
      g.broad ? "Broad calls" : "Main list", m.why, m.flag, g.who || "Not listed: see the call", link(g.url),
    ]);
  }
  format(matches, head);

  const grantHead = [
    "Grant", "Funder", "Due", "Date is for", "Top amount", "Section", "Strong fits in this file",
    "Worth a look in this file", "What it pays for", "Who may apply", "Limited submission", "Weill Cornell limit",
    "Weill Cornell deadline", "Also offered as", "Link",
  ];
  const grants = addListSheet(wb, "Grants", grantHead, [52, 30, 12, 22, 13, 12, 12, 12, 62, 40, 12, 24, 13, 36, 44]);
  for (const g of view.grants) {
    const mine = rows.filter((r) => r.g === g);
    if (mine.length === 0) continue;
    const strong = mine.filter((r) => r.fit === "Strong fit").length;
    grants.addRow([
      g.title, g.sponsor, day(g.due), dateIsFor(g), g.amount, g.broad ? "Broad calls" : "Main list", strong,
      mine.length - strong, g.about, g.who || "Not listed: see the call", g.limited ? "Yes" : "No", g.wcmLimit,
      day(g.wcmDeadline), g.also.map((a) => a.label).join("; ") || null, link(g.url),
    ]);
  }
  format(grants, grantHead);

  const about = wb.addWorksheet("About");
  about.addRows([
    ["Funding matches", "AI suggestions: confirm the details in the call."],
    ["Date", now.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "America/New_York" })],
    ["Faculty", view.units.join("; ")],
    ["Matches", rows.length],
    ["People", new Set(rows.map((r) => r.m.cwid)).size],
    [
      "What is in it",
      "Every match with a written reason, for active full-time faculty. Filters set on the page don't change the file.",
    ],
    [
      "What is left out",
      "Weaker matches nobody has read closely, matches that were turned down, and email addresses. Someone who isn't here may still have a good match.",
    ],
    ["Fit", "Strong fit: worth sending in most cases. Worth a look: a weaker match, so read the call first."],
    ["Broad calls", "Open to many kinds of work, so they say little about any one person."],
    ["Use", "Internal. These are AI opinions about named people: share the file only with those who need it."],
  ]);
  boldRow(about, 1);
  about.getColumn(1).width = 20;
  about.getColumn(2).width = 100;
  about.getColumn(2).alignment = { wrapText: true, vertical: "top", horizontal: "left" };

  return workbookBuffer(wb);
}
