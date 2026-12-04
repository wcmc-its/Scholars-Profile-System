-- ORCID queue, Confirmed view (rechecking iDs already on file). Additive DDL only.
--
-- scholar: when the iD on file was last rechecked ("Still correct"), and by whom.
-- Both are cleared by every write that changes or removes `orcid`.
--
-- orcid_candidate_evidence: `on_file` marks a row scored for the iD on file
-- (etl:orcid-evidence with ORCID_EVIDENCE_ON_FILE on). It defaults to false, so
-- every existing row stays an open candidate and every reader that filters on
-- false sees what it saw before. `changed_at` is when the facts a recheck reads
-- last differed from the previous run; NULL until that flag is on.

-- AlterTable
ALTER TABLE `scholar`
    ADD COLUMN `orcid_rechecked_at` DATETIME(3) NULL,
    ADD COLUMN `orcid_rechecked_by` VARCHAR(32) NULL;

-- AlterTable
ALTER TABLE `orcid_candidate_evidence`
    ADD COLUMN `on_file` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `changed_at` DATETIME(3) NULL;
