-- "Not the same person" on report 22 (cross-campus duplicates). Its own table:
-- `scholar_identity_link` is replaced every week. No foreign key, so a decision
-- outlives the scholar row. Additive.

-- CreateTable
CREATE TABLE `identity_link_dismissal` (
    `cwid` VARCHAR(32) NOT NULL,
    `netid` VARCHAR(32) NOT NULL,
    `band` VARCHAR(16) NOT NULL,
    `note` VARCHAR(500) NULL,
    `dismissed_by` VARCHAR(32) NOT NULL,
    `dismissed_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`cwid`, `netid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
