/**
 * `/edit/funding-insights` — "Funding Opportunities": are open grants reaching the right faculty
 * while there is still time to apply? Superusers, the Development role, and anyone given it on the
 * Administrators page. "Pipeline health" is for superusers, and its grants are not sent to anyone
 * else. Use by name is not sent to someone here only through the Development role. The list of
 * grants itself is Browse grants, `/edit/funding`.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { FundingInsights } from "@/components/edit/funding-insights";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { registryAdmitsDashboard } from "@/lib/auth/functional-role-authz";
import { db } from "@/lib/db";
import { canViewDashboard } from "@/lib/edit/dashboard-access";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { loadFundingUse, loadInsightGrants } from "@/lib/funding/insights.server";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Funding Opportunities — Scholars Console",
  robots: { index: false, follow: false },
};

export default async function FundingInsightsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getEffectiveEditSession();
  if (!session) redirect("/api/auth/saml/login?return=/edit/funding-insights");
  if (!(await canViewDashboard(session, "funding"))) notFound();

  const seesUse = session.isSuperuser || (await registryAdmitsDashboard(session.cwid, "funding"));
  const now = new Date();
  const [params, grants, use, pendingSlugRequests, pendingHonors] = await Promise.all([
    searchParams,
    loadInsightGrants(now, session.isSuperuser),
    seesUse ? loadFundingUse(now) : null,
    isSlugRequestEnabled() ? countPendingSlugRequests(db.read) : null,
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : null,
  ]);

  return (
    <ConsoleShell
      active="funding"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <FundingInsights
        grants={grants}
        use={use}
        pipeline={session.isSuperuser}
        today={now.toLocaleDateString("en-CA", { timeZone: "America/New_York" })}
        initial={Object.fromEntries(
          Object.entries(params).flatMap(([k, v]) => (typeof v === "string" && v ? [[k, v]] : [])),
        )}
      />
    </ConsoleShell>
  );
}
