-- Report 29 (Year in review): one row per NIH award fiscal year (RePORTER
-- appl_id) with its dollars, written by etl/reporter-grants. Additive.
CREATE TABLE `nih_award_year` (
    `appl_id` INTEGER NOT NULL,
    `core_project_num` VARCHAR(64) NULL,
    `project_num` VARCHAR(64) NULL,
    `fiscal_year` INTEGER NULL,
    `award_amount` INTEGER NULL,
    `award_type` VARCHAR(8) NULL,
    `activity_code` VARCHAR(8) NULL,
    `award_notice_date` DATE NULL,
    `org_name` VARCHAR(255) NULL,
    `is_wcm` BOOLEAN NOT NULL,
    `pi_profile_ids` JSON NOT NULL,
    `title` TEXT NULL,
    `refreshed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `nih_award_year_fiscal_year_is_wcm_idx`(`fiscal_year`, `is_wcm`),
    PRIMARY KEY (`appl_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
