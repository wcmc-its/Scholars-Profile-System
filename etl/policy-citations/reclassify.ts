/**
 * One-off: put the citing documents stored before the 2026-11-29 rules through
 * `classifyCitingDoc` (shape.ts) and fix what it disagrees with:
 *
 *   - workshop and symposium proceedings (PubMed, and Bookshelf issuers other
 *     than the National Academies), and reporting guidelines, are removed with
 *     their links (not a citing document of any counted type);
 *   - AHRQ evidence reviews move from `authority` to `review`, and lose their
 *     issuing body as every non-authority row has none;
 *   - a PubMed document typed both a guideline and a consensus statement moves
 *     from `guideline` to `consensus`;
 *   - a clinical article etl:clinical-citations stored (level `clinical`) that
 *     the same rules leave out (`excludedClinical`: typed at a ranked level,
 *     titled as workshop proceedings or a reporting guideline) is removed with its links, so a document removed above does
 *     not stay counted as a clinical article. The clinical import stores no
 *     new ones (`clinicalDoc`).
 *
 * Then the publication rollups are recomputed with the ETL's own `rollup()`
 * (store.ts), so report 24 and 25, report 27, the Bibliometrics tab, the
 * public badges and the publication modal read the new levels and counts, and
 * `clinical_cite_count` drops by the clinical articles removed.
 *
 * Touches only rows at a ranked level (`POLICY_LEVELS`) from PubMed or
 * Bookshelf, and PubMed rows at `clinical` that the rules leave out. Trials
 * and patents are other imports' and are left alone. Of the tables, only `publication_citing_document` references
 * `citing_document` (FK, ON DELETE CASCADE); no curated table does (none of
 * `CURATED_TABLES`, scripts/backups/export-curated-tables.ts, has a citing
 * document column, and `suppression` / `field_override` have no citing
 * document entity type). It writes `citing_document`,
 * `publication_citing_document` and the rollup columns of `publication`, and
 * nothing else.
 *
 * DRY RUN BY DEFAULT: reads only (SELECTs plus the PubMed type harvest from
 * NCBI), prints the count per rule, the links and papers each rule reaches,
 * and a sample of titles, and writes nothing. `--apply` writes.
 *
 * National Academies meeting records (`isMeetingRecord`, the classifier's
 * "meeting-record") are not this script's: every weekly ETL run deletes them
 * (`pruneMeetingRecords`, index.ts). The dry run lists any still stored on a
 * line of their own, outside its totals, and `--apply` never touches them.
 *
 * The weekly ETL classifies every document it adds with the same rules, and
 * retypes a stored PubMed row the way it always has (now through the rules,
 * so a guideline also typed a consensus statement moves to consensus), but
 * apart from that prune it never removes a stored row or moves one off
 * `authority`: that is this script's, run by hand per env once it is approved.
 *
 * Usage:
 *   npm run etl:policy-citations:reclassify                 # dry run
 *   npm run etl:policy-citations:reclassify -- --sample 25  # more titles per rule
 *   npm run etl:policy-citations:reclassify -- --apply      # write
 */
import { db } from "@/lib/db";
import { reclassify } from "./store";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

reclassify({ apply: process.argv.includes("--apply"), sample: Number(arg("--sample")) || 10 })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.write.$disconnect());
