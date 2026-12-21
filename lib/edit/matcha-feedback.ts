/**
 * Matcha feedback: the flag, the answer sets and the wire shapes of
 * `/api/edit/matcha/feedback`. Pure and client-safe (no db import), so the panel and the
 * route validate against the same lists.
 */

/** `MATCHA_FEEDBACK` (`cdk/lib/app-stack.ts`): `off` shows nothing; `participants` offers
 *  feedback only to people enrolled in the study; `on` offers it to everyone on Matcha. Anything
 *  else reads as `off`. Server-side only.
 *
 *  LIMIT: the questions live in the revised results page (the list with the detail panel), which
 *  a sign-in gets only with more than one Matcha purpose. A single-purpose sign-in is shown
 *  nothing in any mode, enrolled or not: check this for each participant at enrollment. */
export type MatchaFeedbackMode = "off" | "participants" | "on";

export function matchaFeedbackMode(): MatchaFeedbackMode {
  const v = process.env.MATCHA_FEEDBACK;
  return v === "on" || v === "participants" ? v : "off";
}

/** Whether feedback is offered to a user, given the flag and whether they are an enrolled,
 *  not-withdrawn participant. */
export function matchaFeedbackAvailable(mode: MatchaFeedbackMode, participant: boolean): boolean {
  return mode === "on" || (mode === "participants" && participant);
}

/** "Would you contact this person for this request?" */
export const FEEDBACK_MARK_VERDICTS = ["yes", "maybe", "no"] as const;
export type FeedbackMarkVerdict = (typeof FEEDBACK_MARK_VERDICTS)[number];

/** After No: wrong topic, only fits part of the request, right area but not a fit, profile data
 *  wrong, other. */
export const FEEDBACK_REASONS = ["topic", "partial", "person", "data", "other"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

/** After Yes or Maybe, "Before this search:" knew they'd fit, knew of them but not for this, new
 *  to me. */
export const FEEDBACK_FAMILIARITY = ["knew_fit", "knew_person", "new_person"] as const;
export type FeedbackFamiliarity = (typeof FEEDBACK_FAMILIARITY)[number];

/** "Did this search find the people you needed?" */
export const FEEDBACK_SEARCH_VERDICTS = ["yes", "partly", "no"] as const;
export type FeedbackSearchVerdict = (typeof FEEDBACK_SEARCH_VERDICTS)[number];

/** The fit label shown above the question when a person was marked (`TIER_LABEL` in the panel),
 *  or `none` under a purpose that shows no fit. */
export const FEEDBACK_TIERS_SHOWN = ["Strong fit", "Good fit", "Weak fit", "none"] as const;

export const FEEDBACK_NOTE_MAX = 300;
export const FEEDBACK_COMMENT_MAX = 500;
/** People one search may name under "Anyone missing?". */
export const FEEDBACK_MISSING_MAX = 50;

/** One of the caller's own marks, as GET and PUT return it. */
export type FeedbackMarkWire = {
  cwid: string;
  verdict: FeedbackMarkVerdict;
  reason: FeedbackReason | null;
  familiarity: FeedbackFamiliarity | null;
  note: string | null;
  submissionId: string;
  fitPosition: number;
  tierShown: string;
  updatedAt: string;
};

/** The caller's own search-level answers, as GET and PUT return them. */
export type FeedbackSearchWire = {
  verdict: FeedbackSearchVerdict | null;
  verdictAt: string | null;
  realRequest: boolean | null;
  missing: string[];
  comment: string | null;
  submissionId: string;
  top10Shown: string[];
};

/** GET `/api/edit/matcha/feedback`. */
export type FeedbackGetResponse = {
  ok: true;
  /** Whether to show the feedback controls at all. */
  available: boolean;
  /** Enrolled in the study and not withdrawn: feedback starts switched on. */
  participant: boolean;
  /** A View-as overlay is live: show the controls disabled, nothing is read or recorded. */
  viewAs: boolean;
  marks: FeedbackMarkWire[];
  search: FeedbackSearchWire | null;
};
