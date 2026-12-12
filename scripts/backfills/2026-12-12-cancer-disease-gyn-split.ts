/**
 * One-shot: carry curator decisions on the retired `GYN` disease code over to
 * the four 2026-12 split codes (GYN_OVARIAN, GYN_UTERINE, GYN_CERVICAL,
 * GYN_OTHER).
 *
 * Run AFTER `etl:cancer-taxonomy` (so the split buckets exist) and BEFORE
 * `etl:cancer-center-disease-assignments`, with the same `ASSIGNMENTS_AS_OF`
 * the ETL run will use. It computes the new assignments in memory with the
 * ETL's own `runAssignments`, so the dry run shows exactly what the ETL will
 * write, and refuses to run if the computed rows still carry `GYN`.
 *
 * Mapping, per GYN decision; S = the member's computed GYN_* codes:
 *   confirmed, S non-empty  -> confirmed on every code in S, snapshot from the new row
 *   confirmed, S empty      -> unresolved: GYN row kept (legacy label still renders);
 *                              resolve with --manual-map=<csv of cwid,code> on a re-run
 *   rejected,  S non-empty  -> rejected on every code in S, ORIGINAL GYN snapshot kept
 *                              (so a sub-code whose evidence grew raises the drift badge)
 *   rejected,  S empty      -> deleted
 * An existing decision on (cwid, new code) wins and is left alone. decidedBy /
 * decidedAt are copied from the GYN row. Each write and delete appends one
 * `disease_assignment_decision` audit row with the operator as actor.
 *
 * Output names people, so it goes to CloudWatch, never to this repo.
 *
 *   ASSIGNMENTS_AS_OF=YYYY-MM-DD npx tsx scripts/backfills/2026-12-12-cancer-disease-gyn-split.ts \
 *     --actor=<cwid> [--dry-run] [--manual-map=/path.csv] [--limit=N]
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { diseaseRowStatus } from "@/lib/cancer-center-disease-publish";
import { parseCsv } from "@/lib/csv";
import { type Assignment, runAssignments } from "@/scripts/cancer-center-disease-assignments";

export const LEGACY_CODE = "GYN";
export const SPLIT_CODES = ["GYN_OVARIAN", "GYN_UTERINE", "GYN_CERVICAL", "GYN_OTHER"];
const CENTER_CODE = "meyer_cancer_center";

export type Decision = {
  cwid: string;
  diseaseCode: string;
  decision: string;
  decidedBy: string;
  decidedAt: Date;
  scoreAtDecision: number | null;
  confidenceAtDecision: string | null;
};

export type SplitWrite = Decision & { skippedExisting: boolean; newConfidence: string | null };
export type SplitPlanItem = {
  gyn: Decision;
  action: "write" | "delete" | "unresolved";
  writes: SplitWrite[];
};

/** Pure: what to do with each GYN decision. `existing` holds `cwid|code` keys of
 *  decisions already on file; `manualMap` resolves confirmed rows with no evidence. */
export function planGynSplit(
  gynDecisions: Decision[],
  newRows: Array<Pick<Assignment, "cwid" | "code" | "score" | "confidence">>,
  existing: Set<string>,
  manualMap: Map<string, string[]> = new Map(),
): SplitPlanItem[] {
  return gynDecisions.map((gyn) => {
    const s = newRows.filter((r) => r.cwid === gyn.cwid && SPLIT_CODES.includes(r.code));
    const write = (code: string, row: (typeof s)[number] | undefined, keepGynSnapshot: boolean): SplitWrite => ({
      ...gyn,
      diseaseCode: code,
      scoreAtDecision: keepGynSnapshot ? gyn.scoreAtDecision : (row?.score ?? null),
      confidenceAtDecision: keepGynSnapshot ? gyn.confidenceAtDecision : (row?.confidence ?? null),
      skippedExisting: existing.has(`${gyn.cwid}|${code}`),
      newConfidence: row?.confidence ?? null,
    });
    if (gyn.decision === "rejected") {
      if (s.length === 0) return { gyn, action: "delete", writes: [] };
      return { gyn, action: "write", writes: s.map((r) => write(r.code, r, true)) };
    }
    if (s.length > 0) return { gyn, action: "write", writes: s.map((r) => write(r.code, r, false)) };
    const mapped = (manualMap.get(gyn.cwid) ?? []).filter((c) => SPLIT_CODES.includes(c));
    if (mapped.length === 0) return { gyn, action: "unresolved", writes: [] };
    return { gyn, action: "write", writes: mapped.map((c) => write(c, undefined, false)) };
  });
}

