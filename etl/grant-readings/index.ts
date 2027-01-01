/**
 * Grant readings: Sonnet reads each live grant once and records what it pays for, the diseases,
 * genes and methods it names, whether it is open to nearly any field, and who can lead it.
 * Grant matching uses these rows; nothing shows them yet.
 *
 * A grant is read again only when its text changes. Each reading is saved as it lands, so a run
 * that stops keeps what it paid for.
 *
 * Hand-run for now, and every run that isn't a dry run spends money on Bedrock:
 *   npm run etl:grant-readings -- --dry-run        count what is due, no AI and no writes
 *   npm run etl:grant-readings -- --only=ID,ID     just these grants, if they are due
 *   npm run etl:grant-readings -- --only=ID --reread   read these again though their text is the
 *                                                  same, after a change to the prompt
 *   npm run etl:grant-readings -- --limit-usd=300  raise the monthly limit for this run
 *   npm run etl:grant-readings
 */
import { generateObject } from "ai";

import { db, disconnect } from "../../lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { openToAnyField } from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";
import { bedrockClient, BEDROCK_CACHE_POINT } from "@/lib/llm/client";
import { DEFAULT_EXTRACT_MODEL as MODEL_ID } from "@/lib/llm/models";
import { openBudget, OverLimitError, parseLimit, type Budget } from "@/lib/grant-match/spend";
import { cleanSentence, grantText, ReadingSchema, SYSTEM_PROMPT, textHash } from "./reading";

/** More than one reading has ever cost; what each call holds back from the limit. */
const MAX_CALL_USD = 0.06;
const CONCURRENCY = 4;
const ATTEMPTS = 2;
const TIMEOUT_MS = 120_000;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = args.find((a) => a.startsWith("--only="))?.slice("--only=".length).split(",").filter(Boolean);
const reread = args.includes("--reread");
const limitUsd = parseLimit(args);
const unknown = args.filter((a) => a !== "--dry-run" && a !== "--reread" && !/^--(only|limit-usd)=/.test(a));
// A mistyped --only would otherwise read, and pay for, every grant.
if (unknown.length > 0 || only?.length === 0) {
  console.error(`Unknown or empty option: ${unknown.join(" ") || "--only="}`);
  process.exit(1);
}
if (reread && !only) {
  console.error("--reread needs --only=ID,ID, because it pays for every grant named");
  process.exit(1);
}

async function findDue() {
  const grants = await db.read.opportunity.findMany({
    where: {
      ...liveGrantWhere(),
      ...(only ? { opportunityId: { in: only } } : {}),
    },
    select: {
      opportunityId: true,
      title: true,
      sponsor: true,
      mechanism: true,
      synopsis: true,
      eligibilityRaw: true,
      reading: { select: { textHash: true } },
    },
    orderBy: { opportunityId: "asc" },
  });
  const due = grants
    .map((g) => ({ id: g.opportunityId, title: g.title, text: grantText(g), hash: textHash(g), had: g.reading?.textHash }))
    .filter((g) => reread || g.hash !== g.had);
  const never = due.filter((g) => !g.had).length;
  const changed = due.filter((g) => g.had && g.had !== g.hash).length;
  console.log(
    `${grants.length} live grants: ${never} never read, ${changed} with new text, ${due.length - never - changed} read again on request.`,
  );
  return due;
}

async function read(text: string, budget: Budget) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { object } = await budget.call("grant-readings", MODEL_ID, MAX_CALL_USD, () =>
        generateObject({
          model: bedrockClient()(MODEL_ID),
          schema: ReadingSchema,
          messages: [
            { role: "system", content: SYSTEM_PROMPT, providerOptions: BEDROCK_CACHE_POINT },
            { role: "user", content: text },
          ],
          allowSystemInMessages: true,
          maxOutputTokens: 4000,
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      const reading = { ...object, about: cleanSentence(object.about), who: cleanSentence(object.who) };
      if (!reading.about) throw new Error("empty summary");
      return reading;
    } catch (err) {
      if (attempt >= ATTEMPTS || err instanceof OverLimitError) throw err;
    }
  }
}

async function main(): Promise<number> {
  const queue = await findDue();
  const budget = await openBudget(limitUsd);
  let overLimit: OverLimitError | null = null;
  let saved = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let g = queue.shift(); g && !overLimit; g = queue.shift()) {
        try {
          const reading = await read(g.text, budget);
          const anyField = openToAnyField(reading.anyField, g.title);
          const data = { ...reading, anyField, textHash: g.hash, model: MODEL_ID, readAt: new Date() };
          // The roster read skips a call open to any field, so matches from before it was
          // seen as one would stay forever. Clearing rosterHash makes it due if that flips back.
          const open = data.anyField;
          await db.write.$transaction([
            db.write.opportunityReading.upsert({
              where: { opportunityId: g.id },
              create: { opportunityId: g.id, ...data },
              update: { ...data, ...(open ? { rosterHash: null, rosterReadAt: null } : {}) },
            }),
            ...(open ? [db.write.opportunityMatch.deleteMany({ where: { opportunityId: g.id } })] : []),
          ]);
          saved++;
        } catch (err) {
          if (err instanceof OverLimitError) {
            overLimit = err;
            return;
          }
          failed++;
          console.warn(`[grant-readings] ${g.id} failed: ${err instanceof Error ? err.message : err}`);
        }
      }
    }),
  );
  console.log(`Read ${saved}, failed ${failed}. Failed grants are tried again next run.`);
  if (overLimit) throw overLimit;
  // Some failures wait for the next run; ALL failing is an outage (IAM, Bedrock) worth an alarm.
  if (failed > 0 && saved === 0) throw new Error(`all ${failed} grant readings failed`);
  return saved;
}

(dryRun ? findDue() : withEtlRun("GrantReadings", main))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => disconnect());
