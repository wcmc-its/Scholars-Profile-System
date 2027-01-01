/**
 * `npm run etl:orcid-campaign` — the weekly ORCID invitation emails.
 *
 * One message per person, addressed by name, showing their own iD when one is
 * on file (`lib/mail/orcid-invite.ts`). Who is asked, and when, is `plan.ts`.
 * This stage covers people with a Scholars profile, students excluded.
 *
 * Env:
 *   ORCID_CAMPAIGN_SEND         "on" sends. Anything else is a dry run: it logs
 *                               the counts and sends nothing.
 *   ORCID_CAMPAIGN_ALLOWLIST    CWIDs; when set, only those people are mailed.
 *                               Required outside prod, where Connect points at
 *                               the ORCID sandbox and real people could not finish.
 *   ORCID_CAMPAIGN_MAX_PER_RUN  cap per run (default 200).
 *   FEEDBACK_SITE_ORIGIN        the public site origin, for the links.
 */
import { db } from "@/lib/db";
import { withEtlRun } from "@/lib/etl-run";
import { sendMail } from "@/lib/edit/mailer";
import { orcidVerdict, SUGGEST_MIN_ACCEPTED, withoutDismissed } from "@/lib/edit/orcid-coverage";
import { orcidInviteEmail, orcidInviteVariant } from "@/lib/mail/orcid-invite";
import { inlineImagesFor } from "@/lib/mail/images";
import { renderHtml, renderText } from "@/lib/mail/template";
import { profilePath } from "@/lib/profile-url";

import { parseAllowlist, planSends, type Candidate } from "./plan";

const TAG = "[orcid-campaign]";

/** Resolves to the number of emails sent (the run's rowsProcessed). */
async function main(): Promise<number> {
  const origin = process.env.FEEDBACK_SITE_ORIGIN;
  if (!origin) throw new Error("FEEDBACK_SITE_ORIGIN is not set");
  const allowlist = parseAllowlist(process.env.ORCID_CAMPAIGN_ALLOWLIST);
  const cap = Number(process.env.ORCID_CAMPAIGN_MAX_PER_RUN ?? 200);
  if (!Number.isInteger(cap) || cap < 0) throw new Error("ORCID_CAMPAIGN_MAX_PER_RUN must be a whole number");
  const isProd = process.env.SCHOLARS_ENV === "prod";
  const live = process.env.ORCID_CAMPAIGN_SEND === "on" && (isProd || allowlist !== null);
  if (process.env.ORCID_CAMPAIGN_SEND === "on" && !live) {
    console.log(`${TAG} send is on but this is not prod and there is no allowlist: dry run`);
  }

  const [scholars, prior, optouts] = await Promise.all([
    db.write.scholar.findMany({
      where: {
        status: "active",
        deletedAt: null,
        campus: "wcm",
        email: { not: null },
        orcidAuthentication: null,
        // Not `NOT`: that would also drop the rows whose role is NULL.
        OR: [
          { roleCategory: null },
          { roleCategory: { notIn: ["doctoral_student", "doctoral_student_md"] } },
        ],
      },
      select: { cwid: true, preferredName: true, email: true, orcid: true, slug: true, createdAt: true },
    }),
    db.write.orcidCampaignSend.findMany({ select: { cwid: true, kind: true, sentAt: true } }),
    db.write.orcidCampaignOptout.findMany({ select: { cwid: true } }),
  ]);
  // For people with no iD on file: the iD their Identifiers & profiles card offers,
  // by the card's own rule (`lib/api/edit-context.ts`), so email and page agree.
  const noId = scholars.filter((s) => !s.orcid).map((s) => s.cwid);
  const [candidateRows, dismissals] = await Promise.all([
    db.write.orcidCandidate.findMany({
      where: { cwid: { in: noId } },
      select: { cwid: true, orcid: true, source: true, articlesAccepted: true, articlesRejected: true, sourceDetail: true },
    }),
    db.write.orcidDismissal.findMany({ where: { cwid: { in: noId } }, select: { cwid: true, orcid: true } }),
  ]);
  const byCwid = new Map<string, typeof candidateRows>();
  for (const r of withoutDismissed(candidateRows, dismissals)) byCwid.set(r.cwid, [...(byCwid.get(r.cwid) ?? []), r]);
  const candidates = scholars
    .map((s) => ({
      ...s,
      suggestedOrcid: s.orcid ? null : orcidVerdict(byCwid.get(s.cwid) ?? [], SUGGEST_MIN_ACCEPTED).orcid,
    }))
    .filter((s): s is Candidate => !!s.email?.trim());
  const planned = planSends(candidates, prior, new Set(optouts.map((o) => o.cwid)), { now: new Date(), cap, allowlist });

  const count = (f: (p: (typeof planned)[number]) => boolean) => planned.filter(f).length;
  console.log(
    `${TAG} eligible=${candidates.length} planned=${planned.length} (cap ${cap}${allowlist ? `, allowlist ${allowlist.size}` : ""}): ` +
      `invite=${count((p) => p.kind === "invite")} reminder=${count((p) => p.kind === "reminder")} ` +
      (["confirm", "suggested", "connect"] as const).map((v) => `${v}=${count((p) => orcidInviteVariant(p) === v)}`).join(" "),
  );
  if (!live) {
    console.log(`${TAG} dry run: nothing sent`);
    return 0;
  }

  let sent = 0;
  let failed = 0;
  for (const p of planned) {
    const { subject, content } = orcidInviteEmail({
      displayName: p.preferredName,
      orcid: p.orcid,
      suggestedOrcid: p.suggestedOrcid,
      kind: p.kind,
      newArrival: p.newArrival,
      connectUrl: `${origin}/edit?attr=identifiers-profiles`,
      profileUrl: `${origin}${profilePath(p.slug)}`,
      optOutUrl: `${origin}/edit/orcid-emails`,
    });
    const html = renderHtml(content);
    try {
      const { messageId } = await sendMail({
        to: p.email,
        subject,
        text: renderText(content),
        html,
        inlineImages: inlineImagesFor(html),
        fromName: "WCM Scholars",
      });
      // ponytail: recorded after the send, so a crash between the two lines
      // re-sends one message next week. Claim the row first if that ever matters.
      await db.write.orcidCampaignSend.create({
        data: { cwid: p.cwid, kind: p.kind, variant: orcidInviteVariant(p), sesMessageId: messageId },
      });
      sent++;
    } catch (err) {
      failed++;
      console.error(`${TAG} send failed for one recipient:`, (err as Error).name, (err as Error).message);
      if (failed >= 5 && sent === 0) throw new Error("the first five sends all failed; stopping");
    }
    // ponytail: one at a time with a pause, about 5 a second, well under the SES rate.
    await new Promise((r) => setTimeout(r, 200));
  }
  console.log(`${TAG} sent=${sent} failed=${failed}`);
  if (failed > 0) throw new Error(`${failed} of ${planned.length} sends failed`);
  return sent;
}

withEtlRun("OrcidCampaign", main)
  .catch((err) => {
    console.error(`${TAG} failed:`, err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.write.$disconnect();
    await db.read.$disconnect();
  });
