-- What AI calls cost, so grant matching can keep to a monthly limit. Additive DDL only.

-- CreateTable
CREATE TABLE `ai_spend` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `feature` VARCHAR(32) NOT NULL,
    `step` VARCHAR(32) NOT NULL,
    `model` VARCHAR(128) NOT NULL,
    `input_tokens` INTEGER NOT NULL,
    `cache_read_tokens` INTEGER NOT NULL,
    `cache_write_tokens` INTEGER NOT NULL,
    `output_tokens` INTEGER NOT NULL,
    `usd` DECIMAL(10, 6) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ai_spend_feature_created_at_idx`(`feature`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

