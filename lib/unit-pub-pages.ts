/**
 * Deepest page a unit (department, division, center) Publications tab serves.
 * Each page re-counts and re-sorts the unit's whole publication set, and a deep
 * OFFSET walks past every row before it: on 2026-12-16 a scraper paging
 * /centers/ctsc and /departments/medicine to page ~5000 pinned the prod reader.
 * Past this page the tab 404s before any query; search and export cover deep lists.
 */
export const MAX_UNIT_PUB_PAGES = 50;
