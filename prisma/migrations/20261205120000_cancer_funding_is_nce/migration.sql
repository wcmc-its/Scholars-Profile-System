-- NCI Table 2a (report 2): the award is in a no-cost extension. Seeded from
-- MCC's EVAL export (`#NCE` on the sponsor number) and toggled by a reviewer.
-- The DT2A export lists an NCE award at $0 with "(NCE)" after the number.
-- Additive, defaults to false.
ALTER TABLE `cancer_center_funding_award`
  ADD COLUMN `is_nce` BOOLEAN NOT NULL DEFAULT FALSE AFTER `trainee_slots`;
