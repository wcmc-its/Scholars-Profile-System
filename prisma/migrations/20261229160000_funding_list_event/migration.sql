-- Who uses the funding list (/edit/funding), and the day we first held each grant.

-- CreateTable
CREATE TABLE `funding_list_event` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `actor_cwid` VARCHAR(32) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `opportunity_id` VARCHAR(128) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `funding_list_event_created_at_idx`(`created_at`),
    INDEX `funding_list_event_opportunity_id_idx`(`opportunity_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `opportunity` ADD COLUMN `first_seen` DATE NULL;

-- `ingested_at` is the save date everywhere but Grants.gov, where it is renewed nightly (those rows
-- are filled by scripts/backfills/2026-12-29-opportunity-first-seen.ts). 1970 means "not known".
UPDATE `opportunity`
SET `first_seen` = DATE(`ingested_at`)
WHERE `source` <> 'grants_gov' AND `ingested_at` >= '1971-01-01';
