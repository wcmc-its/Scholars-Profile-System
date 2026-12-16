-- Every WCM academic appointment, current and past, that ran into 2020 or
-- later (etl/ed/wcm-appointments.ts, nightly full replace). Includes people who
-- have left, so no FK to scholar.

CREATE TABLE `wcm_appointment` (
    `sor_id` VARCHAR(64) NOT NULL,
    `cwid` VARCHAR(32) NOT NULL,
    `given_name` VARCHAR(255) NULL,
    `surname` VARCHAR(255) NULL,
    `title` VARCHAR(255) NOT NULL,
    `person_type` VARCHAR(32) NOT NULL,
    `dept_code` VARCHAR(64) NULL,
    `div_code` VARCHAR(64) NULL,
    `start_date` DATE NULL,
    `end_date` DATE NULL,
    `is_current` BOOLEAN NOT NULL,
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `wcm_appointment_cwid_idx`(`cwid`),
    INDEX `wcm_appointment_dept_code_idx`(`dept_code`),
    INDEX `wcm_appointment_div_code_idx`(`div_code`),
    PRIMARY KEY (`sor_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
