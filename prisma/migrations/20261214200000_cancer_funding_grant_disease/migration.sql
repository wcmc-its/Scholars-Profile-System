-- NCI Table 2a (report 2): the grant's own disease areas (MCC, 12-14), so the
-- disease filter can go by the grant instead of its PI. Drafted by Sonnet
-- (source 'llm'), corrected by a reviewer (source 'human'), with provenance.
-- Additive, all NULL by default.
ALTER TABLE `cancer_center_funding_award`
  ADD COLUMN `disease_codes` JSON NULL AFTER `dt2a_comment_source`,
  ADD COLUMN `disease_primary` VARCHAR(32) NULL AFTER `disease_codes`,
  ADD COLUMN `disease_source` VARCHAR(16) NULL AFTER `disease_primary`,
  ADD COLUMN `disease_codes_ai` JSON NULL AFTER `disease_source`,
  ADD COLUMN `disease_primary_ai` VARCHAR(32) NULL AFTER `disease_codes_ai`,
  ADD COLUMN `disease_rationale` TEXT NULL AFTER `disease_primary_ai`,
  ADD COLUMN `disease_model` VARCHAR(128) NULL AFTER `disease_rationale`,
  ADD COLUMN `disease_prompt_hash` VARCHAR(12) NULL AFTER `disease_model`,
  ADD COLUMN `disease_input_hash` VARCHAR(64) NULL AFTER `disease_prompt_hash`,
  ADD COLUMN `disease_inferred_at` DATETIME(3) NULL AFTER `disease_input_hash`;
