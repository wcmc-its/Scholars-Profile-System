/**
 * `wcm_appointment` holds every year the directory does. What was built on "2020 or
 * later" (report 29, the cancer trial reports, the former-faculty imports) says so
 * here: ReCiter holds papers for nearly everyone who left since 2020, and for about a
 * quarter of those who left earlier (Paul, 2026-12-16).
 */
export const RECENT_SINCE = new Date("2020-01-01T00:00:00Z");

/** Still held, or ended in 2020 or later. */
export const recentAppointment = {
  OR: [{ isCurrent: true }, { endDate: { gte: RECENT_SINCE } }],
};
