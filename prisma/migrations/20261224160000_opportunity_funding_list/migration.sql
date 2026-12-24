-- For the signed-in funding list (/edit/funding): what the deadline is, when the funder's page
-- last confirmed the grant, and ReciterAI's "is this biomedical" verdict. All nullable.
ALTER TABLE `opportunity`
    ADD COLUMN `due_date_kind` VARCHAR(32) NULL,
    ADD COLUMN `last_confirmed` DATE NULL,
    ADD COLUMN `is_biomedical_relevant` BOOLEAN NULL;
