/**
 * GET /api/edit/funding-insights/export: the matches on Funding Opportunities, with their reasons,
 * as an `.xlsx`.
 *
 * 🔴 AI opinions about named faculty. It takes no parameters: a superuser gets the whole school, and
 * everyone else the people of their own units (`loadFundingScope`, the page's own scope). No units: 404.
 * Under "View as", only when a superuser started it.
 *
 * Exempt from `SCHOLAR_EXPORT_CAP` (Paul Albert, 2026-12-31) on these terms: the viewer's own units
 * only, or superusers for the whole school; no email addresses, no turned-down matches, and no weaker
 * matches nobody has read closely; and every download recorded.
 *
 * The audit row (`funding_match_export`) is written before the file is returned, so a file can't go
 * out unrecorded. It says who, which units and how many rows, never who is in the file.
 */
import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { isSuperuser } from "@/lib/auth/superuser";
import { db } from "@/lib/db";
import { appendAuditRow } from "@/lib/edit/audit";
import { logEditDenial } from "@/lib/edit/authz";
import { editError, logEditFailure, resolveEditIdentity } from "@/lib/edit/request";
import { buildMatchesWorkbook, matchRows } from "@/lib/funding/matches-xlsx";
import { type FundingScope, loadFundingScope } from "@/lib/funding/unit-scope";
import { loadUnitView } from "@/lib/funding/unit-view.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/export";

async function wholeSchool(): Promise<FundingScope> {
  const faculty = await db.read.scholar.findMany({
    where: { deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
    select: { cwid: true },
  });
  return [{ name: "Whole school", cwids: faculty.map((p) => p.cwid) }];
}

export async function GET(): Promise<NextResponse> {
  const identity = await resolveEditIdentity();
  if (!identity) return editError(401, "unauthenticated");
  const { session, realCwid, impersonatedCwid } = identity;
  // An observer's "View as" would hand them another unit's file.
  if (impersonatedCwid !== null && !(await isSuperuser(realCwid))) {
    logEditDenial({ actorCwid: realCwid, targetCwid: impersonatedCwid, path: PATH, reason: "not_superuser" });
    return editError(403, "forbidden");
  }

  try {
    const scope = session.isSuperuser ? await wholeSchool() : await loadFundingScope(session.cwid, db.read);
    if (scope.length === 0) {
      logEditDenial({ actorCwid: realCwid, targetCwid: "funding-insights", path: PATH, reason: "no_units" });
      return editError(404, "not_found");
    }
    const now = new Date();
    const view = await loadUnitView(scope, now);
    const rows = matchRows(view);
    const buffer = await buildMatchesWorkbook(view, rows, now);

    await appendAuditRow(db.write, {
      actorCwid: realCwid,
      targetEntityType: "funding_match",
      targetEntityId: "export",
      action: "funding_match_export",
      fieldsChanged: null,
      beforeValues: null,
      afterValues: { units: view.units, rows: rows.length },
      ts: now,
      requestId: randomUUID(),
      impersonatedCwid,
    });

    const date = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="Funding matches ${date}.xlsx"`,
        "content-length": String(buffer.byteLength),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    logEditFailure(`${PATH}#get`, err);
    return editError(500, "export_unavailable");
  }
}
