-- Matcha: briefs are keyed by write-up style (`lib/edit/matcha-purposes.ts`, `briefStyle`).
--
-- A search's purpose names the style its briefs are written in, so one paste can hold one
-- brief per (person, style), and a write-up in one style never overwrites another. Every
-- existing row was drafted in the industry style, which the column default gives it.
--
-- Safe for the image still running during the roll: it writes no style (the default is
-- 'industry') and reads by (paste, person), which matches one row while only that style exists.
-- The new key is created before the old one is dropped, so the table always has one.
--
-- Hand-written: `prisma migrate diff` is unusable in this repo.

-- AlterTable
ALTER TABLE `matcha_brief`
    ADD COLUMN `style` VARCHAR(16) NOT NULL DEFAULT 'industry';

-- CreateIndex
CREATE UNIQUE INDEX `matcha_brief_description_hash_cwid_style_key` ON `matcha_brief`(`description_hash`, `cwid`, `style`);

-- DropIndex
DROP INDEX `matcha_brief_description_hash_cwid_key` ON `matcha_brief`;
