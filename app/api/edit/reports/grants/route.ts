/**
 * GET /api/edit/reports/grants?center=<code>[&asOf=YYYY-MM-DD] — report 4 as
 * an `.xlsx` (Grants + Criteria) for the page's date. Gate and builder:
 * `lib/edit/unit-report-xlsx.ts`.
 */
import { type NextRequest } from "next/server";

import { db } from "@/lib/db";
import { loadCenterActiveGrants, parseGrantsParams } from "@/lib/edit/cancer-center-grants-report";
import { xlsxResponse } from "@/lib/edit/core-report-common";
import { buildGrantsWorkbook, gateUnitReportDownload, unitXlsxName } from "@/lib/edit/unit-report-xlsx";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const gate = await gateUnitReportDownload(sp, 4, "/api/edit/reports/grants");
  if (!gate.ok) return gate.response;
  const { date, iso } = parseGrantsParams(sp);
  const grants = await loadCenterActiveGrants(gate.code, date, db.read);
  const generatedAt = new Date();
  const buffer = await buildGrantsWorkbook(grants, { unitName: gate.ctx.unit.name, asOfIso: iso, generatedAt });
  return xlsxResponse(buffer, unitXlsxName(`Grants active ${iso}`, gate.ctx.unit.name, generatedAt));
}
