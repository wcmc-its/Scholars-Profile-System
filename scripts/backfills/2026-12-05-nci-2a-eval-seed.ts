/**
 * One-shot: seed report 2 (NCI Table 2A) from MCC's EVAL grants export.
 *
 * MCC kept DT2A in Advarra EVAL until SPS replaced it. Its "Grants" export
 * carries the cancer percent MCC's reviewers set and an `#NCE` tag on the
 * sponsor number of awards in a no-cost extension. This writes both onto the
 * center's LATEST import cycle (`latestCycleOf`, by the date in its name):
 *   - The EVAL percent, as `source = "human"` (reviewed: MCC already reviewed
 *     it in EVAL). A row a reviewer already set in SPS keeps its value; when
 *     EVAL disagrees, the row goes on the HELD list for MCC instead.
 *   - `isNce = true` where the matched EVAL number ends in `#NCE`.
 * Each written award gets one `cancer_funding_override` audit row whose
 * after-values name the source ("EVAL export ...").
 *
 * Matching, per award: EVAL rows with the same project number (case and
 * spaces ignored), else the same NIH core number plus supplement
 * (`nihGrantKey`, the carry-forward key from #3108). Several EVAL rows (one
 * per EVAL period) can match; those whose period overlaps the award's are
 * kept, the latest-ending wins, and if the kept rows disagree on the percent
 * the award is HELD rather than guessed.
 *
 * Input: a JSON array of EVAL rows, made from the xlsx outside the repo (it
 * names real people): { sponsorNumber, pct, start, end, pi, title } with the
 * sponsor number as EVAL has it (`#NCE` included) and dates as YYYY-MM-DD.
 *
 *   npx tsx scripts/backfills/2026-12-05-nci-2a-eval-seed.ts \
 *     --file=/path/eval-grants.json --source="EVAL export 2026-12-04" [--dry-run]
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { normalizeAwardNumber } from "@/lib/award-number";
import { appendAuditRow } from "@/lib/edit/audit";
import { latestCycleOf } from "@/lib/edit/nci-2a-report";

import { CENTER_CODE, nihGrantKey } from "./2026-08-08-cancer-center-nci-2a-import";

export type EvalRow = {
  sponsorNumber: string;
  pct: number | null;
  start: string;
  end: string;
  pi: string;
  title: string;
};

export type SeedAward = {
  id: string;
  projectNumber: string;
  projectStartDate: string;
  projectEndDate: string;
  pi: string;
  cancerRelevantPercent: number | null;
  cancerRelevantPercentSource: string;
  isNce: boolean;
};

export type SeedWrite = {
  award: SeedAward;
  pct: number | null;
  isNce: boolean;
  evalNumber: string;
};
export type SeedHeld = {
  award: SeedAward;
  reason: "eval_conflict" | "disagrees_with_reviewer";
  evalPcts: Array<number | null>;
};

// EVAL appends its own tags after a "#": "#NCE", "#NCE1", "#2", "#Year3",
// "#Project 1", "#CORE B"... Everything from the first "#" is a tag, not part
// of the sponsor number. ponytail: a number that itself contains "#"
// ("CCFA #878684") loses its tail and stays unmatched.
const evalNumber = (n: string) => n.replace(/#.*$/, "").trim();
const isNceNumber = (n: string) => /#.*\bNCE\d*\b/i.test(n);
const numberKey = (n: string) => normalizeAwardNumber(evalNumber(n)).replace(/\s+/g, "");

/** The EVAL rows that describe `award`: same number, else same NIH grant key,
 *  narrowed to those whose period overlaps the award's when any do. */
export function evalMatches(award: SeedAward, rows: ReadonlyArray<EvalRow>): EvalRow[] {
  const exact = rows.filter((r) => numberKey(r.sponsorNumber) === numberKey(award.projectNumber));
  const key = nihGrantKey(award.projectNumber);
  const hits = exact.length
    ? exact
    : key
      ? rows.filter((r) => nihGrantKey(evalNumber(r.sponsorNumber)) === key)
      : [];
  const overlapping = hits.filter(
    (r) => r.start <= award.projectEndDate && award.projectStartDate <= r.end,
  );
  return (overlapping.length ? overlapping : hits).sort((a, b) => b.end.localeCompare(a.end));
}

