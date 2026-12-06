-- NCI Table 2a (report 2): the DT2A "Comment" column, a short phrase saying why
-- an award under 100% counts only in part. Drafted by Sonnet (source 'llm'),
-- edited by a reviewer (source 'human'). Additive, both NULL by default.
ALTER TABLE `cancer_center_funding_award`
  ADD COLUMN `dt2a_comment` VARCHAR(60) NULL AFTER `is_nce`,
  ADD COLUMN `dt2a_comment_source` VARCHAR(16) NULL AFTER `dt2a_comment`;
