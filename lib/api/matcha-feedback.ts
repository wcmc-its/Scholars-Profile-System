/**
 * Matcha feedback, server side: who is enrolled in the study
 * (`matcha_feedback_participant`, rows added by hand). The flag and the answer sets live in
 * `lib/edit/matcha-feedback.ts`, which stays client-safe.
 */
import { db } from "@/lib/db";

/** Enrolled and not withdrawn. Feedback is on by default for these people, and their deleted
 *  searches are hidden instead of erased. */
export async function isMatchaFeedbackParticipant(cwid: string): Promise<boolean> {
  const row = await db.read.matchaFeedbackParticipant.findUnique({
    where: { cwid },
    select: { withdrawnAt: true },
  });
  return row !== null && row.withdrawnAt === null;
}
