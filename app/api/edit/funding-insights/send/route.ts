/**
 * GET /api/edit/funding-insights/send    → { sender: { name, dept } }, the caller's own, for the sign-off
 * POST /api/edit/funding-insights/send   { opportunityIds[], cwids[] } → { contacts, missing, sender, sent }
 * DELETE /api/edit/funding-insights/send { ids[] } → { removed }
 *
 * The unit view's Send. Scholars sends nothing: this returns the addresses for a draft in the
 * sender's own mail app, and records who was sent what. A person with no address is returned in
 * `missing` and not recorded. The sender can remove their own records, for a draft never sent.
 *
 * Only people in the viewer's own units, and at most `SCHOLAR_EXPORT_CAP`: more is refused, never
 * cut to fit. Addresses follow the unit rule (`exportEmailCell`): these are the unit's own people.
 * No audit row: nothing on a profile or unit changes.
 */
import type { NextRequest, NextResponse } from "next/server";

import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { loadOfficerContact } from "@/lib/api/matcha-report";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { editError, editOk, logEditFailure, readEditRequest, resolveEditIdentity } from "@/lib/edit/request";
import { loadFundingScope } from "@/lib/funding/unit-scope";
import { exportEmailCell } from "@/lib/profile/email-visibility-flags";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/send";
const MAX_GRANTS = 200;

/** Distinct non-blank strings, or null when `v` is anything else. */
function stringList(v: unknown, max: number, maxLength: number): string[] | null {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x !== "" && x.length <= maxLength)) return null;
  const list = [...new Set(v as string[])];
  return list.length > 0 && list.length <= max ? list : null;
}

export async function GET(): Promise<NextResponse> {
  const who = await resolveEditIdentity();
  if (!who) return editError(401, "unauthenticated");
  // The real person, as in the record: under "View as" the email still comes from them.
  const { name, dept } = await loadOfficerContact(who.realCwid);
  const res = editOk({ sender: { name: name === who.realCwid ? "" : name, dept } });
  res.headers.set("cache-control", "private, no-store");
  return res;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, body } = req.ctx;

  const cwids = stringList(body.cwids, SCHOLAR_EXPORT_CAP, 32);
  if (!cwids) return editError(400, "invalid_cwids", "cwids");
  const opportunityIds = stringList(body.opportunityIds, MAX_GRANTS, 128);
  if (!opportunityIds) return editError(400, "invalid_opportunity_ids", "opportunityIds");
  // One grant to several people, or several grants to one person.
  if (cwids.length > 1 && opportunityIds.length > 1) return editError(400, "one_person_or_one_grant");

  try {
    const mine = new Set((await loadFundingScope(session.cwid, db.read)).flatMap((u) => u.cwids));
    if (!cwids.every((c) => mine.has(c))) {
      logEditDenial({ actorCwid: realCwid, targetCwid: "funding-insights", path: PATH, reason: "not_unit_member" });
      return editError(403, "forbidden");
    }
    const [people, known, sender] = await Promise.all([
      db.read.scholar.findMany({
        where: { cwid: { in: cwids }, deletedAt: null, status: "active" },
        select: { cwid: true, preferredName: true, email: true, roleCategory: true },
      }),
      db.read.opportunity.count({ where: { opportunityId: { in: opportunityIds } } }),
      loadOfficerContact(realCwid),
    ]);
    if (known !== opportunityIds.length) return editError(400, "unknown_opportunity", "opportunityIds");

    const contacts: { cwid: string; email: string }[] = [];
    const missing: { cwid: string; name: string }[] = [];
    for (const p of people) {
      const email = exportEmailCell({ email: p.email?.trim() || null, roleCategory: p.roleCategory });
      if (email) contacts.push({ cwid: p.cwid, email });
      else missing.push({ cwid: p.cwid, name: p.preferredName });
    }
    const sentAt = new Date();
    const data = contacts.flatMap((c) =>
      opportunityIds.map((opportunityId) => ({ opportunityId, cwid: c.cwid, sentBy: realCwid, sentAt })),
    );
    await db.write.fundingSent.createMany({ data });
    // From the writer: a replica may not have them yet.
    const rows = await db.write.fundingSent.findMany({
      where: { sentBy: realCwid, sentAt, cwid: { in: contacts.map((c) => c.cwid) } },
      select: { id: true, opportunityId: true, cwid: true },
    });
    const res = editOk({
      contacts,
      missing,
      sender: { email: sender.email },
      sent: rows.map((r) => ({
        ...r,
        id: String(r.id),
        by: realCwid,
        byName: sender.name === realCwid ? null : sender.name,
        at: sentAt.toISOString(),
      })),
    });
    res.headers.set("cache-control", "no-store");
    return res;
  } catch (err) {
    logEditFailure(`${PATH}#post`, err);
    return editError(500, "write_failed");
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const ids = stringList(req.ctx.body.ids, MAX_GRANTS, 20);
  if (!ids?.every((id) => /^\d+$/.test(id))) return editError(400, "invalid_ids", "ids");
  try {
    // Someone else's rows are left alone: they know whether they sent it.
    const { count } = await db.write.fundingSent.deleteMany({
      where: { id: { in: ids.map(BigInt) }, sentBy: req.ctx.realCwid },
    });
    return editOk({ removed: count });
  } catch (err) {
    logEditFailure(`${PATH}#delete`, err);
    return editError(500, "write_failed");
  }
}
