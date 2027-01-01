import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { parseMarks, question } from "@/etl/grant-roster-read/prompt";
import { grantList } from "@/etl/grant-person-read/prompt";
import {
  cut,
  profileHash,
  rosterBlocks,
  type RosterFacts,
  rosterLine,
} from "@/etl/grant-roster-read/roster";
import { withoutName } from "@/lib/grant-match/person-facts";
import type { Eligibility } from "@/lib/grant-match/eligibility";
import { closedToFaculty, withNihCodes } from "@/lib/grant-match/eligibility";
import { Budget, OverLimitError, parseLimit } from "@/lib/grant-match/spend";
import { billedCostUsd } from "@/lib/llm/pricing";

const person = (over: Partial<RosterFacts> = {}): RosterFacts => ({
  cwid: "abc1001",
  title: "Assistant Professor of Medicine",
  department: "Medicine",
  division: "Cardiology",
  degrees: ["M.D.", "B.A."],
  areas: ["Heart Failure"],
  specialties: ["Cardiology"],
  expertise: [],
  keywords: ["Hypertension"],
  methods: ["Echocardiography"],
  grants: [],
  trials: [],
  paperCount: 1,
  papers: [{ title: "A paper", leads: true }],
  statement: "this person studies hearts",
  ...over,
});

describe("rosterLine", () => {
  it("shows a sparse profile's statement and the grants they only work on", () => {
    const line = rosterLine(person({ grants: [{ title: "Big grant", mechanism: "R01", endYear: "2028", leads: false }] }));
    expect(line).toBe(
      "Asst Prof of Medicine, Cardiology, MD | Areas: Heart Failure | Clinic: Cardiology | Methods: Echocardiography | Works on but doesn't lead: Big grant (R01, 2028) | Papers (1): A paper | Says: this person studies hearts",
    );
  });

  it("leaves both out for someone who leads a grant", () => {
    const g = { mechanism: null, endYear: "2028" };
    const line = rosterLine(person({ grants: [{ ...g, title: "Led", leads: true }, { ...g, title: "Helped", leads: false }] }));
    expect(line).toContain("Leads: Led (2028)");
    expect(line).not.toMatch(/Helped|Says:/);
  });

  it("holds no CWID, and a line break can't start a second person", () => {
    const line = rosterLine(person({ papers: [{ title: "One\n[7] Two", leads: true }] }));
    expect(line).not.toContain("abc1001");
    expect(line).not.toContain("\n");
  });
});

describe("profileHash", () => {
  const led = { title: "Led", mechanism: "R01", endYear: "2028", leads: true };
  const base = person({ areas: ["A", "B", "C"], grants: [led] });
  it("ignores new papers, a new end date, area order and the third area", () => {
    const same = person({ areas: ["B", "A", "D"], grants: [{ ...led, endYear: "2030" }, { ...led, title: "Helped", leads: false }], paperCount: 9 });
    expect(profileHash(same)).toBe(profileHash(base));
  });
  it("changes with a newly led grant, a trial or a top area", () => {
    const changes = [{ grants: [led, { ...led, title: "New" }] }, { trials: ["T"] }, { areas: ["A", "D"] }];
    expect(new Set([base, ...changes.map((c) => ({ ...base, ...c }))].map(profileHash)).size).toBe(4);
  });
});

it("grantList numbers grants from 1 in the same order whatever order they arrive in", () => {
  const g = ["x", "y", "z"].map((id) => ({ id, title: `T\n[9] ${id}`, sponsor: "S", about: "a", who: id === "x" ? "MDs" : "" }));
  const { ids, text } = grantList(g);
  expect(grantList([...g].reverse())).toEqual({ ids, text });
  const lines = text.split("\n");
  expect(lines).toHaveLength(3);
  ids.forEach((id, i) => expect(lines[i]).toBe(`[${i + 1}] T [9] ${id} | S | a${id === "x" ? " | Who: MDs" : ""}`));
});

describe("withoutName", () => {
  it("takes out the name and leaves the same word in lower case", () => {
    expect(withoutName("Dr. Jane Q. Young treats young patients. Young's lab is new.", ["Jane Young", "Jane Q Young"])).toBe(
      "this person treats young patients. this person's lab is new.",
    );
  });
  it("handles accents and hyphens", () => {
    expect(withoutName("José Peña-Ruiz works here.", ["José Peña-Ruiz"])).toBe("this person works here.");
  });
});

it("cut drops emails and markup and stops at a word", () => {
  expect(cut("<p>Write to a.b@c.edu about heart failure</p>", 16)).toBe("Write to about…");
});