export function planEvalSeed(awards: ReadonlyArray<SeedAward>, rows: ReadonlyArray<EvalRow>) {
  const writes: SeedWrite[] = [];
  const held: SeedHeld[] = [];
  let unmatched = 0;
  let agree = 0;
  for (const award of awards) {
    const m = evalMatches(award, rows);
    if (!m.length) {
      unmatched += 1;
      continue;
    }
    const pcts = [...new Set(m.map((r) => r.pct).filter((p) => p != null))];
    if (pcts.length > 1) {
      held.push({ award, reason: "eval_conflict", evalPcts: pcts });
      continue;
    }
    const pct = pcts[0] ?? null;
    const nce = isNceNumber(m[0].sponsorNumber);
    const reviewed =
      award.cancerRelevantPercentSource === "human" && award.cancerRelevantPercent != null;
    let writePct: number | null = null;
    if (pct != null && reviewed) {
      if (award.cancerRelevantPercent === pct) agree += 1;
      else held.push({ award, reason: "disagrees_with_reviewer", evalPcts: [pct] });
    } else if (pct != null) {
      writePct = pct;
    }
    const writeNce = nce && !award.isNce;
    if (writePct != null || writeNce)
      writes.push({ award, pct: writePct, isNce: writeNce, evalNumber: m[0].sponsorNumber });
  }
  return { writes, held, unmatched, agree };
}

function parseArgs(argv: string[]) {
  const file = argv.find((a) => a.startsWith("--file="))?.slice("--file=".length);
  const source = argv.find((a) => a.startsWith("--source="))?.slice("--source=".length);
  if (!file || !source)
    throw new Error(
      'usage: --file=<eval-grants.json> --source="EVAL export YYYY-MM-DD" [--dry-run]',
    );
  return { file, source, dryRun: argv.includes("--dry-run") };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { db } = await import("@/lib/db");
  const rows = JSON.parse(readFileSync(opts.file, "utf8")) as EvalRow[];
  const cycles = await db.write.cancerCenterFundingAward.findMany({
    where: { centerCode: CENTER_CODE },
    distinct: ["reportingCycle"],
    select: { reportingCycle: true },
  });
  const latest = latestCycleOf(cycles.map((c) => c.reportingCycle));
  if (!latest) throw new Error(`no import cycle for ${CENTER_CODE}`);
  const awards: SeedAward[] = (
    await db.write.cancerCenterFundingAward.findMany({
      where: { centerCode: CENTER_CODE, reportingCycle: latest },
    })
  ).map((a) => ({
    id: a.id,
    projectNumber: a.projectNumber,
    projectStartDate: a.projectStartDate.toISOString().slice(0, 10),
    projectEndDate: a.projectEndDate.toISOString().slice(0, 10),
    pi: a.pi,
    cancerRelevantPercent: a.cancerRelevantPercent != null ? Number(a.cancerRelevantPercent) : null,
    cancerRelevantPercentSource: a.cancerRelevantPercentSource,
    isNce: a.isNce,
  }));
  const plan = planEvalSeed(awards, rows);
  console.log(
    `EVAL seed${opts.dryRun ? " [DRY RUN]" : ""}: cycle=${latest} awards=${awards.length} eval-rows=${rows.length} ` +
      `matched=${awards.length - plan.unmatched} unmatched=${plan.unmatched} agree-with-reviewer=${plan.agree} ` +
      `writes=${plan.writes.length} (percent=${plan.writes.filter((w) => w.pct != null).length}, nce=${plan.writes.filter((w) => w.isNce).length}) held=${plan.held.length}`,
  );
  for (const h of plan.held)
    console.log(
      `  HELD ${h.reason}: ${h.award.projectNumber} | ${h.award.pi} | SPS ${h.award.cancerRelevantPercent ?? "—"} (${h.award.cancerRelevantPercentSource}) | EVAL ${h.evalPcts.join("/")}`,
    );
  if (opts.dryRun) {
    await db.write.$disconnect();
    return;
  }
  const now = new Date();
  for (const w of plan.writes) {
    await db.write.$transaction(async (tx) => {
      await tx.cancerCenterFundingAward.update({
        where: { id: w.award.id },
        data: {
          ...(w.pct != null
            ? { cancerRelevantPercent: w.pct, cancerRelevantPercentSource: "human" }
            : {}),
          ...(w.isNce ? { isNce: true } : {}),
        },
      });
      await appendAuditRow(tx, {
        actorCwid: "ETL",
        impersonatedCwid: null,
        targetEntityType: "cancer_funding_award",
        targetEntityId: w.award.id,
        action: "cancer_funding_override",
        fieldsChanged: [
          ...(w.pct != null ? ["cancerRelevantPercent"] : []),
          ...(w.isNce ? ["isNce"] : []),
        ],
        beforeValues: {
          ...(w.pct != null ? { cancerRelevantPercent: w.award.cancerRelevantPercent } : {}),
          ...(w.isNce ? { isNce: false } : {}),
        },
        afterValues: {
          ...(w.pct != null ? { cancerRelevantPercent: w.pct } : {}),
          ...(w.isNce ? { isNce: true } : {}),
          source: opts.source,
          evalNumber: w.evalNumber,
        },
        ts: now,
        requestId: null,
      });
    });
  }
  console.log(`Done: wrote ${plan.writes.length} awards.`);
  await db.write.$disconnect();
}

const invokedDirectly =
  typeof process.argv[1] === "string" && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
