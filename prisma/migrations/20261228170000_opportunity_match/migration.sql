-- Grant matching: what each grant says, who fits it, and when each person was last read
-- against the live grants. Additive DDL only.

-- CreateTable
CREATE TABLE `opportunity_reading` (
    `opportunity_id` VARCHAR(128) NOT NULL,
    `text_hash` CHAR(64) NOT NULL,
    `about` TEXT NOT NULL,
    `who` TEXT NOT NULL,
    `terms` JSON NOT NULL,
    `any_field` BOOLEAN NOT NULL,
    `eligibility` JSON NOT NULL,
    `model` VARCHAR(128) NOT NULL,
    `read_at` DATETIME(3) NOT NULL,
    `roster_hash` CHAR(64) NULL,
    `roster_read_at` DATETIME(3) NULL,

    PRIMARY KEY (`opportunity_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `opportunity_match` (
    `opportunity_id` VARCHAR(128) NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `mark` TINYINT NULL,
    `place` INTEGER NULL,
    `model` VARCHAR(128) NULL,
    `marked_at` DATETIME(3) NULL,
    `close_mark` TINYINT NULL,
    `close_why` TEXT NULL,
    `close_note` TEXT NULL,
    `close_model` VARCHAR(128) NULL,
    `close_read_at` DATETIME(3) NULL,

    INDEX `opportunity_match_cwid_idx`(`cwid`),
    PRIMARY KEY (`opportunity_id`, `cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `opportunity_match_person` (
    `cwid` VARCHAR(32) NOT NULL,
    `profile_hash` CHAR(64) NOT NULL,
    `read_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `opportunity_reading` ADD CONSTRAINT `opportunity_reading_opportunity_id_fkey` FOREIGN KEY (`opportunity_id`) REFERENCES `opportunity`(`opportunity_id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `opportunity_match` ADD CONSTRAINT `opportunity_match_opportunity_id_fkey` FOREIGN KEY (`opportunity_id`) REFERENCES `opportunity`(`opportunity_id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `opportunity_match` ADD CONSTRAINT `opportunity_match_cwid_fkey` FOREIGN KEY (`cwid`) REFERENCES `scholar`(`cwid`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `opportunity_match_person` ADD CONSTRAINT `opportunity_match_person_cwid_fkey` FOREIGN KEY (`cwid`) REFERENCES `scholar`(`cwid`) ON DELETE CASCADE ON UPDATE CASCADE;

