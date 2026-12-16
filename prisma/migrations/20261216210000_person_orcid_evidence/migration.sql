-- ORCID queue, former people and alumni: how strong each suggested pair is, and
-- the pairs whose ORCID name fits several people (listed only once settled).
CREATE TABLE `person_orcid_evidence` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` VARCHAR(19) NOT NULL,
    `band` VARCHAR(16) NOT NULL,
    `shared` INTEGER NOT NULL,
    `detail` JSON NOT NULL,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `person_orcid_evidence_orcid_idx`(`orcid`),
    PRIMARY KEY (`cwid`, `orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `person_orcid_tie` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` VARCHAR(19) NOT NULL,
    `person_kind` VARCHAR(32) NOT NULL,
    `given_agrees` VARCHAR(16) NOT NULL,
    `computed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`cwid`, `orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
