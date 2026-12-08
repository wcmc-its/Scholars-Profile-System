-- ORCID iDs step 7 (ORCID_NOT_IN_SCHOLARS_DECIDE): a home for the iD of a
-- person with no scholar row (an alum, a former scholar), confirmed by a
-- librarian on the Not in Scholars list. One iD per person, one person per iD.
-- Never shown on a public page and never pushed to WCM Identity.
CREATE TABLE `person_orcid` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` VARCHAR(19) NOT NULL,
    `confirmed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `confirmed_by` VARCHAR(32) NOT NULL,
    `method` VARCHAR(16) NOT NULL,

    UNIQUE INDEX `person_orcid_orcid_key`(`orcid`),
    PRIMARY KEY (`cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- "Not them" for the same people: `orcid_dismissal` has a foreign key to
-- `scholar`, so it cannot hold these.
CREATE TABLE `person_orcid_dismissal` (
    `cwid` VARCHAR(32) NOT NULL,
    `orcid` VARCHAR(19) NOT NULL,
    `dismissed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `dismissed_by` VARCHAR(32) NOT NULL,
    `reason` VARCHAR(32) NOT NULL,

    PRIMARY KEY (`cwid`, `orcid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
