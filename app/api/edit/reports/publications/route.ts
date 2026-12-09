/**
 * GET /api/edit/reports/publications?center=<code>[&kind=…][&roles=&years=&stages=]
 * — report 3 as an `.xlsx`, filtered exactly as the page's table
 * (`filterPublicationsRows`). Gate and builder: `lib/edit/unit-report-xlsx.ts`.
 */
import { type NextRequest } from "next/server";

import { resolveSearchPubsTranslationalStageFacet } from "@/lib/api/search-flags";
import { loadUnitPublicationsReport } from "@/lib/edit/cancer-center-publications-report";
import { xlsxResponse } from "@/lib/edit/core-report-common";
import { filterPublicationsRows, parsePublicationsParams } from "@/lib/edit/publications-report-filter";
import { buildPublicationsWorkbook, gateUnitReportDownload, unitXlsxName } from "@/lib/edit/unit-report-xlsx";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const gate = await gateUnitReportDownload(sp, 3, "/api/edit/reports/publications");
  if (!gate.ok) return gate.response;
  const stageEnabled = resolveSearchPubsTranslationalStageFacet();
  const report = await loadUnitPublicationsReport(gate.kind, gate.code, { stage: stageEnabled });
  const filter = parsePublicationsParams(sp);
  const rows = filterPublicationsRows(report.rows, filter);
  const generatedAt = new Date();
  const buffer = await buildPublicationsWorkbook(rows, filter, {
    unitName: gate.ctx.unit.name,
    stageEnabled,
    authorsLabel: gate.kind === "core" ? "WCM authors" : "Investigators",
    generatedAt,
  });
  return xlsxResponse(buffer, unitXlsxName("Publications", gate.ctx.unit.name, generatedAt));
}
