/**
 * `lib/sponsor-paste-highlight.ts` — marking the paste with the extracted concepts.
 *
 * The interesting cases are all failure modes of naive substring marking: a needle nested in a
 * longer one, a needle inside an unrelated word, the same needle twice, and — the one that is
 * NOT a bug — a canonicalised concept that never appears in the paste at all.
 */
import { describe, expect, it } from "vitest";

import type { MatchaConcept } from "@/lib/api/matcha-contract";
import { markPaste, markedConceptCount } from "@/lib/matcha-paste-highlight";

function concept(term: string, members: string[] = []): MatchaConcept {
  return { term, kind: "concept", members, centrality: 0.5, weightFactor: 1 };
}

/** The marked text, and the concept each mark points at. */
function marks(segments: ReturnType<typeof markPaste>) {
  return segments.filter((s) => s.term).map((s) => [s.text, s.term]);
}

describe("markPaste", () => {
  it("marks a member and preserves the paste's own casing", () => {
    const segs = markPaste("We fund Cystic Fibrosis work.", [concept("cystic fibrosis")]);
    expect(marks(segs)).toEqual([["Cystic Fibrosis", "cystic fibrosis"]]);
    expect(segs.map((s) => s.text).join("")).toBe("We fund Cystic Fibrosis work.");
  });

  it("prefers the longer, more specific concept over one nested inside it", () => {
    const segs = markPaste("interested in cardiac fibrosis", [
      concept("fibrosis"),
      concept("cardiac fibrosis"),
    ]);
    // NOT two marks, and not the generic "fibrosis" — the specific concept claims the span.
    expect(marks(segs)).toEqual([["cardiac fibrosis", "cardiac fibrosis"]]);
  });

  it("does not match inside a longer word", () => {
    // The whole point of the word-boundary check: CF must not light up inside CFTR.
    const segs = markPaste("the CFTR gene", [concept("CF")]);
    expect(marks(segs)).toEqual([]);
  });

  it("marks every occurrence of a repeated term", () => {
    const segs = markPaste("asthma now, asthma later", [concept("asthma")]);
    expect(marks(segs)).toEqual([
      ["asthma", "asthma"],
      ["asthma", "asthma"],
    ]);
  });

  it("maps a member phrasing back to its representative concept term", () => {
    const segs = markPaste("our CAR-T program", [
      concept("chimeric antigen receptor T-cell therapy", ["CAR-T"]),
    ]);
    expect(marks(segs)).toEqual([["CAR-T", "chimeric antigen receptor T-cell therapy"]]);
  });

  it("leaves a canonicalised concept unmarked rather than guessing — the documented ceiling", () => {
    // The extractor expands "CF" to "cystic fibrosis"; that string is nowhere in the paste, so
    // there is nothing honest to mark. This must degrade to plain text, not throw or mis-anchor.
    const segs = markPaste("we care about CF", [concept("cystic fibrosis")]);
    expect(marks(segs)).toEqual([]);
    expect(segs).toEqual([{ text: "we care about CF" }]);
    expect(markedConceptCount(segs)).toBe(0);
  });

  it("counts distinct concepts marked, not marks", () => {
    const segs = markPaste("asthma and asthma and COPD", [concept("asthma"), concept("COPD")]);
    expect(markedConceptCount(segs)).toBe(2);
  });

  it("returns the paste intact when there are no concepts", () => {
    expect(markPaste("some text", [])).toEqual([{ text: "some text" }]);
  });

  it("treats a concept term as a LITERAL, not a regex", () => {
    // Terms are LLM output. "IL-6 (p<0.05)" compiled as a pattern would either match the wrong
    // text or throw on the unbalanced bracket and take the panel down with it.
    const segs = markPaste("we measured IL-6 (p<0.05) in serum", [concept("IL-6 (p<0.05)")]);
    expect(marks(segs)).toEqual([["IL-6 (p<0.05)", "IL-6 (p<0.05)"]]);
  });

  it("does not scatter marks for a punctuation-only member", () => {
    const segs = markPaste("a-b-c-d", [concept("asthma", ["-"])]);
    expect(marks(segs)).toEqual([]);
  });

  it("keeps index and slice in the same string when lowercasing changes length", () => {
    // "İ" (U+0130) lowercases to TWO code units. An implementation that took indices from
    // `paste.toLowerCase()` and used them to slice `paste` would drift by one from here on and
    // emit sliced-apart garbage. Every segment must still reassemble into the original paste.
    const paste = "İstanbul asthma cohort";
    const segs = markPaste(paste, [concept("asthma")]);
    expect(segs.map((s) => s.text).join("")).toBe(paste);
    expect(marks(segs)).toEqual([["asthma", "asthma"]]);
  });
});

describe("synonyms and number", () => {
  it("marks a vocabulary synonym and the other number of a member", () => {
    const nafld = { ...concept("non-alcoholic fatty liver disease"), synonyms: ["NASH"] };
    const hsc = concept("hepatic stellate cells");
    const segs = markPaste("Targets in NASH/MASH via the hepatic stellate cell.", [nafld, hsc]);
    expect(segs.filter((s) => s.term).map((s) => [s.text, s.term])).toEqual([
      ["NASH", "non-alcoholic fatty liver disease"],
      ["hepatic stellate cell", "hepatic stellate cells"],
    ]);
  });

  it("keeps whole-word matching and the -is ending", () => {
    expect(markPaste("CFTR and fibroses", [concept("CF"), concept("fibrosis")]).filter((s) => s.term)).toEqual([]);
  });

  it("leaves web addresses, email addresses and the requester's own name unmarked", () => {
    const paste =
      "The Northlake Cancer Society (www.cancer.example.org, grants@cancer.example.org, https://x.io/cancer) funds cancer research. See cancer.example.org.";
    const segs = markPaste(paste, [concept("cancer")], ["Northlake Cancer Society"]);
    const marked = segs.filter((s) => s.term);
    expect(marked.map((s) => s.text)).toEqual(["cancer"]);
    expect(segs.map((s) => s.text).join("")).toBe(paste);
    // Without the name, the name's own word is marked.
    expect(markPaste("Northlake Cancer Society", [concept("cancer")]).some((s) => s.term)).toBe(true);
  });
});
