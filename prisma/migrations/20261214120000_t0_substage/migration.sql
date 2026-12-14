-- ReCiterAI T0 substage labels on a publication (IMPACT# record) and a grant
-- text (AREASIGNAL# record), items staged T0 or T1 only: does the work include
-- experiments in living animals, and does it test a treatment. Confidence is
-- high / medium / low. Additive and nullable; NULL means not labelled, never
-- "no". INTERNAL ONLY: lib/db.ts leaves these columns out of every Prisma read
-- unless a query asks for them by name.
ALTER TABLE `publication` ADD COLUMN `in_vivo` BOOLEAN NULL;
ALTER TABLE `publication` ADD COLUMN `therapeutic_intervention` BOOLEAN NULL;
ALTER TABLE `publication` ADD COLUMN `substage_confidence` VARCHAR(8) NULL;
ALTER TABLE `area_signal_text` ADD COLUMN `in_vivo` BOOLEAN NULL;
ALTER TABLE `area_signal_text` ADD COLUMN `therapeutic_intervention` BOOLEAN NULL;
ALTER TABLE `area_signal_text` ADD COLUMN `substage_confidence` VARCHAR(8) NULL;
