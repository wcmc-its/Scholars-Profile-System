/**
 * GET  /api/edit/funding-insights/feedback?opp=<id> → { saved, viewAs, cwids }, for "Best people for a
 *      grant". `cwids` = whom the viewer may answer about; null = anyone.
 * POST /api/edit/funding-insights/feedback { opportunityId, cwid, answer, reason?, note? } → saves the
 *      whole answer. `answer: null` takes it back.
 *
 * 🔴 An opinion about a named faculty member. Only the person who gave it reads it back here, and
 * superusers in the download (`./export`). Each answers only about the people of their own units
 * (`loadFundingScope`); a superuser about anyone. Under "View as" nothing is saved or returned.
 *
 * The copy of what was shown comes from the database, never from the browser. It is taken with the
 * answer and kept when only the reason or note changes. No audit row: the row itself says who and when.
 */
import type { NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { editError, editOk, logEditFailure, readEditRequest, resolveEditIdentity } from "@/lib/edit/request";
import { loadFundingScope } from "@/lib/funding/unit-scope";
import { shownMark } from "@/lib/grant-match/best-people";
import { isBadMatchReason, isMatchAnswer, NOTE_MAX } from "@/lib/grant-match/feedback";
import { loadOwnFeedback } from "@/lib/grant-match/feedback.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/feedback";

/** Whom this person may answer about. Null = anyone. */
const mayAnswerAbout = async (session: { cwid: string; isSuperuser: boolean }): Promise<string[] | null> =>
  session.isSuperuser ? null : [...new Set((await loadFundingScope(session.cwid, db.read)).flatMap((u) => u.cwids))];

const id = (v: unknown, max: number): string | null => (typeof v === "string" && v !== "" && v.length <= max ? v : null);

export async function GET(request: NextRequest): Promise<NextResponse> {
  const who = await resolveEditIdentity();
  if (!who) return editError(401, "unauthenticated");
  const opp = id(request.nextUrl.searchParams.get("opp"), 128);
  if (!opp) return editError(400, "missing_opp", "opp");
  const viewAs = who.impersonatedCwid !== null;
  try {
    const [cwids, saved] = await Promise.all([
      mayAnswerAbout(who.session),
      viewAs ? [] : loadOwnFeedback(who.realCwid, opp),
    ]);
    const res = editOk({ saved, viewAs, cwids });
    res.headers.set("cache-control", "private, no-store");
    return res;
  } catch (err) {
    logEditFailure(`${PATH}#get`, err);
    return editError(500, "load_failed");
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body } = req.ctx;
  if (impersonatedCwid !== null) return editError(403, "view_as");

  const opportunityId = id(body.opportunityId, 128);
  if (!opportunityId) return editError(400, "invalid_opportunity_id", "opportunityId");
  const cwid = id(body.cwid, 32);
  if (!cwid) return editError(400, "invalid_cwid", "cwid");
  const answer = body.answer;
  if (answer !== null && !isMatchAnswer(answer)) return editError(400, "invalid_answer", "answer");
  const reason = body.reason ?? null;
  if (reason !== null && (answer !== "bad" || !isBadMatchReason(reason))) return editError(400, "invalid_reason", "reason");
  if (body.note != null && (answer !== "bad" || typeof body.note !== "string" || body.note.length > NOTE_MAX))
    return editError(400, "invalid_note", "note");
  const note = typeof body.note === "string" ? body.note.trim() || null : null;

  try {
    const mine = await mayAnswerAbout(session);
    if (mine && !mine.includes(cwid)) {
      logEditDenial({ actorCwid: realCwid, targetCwid: "funding-insights", path: PATH, reason: "not_unit_member" });
      return editError(403, "forbidden");
    }
    const key = { opportunityId, cwid, answeredBy: realCwid };
    if (answer === null) {
      await db.write.grantMatchFeedback.deleteMany({ where: key });
      return editOk({});
    }
    // Same answer, so only the reason or note is new: keep the copy they answered about.
    const { count } = await db.write.grantMatchFeedback.updateMany({ where: { ...key, answer }, data: { reason, note } });
    if (count > 0) return editOk({});

    const match = await db.read.opportunityMatch.findUnique({
      where: { opportunityId_cwid: { opportunityId, cwid } },
      select: {
        mark: true, closeMark: true, closeWhy: true, model: true, closeModel: true,
        opportunity: { select: { title: true } },
      },
    });
    if (!match || !shownMark(match)) return editError(404, "no_such_match");
    const data = {
      answer, reason, note,
      title: match.opportunity.title,
      mark: match.mark,
      closeMark: match.closeMark,
      why: match.closeWhy,
      model: match.closeMark === null ? match.model : match.closeModel,
    };
    await db.write.grantMatchFeedback.upsert({
      where: { opportunityId_cwid_answeredBy: key },
      create: { ...key, ...data },
      update: data,
    });
    return editOk({});
  } catch (err) {
    logEditFailure(`${PATH}#post`, err);
    return editError(500, "write_failed");
  }
}
