/**
 * `.xlsx` downloads for the unit reports 3 (Publications), 4 (Grants) and
 * 6 (NIH-funded publications): one gate shared by their routes and report 30's, and one
 * workbook builder each. Every workbook holds the page's rows and a Criteria
 * sheet naming the unit and every filter.
 *
 * Gate: the page's own (`loadReportsContext` for the resolved kind; a `kind`
 * the report does not serve falls back to `center`, as the page does). The
 * all-cores roll-up has no download here.
 *
 * No standalone people sheet, so `SCHOLAR_EXPORT_CAP` does not apply: names
 * appear only as a row's authors / investigator, like report 5's Trials sheet.
 * Report 30's builder (`cancer-trials-xlsx.ts`) has a people sheet and applies it.
 */
import ExcelJS from "exceljs";
import type { NextResponse } from "next/server";

import type { EditSession } from "@/lib/auth/superuser";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import type { CenterActiveGrant } from "@/lib/edit/cancer-center-grants-report";
import type { PublicationsReport } from "@/lib/edit/cancer-center-publications-report";
import {
  loadReportsContext,
  REPORT_NUMBERS_BY_KIND,
  type ReportableUnitKind,
  type ReportsContext,
} from "@/lib/edit/cancer-center-reports";
import { fileSafe } from "@/lib/edit/core-report-common";
import type { PublicationsFilter } from "@/lib/edit/publications-report-filter";
import { addCriteriaSheet, addListSheet, workbookBuffer } from "@/lib/edit/report-xlsx";
import { editError, resolveEditIdentity } from "@/lib/edit/request";
import { fundingRoleLabel } from "@/lib/funding-roles";
import { formatRoleCategory } from "@/lib/role-display";
import { translationalStageDisplay } from "@/lib/translational-stage";
import { htmlToPlainText } from "@/lib/utils";

export async function gateUnitReportDownload(
  sp: URLSearchParams,
  n: 3 | 4 | 6 | 30,
  path: string,
): Promise<
  | { ok: true; code: string; kind: ReportableUnitKind; ctx: ReportsContext; session: EditSession }
  | { ok: false; response: NextResponse }
> {
  const identity = await resolveEditIdentity();
  if (!identity) return { ok: false, response: editError(401, "unauthenticated") };
  const code = sp.get("center");
  if (!code || code === "all") return { ok: false, response: editError(400, "missing_center", "center") };
  const kinds = (Object.keys(REPORT_NUMBERS_BY_KIND) as ReportableUnitKind[]).filter((k) =>
    (REPORT_NUMBERS_BY_KIND[k] as readonly number[]).includes(n),
  );
  const kind = kinds.find((k) => k === sp.get("kind")) ?? "center";
  const ctx = await loadReportsContext(code, identity.session, db.read, kind);
  if (ctx === null) {
    logEditDenial({
      actorCwid: identity.realCwid,
      targetCwid: code,
      path,
      reason: "not_curator",
      targetEntityType: kind,
      targetEntityId: code,
    });
    return { ok: false, response: editError(403, "not_curator") };
  }
  return { ok: true, code, kind, ctx, session: identity.session };
}

/** `<Report> <unit> <yyyy-mm-dd>.xlsx` */
export function unitXlsxName(report: string, unitName: string, generatedAt: Date): string {
  return `${report} ${fileSafe(unitName)} ${generatedAt.toISOString().slice(0, 10)}.xlsx`;
}

