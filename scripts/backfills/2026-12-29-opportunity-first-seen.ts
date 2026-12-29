/**
 * Fills `opportunity.first_seen` for Grants.gov rows: the first daily ReciterAI copy
 * (`grants/v<date>/opportunities.json`, from 2026-06-21) that holds the grant. For a grant already
 * in the first copy, that means "by then". The copies hold only what our checks accepted, so this
 * is the day we added a grant, not the day it was posted. Other sources were filled by the
 * migration. Touches only rows still null, so it is safe to run again.
 *
 * Needs GetObject on `grants/*`, which the ETL task role has. It can't list the bucket, so this
 * asks for each date; a date with no copy answers "access denied" there.
 *
 *   npx tsx scripts/backfills/2026-12-29-opportunity-first-seen.ts [--dry-run]
 */
import "dotenv/config";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { db, disconnect } from "@/lib/db";

const BUCKET = process.env.ARTIFACTS_BUCKET ?? "wcmc-reciterai-artifacts";
const FIRST_COPY = "2026-06-21";
const DAY_MS = 86_400_000;

type Fetch = (key: string) => Promise<Uint8Array | null>;

/** id -> the first date whose copy holds it, and how many copies were read. */
export async function firstSeenDates(fetch: Fetch, from: string, to: string) {
  const first = new Map<string, string>();
  let copies = 0;
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    const raw = await fetch(`grants/v${date}/opportunities.json`);
    if (!raw) continue;
    copies++;
    const text = Buffer.from(raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString();
    for (const { opportunity_id } of JSON.parse(text) as { opportunity_id: string }[]) {
      if (!first.has(opportunity_id)) first.set(opportunity_id, date);
    }
  }
  return { first, copies };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const s3 = new S3Client({ region: process.env.AWS_REGION ?? "us-east-1" });
  const fetch: Fetch = async (key) => {
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      return await res.Body!.transformToByteArray();
    } catch (err) {
      if (["NoSuchKey", "AccessDenied"].includes((err as Error).name)) return null;
      throw err;
    }
  };
  const today = new Date().toISOString().slice(0, 10);
  const { first, copies } = await firstSeenDates(fetch, FIRST_COPY, today);
  console.log(`${copies} daily copies, ${first.size} grants in them`);
  // No copy at all means no access, not an empty history.
  if (copies === 0) throw new Error("no daily copy could be read; check access to grants/*");

  const rows = await db.write.opportunity.findMany({
    where: { source: "grants_gov", firstSeen: null },
    select: { opportunityId: true },
  });
  const byDate = new Map<string, string[]>();
  for (const { opportunityId } of rows) {
    const date = first.get(opportunityId);
    if (date) byDate.set(date, [...(byDate.get(date) ?? []), opportunityId]);
  }
  const found = [...byDate.values()].reduce((n, ids) => n + ids.length, 0);
  console.log(
    `${rows.length} rows to fill, ${found} with a date, ${rows.length - found} in no copy`,
  );
  if (dryRun) return console.log("dry run: nothing written");

  let written = 0;
  for (const [date, ids] of byDate) {
    const { count } = await db.write.opportunity.updateMany({
      where: { opportunityId: { in: ids }, firstSeen: null },
      data: { firstSeen: new Date(date) },
    });
    written += count;
  }
  console.log(`${written} rows written`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => disconnect());
}
