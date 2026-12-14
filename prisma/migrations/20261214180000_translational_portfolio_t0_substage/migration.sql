-- Report 26's nightly row set carries the publication's T0 substage labels
-- (does the work include experiments in living animals, does it test a
-- treatment), copied as they are from `publication` by
-- etl:translational-portfolio. Additive and nullable; NULL means not labelled,
-- never "no". INTERNAL ONLY, as on `publication`.
ALTER TABLE `translational_portfolio_author_pub` ADD COLUMN `in_vivo` BOOLEAN NULL;
ALTER TABLE `translational_portfolio_author_pub` ADD COLUMN `therapeutic_intervention` BOOLEAN NULL;
