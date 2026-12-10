/**
 * GET /api/edit/reports/grants?center=<code>[&from=&to=&pi=&new=1] — report 4
 * as an `.xlsx` (Grants + Criteria) for the page's window and filters. Gate and builder:
 * `lib/edit/unit-report-xlsx.ts`.
 */
import { type NextRequest } from "next/server";

import { db } from "@/lib/db";
import { filterGrants, loadCenterActiveGrants, parseGrantsParams } from "@/lib/edit/cancer-center-grants-report";
import { xlsxResponse } from "@/lib/edit/core-report-common";
import { buildGrantsWorkbook, gateUnitReportDownload, unitXlsxName } from "@/lib/edit/unit-report-xlsx";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const gate = await gateUnitReportDownload(sp, 4, "/api/edit/reports/grants");
  if (!gate.ok) return gate.response;
  const p = parseGrantsParams(sp);
  const all = await loadCenterActiveGrants(gate.code, p, db.read);
  const grants = filterGrants(all, p);
  const generatedAt = new Date();
  const buffer = await buildGrantsWorkbook(grants, {
    unitName: gate.ctx.unit.name,
    fromIso: p.fromIso,
    toIso: p.toIso,
    investigators: p.pis.size === 0 ? "All" : [...p.pis].map((c) => all.find((g) => g.cwid === c)?.piName ?? c).join("; "),
    newOnly: p.newOnly,
    generatedAt,
  });
  const span = p.fromIso === p.toIso ? p.fromIso : `${p.fromIso} to ${p.toIso}`;
  return xlsxResponse(buffer, unitXlsxName(`Grants active ${span}`, gate.ctx.unit.name, generatedAt));
}
