/**
 * Access gate for the global Usage dashboard (`/edit/usage`) — and, by reuse,
 * `/edit/orcid-coverage` and the Article-counts report: a **superuser**, or
 * **any org-unit administrator** — a person holding at least one `UnitAdmin`
 * grant (owner OR curator) on a department / division / center / core. This
 * is the gate only, a plain existence check. What the viewer then sees on
 * Usage is `loadDashboardScope` (`lib/edit/dashboard-access.ts`): a department
 * / division / center admin gets the profile sections limited to their own
 * people, with every other section site-wide (decision 2026-11-17, reversing
 * the 2026-07-03 "global view for everyone"); a core-only admin and the
 * site-wide roles see the whole page site-wide. ORCID coverage has its own
 * scope (`loadOrcidCoverageScope`, same file): a department / division / center
 * / institution admin sees only their own people there. The Article-counts
 * report is not scoped by it.
 *
 * An `institution` grant (#2695 — an admin at an affiliate such as Hamad,
 * scoped to that institution's scholars) does NOT qualify for Usage: WCM-wide
 * usage is an internal aggregate (decision 2026-09-21). It DOES open ORCID
 * coverage (`institution: true` below; reversed for that page on 2026-12-03),
 * because that page now shows an institution admin their institution only.
 */
import type { PrismaClient } from "@/lib/generated/prisma/client";

/** The one Prisma model this check needs — keeps callers/tests minimal. */
export type UsageAccessClient = Pick<PrismaClient, "unitAdmin">;

/** The session fields the check reads (structural — decoupled from EditSession). */
export type UsageViewer = {
  cwid: string;
  isSuperuser: boolean;
  isObserver?: boolean;
  isContentEditor?: boolean;
};

/** The grant kinds that confer the WCM-wide view — every org-unit kind, never
 *  `institution`. An allowlist (not `not: "institution"`) so a future kind is
 *  excluded until someone decides otherwise. */
const USAGE_GRANT_KINDS = ["department", "division", "center", "core"] as const;

/**
 * True if `viewer` may see the Usage dashboard: a superuser, or the holder of
 * any org-unit `UnitAdmin` grant (either role). Superuser short-circuits before
 * any DB read.
 */
export async function canViewUsage(
  viewer: UsageViewer,
  db: UsageAccessClient,
  /** `institution`: an institution grant qualifies too. ORCID coverage only. */
  opts: { institution?: boolean } = {},
): Promise<boolean> {
  // An observer (read-only console view, `lib/auth/observer.ts`) and a content
  // editor see every dashboard, these included (decisions 2026-10-01).
  if (viewer.isSuperuser || viewer.isObserver === true || viewer.isContentEditor === true) {
    return true;
  }
  const grant = await db.unitAdmin.findFirst({
    where: {
      cwid: viewer.cwid,
      entityType: { in: [...USAGE_GRANT_KINDS, ...(opts.institution ? (["institution"] as const) : [])] },
    },
    select: { cwid: true },
  });
  return grant !== null;
}
