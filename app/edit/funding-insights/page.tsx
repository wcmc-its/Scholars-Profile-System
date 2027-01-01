/**
 * `/edit/funding-insights` — "Funding Opportunities": are open grants reaching the right faculty
 * while there is still time to apply? Superusers, the Development role, and anyone given it on the
 * Administrators page see the whole school. "Pipeline health" is for superusers, and its grants are
 * not sent to anyone else. Use by name is not sent to someone here only through the Development role.
 * A unit's administrators and leaders get the unit view instead: the grants that suit their own
 * people. The list of grants itself is Browse grants, `/edit/funding`.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { FundingInsights } from "@/components/edit/funding-insights";
import { FundingUnitView } from "@/components/edit/funding-unit-view";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { registryAdmitsDashboard } from "@/lib/auth/functional-role-authz";
import { db } from "@/lib/db";
import { canViewDashboard } from "@/lib/edit/dashboard-access";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { resolveEditIdentity } from "@/lib/edit/request";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { loadFundingUse, loadInsightGrants } from "@/lib/funding/insights.server";
import { mayTrySending } from "@/lib/funding/send-trial.server";
import { loadFundingScope } from "@/lib/funding/unit-scope";
import { loadUnitView } from "@/lib/funding/unit-view.server";
import { loadOwnFeedback } from "@/lib/grant-match/feedback.server";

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
  const wholeSchool = seesUse || session.isDeveloper === true;
  // The signed-in person, whoever `session` is: answers are theirs alone.
  const who = await resolveEditIdentity();
  const viewAs = who !== null && who.impersonatedCwid !== null;
  // Under "View as", only someone trying Scholars' own sending, which emails them, can use Send.
  const canSend = !viewAs || (await mayTrySending(who.realCwid));
  const now = new Date();
  const [params, grants, use, unit, saved, pendingSlugRequests, pendingHonors] = await Promise.all([
    searchParams,
    wholeSchool ? loadInsightGrants(now, session.isSuperuser) : [],
    seesUse ? loadFundingUse(now) : null,
    wholeSchool ? null : loadFundingScope(session.cwid, db.read).then((s) => loadUnitView(s, now)),
    wholeSchool || viewAs || !who ? [] : loadOwnFeedback(who.realCwid),
    isSlugRequestEnabled() ? countPendingSlugRequests(db.read) : null,
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : null,
  ]);

  const today = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  return (
    <ConsoleShell
      active="funding"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      {unit ? (
        <FundingUnitView view={unit} today={today} viewer={session.cwid} feedback={{ saved, viewAs }} canSend={canSend} />
      ) : (
        <FundingInsights
          grants={grants}
          use={use}
          pipeline={session.isSuperuser}
          superuser={session.isSuperuser}
          viewAs={viewAs}
          today={today}
          initial={Object.fromEntries(
            Object.entries(params).flatMap(([k, v]) =>
              typeof v === "string" && v ? [[k, v]] : [],
            ),
          )}
        />
      )}
    </ConsoleShell>
  );
}
