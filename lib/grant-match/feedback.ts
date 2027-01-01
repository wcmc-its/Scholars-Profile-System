/**
 * "Good match" / "Not a match" on an AI grant match: the words, and what the page is sent.
 * Client-safe. Writes go through `/api/edit/funding-insights/feedback`.
 */
export const MATCH_ANSWERS = { good: "Good match", bad: "Not a match" } as const;
export type MatchAnswer = keyof typeof MATCH_ANSWERS;
export const isMatchAnswer = (v: unknown): v is MatchAnswer => v === "good" || v === "bad";

/** Optional "why" on "Not a match". The column holds 24 characters. */
export const BAD_MATCH_REASONS = {
  wrong_topic: "Wrong topic",
  not_eligible: "Not eligible",
  wrong_stage: "Wrong career stage",
  bad_reason: "The reason shown is wrong",
  other: "Other",
} as const;
export type BadMatchReason = keyof typeof BAD_MATCH_REASONS;
export const isBadMatchReason = (v: unknown): v is BadMatchReason =>
  typeof v === "string" && Object.hasOwn(BAD_MATCH_REASONS, v);

export const NOTE_MAX = 500;

export type Feedback = { answer: MatchAnswer; reason: BadMatchReason | null; note: string | null };
export type SavedFeedback = Feedback & { opp: string; cwid: string };

/** What a page needs to show the controls. */
export type FeedbackAccess = {
  /** The signed-in person's own answers, and nobody else's. */
  saved: SavedFeedback[];
  /** Under "View as" nothing is saved, so the controls are off. */
  viewAs: boolean;
};
