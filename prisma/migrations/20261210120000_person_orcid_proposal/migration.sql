-- RPM byline ORCID -> Not in Scholars (ORCID_RPM_PROPOSAL): a mirror of
-- reciterdb `rpm_orcid_proposal`, the (cwid, orcid) pairs a Publication Manager
-- curator sent to Scholars. Full replace each night by etl/orcid-candidates.
-- The subject_* columns are RPM's snapshot of the person when Send was clicked.
-- Never shown on a public page.
CREATE TABLE `person_orcid_proposal` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` CHAR(19) NOT NULL,
    `pmid` BIGINT NULL,
    `subject_name` VARCHAR(255) NULL,
    `subject_title` VARCHAR(255) NULL,
    `subject_department` VARCHAR(255) NULL,
    `proposed_by` VARCHAR(64) NOT NULL,
    `proposed_at` DATETIME(3) NOT NULL,

    INDEX `person_orcid_proposal_orcid_idx`(`orcid`),
    PRIMARY KEY (`cwid`, `orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
