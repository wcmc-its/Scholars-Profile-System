import { isSuperuser } from "@/lib/auth/superuser";

/** Whether this person may try sending from Scholars. The email goes to them, never to faculty.
 *  🔴 Pass the REAL signed-in CWID: under "View as" this is the only kind of Send that works. */
export const mayTrySending = async (realCwid: string): Promise<boolean> =>
  process.env.SPS_ENV === "staging" && (await isSuperuser(realCwid));
