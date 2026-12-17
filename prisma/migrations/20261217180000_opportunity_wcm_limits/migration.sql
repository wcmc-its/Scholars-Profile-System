-- WCM's own rules for a limited submission, read from the funding emails by ReciterAI.
-- Nullable: most grants have none. Shown only to signed-in WCM people.
ALTER TABLE `opportunity`
    ADD COLUMN `wcm_internal_deadline` DATE NULL,
    ADD COLUMN `wcm_sponsor_deadline` DATE NULL,
    ADD COLUMN `wcm_application_limit` TEXT NULL,
    ADD COLUMN `wcm_shared_with_ithaca` BOOLEAN NULL;
