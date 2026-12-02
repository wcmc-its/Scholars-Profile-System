/**
 * Org units LDAP returns as a scholar's level1 unit that are NOT academic
 * departments. They never appear on a public surface, and the title ladder
 * never treats a "chair" of one as a department chair.
 *
 * Most have no Department row at all: the ED ETL gives their members no
 * department and prunes the empty row. The exception is
 * `STUDENT_PROGRAM_DEPT_NAMES`: those keep a Department row (and a Division row
 * per program) that their doctoral students point at, so program staff can be
 * granted edit access through the ordinary unit-admin path. Those rows exist
 * for access control only, so every PUBLIC read of the department / division
 * tables applies the `PUBLIC_*_WHERE` fragments below (or the equivalent name
 * check); the internal /edit surfaces read them unfiltered.
 *
 * Import-free on purpose: read by the ETL and by server code alike.
 */
export const NON_ACADEMIC_DEPT_NAMES: ReadonlySet<string> = new Set([
  "Information Technologies and Services",
  "Administration & Finance",
  "Graduate School",
  "Weill Cornell Graduate School",
  "MD-PhD Program",
  "Medical Education",
  "WCMC QATAR",
]);

/** The non-academic units whose enrolled PhD and MD students DO get dept/div
 *  codes: ED's level1 for PhD, MD-PhD, New York MD and Qatar MD students. Must
 *  be a subset of `NON_ACADEMIC_DEPT_NAMES`. */
export const STUDENT_PROGRAM_DEPT_NAMES: ReadonlySet<string> = new Set([
  "Graduate School",
  "MD-PhD Program",
  "Medical Education",
  "WCMC QATAR",
]);

/** A student's catch-all level2 under a program unit: not a program, so it
 *  never becomes a Division. */
export const STUDENT_PROGRAM_CATCH_ALL_DIV_NAMES: ReadonlySet<string> = new Set([
  "Students",
  "Non-Degree Seeking",
]);

/** Prisma `where` for a public read of `department`. */
export const PUBLIC_DEPARTMENT_WHERE = { name: { notIn: [...NON_ACADEMIC_DEPT_NAMES] } };

/** Prisma `where` for a public read of `division`. */
export const PUBLIC_DIVISION_WHERE = { department: PUBLIC_DEPARTMENT_WHERE };
