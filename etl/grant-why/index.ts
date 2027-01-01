/**
 * Grant reasons: reads each person's full record beside the live grants they were marked a strong
 * fit for, writes the "Why" line that "Grants for me" shows, and drops the grants that don't hold up.
 *
 * Runs last, after etl:grant-topic-search. A match is due until it has been read closely; the roster
 * read and the person read replace a match when the grant or the person changes, so it is due again.
 *
 * Hand-run for now, and every run that isn't a dry run spends money on Bedrock:
 *   npm run etl:grant-why -- --dry-run          count what is due, no AI and no writes
 *   npm run etl:grant-why -- --only=CWID,CWID   just these people
 *   npm run etl:grant-why -- --only=CWID --weaker   their "worth a look" matches instead; the ones
 *                                               that hold up become strong
 *   npm run etl:grant-why -- --only=CWID --again    read what this job already read once more
 *   npm run etl:grant-why -- --limit-usd=300    raise the monthly limit for this run
 *   npm run etl:grant-why
 */
import { db, disconnect } from "../../lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { closedToFaculty, tooSenior, withNihCodes } from "@/lib/grant-match/eligibility";
import { liveGrantWhere } from "@/lib/grant-match/live-grants";
import { loadPersonRecord } from "@/lib/grant-match/person-record";
import { openBudget, OverLimitError, parseLimit } from "@/lib/grant-match/spend";
import { readWhy, WHY_GRANTS, WHY_MODEL } from "@/lib/grant-match/why";
import { EligibilitySchema } from "@/lib/grant-match/eligibility";
import { grantText } from "../grant-readings/reading";

// Sections the profile loader leaves out in the ETL task. See etl/grant-roster-read/load.ts.
process.env.CLINICAL_TRIALS_SECTION = "on";
process.env.METHODS_LENS_ENABLED = "on";
process.env.METHODS_LENS_SENSITIVE_GATE = "on";

const PEOPLE_AT_ONCE = 5;
const MAX_FIRST_FAILURES = 5;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = args.find((a) => a.startsWith("--only="))?.slice("--only=".length).split(",").filter(Boolean);
const weaker = args.includes("--weaker");
const again = args.includes("--again");
const limitUsd = parseLimit(args);
const unknown = args.filter((a) => !["--dry-run", "--weaker", "--again"].includes(a) && !/^--(only|limit-usd)=/.test(a));
// A mistyped --only would otherwise read, and pay for, everyone.
if (unknown.length > 0 || only?.length === 0) {
  console.error(`Unknown or empty option: ${unknown.join(" ") || "--only="}`);
  process.exit(1);
}

// There are over three times as many weaker matches, and most don't hold up.
if ((weaker || again) && !only) {
  console.error("--weaker and --again need --only=CWID,CWID");
  process.exit(1);
}

/** Matches still to read. The people search's own close reads use another model and are left alone. */
const unread = again ? { OR: [{ closeMark: null }, { closeModel: WHY_MODEL }] } : { closeMark: null };

type Due = { cwid: string; grants: { id: string; text: string }[] };

async function findDue(): Promise<Due[]> {
  // The writer: a run right after another must see what that one saved.
  const rows = await db.write.opportunityMatch.findMany({
    where: {
      mark: weaker ? 2 : 3,
      ...unread,
      ...(only ? { cwid: { in: only } } : {}),
      scholar: { deletedAt: null, status: "active", roleCategory: "full_time_faculty" },
      opportunity: { ...liveGrantWhere(), reading: { is: { rosterHash: { not: null } } } },
    },
    select: {
      cwid: true,
      scholar: {
        select: { primaryTitle: true, appointments: { select: { title: true, startDate: true, endDate: true } } },
      },
      opportunity: {
        select: {
          opportunityId: true,
          title: true,
          sponsor: true,
          mechanism: true,
          synopsis: true,
          eligibilityRaw: true,
          reading: { select: { eligibility: true } },
        },
      },
    },
    orderBy: [{ cwid: "asc" }, { opportunityId: "asc" }],
  });
  const people = new Map<string, Due>();
  let matches = 0;
  for (const { cwid, scholar, opportunity: g } of rows) {
    if (!g.reading) continue;
    const rules = withNihCodes(EligibilitySchema.parse(g.reading.eligibility), g.title, g.mechanism);
    // The page never shows these, so don't pay for a reason.
    if (closedToFaculty(rules) || tooSenior(rules, scholar.primaryTitle, scholar.appointments)) continue;
    const person = people.get(cwid) ?? { cwid, grants: [] };
    person.grants.push({ id: g.opportunityId, text: grantText(g) });
    people.set(cwid, person);
    matches++;
  }
  const calls = [...people.values()].reduce((n, p) => n + Math.ceil(p.grants.length / WHY_GRANTS), 0);
  console.log(`${matches} ${weaker ? "weaker" : "strong"} matches to read, for ${people.size} people, in ${calls} calls.`);
  return [...people.values()];
}

async function main(): Promise<number> {
  const queue = await findDue();
  if (queue.length === 0) return 0;
  const budget = await openBudget(limitUsd);
  const before = budget.spentUsd;
  const count = { kept: 0, thin: 0, dropped: 0, failed: 0 };
  let saved = 0;
  let stop: OverLimitError | null = null;

  const readPerson = async (person: Due) => {
    const record = await loadPersonRecord(person.cwid);
    if (!record) return; // Left since the list was read.
    for (let i = 0; i < person.grants.length; i += WHY_GRANTS) {
      const group = person.grants.slice(i, i + WHY_GRANTS);
      const answers = await readWhy(record, group.map((g) => g.text), budget);
      const closeReadAt = new Date();
      await db.write.$transaction(
        answers.map((a, n) =>
          // updateMany, not update: another job may have replaced the match since.
          db.write.opportunityMatch.updateMany({
            where: { opportunityId: group[n].id, cwid: person.cwid, ...unread },
            data: { ...a, closeModel: WHY_MODEL, closeReadAt },
          }),
        ),
      );
      saved += group.length;
      for (const a of answers) count[a.closeMark === 3 ? "kept" : a.closeMark === 2 ? "thin" : "dropped"]++;
    }
  };
  await Promise.all(
    Array.from({ length: PEOPLE_AT_ONCE }, async () => {
      while (queue.length > 0 && !stop && !(saved === 0 && count.failed >= MAX_FIRST_FAILURES)) {
        try {
          await readPerson(queue.shift()!);
        } catch (err) {
          if (err instanceof OverLimitError) stop = err;
          else {
            count.failed++;
            console.warn(`[grant-why] one person failed: ${err instanceof Error ? err.message : err}`);
          }
        }
      }
    }),
  );
  console.log(
    `Read ${saved} matches: ${count.kept} kept, ${count.thin} kept with a thin record, ${count.dropped} dropped. ${count.failed} people failed. $${(budget.spentUsd - before).toFixed(2)}. Failed ones are tried again next run.`,
  );
  if (stop) throw stop;
  // Some failures wait for the next run; ALL failing is an outage (IAM, Bedrock) worth an alarm.
  if (count.failed > 0 && saved === 0) throw new Error(`the first ${count.failed} people all failed`);
  return saved;
}

(dryRun ? findDue() : withEtlRun("GrantWhy", main))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => disconnect());
