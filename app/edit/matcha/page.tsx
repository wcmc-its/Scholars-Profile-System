/**
 * `/edit/matcha` — the CTL sponsor-match surface: paste a commercial sponsor's
 * description of their interest (it arrives as an email or a call, not a URL),
 * rank WCM researchers on topical fit ALONE — no stage axis, no ESI demotion,
 * unlike the Funding matcher next door. It is a thin surface of its own for
 * exactly that reason: the Funding matcher's URL-scrape intake and its
 * stage/ESI axes are wrong for an inbound commercial inquiry, even though its
 * ranking engine is reusable.
 *
 * Audience: superuser OR development role — the same gate as
 * `/edit/grant-matcha`; the data route (`/api/edit/matcha`) is the
 * real authorization boundary and re-checks it. `notFound()` while
 * `MATCHA` is off (mirrors `/edit/methods` — never reveal a dark
 * surface). `force-dynamic` + `noindex`, mirroring the other `/edit/*` pages.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { ForbiddenEditPage } from "@/components/edit/forbidden-edit-page";
import { MatchaPanel } from "@/components/edit/matcha-panel";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { isMatchaEnabled } from "@/lib/api/matcha";
import { isMatchaBriefEnabled } from "@/lib/api/matcha-brief";
import { matchaAccessFor, withMatchaVerdicts } from "@/lib/edit/matcha-access";
import { matchaFeedbackMode } from "@/lib/edit/matcha-feedback";
import { canOpenMatcha } from "@/lib/edit/matcha-purposes";
import { logEditDenial } from "@/lib/edit/authz";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Matcha: Open search — Scholars Console",
  robots: { index: false, follow: false },
};

export default async function MatchaPage() {
  if (!isMatchaEnabled()) notFound();
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect("/api/auth/saml/login?return=/edit/matcha");
  }
  // Superuser OR development role OR observer OR External Affairs Communications (while
  // MATCHA_PURPOSES is on) OR a unit administrator (with MATCHA_UNIT_ADMINS too) — the same verdict
  // the data route reads.
  if (!canOpenMatcha(await withMatchaVerdicts(session))) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "sponsor-match",
      path: "/edit/matcha",
      reason: "not_developer_get",
    });
    return (
      <ConsoleShell active="matcha" session={session} pendingSlugRequests={null} pendingHonors={null}>
        <ForbiddenEditPage session={session} />
      </ConsoleShell>
    );
  }

  // Fold into the shared console — mirrors `/edit/grant-matcha`.
  const pendingSlugRequests =
    session.isSuperuser && isSlugRequestEnabled() ? await countPendingSlugRequests(db.read) : null;
  // #1762 — drives the "Honors" tab + its pending badge. `null` hides the tab:
  // flag off, or this viewer is neither superuser nor honors_curator.
  const pendingHonors = isHonorsQueueTabVisible(session)
    ? await countPendingHonors(db.read)
    : null;

  return (
    <ConsoleShell
      active="matcha"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      {/* MATCHA_BRIEF — per-PI briefs + search Rename; the brief route re-checks the flag.
          `matchaAccessFor` = the export route's verdict (observer asked of the directory). */}
      {/* MATCHA_FEEDBACK — the feedback route is the gate; this only says whether to ask it. */}
      <MatchaPanel
        matchaBrief={isMatchaBriefEnabled()}
        purposes={await matchaAccessFor(session)}
        {...(matchaFeedbackMode() !== "off" ? { feedbackUser: session.cwid } : {})}
      />
    </ConsoleShell>
  );
}
