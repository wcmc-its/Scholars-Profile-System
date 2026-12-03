-- ORCID registry sweep (etl:orcid-registry), DOI search step. Additive DDL only:
-- one new table that nothing writes until ORCID_DOI_SEARCH is on.

-- CreateTable: when each scholar's DOIs were last searched for in the ORCID
-- registry. The step searches a capped number of people per run, least recently
-- searched first, so this is what moves the rest to the front on later runs.
-- No FK: a row for a scholar who has left is never read again and does no harm.
CREATE TABLE `orcid_doi_searched` (
    `cwid` VARCHAR(32) NOT NULL,
    `searched_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`cwid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
