/**
 * Grant roster read: Opus reads each grant against every full-time faculty member, about 500 at
 * a time, and marks who fits (3 = work they do now, 2 = a realistic stretch). The result is
 * `opportunity_match`. Nothing shows it yet.
 *
 * A grant is due when it has a current reading (etl:grant-readings) and hasn't been read against
 * the roster since its text last changed. Skipped: calls open to nearly any field, where topic
 * can't tell people apart, and calls no faculty member here could lead.
 *
 * A grant is saved when all its blocks are done, so a run that stops keeps the finished ones.
 *
 * Hand-run for now, and every run that isn't a dry run spends money: about $2.80 to store the
 * roster, then $0.23 a grant. It stops at the monthly limit in lib/grant-match/spend.ts.
 *   npm run etl:grant-roster-read -- --dry-run        count what is due, no AI and no writes
 *   npm run etl:grant-roster-read -- --only=ID,ID     just these grants, if they are due
 *   npm run etl:grant-roster-read -- --limit-usd=300  raise the monthly limit for this run
 *   npm run etl:grant-roster-read
 */
import { generateText } from "ai";

import { db, disconnect } from "../../lib/db";
import { liveOpportunityWhere } from "@/lib/api/match-opportunities";
import { getScholarFullProfileBySlug } from "@/lib/api/profile";
import { withEtlRun } from "@/lib/etl-run";
import { closedToFaculty, withNihCodes } from "@/lib/grant-match/eligibility";
import { type Budget, openBudget, OverLimitError, parseLimit } from "@/lib/grant-match/spend";
import { bedrockClient, BEDROCK_CACHE_POINT } from "@/lib/llm/client";
import { DEFAULT_GENERATE_MODEL as MODEL_ID } from "@/lib/llm/models";
import { EligibilitySchema, grantText, textHash } from "../grant-readings/reading";
import { HEAD, type Mark, parseMarks, question } from "./prompt";
import { factsOf, type RosterBlock, rosterBlocks, type RosterFacts } from "./roster";

// The profile loader leaves these sections out unless the app's switches are on, and the ETL
// task has none of them. The last one keeps methods marked sensitive out of the roster.
process.env.CLINICAL_TRIALS_SECTION = "on";
process.env.METHODS_LENS_ENABLED = "on";
process.env.METHODS_LENS_SENSITIVE_GATE = "on";

const PROFILES_AT_ONCE = 6;
const GRANTS_AT_ONCE = 3;
const ATTEMPTS = 2;
/** Long, because a call cut off here is still billed. */
const TIMEOUT_MS = 600_000;
const MAX_OUTPUT_TOKENS = 16_000;
/** Most one call could cost: the roster block stored again, and the longest reply. */
const MAX_CALL_USD = 1;
/** Calls that didn't find their stored block. Each costs about 12 times a normal one. */
const MAX_COLD_CALLS = 15;
const MAX_FIRST_FAILURES = 3;
const AREAS_SINCE = 2019;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = args.find((a) => a.startsWith("--only="))?.slice("--only=".length).split(",").filter(Boolean);
const limitUsd = parseLimit(args);
const unknown = args.filter((a) => a !== "--dry-run" && !/^--(only|limit-usd)=/.test(a));
// A mistyped --only would otherwise read, and pay for, every grant.
if (unknown.length > 0 || only?.length === 0) {
  console.error(`Unknown or empty option: ${unknown.join(" ") || "--only="}`);
  process.exit(1);
}

type DueGrant = { id: string; text: string; hash: string };

async function findDue(): Promise<DueGrant[]> {
  const grants = await db.read.opportunity.findMany({
    where: {
      AND: [
        liveOpportunityWhere(new Date()),
        // Spelled as OR because SQL drops nulls from `not: true`.
        { OR: [{ isHonorific: null }, { isHonorific: false }] },
      ],
      isResearch: true,
      suppressedAt: null,
      ...(only ? { opportunityId: { in: only } } : {}),
    },
    select: {
      opportunityId: true,
      title: true,
      sponsor: true,
      mechanism: true,
      synopsis: true,
      eligibilityRaw: true,
      reading: { select: { textHash: true, rosterHash: true, anyField: true, eligibility: true } },
    },
    orderBy: { opportunityId: "asc" },
  });
  const count = { unread: 0, done: 0, anyField: 0, closed: 0 };
  const due: DueGrant[] = [];
  for (const g of grants) {
    const hash = textHash(g);
    if (g.reading?.textHash !== hash) count.unread++;
    else if (g.reading.rosterHash === hash) count.done++;
    else if (g.reading.anyField) count.anyField++;
    else if (closedToFaculty(withNihCodes(EligibilitySchema.parse(g.reading.eligibility), g.title, g.mechanism)))
      count.closed++;
    else due.push({ id: g.opportunityId, text: grantText(g), hash });
  }
  console.log(
    `${grants.length} live grants: ${due.length} due, ${count.done} already read, ${count.anyField} open to any field, ${count.closed} no faculty member here could lead, ${count.unread} waiting for etl:grant-readings.`,
  );
  return due;
}

