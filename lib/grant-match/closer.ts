/**
 * The closer read: Opus reads one grant beside a few people's full records and decides who
 * really belongs. The quick marks come from one line a person, which can't show everything.
 */
import { generateText } from "ai";
import { z } from "zod";

import { WCM_RULE } from "./eligibility";
import { type Budget, OverLimitError } from "./spend";
import { bedrockClient } from "@/lib/llm/client";
import { DEFAULT_GENERATE_MODEL } from "@/lib/llm/models";

export const CLOSER_MODEL = DEFAULT_GENERATE_MODEL;
/** People in one call. The 2026-12-28 test sent about four; the reply limit fits this many. */
export const CLOSER_PEOPLE = 10;
/** More than ten long records and a full reply cost. A normal match is about $0.014. */
const MAX_CALL_USD = 0.75;
const ATTEMPTS = 2;
const TIMEOUT_MS = 300_000;
export const THIN_NOTE = "Right topic, few papers in this area";

/** Tested on 2026-12-28 except the "record" question, which carries the thin-record rule. */
export function closerPrompt(grant: string, records: string[]): string {
  return `You help a US medical school decide which of its people to tell about a funding opportunity. A quick first pass, from one line about each person, suggested the people below. Read the opportunity and each person's full record closely, and decide who really belongs.

Keep a person when their record shows work this opportunity would fund, or a realistic step from it in the same field that a good adviser would mention. Name that work.
Drop a person when only the broad area matches, when the opportunity needs a kind of work they don't do (laboratory, clinical, population, data, care delivery, education), or when its own words rule them out (career stage, degree, kind of position).
Judge each person alone. Any number may stay, or none. If the opportunity takes work from many fields, keep a person only when their work fits its stated aims.
${WCM_RULE}

# Opportunity
${grant}

# People
${records.map((r, i) => `## Person ${i + 1}\n${r}`).join("\n\n")}

Reply with only a JSON list, every person once: [{"n": 1, "keep": "yes", "record": "yes", "why": "max 15 words"}]
keep is "yes" or "no". record is "yes" only if they lead work in this opportunity's own subject now: papers as first or last author, or grants or trials they lead. It is "no" when that record is thin or their part was only as a co-author or statistician. Inside strings use single quotes, never double quotes.`;
}

const YesNo = z.enum(["yes", "no"]);
const Reply = z.array(z.object({ n: z.number().int(), keep: YesNo, record: YesNo, why: z.string().trim().min(1) }));

export type CloseRead = { closeMark: 3 | 2 | 0; closeWhy: string; closeNote: string | null };

/** One answer a person, in the order asked. Throws unless everyone is there exactly once. */
export function parseCloser(reply: string, people: number): CloseRead[] {
  const json = reply.slice(reply.indexOf("["), reply.lastIndexOf("]") + 1);
  const rows = Reply.parse(JSON.parse(json)).sort((a, b) => a.n - b.n);
  if (rows.length !== people || rows.some((r, i) => r.n !== i + 1)) throw new Error("reply doesn't list everyone once");
  return rows.map((r) => {
    const thin = r.keep === "yes" && r.record === "no";
    return { closeMark: r.keep === "no" ? 0 : thin ? 2 : 3, closeWhy: r.why, closeNote: thin ? THIN_NOTE : null };
  });
}

/** At most `CLOSER_PEOPLE` records. */
export async function closeRead(grant: string, records: string[], budget: Budget): Promise<CloseRead[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { text } = await budget.call("closer", CLOSER_MODEL, MAX_CALL_USD, () =>
        generateText({
          model: bedrockClient()(CLOSER_MODEL),
          prompt: closerPrompt(grant, records),
          maxOutputTokens: 6000,
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      return parseCloser(text, records.length);
    } catch (err) {
      if (attempt >= ATTEMPTS || err instanceof OverLimitError) throw err;
    }
  }
}
