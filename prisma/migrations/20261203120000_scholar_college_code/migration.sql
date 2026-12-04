-- Cornell's Workday college code for a Cornell Ithaca scholar row ("CVM", "EN",
-- "TECH"), written by etl/ithaca-roster. Null on every WCM row. Additive.
ALTER TABLE `scholar` ADD COLUMN `college_code` VARCHAR(16) NULL;
