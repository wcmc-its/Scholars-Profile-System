-- Grants led by full-time and part-time faculty with no active profile, and those
-- people's NIH RePORTER ids, for unit reports that count the faculty of the time.
-- Not in `grant` or `person_nih_profile`, so no public page can reach them.
CREATE TABLE `former_faculty_grant` (
    `external_id` VARCHAR(128) NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `role` VARCHAR(64) NOT NULL,
    `title` TEXT NOT NULL,
    `award_number` VARCHAR(128) NULL,
    `sponsor` VARCHAR(255) NOT NULL,
    `start_date` DATE NOT NULL,
    `end_date` DATE NOT NULL,

    INDEX `former_faculty_grant_cwid_idx`(`cwid`),
    PRIMARY KEY (`external_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `former_faculty_nih_profile` (
    `cwid` VARCHAR(32) NOT NULL,
    `nih_profile_id` INTEGER NOT NULL,

    PRIMARY KEY (`cwid`, `nih_profile_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
