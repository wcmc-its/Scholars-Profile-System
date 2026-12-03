-- COI office dashboard speed: index the company key.
--
-- Every company view on /edit/coi (Companies tab, company page, Suggestions,
-- Follow-through, the exports) groups and filters candidates by the company
-- key COALESCE(canonical_entity, normalized_entity). No index can serve that
-- expression, so each read of one company, or of a page of companies, read
-- every open row (~300k on staging) and computed the key per row.
--
-- `company_key` is that expression as a STORED generated column, under the
-- same collation as the two columns it comes from (utf8mb4_unicode_ci, case-
-- and accent-insensitive), so grouping and comparing on it is exactly what
-- grouping and comparing on the expression was. The database keeps it in step
-- with every write: no ETL change, no backfill.
--
-- It is `@ignore` in prisma/schema.prisma (as `field_override.slug_guard`):
-- absent from the Prisma client, so application code can never write it (the
-- database would reject the write). Only the raw COI office queries read it.
--
-- Index (company_key, status, tier, cwid): one company, or a list of them, is
-- a range read (company page, the Companies tab's page detail, Suggestions
-- filtered to one company), and the per-company aggregate over every open row
-- reads the index alone, already in key order, without touching the rows.
--
-- Index (opened_at, first_seen_at): the Follow-through "Reopened" list,
-- `opened_at > first_seen_at + INTERVAL 1 HOUR`, compares two columns, which
-- no index answers as a range; with both in one index the test runs on index
-- entries and only the few reopened rows are read (the query forces it).
--
-- Adding a STORED column rebuilds the table (ALGORITHM=COPY; writes wait).
-- ~350k rows on staging: seconds. Applied by the normal `prisma migrate
-- deploy` (sps-migrate task); no other deploy step.

ALTER TABLE `coi_gap_candidate`
  ADD COLUMN `company_key` VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    GENERATED ALWAYS AS (COALESCE(`canonical_entity`, `normalized_entity`)) STORED;

CREATE INDEX `coi_gap_candidate_company_key_status_tier_cwid_idx`
  ON `coi_gap_candidate`(`company_key`, `status`, `tier`, `cwid`);

CREATE INDEX `coi_gap_candidate_opened_at_first_seen_at_idx`
  ON `coi_gap_candidate`(`opened_at`, `first_seen_at`);
