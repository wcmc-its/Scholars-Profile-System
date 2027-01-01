/**
 * GET /api/edit/funding-insights/feedback/export: every answer on the AI grant matches, as an `.xlsx`,
 * one row each. 🔴 Superusers only, and never under "View as": nobody else may read another person's
 * answers. The audit row (`funding_feedback_export`) is written before the file is returned, and says
 * how many rows, never who is in them.
 */
import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { appendAuditRow } from "@/lib/edit/audit";
import { logEditDenial } from "@/lib/edit/authz";
import { resolvePersonNames } from "@/lib/edit/person-names";
import { editError, logEditFailure, resolveEditIdentity } from "@/lib/edit/request";
import { buildFeedbackWorkbook } from "@/lib/funding/feedback-xlsx";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/feedback/export";

export async function GET(): Promise<NextResponse> {
  const who = await resolveEditIdentity();
  if (!who) return editError(401, "unauthenticated");
  if (who.impersonatedCwid !== null || !who.session.isSuperuser) {
    logEditDenial({ actorCwid: who.realCwid, targetCwid: "funding-insights", path: PATH, reason: "not_superuser" });
    return editError(403, "forbidden");
  }
  try {
    const rows = await db.read.grantMatchFeedback.findMany({ orderBy: { updatedAt: "desc" } });
    const names = await resolvePersonNames(rows.flatMap((r) => [r.answeredBy, r.cwid]));
    const buffer = await buildFeedbackWorkbook(rows, names);
    const now = new Date();
    await appendAuditRow(db.write, {
      actorCwid: who.realCwid,
      targetEntityType: "funding_match",
      targetEntityId: "export",
      action: "funding_feedback_export",
      fieldsChanged: null,
      beforeValues: null,
      afterValues: { rows: rows.length },
      ts: now,
      requestId: randomUUID(),
      impersonatedCwid: null,
    });
    const date = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="Answers on funding matches ${date}.xlsx"`,
        "content-length": String(buffer.byteLength),
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    logEditFailure(`${PATH}#get`, err);
    return editError(500, "export_unavailable");
  }
}