async function loadRoster(): Promise<RosterBlock[]> {
  const people = await db.read.scholar.findMany({
    where: { roleCategory: "full_time_faculty", status: "active", deletedAt: null },
    select: { cwid: true, slug: true, popsSpecialties: true, popsExpertise: true },
  });
  const areaName = new Map(
    (await db.read.subtopic.findMany({ select: { id: true, label: true, displayName: true } })).map((s) => [
      s.id,
      s.displayName || s.label,
    ]),
  );
  const facts: RosterFacts[] = [];
  const queue = [...people];
  await Promise.all(
    Array.from({ length: PROFILES_AT_ONCE }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const profile = await getScholarFullProfileBySlug(s.slug);
        if (!profile) continue; // Left since the list was read.
        const visible = new Set(profile.publications.map((p) => p.pmid));
        const weight = new Map<string, number>();
        const topics = await db.read.publicationTopic.findMany({
          where: { cwid: s.cwid, year: { gte: AREAS_SINCE } },
          select: { pmid: true, primarySubtopicId: true, score: true, authorPosition: true },
        });
        for (const t of topics) {
          const name = t.primarySubtopicId && areaName.get(t.primarySubtopicId);
          if (!name || !visible.has(t.pmid)) continue;
          const w = Number(t.score) * (/first|last/.test(t.authorPosition) ? 2 : 1);
          weight.set(name, (weight.get(name) ?? 0) + w);
        }
        const areas = [...weight].sort((a, b) => b[1] - a[1]).map(([name]) => name);
        facts.push(factsOf(profile, { areas, specialties: s.popsSpecialties, expertise: s.popsExpertise }));
      }
    }),
  );
  // Most of the roster missing would mark every grant as read against the wrong people.
  if (facts.length < people.length * 0.95)
    throw new Error(`only ${facts.length} of ${people.length} profiles loaded`);
  const blocks = rosterBlocks(facts);
  const chars = blocks.reduce((n, b) => n + b.text.length, 0);
  console.log(`Roster: ${facts.length} people in ${blocks.length} blocks, ${chars} characters.`);
  return blocks;
}

let coldCalls = 0;

async function readBlock(grant: DueGrant, block: RosterBlock, budget: Budget): Promise<Mark[]> {
  for (let attempt = 1; ; attempt++) {
    if (coldCalls > MAX_COLD_CALLS)
      throw new Error(`stopped: ${coldCalls} calls didn't find the stored roster, which costs about 12 times as much`);
    try {
      const { text, usage } = await budget.call("grant-roster-read", MODEL_ID, MAX_CALL_USD, () =>
        generateText({
          model: bedrockClient()(MODEL_ID),
          messages: [
            { role: "user", content: HEAD + block.text, providerOptions: BEDROCK_CACHE_POINT },
            { role: "user", content: question(block, grant.text) },
          ],
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      if (!usage.inputTokenDetails.cacheReadTokens) coldCalls++;
      return parseMarks(text, block);
    } catch (err) {
      if (attempt >= ATTEMPTS || err instanceof OverLimitError) throw err;
    }
  }
}

async function readGrant(grant: DueGrant, blocks: RosterBlock[], budget: Budget): Promise<number> {
  // Every block finishes, even when one fails, so each call's cost is recorded.
  const replies = await Promise.allSettled(blocks.map((b) => readBlock(grant, b, budget)));
  const marks = replies.flatMap((r) => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  });
  // One save at a time: two grants replacing their rows together deadlock on the index.
  const mine = saving.then(() => save(grant, marks));
  saving = mine.catch(() => {});
  await mine;
  return marks.length;
}

let saving: Promise<void> = Promise.resolve();

async function save(grant: DueGrant, marks: Mark[], attempt = 1): Promise<void> {
  const markedAt = new Date();
  const write = db.write.$transaction([
    // Closer reads go too: they were about the old text.
    db.write.opportunityMatch.deleteMany({ where: { opportunityId: grant.id } }),
    db.write.opportunityMatch.createMany({
      data: marks.map((m) => ({ ...m, opportunityId: grant.id, model: MODEL_ID, markedAt })),
    }),
    db.write.opportunityReading.update({
      where: { opportunityId: grant.id },
      data: { rosterHash: grant.hash, rosterReadAt: markedAt },
    }),
  ]);
  try {
    await write;
  } catch (err) {
    // P2034 = deadlock with another writer. The marks are paid for, so don't lose them to it.
    if ((err as { code?: string }).code !== "P2034" || attempt >= 5) throw err;
    await save(grant, marks, attempt + 1);
  }
}

async function main(): Promise<number> {
  const queue = await findDue();
  if (queue.length === 0) return 0;
  const budget = await openBudget(limitUsd);
  const before = budget.spentUsd;
  const blocks = await loadRoster();
  let saved = 0;
  let marked = 0;
  let failed = 0;
  let stop: Error | null = null;

  const next = async () => {
    const grant = queue.shift();
    if (!grant) return;
    try {
      const people = await readGrant(grant, blocks, budget);
      marked += people;
      saved++;
    } catch (err) {
      if (err instanceof OverLimitError || coldCalls > MAX_COLD_CALLS) {
        stop ??= err as Error;
        return;
      }
      failed++;
      console.warn(`[grant-roster-read] ${grant.id} failed: ${err instanceof Error ? err.message : err}`);
    }
  };
  // One at a time until a grant succeeds: it stores each block, and later calls read the copy.
  while (saved === 0 && failed < MAX_FIRST_FAILURES && queue.length > 0 && !stop) await next();
  if (saved === 0 && failed >= MAX_FIRST_FAILURES)
    throw new Error(`the first ${failed} grants all failed, so the rest weren't tried`);
  await Promise.all(
    Array.from({ length: GRANTS_AT_ONCE }, async () => {
      while (queue.length > 0 && !stop) await next();
    }),
  );

  console.log(
    `Read ${saved} grants, failed ${failed}, ${marked} people marked, $${(budget.spentUsd - before).toFixed(2)}. Failed grants are tried again next run.`,
  );
  if (stop) throw stop;
  // Some failures wait for the next run; ALL failing is an outage (IAM, Bedrock) worth an alarm.
  if (failed > 0 && saved === 0) throw new Error(`all ${failed} grants failed`);
  return saved;
}

async function plan(): Promise<void> {
  await findDue();
  await loadRoster();
}

(dryRun ? plan() : withEtlRun("GrantRosterRead", main))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => disconnect());
