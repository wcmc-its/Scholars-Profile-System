/**
 * Grant topic search: looks up the diseases, genes and methods a grant names in the people
 * search, which knows every paper, grant and trial. The roster read sees one line a person, and
 * most rare topics aren't on it. Whoever the search adds gets a closer read against their full
 * record before they count as a match.
 *
 * Runs after etl:grant-roster-read, on grants that job has finished. The search is free. Each
 * person read costs about $0.014 and is saved either way (close_mark 0 = doesn't fit), so nobody
 * is paid for twice.
 *
 * Hand-run for now, and every run that isn't a dry run spends money on Bedrock:
 *   npm run etl:grant-topic-search -- --dry-run        search and count, no AI and no writes
 *   npm run etl:grant-topic-search -- --only=ID,ID     just these grants
 *   npm run etl:grant-topic-search -- --limit-usd=300  raise the monthly limit for this run
 *   npm run etl:grant-topic-search
 */
import { db, disconnect } from "../../lib/db";
import { liveOpportunityWhere } from "@/lib/api/match-opportunities";
import { searchPeople } from "@/lib/api/search";
import { matchQueryToTaxonomy } from "@/lib/api/search-taxonomy";
import { withEtlRun } from "@/lib/etl-run";
import { CLOSER_MODEL, CLOSER_PEOPLE, closeRead } from "@/lib/grant-match/closer";
import { closedToFaculty, withNihCodes } from "@/lib/grant-match/eligibility";
import { loadPersonRecord } from "@/lib/grant-match/person-record";
import { openBudget, OverLimitError, parseLimit } from "@/lib/grant-match/spend";
import { meshMatchTier } from "@/lib/search";
import { EligibilitySchema, grantText, textHash } from "../grant-readings/reading";

// Sections the profile loader leaves out in the ETL task. See etl/grant-roster-read/index.ts.
process.env.CLINICAL_TRIALS_SECTION = "on";
process.env.METHODS_LENS_ENABLED = "on";
process.env.METHODS_LENS_SENSITIVE_GATE = "on";

/** A topic that finds more people than this isn't rare, and the roster read covers it. */
const MAX_PEOPLE_PER_TOPIC = 40;
const SEARCHES_AT_ONCE = 4;
const USD_PER_PERSON = 0.014;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const only = args.find((a) => a.startsWith("--only="))?.slice("--only=".length).split(",").filter(Boolean);
const limitUsd = parseLimit(args);
const unknown = args.filter((a) => a !== "--dry-run" && !/^--(only|limit-usd)=/.test(a));
// A mistyped --only would otherwise search, and pay for, every grant.
if (unknown.length > 0 || only?.length === 0) {
  console.error(`Unknown or empty option: ${unknown.join(" ") || "--only="}`);
  process.exit(1);
}

type Grant = { id: string; text: string; topics: string[]; have: Set<string> };

async function findGrants(): Promise<Grant[]> {
  const rows = await db.read.opportunity.findMany({
    where: {
      AND: [
        liveOpportunityWhere(new Date()),
        // Spelled as OR because SQL drops nulls from `not: true`.
        { OR: [{ isHonorific: null }, { isHonorific: false }] },
      ],
      isResearch: true,
      suppressedAt: null,
      reading: { is: { anyField: false, rosterHash: { not: null } } },
      ...(only ? { opportunityId: { in: only } } : {}),
    },
    select: {
      opportunityId: true,
      title: true,
      sponsor: true,
      mechanism: true,
      synopsis: true,
      eligibilityRaw: true,
      reading: { select: { textHash: true, rosterHash: true, terms: true, eligibility: true } },
      matches: { select: { cwid: true } },
    },
    orderBy: { opportunityId: "asc" },
  });
  return rows.flatMap((g) => {
    const hash = textHash(g);
    // The roster read replaces a grant's rows, so finds saved before it would be lost.
    if (g.reading?.textHash !== hash || g.reading.rosterHash !== hash) return [];
    if (closedToFaculty(withNihCodes(EligibilitySchema.parse(g.reading.eligibility), g.title, g.mechanism))) return [];
    const topics = (g.reading.terms as string[]).map((t) => t.trim()).filter(Boolean);
    return topics.length
      ? [{ id: g.opportunityId, text: grantText(g), topics, have: new Set(g.matches.map((m) => m.cwid)) }]
      : [];
  });
}

/** Full-time faculty who have the topic, or nobody when it is a common one. */
async function searchTopic(q: string): Promise<{ total: number; cwids: string[] }> {
  const mesh = (await matchQueryToTaxonomy(q)).meshResolution;
  // Fit alone, as Matcha searches (lib/api/matcha-spine-run.ts): no boost for rank or output.
  const { total, hits } = await searchPeople({
    q,
    page: 0,
    pageSize: MAX_PEOPLE_PER_TOPIC,
    shape: "topic",
    relevanceMode: "v3",
    meshDescendantUis: mesh?.descendantUis.length ? mesh.descendantUis : undefined,
    meshProvenanceUis: mesh?.descendantUis,
    meshMatchTier: mesh ? meshMatchTier(mesh.confidence, mesh.curatedTopicAnchors.length) : undefined,
    meshAmbiguous: mesh?.ambiguous,
    meshMatchedFormLength: mesh?.matchedForm.length,
    meshDescriptorName: mesh?.name,
    meshDescriptorUi: mesh?.descriptorUi,
    facultyProminence: false,
    grantProminence: false,
    pubcountProminence: false,
    pubCountDampen: "off",
    filters: { includeIncomplete: undefined },
    skipFacetAggs: true,
  });
  if (total > MAX_PEOPLE_PER_TOPIC) return { total, cwids: [] };
  return { total, cwids: hits.filter((h) => h.roleCategory === "full_time_faculty").map((h) => h.cwid) };
}