const plain = (s: string | null | undefined) => (s ? htmlToPlainText(s, Number.POSITIVE_INFINITY) : "");
const pubmedUrl = (pmid: string) => `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const listOrAll = (s: ReadonlySet<string>, label: (v: string) => string = (v) => v) =>
  s.size === 0 ? "All" : [...s].map(label).join("; ");

function newWorkbook(generatedAt: Date): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.created = generatedAt;
  return wb;
}

/** Report 3: the filtered rows, plus Criteria. */
export async function buildPublicationsWorkbook(
  rows: ReadonlyArray<PublicationsReport["rows"][number]>,
  filter: PublicationsFilter,
  opts: { unitName: string; stageEnabled: boolean; authorsLabel: string; generatedAt: Date },
): Promise<Buffer> {
  const wb = newWorkbook(opts.generatedAt);
  const header = [
    "PMID",
    "Title",
    "Year",
    opts.authorsLabel,
    "Journal",
    ...(opts.stageEnabled ? ["Translational stage"] : []),
    "Impact score",
    "Journal IF",
    "5-yr IF",
    "Quartile",
    "Category",
    "Synopsis",
    "PubMed",
  ];
  const widths = [11, 80, 7, 40, 40, ...(opts.stageEnabled ? [18] : []), 12, 10, 10, 9, 30, 80, 40];
  const ws = addListSheet(wb, "Publications", header, widths);
  for (const r of rows) {
    ws.addRow([
      r.pmid,
      plain(r.title),
      r.year ?? "",
      r.unitAuthors.map((a) => a.name).join("; "),
      r.matchedJournalTitle,
      ...(opts.stageEnabled ? [r.translationalStage ? translationalStageDisplay(r.translationalStage) : ""] : []),
      r.impactScore ?? "",
      r.impactScore1 ?? "",
      r.impactScore2 ?? "",
      r.quartile ?? "",
      r.categoryName ?? "",
      plain(r.synopsis),
      pubmedUrl(r.pmid),
    ]);
  }
  addCriteriaSheet(wb, [
    ["Report", "3. Publications"],
    ["Unit", opts.unitName],
    ["Person type", listOrAll(filter.roles, (v) => formatRoleCategory(v) ?? v)],
    ["Year", listOrAll(filter.years, (v) => (v === "none" ? "No year" : v))],
    ...(opts.stageEnabled
      ? [["Translational stage", listOrAll(filter.stages, (v) => (v === "none" ? "No stage" : translationalStageDisplay(v)))] as const]
      : []),
    ["Rows", rows.length.toLocaleString()],
    ["Scope", "Publications whose journal matched the Journal Impact Factor source; unmatched ones are omitted, as on the page."],
    ["Generated", opts.generatedAt.toISOString()],
  ]);
  return workbookBuffer(wb);
}

/** Report 4: grants active during `[fromIso, toIso]`, plus Criteria. */
export async function buildGrantsWorkbook(
  grants: ReadonlyArray<CenterActiveGrant>,
  opts: { unitName: string; fromIso: string; toIso: string; investigators: string; newOnly: boolean; generatedAt: Date },
): Promise<Buffer> {
  const wb = newWorkbook(opts.generatedAt);
  const ws = addListSheet(
    wb,
    "Grants",
    ["Investigator", "CWID", "Award number", "Project title", "Sponsor", "Role", "Start date", "End date", "New in period", "Also on this grant"],
    [28, 10, 22, 80, 36, 16, 12, 12, 14, 40],
  );
  for (const g of grants) {
    ws.addRow([
      g.piName,
      g.cwid,
      g.awardNumber ?? "",
      g.title,
      g.sponsor,
      fundingRoleLabel(g.role),
      isoDate(g.startDate),
      isoDate(g.endDate),
      g.isNew ? "Yes" : "",
      g.otherMembers.join("; "),
    ]);
  }
  addCriteriaSheet(wb, [
    ["Report", "4. Grants"],
    ["Unit", opts.unitName],
    ["Active from", opts.fromIso],
    ["Active to", opts.toIso],
    ["Investigators", opts.investigators],
    ["Only new in period", opts.newOnly ? "Yes" : "No"],
    ["Rows", grants.length.toLocaleString()],
    [
      "Scope",
      "One row per grant record held by a current member, active at any point in the window (12-month no-cost-extension grace after the end date). New in period = start date inside the window, and no earlier record for the same member shares the award (NIH core project number, award number, or title), so later budget segments, amendments and renewals of an award are not counted as new.",
    ],
    ["Generated", opts.generatedAt.toISOString()],
  ]);
  return workbookBuffer(wb);
}

type NihRow = {
  pmid: string;
  title: string;
  year: number | null;
  journal: string | null;
  grantTitle: string;
  awardNumber: string | null;
  investigators: ReadonlyArray<{ name: string; cwid: string }>;
  isLowerConfidence: boolean;
};

/** Report 6: every publication × NIH grant link, plus Criteria. */
export async function buildNihFundedPubsWorkbook(
  rows: ReadonlyArray<NihRow>,
  opts: { unitName: string; generatedAt: Date },
): Promise<Buffer> {
  const wb = newWorkbook(opts.generatedAt);
  const ws = addListSheet(
    wb,
    "NIH-funded publications",
    ["PMID", "Title", "Year", "Journal", "Grant", "Award number", "Investigators", "Lower confidence", "PubMed"],
    [11, 80, 7, 40, 60, 20, 50, 16, 40],
  );
  for (const r of rows) {
    ws.addRow([
      r.pmid,
      plain(r.title),
      r.year ?? "",
      plain(r.journal),
      r.grantTitle,
      r.awardNumber ?? "",
      r.investigators.map((i) => `${i.name} (${i.cwid})`).join("; "),
      r.isLowerConfidence ? "Yes" : "",
      pubmedUrl(r.pmid),
    ]);
  }
  addCriteriaSheet(wb, [
    ["Report", "6. NIH-funded publications"],
    ["Unit", opts.unitName],
    ["Rows", rows.length.toLocaleString()],
    ["Scope", "One row per publication and NIH RePORTER grant link."],
    ["Generated", opts.generatedAt.toISOString()],
  ]);
  return workbookBuffer(wb);
}