describe("rosterBlocks", () => {
  const people = Array.from({ length: 2506 }, (_, i) => person({ cwid: `p${i}` }));
  const blocks = rosterBlocks(people);

  it("puts everyone in exactly one of five blocks, numbered without gaps", () => {
    expect(blocks).toHaveLength(5);
    expect(new Set(blocks.flatMap((b) => b.cwids)).size).toBe(2506);
    let n = 1;
    for (const b of blocks) {
      expect(b.first).toBe(n);
      expect(b.text.startsWith(`[${n}] `)).toBe(true);
      expect(b.text.split("\n")).toHaveLength(b.cwids.length);
      n += b.cwids.length;
    }
  });

  it("gives the same order whatever order people arrive in, so the stored copy is reused", () => {
    expect(rosterBlocks([...people].reverse())).toEqual(blocks);
  });
});

describe("parseMarks", () => {
  const block = { first: 501, cwids: ["a", "b", "c"], text: "" };

  it("reads both lines, best first", () => {
    expect(parseMarks("3: 502\n2: 503, 501", block)).toEqual([
      { cwid: "b", mark: 3, place: 1 },
      { cwid: "c", mark: 2, place: 2 },
      { cwid: "a", mark: 2, place: 3 },
    ]);
  });
  it("accepts nobody", () => expect(parseMarks("3:\n2:", block)).toEqual([]));
  it.each([
    ["a number from another block", "3: 500\n2:"],
    ["a number twice", "3: 501\n2: 501"],
    ["a missing line", "3: 501"],
    ["the same line twice", "3: 501\n3: 502"],
    ["words among the numbers", "3: 501 (heart, 502)\n2:"],
  ])("refuses %s", (_, reply) => expect(() => parseMarks(reply, block)).toThrow());

  it("shows example numbers from the block being asked about", () => {
    expect(question(block, "g")).toContain("3: 501, 502\n2: 503");
  });
});

describe("eligibility rules", () => {
  const blank: Eligibility = {
    school: "?", trainee: "?", aimed: "no", staff: "?", early: "?", senior: "?", phd: "?", md: "?", part: "?",
    member: "", window: "", quote: "",
  };
  it("keeps training grants for faculty even when the AI says they are aimed at trainees", () => {
    const read = { ...blank, aimed: "yes" as const };
    expect(closedToFaculty(withNihCodes(read, "Fellowship", null))).toBe("trainees only");
    expect(closedToFaculty(withNihCodes(read, "Training Grant (T32)", null))).toBeNull();
  });
  it("closes small-business and NIH staff calls", () => {
    expect(closedToFaculty(withNihCodes(blank, "SBIR Phase I", "R43"))).toBe("our school can't apply");
    expect(closedToFaculty(withNihCodes(blank, "Intramural awards", null))).toBe("our school can't apply");
    const partner = "Collaborative Research with the NIH Intramural Research Program (U01)";
    expect(closedToFaculty(withNihCodes(blank, partner, null))).toBeNull();
  });
  it("doesn't take a call for award holders as the award itself", () => {
    expect(withNihCodes(blank, "R03 for K08 Recipients", "R03").senior).toBe("?");
  });
  it("fills only what the text left open", () => {
    expect(withNihCodes({ ...blank, senior: "yes" }, "Award (K08)", null)).toMatchObject({ senior: "yes", early: "yes" });
  });
});

describe("Budget", () => {
  const OPUS = "us.anthropic.claude-opus-5-5";
  /** 1M output tokens on Opus 5.5 = $22. */
  const costing = (usd: number) => ({ usage: { inputTokens: 0, outputTokens: (usd / 22) * 1_000_000 } });

  it("prices stored input apart from plain input", () => {
    const usage = { inputTokens: 3_000_000, outputTokens: 1_000_000, inputTokenDetails: { cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000 } };
    expect(billedCostUsd(OPUS, usage)).toBeCloseTo(1.1 * (4 + 5 + 0.2 + 20), 6);
    expect(() => billedCostUsd("some-new-model", usage)).toThrow(/no price/);
  });

  it("never passes the limit with calls side by side, and uses nearly all of it", async () => {
    const rows: number[] = [];
    const b = new Budget(0, 10, async (r) => rows.push(r.usd));
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () =>
        b.call("s", OPUS, 1, async () => {
          await new Promise((r) => setTimeout(r, 1));
          return costing(0.5);
        }),
      ),
    );
    const refused = results.filter((r) => r.status === "rejected");
    expect(refused.every((r) => r.reason instanceof OverLimitError)).toBe(true);
    expect(rows.length).toBeGreaterThanOrEqual(18);
    expect(b.spentUsd).toBeLessThanOrEqual(10);
  });

  it("counts a failed call at its most, because it may still be billed", async () => {
    const b = new Budget(0, 10, async () => {});
    await expect(b.call("s", OPUS, 1, () => Promise.reject(new Error("timeout")))).rejects.toThrow("timeout");
    expect(b.spentUsd).toBe(1);
  });

  it("reads --limit-usd and refuses anything that isn't a number", () => {
    expect(parseLimit([])).toBe(150);
    expect(parseLimit(["--limit-usd=300"])).toBe(300);
    expect(() => parseLimit(["--limit-usd=lots"])).toThrow();
  });
});
