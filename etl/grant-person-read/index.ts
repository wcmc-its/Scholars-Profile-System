/**
 * Grant person read: when someone joins the full-time faculty, starts leading a grant or trial,
 * or changes research area, Opus reads that one person against every live grant already in the
 * table. Everyone else is covered by etl:grant-roster-read as each new grant arrives.
 *
 * It replaces the person's matches, closer reads included, because they were about the old
 * profile. etl:grant-topic-search runs next and adds back whoever a grant's topics find.
 *
 * Hand-run for now, and every run that isn't a dry run spends money: about $0.70 to store the
 * grant list, then $0.07 a person.
 *   npm run etl:grant-person-read -- --dry-run          count who is due, no AI and no writes
 *   npm run etl:grant-person-read -- --max-people=500   allow more people than a normal week has
 *   npm run etl:grant-person-read -- --limit-usd=300    raise the monthly limit for this run
 *   npm run etl:grant-person-read
 */
import { generateText } from "ai";

import { db, disconnect } from "../../lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { closedToFaculty, withNihCodes } from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";
import { loadPersonRecord } from "@/lib/grant-match/person-record";
import { type Budget, openBudget, OverLimitError, parseLimit } from "@/lib/grant-match/spend";
import { bedrockClient, BEDROCK_CACHE_POINT } from "@/lib/llm/client";
import { DEFAULT_GENERATE_MODEL as MODEL_ID } from "@/lib/llm/models";
import { EligibilitySchema } from "@/lib/grant-match/eligibility";
import { textHash } from "../grant-readings/reading";
import { loadRosterFacts } from "../grant-roster-read/load";
import { type Mark, parseMarks } from "../grant-roster-read/prompt";
import { profileHash } from "../grant-roster-read/roster";
import { grantList, HEAD, question } from "./prompt";

/** A normal week has about 15. Far more means the research areas were renamed, or the first
 *  roster read hasn't run, and reading everyone would cost about $175. */
const MAX_PEOPLE = 150;
const PEOPLE_AT_ONCE = 3;
const ATTEMPTS = 2;
const TIMEOUT_MS = 300_000;
/** The grant list stored again, a long record and the longest reply. */
const MAX_CALL_USD = 1;
const MAX_FIRST_FAILURES = 3;
/** Calls that didn't find the stored grant list. Each costs about ten times a normal one. */
const MAX_COLD_CALLS = 6;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitUsd = parseLimit(args);
const maxArg = args.find((a) => a.startsWith("--max-people="))?.slice("--max-people=".length);
const maxPeople = maxArg === undefined ? MAX_PEOPLE : Number(maxArg);
const unknown = args.filter((a) => a !== "--dry-run" && !/^--(limit-usd|max-people)=/.test(a));
if (unknown.length > 0 || !/^\d+$/.test(maxArg ?? "0")) {
  console.error(`Unknown or empty option: ${unknown.join(" ") || "--max-people="}`);
  process.exit(1);
}

type Person = { cwid: string; hash: string };

async function findDue(): Promise<Person[]> {
  const facts = await loadRosterFacts();
  const had = new Map(
    (await db.write.opportunityMatchPerson.findMany({ select: { cwid: true, profileHash: true } })).map((p) => [
      p.cwid,
      p.profileHash,
    ]),
  );
  const due = facts.map((f) => ({ cwid: f.cwid, hash: profileHash(f) })).filter((p) => had.get(p.cwid) !== p.hash);
  const joined = due.filter((p) => !had.has(p.cwid)).length;
  console.log(`${facts.length} full-time faculty: ${joined} never read, ${due.length - joined} changed.`);
  return due;
}

/** Live grants the roster read has finished. It reads the others against everyone, these people
 *  included. */
async function loadGrants() {
  const rows = await db.read.opportunity.findMany({
    where: { ...liveGrantWhere(), reading: { is: { anyField: false, rosterHash: { not: null } } } },
    select: {
      opportunityId: true,
      title: true,
      sponsor: true,
      mechanism: true,
      synopsis: true,
      eligibilityRaw: true,
      reading: { select: { rosterHash: true, about: true, who: true, eligibility: true } },
    },
  });
  const open = rows.flatMap((g) => {
    const r = g.reading;
    if (!r || r.rosterHash !== textHash(g)) return [];
    if (closedToFaculty(withNihCodes(EligibilitySchema.parse(r.eligibility), g.title, g.mechanism))) return [];
    return [{ id: g.opportunityId, title: g.title, sponsor: g.sponsor, about: r.about, who: r.who }];
  });
  const list = grantList(open);
  console.log(`Grant list: ${list.ids.length} grants, ${list.text.length} characters.`);
  return list;
}