/** Grants with the people the search adds to them. */
async function findPeople(): Promise<{ grant: Grant; add: string[] }[]> {
  const grants = await findGrants();
  const topics = [...new Set(grants.flatMap((g) => g.topics))];
  const found = new Map<string, string[]>();
  const count = { rare: 0, common: 0, none: 0, failed: 0 };
  const queue = [...topics];
  await Promise.all(
    Array.from({ length: SEARCHES_AT_ONCE }, async () => {
      for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
        try {
          const { total, cwids } = await searchTopic(t);
          found.set(t, cwids);
          count[total === 0 ? "none" : total > MAX_PEOPLE_PER_TOPIC ? "common" : "rare"]++;
          if (dryRun) console.log(`  ${t}: ${total} people, ${cwids.length} to look at`);
        } catch (err) {
          count.failed++;
          console.warn(`[grant-topic-search] "${t}" failed: ${err instanceof Error ? err.message : err}`);
        }
      }
    }),
  );
  if (topics.length > 0 && count.failed === topics.length) throw new Error(`all ${topics.length} searches failed`);
  // The index is rebuilt nightly, so it can hold people who have just left.
  const onRoster = new Set(
    (
      await db.read.scholar.findMany({
        where: { cwid: { in: [...new Set([...found.values()].flat())] }, roleCategory: "full_time_faculty", status: "active", deletedAt: null },
        select: { cwid: true },
      })
    ).map((s) => s.cwid),
  );
  const work = grants
    .map((grant) => ({
      grant,
      add: [...new Set(grant.topics.flatMap((t) => found.get(t) ?? []))].filter((c) => onRoster.has(c) && !grant.have.has(c)),
    }))
    .filter((w) => w.add.length > 0);
  const people = work.reduce((n, w) => n + w.add.length, 0);
  console.log(
    `${grants.length} grants name ${topics.length} topics: ${count.rare} searched, ${count.common} too common, ${count.none} found nobody, ${count.failed} failed. ${people} people to read closely for ${work.length} grants, about $${(people * USD_PER_PERSON).toFixed(2)}.`,
  );
  return work;
}

async function main(): Promise<number> {
  const work = await findPeople();
  if (work.length === 0) return 0;
  const budget = await openBudget(limitUsd);
  const before = budget.spentUsd;
  let read = 0;
  let kept = 0;
  let failed = 0;
  let stop: OverLimitError | null = null;

  // One grant at a time, so two saves never lock each other out.
  for (const { grant, add } of work) {
    if (stop) break;
    const records = (await Promise.all(add.map(async (cwid) => ({ cwid, text: await loadPersonRecord(cwid) })))).filter(
      (r): r is { cwid: string; text: string } => r.text !== null,
    );
    const groups = Array.from({ length: Math.ceil(records.length / CLOSER_PEOPLE) }, (_, i) =>
      records.slice(i * CLOSER_PEOPLE, (i + 1) * CLOSER_PEOPLE),
    );
    const replies = await Promise.allSettled(groups.map((g) => closeRead(grant.text, g.map((r) => r.text), budget)));
    const closeReadAt = new Date();
    const rows = replies.flatMap((r, i) => {
      if (r.status === "fulfilled")
        return r.value.map((v, n) => ({ ...v, cwid: groups[i][n].cwid, opportunityId: grant.id, closeModel: CLOSER_MODEL, closeReadAt }));
      if (r.reason instanceof OverLimitError) stop = r.reason;
      else {
        failed += groups[i].length;
        console.warn(`[grant-topic-search] ${grant.id} failed: ${r.reason instanceof Error ? r.reason.message : r.reason}`);
      }
      return [];
    });
    // Skip, not replace: a mark that arrived meanwhile came from another job and stays.
    if (rows.length > 0) await db.write.opportunityMatch.createMany({ data: rows, skipDuplicates: true });
    read += rows.length;
    kept += rows.filter((r) => r.closeMark > 0).length;
  }

  console.log(
    `Read ${read} people closely, ${kept} fit, ${failed} failed, $${(budget.spentUsd - before).toFixed(2)}. Failed ones are tried again next run.`,
  );
  if (stop) throw stop;
  // Some failures wait for the next run; ALL failing is an outage (IAM, Bedrock) worth an alarm.
  if (failed > 0 && read === 0) throw new Error(`all ${failed} closer reads failed`);
  return read;
}

(dryRun ? findPeople() : withEtlRun("GrantTopicSearch", main))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => disconnect());
