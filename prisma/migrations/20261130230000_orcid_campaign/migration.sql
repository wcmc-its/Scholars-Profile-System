-- ORCID invitation emails (etl:orcid-campaign). Additive DDL only: two new
-- tables that nothing writes until ORCID_CAMPAIGN_SEND is on.

-- CreateTable
CREATE TABLE `orcid_campaign_send` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `cwid` VARCHAR(32) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `variant` VARCHAR(16) NOT NULL,
    `sent_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `ses_message_id` VARCHAR(128) NOT NULL,

    UNIQUE INDEX `orcid_campaign_send_cwid_kind_key`(`cwid`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `orcid_campaign_optout` (
    `cwid` VARCHAR(32) NOT NULL,
    `opted_out_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
