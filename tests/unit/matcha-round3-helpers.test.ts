import { describe, expect, it } from "vitest";

import { relevance } from "@/components/edit/matcha/other-activity";
import { requestSpan } from "@/components/edit/matcha/results-rail";
import type { MatchaConcept } from "@/lib/api/matcha-contract";
import { markPaste } from "@/lib/matcha-paste-highlight";

const concept = (term: string, members: string[] = [term]): MatchaConcept =>
  ({ term, kind: "concept", members, centrality: 1, weightFactor: 1 }) as MatchaConcept;

describe("requestSpan", () => {
  const text =
    "Subject: RFA\nPilot grants in palliative care of cancer patients and their families. Deadline is October 15.";
  const segments = markPaste(text, [concept("family caregivers", ["families"])]);

  it("cuts the sentence the concept's words sit in, from the request itself", () => {
    expect(requestSpan(segments, "family caregivers")).toEqual({
      before: "Pilot grants in palliative care of cancer patients and their ",
      words: "families",
      after: ".",
    });
  });

  it("is null when the request never names the concept", () => {
    expect(requestSpan(segments, "neoplasms")).toBeNull();
  });

  it("trims long context with an ellipsis", () => {
    const long = `${"word ".repeat(40)}families ${"more ".repeat(40)}`;
    const span = requestSpan(markPaste(long, [concept("families")]), "families")!;
    expect(span.before.startsWith("…")).toBe(true);
    expect(span.after.endsWith("…")).toBe(true);
    expect(span.before.length).toBeLessThanOrEqual(92);
  });
});

describe("relevance", () => {
  const concepts = [concept("palliative care"), concept("neoplasms", ["neoplasms", "cancer"])];

  it("counts the request's concepts a name mentions", () => {
    expect(relevance("Palliative care for older adults with cancer", concepts)).toBe(2);
    expect(relevance("Pain in later life", concepts)).toBe(0);
    // Whole words only at the start: "cancer" does not match inside "precancerous".
    expect(relevance("Precancerous lesions", concepts)).toBe(0);
  });
});
