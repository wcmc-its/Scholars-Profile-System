/**
 * GET /api/edit/reports/h-index — report 28 (h-index) as an `.xlsx`: an
 * "h-index" sheet (one row per matching scholar: name, CWID, primary title,
 * department, h-index, h5-index) and a "Criteria" sheet (the filters and the notes on
 * where both indexes come from). Same query string as the page
 * (`parseHIndexParams` + `resolveHIndexParams`: a bare URL gets the viewer's
 * units, a `list` is resolved), same gate (`canViewHIndexReport`), same
 * loader (`loadHIndexRows`). No email column.
 * No session → 401 · not in the audience → 403. `no-store`: never cached.
 */
import { NextResponse } from "next/server";

import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import {
  buildHIndexWorkbook,
  canViewHIndexReport,
  loadHIndexRows,
  parseHIndexParams,
  resolveHIndexParams,
} from "@/lib/edit/h-index-report";
import { unitLabels } from "@/lib/edit/person-filter";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewHIndexReport(session))) return new NextResponse("Forbidden", { status: 403 });

  const sp = new URL(request.url).searchParams;
  const { params } = await resolveHIndexParams(parseHIndexParams(sp), sp, session);
  const generatedAt = new Date();
  const rows = await loadHIndexRows(params);
  const labels = params.units.length > 0 ? unitLabels(await loadDataQualityFacets(db.read)) : undefined;
  const buffer = await buildHIndexWorkbook(params, rows, generatedAt, labels);
  const filename = `h-index ${generatedAt.toISOString().slice(0, 10)}.xlsx`;

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${filename}"`,
      "content-length": String(buffer.byteLength),
      "cache-control": "no-store",
    },
  });
}
