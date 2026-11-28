-- Report 26's (publication, research area) pairs: the distinct
-- publication_topic (pmid, parent_topic_id) pairs at or over the area score
-- floor, for the publications in translational_portfolio_author_pub. Rebuilt
-- in the same transaction as that table by etl:translational-portfolio. No
-- foreign keys, like translational_portfolio_author_pub. Empty until the next
-- fill. Nothing reads it yet.

-- CreateTable
CREATE TABLE `translational_portfolio_pub_area` (
    `pmid` VARCHAR(32) NOT NULL,
    `area` VARCHAR(128) NOT NULL,

    PRIMARY KEY (`pmid`, `area`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
