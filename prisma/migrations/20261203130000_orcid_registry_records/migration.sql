-- ORCID registry sweep (etl:orcid-registry) keeps what it finds. Additive DDL
-- only: two new tables that nothing writes until ORCID_REGISTRY_KEEP is on, and
-- two nullable name columns on student_phd_program.

-- CreateTable: one row per swept iD. Upserted per run, never deleted; a record
-- that stops naming the institution keeps its row and last_seen_at stops moving.
-- No email address is stored, only whether the record shows one publicly.
CREATE TABLE `orcid_registry_record` (
    `orcid` VARCHAR(19) NOT NULL,
    `given_names` VARCHAR(255) NULL,
    `family_names` VARCHAR(255) NULL,
    `credit_name` VARCHAR(255) NULL,
    `other_names` JSON NOT NULL,
    `institution_names` JSON NOT NULL,
    `has_public_email` BOOLEAN NOT NULL DEFAULT false,
    `first_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `orcid_registry_record_last_seen_at_idx`(`last_seen_at`),
    PRIMARY KEY (`orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: iD suggestions for people with no active scholar row (alumni,
-- former scholars), whom orcid_candidate (FK to scholar) cannot hold. Full
-- replace per run per source.
CREATE TABLE `person_orcid_candidate` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` VARCHAR(19) NOT NULL,
    `person_kind` VARCHAR(32) NOT NULL,
    `source` VARCHAR(32) NOT NULL,
    `given_agrees` VARCHAR(16) NOT NULL,
    `mentor_copubs` INTEGER NOT NULL DEFAULT 0,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `person_orcid_candidate_orcid_idx`(`orcid`),
    INDEX `person_orcid_candidate_source_idx`(`source`),
    PRIMARY KEY (`cwid`, `orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable: the student's name, from the ou=people entry (the ED student role
-- record carries none). Filled only by a hand-run of
-- `npm run etl:ed:student-programs`, which is in no scheduled state machine;
-- null until then, and for anyone ou=people no longer lists. The name fill is
-- not behind ORCID_REGISTRY_KEEP.
ALTER TABLE `student_phd_program`
    ADD COLUMN `first_name` VARCHAR(64) NULL,
    ADD COLUMN `last_name` VARCHAR(64) NULL;
