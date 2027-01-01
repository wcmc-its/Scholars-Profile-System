import { db } from "@/lib/db";
import { isBadMatchReason, isMatchAnswer, type SavedFeedback } from "@/lib/grant-match/feedback";

/** One person's own answers. 🔴 Pass the REAL signed-in CWID, never a "View as" one. */
export async function loadOwnFeedback(answeredBy: string, opportunityId?: string): Promise<SavedFeedback[]> {
  // From the writer: after a reload, a replica may not have the last answer yet.
  const rows = await db.write.grantMatchFeedback.findMany({
    where: { answeredBy, opportunityId },
    select: { opportunityId: true, cwid: true, answer: true, reason: true, note: true },
  });
  return rows.flatMap(({ opportunityId: opp, cwid, answer, reason, note }) =>
    isMatchAnswer(answer) ? [{ opp, cwid, answer, reason: isBadMatchReason(reason) ? reason : null, note }] : [],
  );
}
