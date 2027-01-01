/**
 * GET /api/edit/funding-insights/send    → { sender: { name, dept }, canSend }, the caller's own, for the sign-off
 * POST /api/edit/funding-insights/send   { opportunityIds[], cwids[], message? } → { contacts, missing, sender, sent }
 * DELETE /api/edit/funding-insights/send { ids[] } → { removed }
 *
 * The unit view's Send. Without `message` Scholars sends nothing: this returns the addresses for a
 * draft in the sender's own mail app, and records who it was for. A person with no address is
 * returned in `missing` and not recorded. The sender can remove their own records.
 *
 * `message` is the sender's words; the grant between them comes from our own record.
 * 🔴 With `message`, Scholars sends the email, and ONLY to the signed-in person: a trial, for
 * superusers on staging. No code here can email a faculty member. Doing that needs its own review,
 * with an hourly limit, a copy to the sender, and a refusal under "View as".
 *
 * Under "View as" a draft is refused, because the record of it would carry the signed-in person's
 * name. The trial still works there: it goes to them, and a superuser may run no unit.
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
import { sendMail } from "@/lib/edit/mailer";
import { editError, editOk, logEditFailure, readEditRequest, resolveEditIdentity } from "@/lib/edit/request";
import { mayTrySending } from "@/lib/funding/send-trial.server";
import { type EmailWords, grantEmailParts } from "@/lib/funding/unit-email";
import { loadFundingScope } from "@/lib/funding/unit-scope";
import { loadEmailGrants } from "@/lib/funding/unit-view.server";
import { exportEmailCell } from "@/lib/profile/email-visibility-flags";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/send";
const MAX_GRANTS = 200;

/** `{ subject, before, after }` as typed, or null when `v` is anything else. */
function emailWords(v: unknown): EmailWords | null {
  const { subject, before, after } = (v ?? {}) as Record<string, unknown>;
  if (typeof subject !== "string" || typeof before !== "string" || typeof after !== "string") return null;
  const ok = subject.trim() && (before + after).trim() && subject.length <= 1_000 && before.length + after.length <= 50_000;
  return ok ? { subject, before, after } : null;
}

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
  const [{ name, dept, email }, may] = await Promise.all([loadOfficerContact(who.realCwid), mayTrySending(who.realCwid)]);
  const res = editOk({ sender: { name: name === who.realCwid ? "" : name, dept }, canSend: may && email !== null });
  res.headers.set("cache-control", "private, no-store");
  return res;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body } = req.ctx;

  const cwids = stringList(body.cwids, SCHOLAR_EXPORT_CAP, 32);
  if (!cwids) return editError(400, "invalid_cwids", "cwids");
  const opportunityIds = stringList(body.opportunityIds, MAX_GRANTS, 128);
  if (!opportunityIds) return editError(400, "invalid_opportunity_ids", "opportunityIds");
  // One grant to several people, or several grants to one person.
  if (cwids.length > 1 && opportunityIds.length > 1) return editError(400, "one_person_or_one_grant");
  const message = body.message === undefined ? null : emailWords(body.message);
  if (body.message !== undefined && (!message || cwids.length > 1)) return editError(400, "invalid_message", "message");
  if (message && !(await mayTrySending(realCwid))) return editError(403, "send_off");
  if (!message && impersonatedCwid !== null) return editError(403, "view_as");

  try {
    const mine = new Set((await loadFundingScope(session.cwid, db.read)).flatMap((u) => u.cwids));
    if (!cwids.every((c) => mine.has(c))) {
      logEditDenial({ actorCwid: realCwid, targetCwid: "funding-insights", path: PATH, reason: "not_unit_member" });
      return editError(403, "forbidden");
    }
    const [people, known, sender, grants] = await Promise.all([
      db.read.scholar.findMany({
        where: { cwid: { in: cwids }, deletedAt: null, status: "active" },
        select: { cwid: true, preferredName: true, email: true, roleCategory: true },
      }),
      db.read.opportunity.count({ where: { opportunityId: { in: opportunityIds } } }),
      loadOfficerContact(realCwid),
      message ? loadEmailGrants(opportunityIds) : [],
    ]);
    if (known !== opportunityIds.length || (message && grants.length !== opportunityIds.length))
      return editError(400, "unknown_opportunity", "opportunityIds");

    const contacts: { cwid: string; email: string }[] = [];
    const missing: { cwid: string; name: string }[] = [];
    for (const p of people) {
      const email = exportEmailCell({ email: p.email?.trim() || null, roleCategory: p.roleCategory });
      if (email) contacts.push({ cwid: p.cwid, email });
      else missing.push({ cwid: p.cwid, name: p.preferredName });
    }
    if (message && !sender.email) return editError(400, "no_sender_address");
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
    if (message && sender.email && rows.length > 0) {
      const ids = { id: { in: rows.map((r) => r.id) } };
      let messageId: string;
      try {
        ({ messageId } = await sendMail({
          to: sender.email, // The signed-in person, not the faculty member. See the note above.
          replyTo: sender.email,
          fromName: `${sender.name} via WCM Scholars`,
          subject: `[Test, for ${people[0].preferredName}] ${message.subject}`,
          ...grantEmailParts(message, grants, sender.name),
        }));
      } catch (err) {
        // Recorded first, so an email is never sent without a record. This one wasn't sent.
        await db.write.fundingSent.deleteMany({ where: ids });
        throw err;
      }
      await db.write.fundingSent.updateMany({ where: ids, data: { messageId } });
    }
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
        emailed: message !== null,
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
