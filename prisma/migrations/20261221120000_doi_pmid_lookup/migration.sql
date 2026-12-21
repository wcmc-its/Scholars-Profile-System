-- DOI → PMID answers kept between weekly etl:orcid-evidence runs, so the run
-- asks NCBI only about DOIs it has not seen (it re-asked ~146,000 every week).
-- Additive; holds only public identifiers.

-- CreateTable
CREATE TABLE `doi_pmid_lookup` (
    `doi` VARCHAR(255) NOT NULL,
    `pmid` VARCHAR(16) NULL,
    `checked_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`doi`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
