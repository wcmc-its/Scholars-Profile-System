import { describe, expect, it } from "vitest";

import {
  buildCommentPrompt,
  cleanComment,
  needsComment,
  type CommentAward,
} from "@/scripts/backfills/2026-12-06-nci-2a-comment-draft";

const A: CommentAward = {
  projectNumber: "5 R01 CA000001-02",
  projectTitle: "Shared mechanisms of inflammation",
  specificFundingSource: "NCI",
  cancerRelevantPercent: 50,
  cancerRelevantPercentAi: 50,
  cancerRelevantRationale: "Names colitis and colon cancer.",
  dt2aComment: null,
  dt2aCommentSource: null,
};

describe("DT2A comment draft", () => {
  it("drafts only rows above 0 and under 100 that nobody has written", () => {
    expect(needsComment(A)).toBe(true);
    for (const pct of [0, 100, null]) expect(needsComment({ ...A, cancerRelevantPercent: pct })).toBe(false);
    expect(needsComment({ ...A, dt2aComment: "x", dt2aCommentSource: "llm" })).toBe(false);
    // A reviewer cleared it: stays empty.
    expect(needsComment({ ...A, dt2aCommentSource: "human" })).toBe(false);
  });

  it("keeps a short phrase, drops one over 60 chars or six words, never cuts it", () => {
    expect(cleanComment(' "Aim 2: colon cancer." ')).toBe("Aim 2: colon cancer");
    expect(cleanComment("one two three four five six")).toBe("one two three four five six");
    expect(cleanComment("one two three four five six seven")).toBeNull();
    expect(cleanComment("x".repeat(61))).toBeNull();
    expect(cleanComment("  ")).toBeNull();
  });

  it("sends the rationale only when it explains the current percent", () => {
    const text = { abstract: "An abstract.", phrText: null };
    expect(buildCommentPrompt(A, text)).toContain("Why this percent: Names colitis");
    expect(buildCommentPrompt(A, text)).toContain("Abstract: An abstract.");
    const reviewed = buildCommentPrompt({ ...A, cancerRelevantPercent: 25 }, text);
    expect(reviewed).toContain("Cancer-relevant percent: 25");
    expect(reviewed).not.toContain("Why this percent");
  });
});
