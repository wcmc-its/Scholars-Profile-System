/**
 * `/edit/coi/scholar/[cwid]` — the read-only COI view of one scholar: WRG
 * disclosures (`coi_activity`) beside the suggestions their publications
 * produced (`coi_gap_candidate`), grouped as on the Suggestions tab.
 *
 * ITEM-LEVEL. Gates, all before any data loads, each a 404 so the route never
 * reveals itself:
 *  1. the `/edit/coi` dashboard gate (`canViewDashboard(session, "coi")`);
 *  2. `canViewCoiItemLevel` (superuser, or `coi_office` with
 *     `COI_OFFICE_ITEM_LEVEL` on); observers, content editors and ad hoc
 *     `dash:coi` grantees never qualify;
 *  3. a well-formed CWID for a live WCM scholar in scope (students & alumni
 *     superuser only, as everywhere on `/edit/coi`).
 *
 * No action buttons: dismiss / restore / feedback stay self-or-superuser.
 * `force-dynamic` + `noindex`, mirroring the rest of `/edit/*`.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { CoiScholarView } from "@/components/edit/coi-office/coi-scholar-view";
import {
  loadCoiScholarDisclosures,
  loadCoiScholarHeader,
  loadCoiScholarSuggestions,
} from "@/lib/api/coi-office-scholar";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { coiScholarHref, isCoiScholarCwid } from "@/lib/edit/coi-office-params";
import { canViewCoiItemLevel, canViewDashboard } from "@/lib/edit/dashboard-access";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "COI scholar — Scholars Console",
  robots: { index: false, follow: false },
};

export default async function EditCoiScholarPage({
  params,
}: {
  params: Promise<{ cwid: string }>;
}) {
  const { cwid } = await params;
  const valid = isCoiScholarCwid(cwid ?? "");
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect(`/api/auth/saml/login?return=${valid ? coiScholarHref(cwid) : "/edit/coi"}`);
  }
  if (!(await canViewDashboard(session, "coi"))) notFound();
  // Item-level data: refused, not just hidden. Nothing below loads otherwise.
  if (!canViewCoiItemLevel(session)) notFound();
  if (!valid) notFound();

  // Students & alumni: superuser only, as on the Suggestions tab.
  const scholar = await loadCoiScholarHeader(db.read, cwid, session.isSuperuser);
  if (!scholar) notFound();

  const [disclosures, suggestions, pendingSlugRequests, pendingHonors] = await Promise.all([
    loadCoiScholarDisclosures(db.read, scholar.cwid),
    loadCoiScholarSuggestions(db.read, scholar),
    session.isSuperuser && isSlugRequestEnabled() ? countPendingSlugRequests(db.read) : null,
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : null,
  ]);

  return (
    <ConsoleShell
      active="coi"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <CoiScholarView scholar={scholar} disclosures={disclosures} suggestions={suggestions} />
    </ConsoleShell>
  );
}
