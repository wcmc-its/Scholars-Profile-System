-- Whether an administrator or leader thinks an AI grant match is right. No foreign keys: an answer outlives its grant.

-- CreateTable
CREATE TABLE `grant_match_feedback` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `opportunity_id` VARCHAR(128) NOT NULL,
    `title` TEXT NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `answered_by` VARCHAR(32) NOT NULL,
    `answer` VARCHAR(16) NOT NULL,
    `reason` VARCHAR(24) NULL,
    `note` VARCHAR(500) NULL,
    `mark` TINYINT NULL,
    `close_mark` TINYINT NULL,
    `why` TEXT NULL,
    `model` VARCHAR(128) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `grant_match_feedback_answered_by_idx`(`answered_by`),
    UNIQUE INDEX `grant_match_feedback_opportunity_id_cwid_answered_by_key`(`opportunity_id`, `cwid`, `answered_by`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
