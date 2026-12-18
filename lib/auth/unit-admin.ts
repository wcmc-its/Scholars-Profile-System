/**
 * Whether a cwid holds any `unit_admin` grant: either role (owner, curator), any unit kind but a
 * Cornell college (a college grant opens its own people's pages only, never Matcha), any
 * source (manual or `ED:*`). One indexed read. Today it admits a unit administrator to Matcha
 * (`MATCHA_UNIT_ADMINS`, `lib/edit/matcha-access.ts`).
 *
 * Server-only. Never import it from `lib/edit/manageable-units.ts` or anything the client bundle
 * reaches. The DB client is loaded lazily, so importers do not construct it until asked. Never
 * throws: an empty cwid or a failed read is false (fail-closed). Request-scoped `cache()`.
 */
import { cache } from "react";

export const holdsUnitAdminGrant = cache(async (cwid: string): Promise<boolean> => {
  if (!cwid) return false;
  try {
    const { db } = await import("@/lib/db");
    const row = await db.read.unitAdmin.findFirst({
      where: { cwid, entityType: { not: "college" } },
      select: { cwid: true },
    });
    return row !== null;
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: "unit_admin_check_failed",
        reason: err instanceof Error ? err.message : String(err),
      }),
    );
    return false;
  }
});
