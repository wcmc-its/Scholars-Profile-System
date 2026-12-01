-- COI office dashboard (PR 2): store what the dashboard needs on each COI-gap
-- candidate. The pipeline already computes these; until now they were dropped.
--
--   canonical_entity          canonicalizeSponsor(entity): the company rollup key.
--   nearest_disclosed_entity  the scholar's closest disclosed entity, and
--   nearest_disclosed_score   its fuzzy score: why the suggestion is undisclosed.
--   opened_at                 when the row last became 'new' (insert or reopen).
--                             first_seen_at keeps its meaning.
--   resolved_by_disclosure    set when the recompute resolves the row: true when
--                             the entity now matches a disclosure, else false.
--
-- All nullable and additive. Applied by the normal `prisma migrate deploy`
-- (sps-migrate task); no other deploy step.
--
-- BACKFILL:
--   * opened_at = first_seen_at for every non-resolved row ('new',
--     'acknowledged', 'dismissed'), below. Acknowledged/dismissed rows are
--     included because the /edit restore route moves them back to 'new' without
--     touching opened_at; a NULL there would drop a restored row out of the
--     (status, opened_at) age sort and the "Ignored" follow-through query.
--     Resolved rows stay NULL; the ETL stamps opened_at if one reopens. A row
--     that was resolved and reopened before this migration gets its first open
--     time, not its reopen time (that history wasn't recorded).
--   * canonical_entity / nearest_disclosed_* are filled by the next FULL
--     recompute, which re-upserts every surviving gap:
--         npm run etl:coi-gap -- --full
--     (the incremental run only reaches scholars whose inputs changed or who
--     have an open gap). Run it on staging, then prod, after the ETL image with
--     this change is deployed (Sps-Etl).
--   * resolved_by_disclosure stays null on rows resolved before this migration;
--     the cause of those past resolutions is unknown.

-- AlterTable
ALTER TABLE `coi_gap_candidate` ADD COLUMN `canonical_entity` VARCHAR(512) NULL,
    ADD COLUMN `nearest_disclosed_entity` VARCHAR(512) NULL,
    ADD COLUMN `nearest_disclosed_score` DECIMAL(4, 3) NULL,
    ADD COLUMN `opened_at` DATETIME(3) NULL,
    ADD COLUMN `resolved_by_disclosure` BOOLEAN NULL;

-- CreateIndex
CREATE INDEX `coi_gap_candidate_status_tier_idx` ON `coi_gap_candidate`(`status`, `tier`);

-- CreateIndex
CREATE INDEX `coi_gap_candidate_canonical_entity_idx` ON `coi_gap_candidate`(`canonical_entity`);

-- CreateIndex
CREATE INDEX `coi_gap_candidate_status_opened_at_idx` ON `coi_gap_candidate`(`status`, `opened_at`);

-- Backfill opened_at for every non-resolved row.
UPDATE `coi_gap_candidate` SET `opened_at` = `first_seen_at` WHERE `status` IN ('new', 'acknowledged', 'dismissed') AND `opened_at` IS NULL;
