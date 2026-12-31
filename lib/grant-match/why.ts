/**
 * The "Why" line on "Grants for me": one read of a person's full record beside the grants the quick
 * read marked them a strong fit for. It says which of their work each grant would pay for, and drops
 * the ones that don't hold up. The answer goes in the closer read's columns (`closeMark`, `closeWhy`),
 * so the officers' page shows it too.
 */
import { generateText } from "ai";

import { type CloseRead, parseCloser } from "./closer";
import { WCM_RULE } from "./eligibility";
import { type Budget, OverLimitError } from "./spend";
import { bedrockClient } from "@/lib/llm/client";
import { DEFAULT_EXTRACT_MODEL } from "@/lib/llm/models";

/** On 2026-12-30 it dropped bad matches as well as Opus did, at half the cost. */
export const WHY_MODEL = DEFAULT_EXTRACT_MODEL;
/** Grants in one call. */
export const WHY_GRANTS = 10;
/** More than the longest record, ten grants and a full reply cost. A normal call is about $0.015. */
const MAX_CALL_USD = 0.2;
const ATTEMPTS = 2;
const TIMEOUT_MS = 300_000;

export function whyPrompt(record: string, grants: string[], today = new Date()): string {
  return `You help a US medical school tell one of its people about funding opportunities that suit them. A quick first pass, from one line about the person, suggested the opportunities below. Read the person's full record and each opportunity closely, and decide which really fit. Today is ${today.toISOString().slice(0, 10)}.

Keep an opportunity when the record shows work it would fund, or a realistic step from that work in the same field that a good adviser would mention.
Drop it when only the broad area matches, when it needs a kind of work they don't do (laboratory, clinical, population, data, care delivery, education), when it funds a center or network that someone at their stage couldn't lead, or when its own words rule them out (career stage, years since a degree or training, degree, profession, membership).
Judge each opportunity alone. Any number may stay, or none.
${WCM_RULE}

# Person
${record}

# Opportunities
${grants.map((g, i) => `## Opportunity ${i + 1}\n${g}`).join("\n\n")}

Reply with only a JSON list, every opportunity once: [{"n": 1, "keep": "yes", "record": "yes", "why": "max 14 words"}]
keep is "yes" or "no".
record is "yes" only if they lead work in the opportunity's own subject now: papers as first or last author, or grants or trials they lead. It is "no" when that record is thin or their part was only as a co-author.
why: the person reads it on their own page, and so may a colleague. When you keep it, name the specific work in the record that the opportunity would pay for, such as "Trials of ketamine for suicidal depression in adolescents" or "Cryo-EM structures of glutamate transporters". Describe only work the record shows was done or is under way, never what the opportunity would let them do or asks for. Start with the work itself. No name, no he, she, they or you, no praise, no "fits" or "matches", and don't repeat the opportunity's title. When you drop it, say what is missing. Inside strings use single quotes, never double quotes.`;
}

/** At most `WHY_GRANTS` grants. */
export async function readWhy(record: string, grants: string[], budget: Budget): Promise<CloseRead[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { text } = await budget.call("why", WHY_MODEL, MAX_CALL_USD, () =>
        generateText({
          model: bedrockClient()(WHY_MODEL),
          prompt: whyPrompt(record, grants),
          maxOutputTokens: 6000,
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      return parseCloser(text, grants.length);
    } catch (err) {
      if (attempt >= ATTEMPTS || err instanceof OverLimitError) throw err;
    }
  }
}
