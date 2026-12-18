/**
 * GET /api/edit/reports/cancer-clinical-trials?center=<code>[&kind=][&…the page's params] —
 * report 30 as an `.xlsx` (`lib/edit/cancer-trials-xlsx.ts`). The page's gate
 * (`gateUnitReportDownload`), and its two refusals: not found while
 * REPORT_CANCER_TRIALS is off, and for a "View as" session a non-superuser
 * started (`sensitiveDashboardsBlocked`).
 */
import { type NextRequest } from "next/server";

import { isCancerTrialsReportEnabled } from "@/lib/edit/cancer-center-reports";
import { parseOpenTrialsParams } from "@/lib/edit/cancer-open-trials";
import {
  isCancerTrialsPhysiciansEnabled,
  loadAccrualData,
  parseAccrualParams,
} from "@/lib/edit/cancer-trials-accrual";
import { parseSummaryParams } from "@/lib/edit/cancer-trials-summary";
import { buildCancerTrialsWorkbook } from "@/lib/edit/cancer-trials-xlsx";
import { xlsxResponse } from "@/lib/edit/core-report-common";
import { editError } from "@/lib/edit/request";
import { gateUnitReportDownload, unitXlsxName } from "@/lib/edit/unit-report-xlsx";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!isCancerTrialsReportEnabled()) return editError(404, "not_found");
  const sp = request.nextUrl.searchParams;
  const gate = await gateUnitReportDownload(sp, 30, "/api/edit/reports/cancer-clinical-trials");
  if (!gate.ok) return gate.response;
  if (gate.session.sensitiveDashboardsBlocked === true) return editError(404, "not_found");
  const generatedAt = new Date();
  const buffer = await buildCancerTrialsWorkbook(
    await loadAccrualData(),
    {
      subunit: parseSummaryParams(sp).subunit,
      open: parseOpenTrialsParams(sp),
      accrual: parseAccrualParams(sp),
    },
    {
      kind: gate.kind,
      code: gate.code,
      unitName: gate.ctx.unit.name,
      physiciansOn: isCancerTrialsPhysiciansEnabled(),
      generatedAt,
    },
  );
  return xlsxResponse(
    buffer,
    unitXlsxName("Cancer clinical trials", gate.ctx.unit.name, generatedAt),
  );
}
