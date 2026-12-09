/**
 * GET /api/edit/reports/nih-funded-pubs?center=<code>[&kind=…] — report 6 as
 * an `.xlsx`. Gate and builder: `lib/edit/unit-report-xlsx.ts`.
 */
import { type NextRequest } from "next/server";

import { xlsxResponse } from "@/lib/edit/core-report-common";
import { loadNihFundedPublicationsReport } from "@/lib/edit/nih-funded-publications-report";
import { buildNihFundedPubsWorkbook, gateUnitReportDownload, unitXlsxName } from "@/lib/edit/unit-report-xlsx";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const gate = await gateUnitReportDownload(sp, 6, "/api/edit/reports/nih-funded-pubs");
  if (!gate.ok) return gate.response;
  const report = await loadNihFundedPublicationsReport(gate.kind, gate.code);
  const generatedAt = new Date();
  const buffer = await buildNihFundedPubsWorkbook(report.rows, { unitName: gate.ctx.unit.name, generatedAt });
  return xlsxResponse(buffer, unitXlsxName("NIH-funded publications", gate.ctx.unit.name, generatedAt));
}
