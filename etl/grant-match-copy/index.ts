/**
 * Copy the paid grant-matching results from one environment to another, so production doesn't pay
 * to have the same grants read again. One-off, hand-run, no AI.
 *
 * It moves `opportunity_reading`, `opportunity_match` and `opportunity_match_person`, not
 * `ai_spend`, which is each environment's own record. Rows are copied as they are, stale ones
 * included: each carries the hash of what was read, so the grant jobs see what changed and read it again.
 *
 *   1. In the source environment, on `sps-etl-<env>`:
 *        npm run etl:grant-match-copy -- --export --dry-run     count, write nothing
 *        npm run etl:grant-match-copy -- --export
 *   2. An operator copies the file to the same key in the other environment's bucket.
 *   3. In the target environment:
 *        npm run etl:grant-match-copy -- --import --dry-run     count, write nothing
 *        npm run etl:grant-match-copy -- --import
 *
 * The file goes under `scratch-input/` in CURATION_BACKUP_BUCKET (set on the ETL task), the one
 * prefix there the task role can both write and read. `--file=PATH` uses a local file instead.
 *
 * The import refuses to run unless all three tables are empty, and it is one transaction: it
 * copies everything or nothing. 🔴 The rows are AI opinions about named faculty: delete the file
 * from both buckets afterwards.
 */
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { db, disconnect } from "../../lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { type Copy, dropMissing } from "./rows";

const KEY = "scratch-input/grant-match-copy/results.json.gz";
const BATCH = 1000;
const TX_TIMEOUT_MS = 10 * 60_000;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const importing = args.includes("--import");
const file = args.find((a) => a.startsWith("--file="))?.slice("--file=".length);
const unknown = args.filter((a) => !["--dry-run", "--import", "--export"].includes(a) && !/^--file=./.test(a));
if (unknown.length > 0 || importing === args.includes("--export")) {
  console.error(unknown.length > 0 ? `Unknown or empty option: ${unknown.join(" ")}` : "Pass --export or --import.");
  process.exit(1);
}

const s3 = new S3Client({ region: process.env.AWS_DEFAULT_REGION ?? "us-east-1" });
function bucket(): string {
  const name = process.env.CURATION_BACKUP_BUCKET;
  if (!name) throw new Error("CURATION_BACKUP_BUCKET is not set; pass --file=PATH to use a local file.");
  return name;
}

const counts = (c: Copy) => `${c.readings.length} readings, ${c.people.length} people, ${c.matches.length} matches`;

async function exportRows(): Promise<number> {
  // One transaction, so a job saving meanwhile can't leave matches whose reading isn't here.
  const [readings, people, matches] = await db.write.$transaction(
    [db.write.opportunityReading.findMany(), db.write.opportunityMatchPerson.findMany(), db.write.opportunityMatch.findMany()],
    { isolationLevel: "RepeatableRead" },
  );
  // Both JSON columns are required, so neither is ever null.
  const copy = { readings, people, matches } as Copy;
  console.log(`Found ${counts(copy)}.`);
  if (dryRun) return 0;
  // gunzip refuses a cut-off file, so the import needs no separate count to check.
  const body = gzipSync(JSON.stringify(copy));
  if (file) await writeFile(file, body);
  else await s3.send(new PutObjectCommand({ Bucket: bucket(), Key: KEY, Body: body }));
  console.log(`Wrote ${file ?? `s3://${bucket()}/${KEY}`} (${body.length} bytes).`);
  return matches.length;
}

async function readBody(): Promise<Uint8Array> {
  if (file) return readFile(file);
  const got = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: KEY }));
  return got.Body!.transformToByteArray();
}

function* batches<T>(rows: T[]): Generator<T[]> {
  for (let i = 0; i < rows.length; i += BATCH) yield rows.slice(i, i + BATCH);
}

async function importRows(): Promise<number> {
  const all = JSON.parse(gunzipSync(await readBody()).toString("utf8")) as Copy;
  console.log(`The file holds ${counts(all)}.`);
  return db.write.$transaction(
    async (tx) => {
      const had = [await tx.opportunityReading.count(), await tx.opportunityMatchPerson.count(), await tx.opportunityMatch.count()];
      const grants = new Set((await tx.opportunity.findMany({ select: { opportunityId: true } })).map((g) => g.opportunityId));
      const cwids = new Set((await tx.scholar.findMany({ select: { cwid: true } })).map((s) => s.cwid));
      const { copy, missingGrants, missingPeople } = dropMissing(all, grants, cwids);
      console.log(`To copy: ${counts(copy)}. Not in this database: ${missingGrants} grants, ${missingPeople} people.`);
      console.log(`Already here: ${had[0]} readings, ${had[1]} people, ${had[2]} matches.`);
      if (dryRun) return 0;
      if (had.some((n) => n > 0)) throw new Error("the tables aren't empty, so nothing was copied");
      if (copy.matches.length === 0) throw new Error("no matches to copy, so nothing was copied");
      for (const data of batches(copy.readings)) await tx.opportunityReading.createMany({ data });
      for (const data of batches(copy.people)) await tx.opportunityMatchPerson.createMany({ data });
      for (const data of batches(copy.matches)) await tx.opportunityMatch.createMany({ data });
      console.log("Copied.");
      return copy.matches.length;
    },
    { timeout: TX_TIMEOUT_MS },
  );
}

const run = importing ? importRows : exportRows;
(dryRun ? run() : withEtlRun(importing ? "GrantMatchCopy-Import" : "GrantMatchCopy-Export", run))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => disconnect());
