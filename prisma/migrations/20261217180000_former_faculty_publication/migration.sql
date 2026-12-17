-- Papers of full-time and part-time faculty with no active profile, for unit
-- reports that count the faculty of the time. Not in `publication_author`, so no
-- public page can reach them.
CREATE TABLE `former_faculty_publication` (
    `cwid` VARCHAR(32) NOT NULL,
    `pmid` VARCHAR(32) NOT NULL,
    `year` INTEGER NOT NULL,
    `title` TEXT NOT NULL,
    `journal` VARCHAR(512) NULL,
    `journal_abbrev` VARCHAR(255) NULL,
    `publication_type` VARCHAR(128) NULL,

    PRIMARY KEY (`cwid`, `pmid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
