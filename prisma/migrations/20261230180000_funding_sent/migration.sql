-- Grants a unit's administrator or leader sent to one of their faculty, from /edit/funding-insights.

-- CreateTable
CREATE TABLE `funding_sent` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `opportunity_id` VARCHAR(128) NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `sent_by` VARCHAR(32) NOT NULL,
    `sent_at` DATETIME(3) NOT NULL,

    INDEX `funding_sent_cwid_idx`(`cwid`),
    INDEX `funding_sent_sent_at_idx`(`sent_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
