import { describe, expect, it } from "vitest";

import { cleanSentence, grantText, ReadingSchema, textHash, type GrantText } from "@/etl/grant-readings/reading";

const grant: GrantText = {
  title: "Angelman Syndrome Research Grants",
  sponsor: "Example Foundation",
  mechanism: null,
  synopsis: "Funds research on\n UBE3A.",
  eligibilityRaw: "Faculty at US institutions.",
};

describe("textHash", () => {
  it("ignores spacing, so a re-import doesn't pay for a new read", () => {
    expect(textHash({ ...grant, synopsis: "Funds  research on UBE3A. " })).toBe(textHash(grant));
  });

  it("changes when any field the AI reads changes", () => {
    const edits: Partial<GrantText>[] = [
      { title: "Other" },
      { sponsor: "Other" },
      { mechanism: "R01" },
      { synopsis: "Other" },
      { eligibilityRaw: "Other" },
    ];
    expect(new Set([grant, ...edits.map((e) => ({ ...grant, ...e }))].map(textHash)).size).toBe(6);
  });

  it("ignores text past the cut, which the AI never sees", () => {
    const long = { ...grant, eligibilityRaw: "x".repeat(2600) };
    expect(textHash({ ...long, eligibilityRaw: `${long.eligibilityRaw} more` })).toBe(textHash(long));
    expect(grantText(long)).toContain("x".repeat(2600));
  });
});

describe("ReadingSchema", () => {
  it("requires every field: Sonnet 5.5 leaves optional ones out", () => {
    const shape = { ...ReadingSchema.shape, ...ReadingSchema.shape.eligibility.shape };
    for (const [name, field] of Object.entries(shape))
      expect(field.safeParse(undefined).success, name).toBe(false);
  });
});

describe("cleanSentence", () => {
  it("drops what the AI left from the prompt or its own reply, and nothing else", () => {
    expect(cleanSentence("Empty if none stated.</br>")).toBe("");
    expect(cleanSentence("Foreign entities are not eligible.</br>")).toBe("Foreign entities are not eligible.");
    expect(cleanSentence("Full-time PhD students.”}")).toBe("Full-time PhD students.");
    for (const kept of ['Research in "core" areas', "Under 40 (MD or PhD)", "US citizens [no visa holders]", "Trials with n < 50 and p > 0.05"])
      expect(cleanSentence(kept)).toBe(kept);
  });
});
