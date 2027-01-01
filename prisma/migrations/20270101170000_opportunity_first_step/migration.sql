-- What a grant is about in a few words, and what is due first, read from the funder's page by ReciterAI.

-- AlterTable
ALTER TABLE `opportunity` ADD COLUMN `due_step_name` VARCHAR(40) NULL,
    ADD COLUMN `due_step_required` BOOLEAN NULL,
    ADD COLUMN `due_time` VARCHAR(20) NULL,
    ADD COLUMN `subject` VARCHAR(60) NULL;
