-- Matcha: the purpose a saved search was run for (`lib/edit/matcha-purposes.ts`).
--
-- NULL means the search predates purposes and reads as "industry", which is what every
-- search was. A purpose changes who is shown and how a person is written up, never the
-- ranking, so the stored `result` is valid under any purpose and needs no rewrite.

-- AlterTable
ALTER TABLE `sponsor_match_submission`
    ADD COLUMN `purpose` VARCHAR(16) NULL;
