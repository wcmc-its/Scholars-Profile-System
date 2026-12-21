-- Matcha feedback: a user's own answers about the people a search returned and
-- about the search itself (`app/api/edit/matcha/feedback/route.ts`). Private to
-- the user who gave them; no audit rows.
--
-- `matcha_feedback_mark` and `matcha_feedback_search` are keyed on the paste's
-- `description_hash` (the same digest as `sponsor_match_submission` and
-- `matcha_brief`, no FK for the same reason) plus the purpose and the marker.
-- `purpose` is NOT NULL: a search stored before purposes reads as "industry",
-- and a NULL would not be unique in the key.
--
-- `matcha_feedback_participant` lists the people enrolled in the feedback study.
-- Rows are added by hand, never from the repo.
--
-- `sponsor_match_submission.deleted_at`: an enrolled participant's deleted
-- search is hidden, not erased. NULL on every existing row. Additive.

-- CreateTable
CREATE TABLE `matcha_feedback_mark` (
    `id` VARCHAR(64) NOT NULL,
    `description_hash` VARCHAR(64) NOT NULL,
    `purpose` VARCHAR(16) NOT NULL,
    `marked_by` VARCHAR(32) NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `verdict` VARCHAR(8) NOT NULL,
    `reason` VARCHAR(16) NULL,
    `familiarity` VARCHAR(16) NULL,
    `note` VARCHAR(300) NULL,
    `submission_id` VARCHAR(64) NOT NULL,
    `fit_position` INTEGER NOT NULL,
    `tier_shown` VARCHAR(32) NOT NULL,
    `weights` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `matcha_feedback_mark_description_hash_purpose_marked_by_cwid_key`(`description_hash`, `purpose`, `marked_by`, `cwid`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `matcha_feedback_search` (
    `id` VARCHAR(64) NOT NULL,
    `description_hash` VARCHAR(64) NOT NULL,
    `purpose` VARCHAR(16) NOT NULL,
    `marked_by` VARCHAR(32) NOT NULL,
    `verdict` VARCHAR(8) NULL,
    `verdict_at` DATETIME(3) NULL,
    `real_request` BOOLEAN NULL,
    `missing` JSON NOT NULL,
    `comment` VARCHAR(500) NULL,
    `submission_id` VARCHAR(64) NOT NULL,
    `top10_shown` JSON NOT NULL,
    `weights` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `matcha_feedback_search_description_hash_purpose_marked_by_key`(`description_hash`, `purpose`, `marked_by`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `matcha_feedback_participant` (
    `cwid` VARCHAR(32) NOT NULL,
    `study_id` VARCHAR(32) NOT NULL,
    `enrolled_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `withdrawn_at` DATETIME(3) NULL,

    UNIQUE INDEX `matcha_feedback_participant_study_id_key`(`study_id`),
    PRIMARY KEY (`cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `sponsor_match_submission`
    ADD COLUMN `deleted_at` DATETIME(3) NULL;
