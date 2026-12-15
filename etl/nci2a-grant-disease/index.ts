/**
 * Nightly: each NCI Table 2A award's own disease areas (report 2), on the
 * center's latest cycle. The work is `scripts/backfills/2026-12-14-nci-2a-grant-disease.ts`;
 * it skips every row whose prompt and input are unchanged, so a quiet night
 * makes no model calls. A new InfoEd cycle, a row moved off 0%, or changed
 * grant text is classified the next night. Rows written = rowsProcessed.
 */
import { disconnect } from "@/lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { main } from "@/scripts/backfills/2026-12-14-nci-2a-grant-disease";

if (process.env.NODE_ENV !== "test") {
  withEtlRun("Nci2aGrantDisease", main)
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(disconnect);
}