type GrantList = Awaited<ReturnType<typeof loadGrants>>;
let coldCalls = 0;

async function readPerson(record: string, list: GrantList, budget: Budget): Promise<Mark[]> {
  for (let attempt = 1; ; attempt++) {
    if (coldCalls > MAX_COLD_CALLS)
      throw new Error(`stopped: ${coldCalls} calls didn't find the stored grant list, which costs about ten times as much`);
    try {
      const { text, usage } = await budget.call("grant-person-read", MODEL_ID, MAX_CALL_USD, () =>
        generateText({
          model: bedrockClient()(MODEL_ID),
          messages: [
            { role: "user", content: HEAD + list.text, providerOptions: BEDROCK_CACHE_POINT },
            { role: "user", content: question(record) },
          ],
          maxOutputTokens: 8000,
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      if (!usage.inputTokenDetails.cacheReadTokens) coldCalls++;
      // The same two-line reply as the roster read, with grants in the place of people.
      return parseMarks(text, { first: 1, cwids: list.ids, text: "" });
    } catch (err) {
      if (attempt >= ATTEMPTS || err instanceof OverLimitError) throw err;
    }
  }
}

let saving: Promise<unknown> = Promise.resolve();

/** One save at a time: two people replacing rows together can deadlock on the index. */
function save(person: Person, marks: Mark[], list: GrantList): Promise<unknown> {
  const mine = saving.then(() => {
    const readAt = new Date();
    return db.write.$transaction([
      db.write.opportunityMatch.deleteMany({ where: { cwid: person.cwid, opportunityId: { in: list.ids } } }),
      db.write.opportunityMatch.createMany({
        data: marks.map((m) => ({
          opportunityId: m.cwid,
          cwid: person.cwid,
          mark: m.mark,
          place: m.place,
          model: MODEL_ID,
          markedAt: readAt,
        })),
      }),
      db.write.opportunityMatchPerson.upsert({
        where: { cwid: person.cwid },
        create: { cwid: person.cwid, profileHash: person.hash, readAt },
        update: { profileHash: person.hash, readAt },
      }),
    ]);
  });
  saving = mine.catch(() => {});
  return mine;
}

async function main(): Promise<number> {
  const queue = await findDue();
  if (queue.length > maxPeople)
    throw new Error(
      `${queue.length} people are due, more than ${maxPeople}. Run etl:grant-roster-read first if it has never finished a grant; otherwise check why, then allow it with --max-people=${queue.length}.`,
    );
  // Someone who leaves misses new grants, so they must be due again if they come back.
  await db.write.opportunityMatchPerson.deleteMany({
    where: { scholar: { OR: [{ roleCategory: null }, { roleCategory: { not: "full_time_faculty" } }, { status: { not: "active" } }, { deletedAt: { not: null } }] } },
  });
  if (queue.length === 0) return 0;
  const list = await loadGrants();
  if (list.ids.length === 0) throw new Error("no grants have been read against the roster yet");
  const budget = await openBudget(limitUsd);
  const before = budget.spentUsd;
  let saved = 0;
  let marked = 0;
  let failed = 0;
  let stop: Error | null = null;

  const next = async () => {
    const person = queue.shift();
    if (!person) return;
    try {
      const record = await loadPersonRecord(person.cwid);
      if (!record) return; // Left since the list was read.
      const marks = await readPerson(record, list, budget);
      await save(person, marks, list);
      saved++;
      marked += marks.length;
    } catch (err) {
      if (err instanceof OverLimitError || coldCalls > MAX_COLD_CALLS) {
        stop ??= err as Error;
        return;
      }
      failed++;
      console.warn(`[grant-person-read] one person failed: ${err instanceof Error ? err.message : err}`);
    }
  };
  // One at a time until one succeeds: it stores the grant list, and later calls read the copy.
  while (saved === 0 && failed < MAX_FIRST_FAILURES && queue.length > 0 && !stop) await next();
  if (saved === 0 && failed > 0 && !stop) throw new Error(`the first ${failed} people all failed, so the rest weren't tried`);
  await Promise.all(
    Array.from({ length: PEOPLE_AT_ONCE }, async () => {
      while (queue.length > 0 && !stop) await next();
    }),
  );
  console.log(
    `Read ${saved} people, failed ${failed}, ${marked} grants marked, $${(budget.spentUsd - before).toFixed(2)}. Failed ones are tried again next run.`,
  );
  if (stop) throw stop;
  return saved;
}

async function plan(): Promise<void> {
  await findDue();
  await loadGrants();
}

(dryRun ? plan() : withEtlRun("GrantPersonRead", main))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => disconnect());
