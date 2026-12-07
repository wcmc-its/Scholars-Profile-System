/**
 * The "Everyone" reports (8 and 24-28): anyone who holds a role in the
 * Scholars console can run them, for any unit (owner decision 2026-12-01,
 * replacing the per-role and per-person gates each report used to carry).
 * A scholar with only their own profile is not in this audience, and neither
 * are the unit reports (a center's, a department's): those keep their gates.
 */
import { db } from "@/lib/db";
import type { EditSession } from "@/lib/auth/superuser";
import { isConsoleRoleHolder, loadConsoleGrants } from "@/lib/edit/console-tabs.server";

export const EVERYONE_AUDIENCE = "Everyone with a console role";
export const EVERYONE_RULE =
  "Everyone who holds a role in the Scholars console can run it, for any unit; it opens on the units they administer. That is every unit and institution administrator, unit leader, and holder of a console role or report grant.";

export async function canRunEveryoneReports(session: EditSession): Promise<boolean> {
  return isConsoleRoleHolder(session, await loadConsoleGrants(session, db.read));
}
