/**
 * Cancer center hand files IMPORT for report 30 (Cancer clinical trials):
 * the active portfolio workbook -> `trial_protocol`, and the "Subjects by
 * Treating Physician" exports -> `trial_accrual_count`. Each run loads ONE
 * kind and records a `trial_data_load` row. Hand-run until the cancer
 * center's feed replaces it.
 *
 * Replace semantics, in one transaction: portfolio replaces every protocol;
 * an accrual kind replaces only the rows of earlier loads of the same kind.
 * Everything is parsed and checked before the first write.
 *
 * Names: `--names` is a reviewed JSON list of [name, cwid] pairs kept outside
 * this repo (it holds real names). A name not in it loads with a null CWID and
 * its raw name, and the report shows it as not matched.
 *
 * Paths are local, or `s3://bucket/key` when run in the VPC (the ETL role reads
 * `wcmc-reciterai-artifacts/cancer-trials/*`).
 *
 * SAFETY: refuses 0 rows, and (guard `cancer-trials:<kind>`) a load far
 * smaller than what it replaces. Bypass a deliberate shrink with
 * ETL_GUARD_BYPASS="cancer-trials:<kind>".
 *
 * Usage:
 *   npm run etl:cancer-trials:import -- --kind portfolio --file portfolio.xlsx \
 *     --names names.json --data-date 2026-10-14 --loaded-by <cwid> [--dry-run]
 *   npm run etl:cancer-trials:import -- --kind physician_accrual --file all.xlsx ...
 *   npm run etl:cancer-trials:import -- --kind team_accrual --file a.xlsx --file b.xlsx ...
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { db } from "../../lib/db";
import { assertSourceVolume, bypassed } from "../../lib/etl-guard";
import {
  LOAD_KINDS,
  type LoadKind,
  parseAccrualLoad,
  parseNames,
  parsePortfolio,
  readSheets,
} from "./parse";

const REGION = process.env.AWS_DEFAULT_REGION ?? "us-east-1";
const MAX_DROP_PCT = 25;
const INSERT_BATCH = 1000;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const one = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const many = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));

async function bytes(path: string): Promise<Uint8Array> {
  const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(path);
  if (!m) return readFile(path);
  const s3 = new S3Client({ region: REGION });
  const resp = await s3.send(new GetObjectCommand({ Bucket: m[1], Key: m[2] }));
  return resp.Body!.transformToByteArray();
}

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function main() {
  const kind = one("--kind") as LoadKind;
  if (!LOAD_KINDS.includes(kind)) throw new Error(`--kind must be one of ${LOAD_KINDS.join(", ")}`);
  const files = many("--file");
  if (files.length === 0) throw new Error("--file is required (repeat it for several team files)");
  const dataDateArg = one("--data-date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataDateArg)) throw new Error("--data-date YYYY-MM-DD is required");
  const dataDate = new Date(`${dataDateArg}T00:00:00Z`);
  if (Number.isNaN(dataDate.getTime()) || dataDate.toISOString().slice(0, 10) !== dataDateArg)
    throw new Error(`--data-date ${dataDateArg} is not a real date`);
  const namesPath = one("--names");
  if (!namesPath) throw new Error("--names <reviewed name-to-CWID JSON> is required");
  const loadedBy = one("--loaded-by");
  if (!loadedBy) throw new Error("--loaded-by <cwid> is required (recorded on trial_data_load)");

  const names = parseNames(Buffer.from(await bytes(namesPath)).toString("utf-8"));
  const sheetsPerFile = await Promise.all(files.map(async (f) => readSheets(await bytes(f))));
  const fileNames = files.map((f) => basename(f)).join("\n");

  let protocols: ReturnType<typeof parsePortfolio>["protocols"] = [];
  let accrual: ReturnType<typeof parseAccrualLoad>["rows"] = [];
  let filters: string | null = null;
  if (kind === "portfolio") {
    const res = parsePortfolio(sheetsPerFile.flat(), names);
    protocols = res.protocols;
    console.log(
      `Parsed ${protocols.length} protocols; skipped sheets ${JSON.stringify(res.skippedSheets)}; ` +
        `on two sheets ${JSON.stringify(res.duplicates)}; PIs not in the names file: ${res.unmatchedPis.length}.`,
    );
  } else {
    // Each accrual export has one data sheet (its first).
    const res = parseAccrualLoad(kind, sheetsPerFile.map((s) => s[0]), names);
    accrual = res.rows;
    filters = res.filters;
    const byYear = new Map<number, number>();
    for (const r of accrual)
      if (r.physicianCwid || r.physicianName) byYear.set(r.year, (byYear.get(r.year) ?? 0) + r.subjects);
    console.log(
      `Parsed ${accrual.length} rows${res.teams.length ? ` for ${res.teams.length} teams` : ""}; ` +
        `names not matched: ${res.unmatched.length}; filters:\n${filters}\n` +
        `Subjects by year (physician recorded): ${JSON.stringify(Object.fromEntries([...byYear].sort()))}`,
    );
  }
  const incoming = protocols.length + accrual.length;
  if (incoming === 0) throw new Error("Refusing to import: 0 rows parsed.");
  if (dryRun) {
    console.log("DRY-RUN: parsed only, no DB writes.");
    return;
  }

  assertSourceVolume(`cancer-trials:${kind}`, {
    incoming,
    existing:
      kind === "portfolio"
        ? await db.write.trialProtocol.count()
        : await db.write.trialAccrualCount.count({ where: { load: { kind } } }),
    maxDropPct: MAX_DROP_PCT,
  });

  if (kind === "team_accrual") {
    // A team missing from this load would lose its rows below the volume guard's reach.
    const incomingTeams = new Set(accrual.map((r) => r.subjectDiseaseTeam));
    const loaded = await db.write.trialAccrualCount.findMany({
      where: { load: { kind } },
      distinct: ["subjectDiseaseTeam"],
      select: { subjectDiseaseTeam: true },
    });
    const dropped = loaded.map((r) => r.subjectDiseaseTeam).filter((t) => !incomingTeams.has(t));
    if (dropped.length && !bypassed("cancer-trials:team_accrual"))
      throw new Error(
        `Refusing: this load has no file for team(s) ${dropped.join(", ")}, which the last load had. ` +
          'Pass every team file, or set ETL_GUARD_BYPASS="cancer-trials:team_accrual" to drop them.',
      );
  }

  const runRow = await db.write.etlRun.create({
    data: { source: "CancerTrials-Import", status: "running" },
  });
  try {
    await db.write.$transaction(
      async (tx) => {
        const load = await tx.trialDataLoad.create({
          data: {
            kind,
            fileNames,
            dataDate,
            filters,
            loadedBy,
            protocolRows: protocols.length,
            accrualRows: accrual.length,
          },
        });
        if (kind === "portfolio") {
          await tx.trialProtocol.deleteMany({});
          for (const b of chunks(protocols, INSERT_BATCH))
            await tx.trialProtocol.createMany({ data: b.map((p) => ({ ...p, loadId: load.id })) });
        } else {
          await tx.trialAccrualCount.deleteMany({ where: { load: { kind } } });
          for (const b of chunks(accrual, INSERT_BATCH))
            await tx.trialAccrualCount.createMany({ data: b.map((r) => ({ ...r, loadId: load.id })) });
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    await db.write.etlRun.update({
      where: { id: runRow.id },
      data: { status: "success", completedAt: new Date(), rowsProcessed: incoming },
    });
    console.log(`Import complete: ${kind}, ${incoming} rows, data date ${dataDateArg}.`);
  } catch (err) {
    await db.write.etlRun.update({
      where: { id: runRow.id },
      data: {
        status: "failed",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await db.write.$disconnect();
  });
