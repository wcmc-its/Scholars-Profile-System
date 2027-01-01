-- The mail service's id for a message Scholars itself sent. NULL = a draft opened in the sender's own email.

-- AlterTable
ALTER TABLE `funding_sent` ADD COLUMN `message_id` VARCHAR(128) NULL;