export function parseManualMap(csv: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of parseCsv(csv)) {
    const cwid = (r.cwid ?? "").trim();
    const code = (r.code ?? "").trim();
    if (!cwid || !code) continue;
    if (!SPLIT_CODES.includes(code)) throw new Error(`--manual-map: ${code} is not a GYN split code`);
    out.set(cwid, [...(out.get(cwid) ?? []), code]);
  }
  return out;
}

function parseArgs(argv: string[]) {
  const val = (k: string) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
  const actor = val("actor");
  if (!actor) throw new Error("--actor=<cwid> is required");
  const limit = val("limit");
  return { dryRun: argv.includes("--dry-run"), actor, manualMap: val("manual-map"), limit: limit ? Number(limit) : Infinity };
}

const csvLine = (xs: unknown[]) =>
  xs.map((x) => (x == null ? "" : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x))).join(",");
function block(title: string, header: string[], rows: unknown[][]) {
  console.log(`\n## ${title} (${rows.length})`);
  console.log(csvLine(header));
  for (const r of rows) console.log(csvLine(r));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const docs = path.join(process.cwd(), "docs");
  const asOf = process.env.ASSIGNMENTS_AS_OF;
  const { rows: newRows } = await runAssignments(
    readFileSync(path.join(docs, "cancer-center-person-rollup.csv"), "utf8"),
    readFileSync(path.join(docs, "cancer-center-specialty-map.csv"), "utf8"),
    asOf,
  );
  if (newRows.some((r) => r.code === LEGACY_CODE) || !newRows.some((r) => SPLIT_CODES.includes(r.code))) {
    throw new Error("computed assignments still carry GYN or no GYN_* code -- run `npm run etl:cancer-taxonomy` first");
  }

  const { db } = await import("@/lib/db");
  const { appendAuditRow } = await import("@/lib/edit/audit");
  const oldRows = await db.write.cancerCenterDiseaseAssignment.findMany();
  const decisions: Decision[] = await db.write.cancerCenterDiseaseDecision.findMany();
  const center = await db.write.center.findUnique({ where: { code: CENTER_CODE }, select: { diseaseAutoPublish: true } });
  const autoPublish = center?.diseaseAutoPublish ?? false;
  const names = new Map(newRows.map((r) => [r.cwid, r.name]));

  const gyn = decisions.filter((d) => d.diseaseCode === LEGACY_CODE).slice(0, opts.limit);
  const existing = new Set(decisions.map((d) => `${d.cwid}|${d.diseaseCode}`));
  const manualMap = opts.manualMap ? parseManualMap(readFileSync(opts.manualMap, "utf8")) : new Map<string, string[]>();
  const plan = planGynSplit(gyn, newRows, existing, manualMap);

  // Decisions as they will stand after the plan is applied.
  const decAfter = new Map(decisions.map((d) => [`${d.cwid}|${d.diseaseCode}`, d]));
  for (const p of plan) {
    if (p.action !== "unresolved") decAfter.delete(`${p.gyn.cwid}|${LEGACY_CODE}`);
    for (const w of p.writes) if (!w.skippedExisting) decAfter.set(`${w.cwid}|${w.diseaseCode}`, w);
  }
  const decBefore = new Map(decisions.map((d) => [`${d.cwid}|${d.diseaseCode}`, d]));
  type Row = { cwid: string; code: string; rank: number; focus: string; confidence: string | null };
  const before: Row[] = oldRows.map((r) => ({ cwid: r.cwid, code: r.diseaseCode, rank: r.rank, focus: r.focus, confidence: r.confidence }));
  const after: Row[] = newRows.map((r) => ({ cwid: r.cwid, code: r.code, rank: r.rank, focus: r.focus, confidence: r.confidence }));
  // Published = (assignment rows ∪ decision-only rows) through the one predicate.
  const published = (rows: Row[], dec: Map<string, Decision>) => {
    const out = new Set<string>();
    const keys = new Set([...rows.map((r) => `${r.cwid}|${r.code}`), ...dec.keys()]);
    const conf = new Map(rows.map((r) => [`${r.cwid}|${r.code}`, r.confidence]));
    for (const k of keys) {
      const c = conf.get(k);
      const d = dec.get(k);
      const status = diseaseRowStatus({ assignment: c ? { confidence: c } : null, decision: d ? { decision: d.decision } : null }, autoPublish);
      if (status === "confirmed" || status === "auto") out.add(k);
    }
    return out;
  };
  const pubBefore = published(before, decBefore);
  const pubAfter = published(after, decAfter);
  const isGyn = (code: string) => code === LEGACY_CODE || SPLIT_CODES.includes(code);
  const primaryOf = (rows: Row[]) => new Map(rows.filter((r) => r.focus === "primary").map((r) => [r.cwid, r.code]));
  const pBefore = primaryOf(before);
  const pAfter = primaryOf(after);
  const cwids = [...new Set([...before, ...after].map((r) => r.cwid))].sort();

  const primaryChanged = cwids.filter((c) => pBefore.get(c) !== pAfter.get(c));
  const gynPubBefore = (c: string) => pubBefore.has(`${c}|${LEGACY_CODE}`);
  const anySplitPubAfter = (c: string) => SPLIT_CODES.some((k) => pubAfter.has(`${c}|${k}`)) || pubAfter.has(`${c}|${LEGACY_CODE}`);
  const publishedGynLost = cwids.filter((c) => gynPubBefore(c) && !anySplitPubAfter(c));
  const autoToPending = cwids.filter((c) => {
    const old = before.find((r) => r.cwid === c && r.code === LEGACY_CODE);
    return old?.confidence === "high" && !decBefore.has(`${c}|${LEGACY_CODE}`) && autoPublish &&
      after.some((r) => r.cwid === c && SPLIT_CODES.includes(r.code)) &&
      !after.some((r) => r.cwid === c && SPLIT_CODES.includes(r.code) && r.confidence === "high");
  });
  const codeSet = (rows: Row[], c: string) =>
    rows.filter((r) => r.cwid === c && !isGyn(r.code)).map((r) => r.code).sort().join(" ");
  const nonGynChanged = cwids.filter((c) => codeSet(before, c) !== codeSet(after, c));

  const writes = plan.flatMap((p) => p.writes.filter((w) => !w.skippedExisting));
  const summary = {
    event: opts.dryRun ? "gyn_split_dry_run" : "gyn_split_apply",
    asOf: asOf ?? new Date().toISOString().slice(0, 10),
    autoPublish,
    gynDecisions: {
      confirmed: gyn.filter((d) => d.decision === "confirmed" && d.confidenceAtDecision != null).length,
      manual: gyn.filter((d) => d.decision === "confirmed" && d.confidenceAtDecision == null).length,
      rejected: gyn.filter((d) => d.decision === "rejected").length,
    },
    writes: {
      confirmed: writes.filter((w) => w.decision === "confirmed").length,
      rejected: writes.filter((w) => w.decision === "rejected").length,
    },
    deletes: plan.filter((p) => p.action !== "unresolved").length,
    unresolvedManual: plan.filter((p) => p.action === "unresolved").length,
    skippedExisting: plan.flatMap((p) => p.writes).filter((w) => w.skippedExisting).length,
    primaryChanged: primaryChanged.length,
    publishedGynLost: publishedGynLost.length,
    autoToPending: autoToPending.length,
    nonGynCodeSetChanged: nonGynChanged.length,
  };
  console.log(JSON.stringify(summary));

  const newRow = (c: string, code: string) => newRows.find((r) => r.cwid === c && r.code === code);
  block("mapping", ["cwid", "name", "old_decision", "old_score", "old_confidence", "action", "new_code", "new_rank", "new_focus", "new_confidence", "skipped_existing"],
    plan.flatMap((p) => {
      const head = [p.gyn.cwid, names.get(p.gyn.cwid) ?? "", p.gyn.decision, p.gyn.scoreAtDecision, p.gyn.confidenceAtDecision, p.action];
      if (p.writes.length === 0) return [[...head, "", "", "", "", ""]];
      return p.writes.map((w) => {
        const r = newRow(w.cwid, w.diseaseCode);
        return [...head, w.diseaseCode, r?.rank, r?.focus, r?.confidence, w.skippedExisting];
      });
    }));
  block("unresolved manual adds", ["cwid", "name", "decided_by", "decided_at", "top_other_codes"],
    plan.filter((p) => p.action === "unresolved").map((p) => [
      p.gyn.cwid, names.get(p.gyn.cwid) ?? "", p.gyn.decidedBy, p.gyn.decidedAt.toISOString().slice(0, 10),
      after.filter((r) => r.cwid === p.gyn.cwid).sort((a, b) => a.rank - b.rank).slice(0, 3).map((r) => r.code).join(" "),
    ]));
  block("primary changed", ["cwid", "name", "old_primary", "new_primary", "old_primary_was_gyn"],
    primaryChanged.map((c) => [c, names.get(c) ?? "", pBefore.get(c), pAfter.get(c), pBefore.get(c) === LEGACY_CODE]));
  block("published GYN lost", ["cwid", "name"], publishedGynLost.map((c) => [c, names.get(c) ?? ""]));
  block("auto -> pending", ["cwid", "name", "new_gyn_rows"], autoToPending.map((c) => [
    c, names.get(c) ?? "", after.filter((r) => r.cwid === c && SPLIT_CODES.includes(r.code)).map((r) => `${r.code}:${r.confidence}`).join(" "),
  ]));
  block("non-GYN code set changed (asOf drift, not the split)", ["cwid", "name", "before", "after"],
    nonGynChanged.map((c) => [c, names.get(c) ?? "", codeSet(before, c), codeSet(after, c)]));
  block("low-confidence confirms (D3)", ["cwid", "name", "code", "new_confidence"],
    writes.filter((w) => w.decision === "confirmed" && w.newConfidence === "low").map((w) => [w.cwid, names.get(w.cwid) ?? "", w.diseaseCode, w.newConfidence]));
  const counts = (rows: Row[], pub: Set<string>, code: string) => [
    rows.filter((r) => r.code === code && r.focus === "primary").length,
    rows.filter((r) => r.code === code).length,
    [...pub].filter((k) => k.endsWith(`|${code}`)).length,
  ];
  block("per-code counts", ["code", "primary_before", "any_before", "published_before", "primary_after", "any_after", "published_after"],
    [...new Set([...before, ...after].map((r) => r.code))].sort().map((code) => [code, ...counts(before, pubBefore, code), ...counts(after, pubAfter, code)]));

  if (opts.dryRun) {
    console.log("\nDry run: nothing written.");
    await db.write.$disconnect();
    return;
  }

  const now = new Date();
  for (const p of plan.filter((x) => x.action !== "unresolved")) {
    await db.write.$transaction(async (tx) => {
      const gynBefore = { diseaseCode: LEGACY_CODE, decision: p.gyn.decision, scoreAtDecision: p.gyn.scoreAtDecision, confidenceAtDecision: p.gyn.confidenceAtDecision };
      const audit = (afterValues: Record<string, unknown> | null) =>
        appendAuditRow(tx, {
          actorCwid: opts.actor, impersonatedCwid: null, targetEntityType: "scholar", targetEntityId: p.gyn.cwid,
          action: "disease_assignment_decision", fieldsChanged: null, beforeValues: gynBefore, afterValues,
          ts: now, requestId: null,
        });
      let wrote = 0;
      for (const w of p.writes) {
        // Re-check inside the tx: a curator may have decided since the plan was read.
        const taken = await tx.cancerCenterDiseaseDecision.findUnique({ where: { cwid_diseaseCode: { cwid: w.cwid, diseaseCode: w.diseaseCode } } });
        if (taken) continue;
        const data = {
          cwid: w.cwid, diseaseCode: w.diseaseCode, decision: w.decision, decidedBy: w.decidedBy, decidedAt: w.decidedAt,
          scoreAtDecision: w.scoreAtDecision, confidenceAtDecision: w.confidenceAtDecision,
        };
        await tx.cancerCenterDiseaseDecision.create({ data });
        await audit({ ...data, decidedAt: data.decidedAt.toISOString(), source: "2026-12 GYN split backfill" });
        wrote++;
      }
      await tx.cancerCenterDiseaseDecision.delete({ where: { cwid_diseaseCode: { cwid: p.gyn.cwid, diseaseCode: LEGACY_CODE } } });
      if (wrote === 0) await audit(null);
    });
  }
  console.log(`\nDone: ${summary.deletes} GYN decisions replaced, ${summary.unresolvedManual} left unresolved.`);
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
