-- Report 30 (Cancer clinical trials), step 2: tables for the cancer center
-- hand files, loaded by etl/cancer-trials/import.ts. Additive only. No link to
-- clinical_trial, which the weekly trials step deletes and rebuilds.


-- CreateTable
CREATE TABLE `trial_data_load` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `kind` VARCHAR(32) NOT NULL,
    `file_names` TEXT NOT NULL,
    `data_date` DATE NOT NULL,
    `filters` TEXT NULL,
    `loaded_by` VARCHAR(64) NOT NULL,
    `loaded_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `protocol_rows` INTEGER NOT NULL,
    `accrual_rows` INTEGER NOT NULL,

    INDEX `trial_data_load_kind_loaded_at_idx`(`kind`, `loaded_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `trial_protocol` (
    `protocol_number` VARCHAR(64) NOT NULL,
    `load_id` INTEGER NOT NULL,
    `nct_id` VARCHAR(32) NULL,
    `title` TEXT NULL,
    `short_title` VARCHAR(512) NULL,
    `protocol_type` VARCHAR(64) NULL,
    `dt4_report_type` VARCHAR(64) NULL,
    `phase` VARCHAR(64) NULL,
    `primary_disease_team` VARCHAR(128) NULL,
    `department` VARCHAR(255) NULL,
    `division` VARCHAR(255) NULL,
    `pi_name` VARCHAR(255) NULL,
    `pi_cwid` VARCHAR(32) NULL,
    `sponsor` VARCHAR(512) NULL,
    `dt4_sponsor_type` VARCHAR(64) NULL,
    `network_group` VARCHAR(64) NULL,
    `status` VARCHAR(64) NULL,
    `status_date` DATE NULL,
    `status_wcm` VARCHAR(64) NULL,
    `status_brooklyn` VARCHAR(64) NULL,
    `status_queens` VARCHAR(64) NULL,
    `first_open_date` DATE NULL,
    `closed_date` DATE NULL,
    `target_accrual` INTEGER NULL,
    `accrual_goal_lower` INTEGER NULL,
    `multi_site` BOOLEAN NULL,
    `accrual_12m` INTEGER NULL,
    `accrual_6m` INTEGER NULL,
    `accrual_1m` INTEGER NULL,
    `accrual_total` INTEGER NULL,

    INDEX `trial_protocol_pi_cwid_idx`(`pi_cwid`),
    INDEX `trial_protocol_load_id_idx`(`load_id`),
    PRIMARY KEY (`protocol_number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `trial_accrual_count` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `load_id` INTEGER NOT NULL,
    `protocol_number` VARCHAR(64) NULL,
    `physician_cwid` VARCHAR(32) NULL,
    `physician_name` VARCHAR(255) NULL,
    `campus` VARCHAR(64) NULL,
    `subject_disease_team` VARCHAR(128) NULL,
    `year` INTEGER NOT NULL,
    `month` INTEGER NULL,
    `subjects` INTEGER NOT NULL,

    INDEX `trial_accrual_count_load_id_idx`(`load_id`),
    INDEX `trial_accrual_count_physician_cwid_idx`(`physician_cwid`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `trial_protocol` ADD CONSTRAINT `trial_protocol_load_id_fkey` FOREIGN KEY (`load_id`) REFERENCES `trial_data_load`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `trial_accrual_count` ADD CONSTRAINT `trial_accrual_count_load_id_fkey` FOREIGN KEY (`load_id`) REFERENCES `trial_data_load`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

