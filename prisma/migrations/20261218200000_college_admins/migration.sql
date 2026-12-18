-- College administrators: an owner/curator of unit_admin(college, <Cornell
-- college code>) sees and decides ORCID iDs for that college's Cornell Ithaca
-- people (plan 2026-12-16, Step 2). Additive: `college` appended to the
-- EntityType enum on every column that carries it, keeping ordinals.

-- AlterTable
ALTER TABLE `unit_admin` MODIFY `entity_type` ENUM('scholar', 'publication', 'grant', 'education', 'appointment', 'department', 'division', 'center', 'mentee', 'core', 'dataset_deposit', 'institution', 'college') NOT NULL;

-- AlterTable
ALTER TABLE `field_override` MODIFY `entity_type` ENUM('scholar', 'publication', 'grant', 'education', 'appointment', 'department', 'division', 'center', 'mentee', 'core', 'dataset_deposit', 'institution', 'college') NOT NULL;

-- AlterTable
ALTER TABLE `suppression` MODIFY `entity_type` ENUM('scholar', 'publication', 'grant', 'education', 'appointment', 'department', 'division', 'center', 'mentee', 'core', 'dataset_deposit', 'institution', 'college') NOT NULL;

-- AlterTable
ALTER TABLE `method_service` MODIFY `entity_type` ENUM('scholar', 'publication', 'grant', 'education', 'appointment', 'department', 'division', 'center', 'mentee', 'core', 'dataset_deposit', 'institution', 'college') NOT NULL;
