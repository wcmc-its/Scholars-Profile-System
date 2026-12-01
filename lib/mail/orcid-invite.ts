/**
 * Copy for the "authenticate your ORCID iD" email. One message per person,
 * addressed to them by name; when we already have an iD on file for them it
 * is printed in the body so they can see at a glance whether it is theirs.
 *
 * Pure: builds the subject and the template content. Nothing here sends.
 */
import { greetingFor, type EmailContent } from "@/lib/mail/template";

export type OrcidInvite = {
  displayName: string | null;
  /** The iD on file for them, if any (`0000-0000-0000-0000`). Decides confirm vs connect. */
  orcid: string | null;
  kind: "invite" | "reminder";
  /** Where the button goes: the signed-in page with "Connect your ORCID iD". */
  connectUrl: string;
  /** Their public Scholars profile. Absent for people who have none (MD / MS students, staff). */
  profileUrl?: string;
  /** Arrived in the last month: open with a welcome line. Needs `profileUrl`. */
  newArrival?: boolean;
  optOutUrl?: string;
};

const EASY = "sign in to Scholars, select Connect your ORCID iD, and sign in to ORCID. That's all.";
const SAFE = "Scholars receives only your iD. It cannot see anything private in your ORCID record and cannot change it.";

export function orcidInviteEmail(i: OrcidInvite): { subject: string; content: EmailContent } {
  const confirm = i.orcid !== null;
  const verb = confirm ? "confirm" : "connect";
  const done = confirm ? "confirmed" : "connected";

  const used = i.profileUrl
    ? `Your iD is how we keep track of what you publish. Those publications appear on your Scholars profile, help people find you in search, shape the funding opportunities we recommend to you, and count in department and institutional reports. A ${done} iD means the right papers are credited to you.`
    : `Your iD is how Weill Cornell Medicine keeps track of what you publish, so your papers are credited to you and counted in your program's reports.`;

  const opening =
    i.kind === "reminder"
      ? { text: `A month ago we asked you to ${verb} your ORCID iD. It still takes about a minute.` }
      : i.newArrival && i.profileUrl
        ? { text: "Welcome to Weill Cornell Medicine. Your Scholars profile is ready:", link: { url: i.profileUrl, label: "see your profile" } }
        : null;

  const lead = confirm
    ? [
        { text: "We have this ORCID iD on file for you:", strong: i.orcid!, strongUrl: `https://orcid.org/${i.orcid}` },
        { text: `Confirming it takes about a minute: ${EASY}` },
      ]
    : [{ text: `Scholars doesn't have an ORCID iD for you yet. Connecting one takes about a minute: ${EASY}` }];

  const subject = confirm ? "Is this your ORCID iD?" : "Connect your ORCID iD to Scholars";
  return {
    subject: i.kind === "reminder" ? `Reminder: ${subject}` : subject,
    content: {
      headline: confirm ? "Confirm your ORCID iD" : "Connect your ORCID iD",
      greeting: greetingFor(i.displayName),
      paragraphs: [...(opening ? [opening] : []), ...lead, { text: used }, { text: SAFE }],
      cta: { label: confirm ? "Confirm my ORCID iD" : "Connect my ORCID iD", url: i.connectUrl },
      after: [
        confirm
          ? { text: "Not your iD? Connect the right one the same way and we will replace it." }
          : {
              text: "No ORCID iD? Registering is free and takes a few minutes:",
              link: { url: "https://orcid.org/register", label: "orcid.org/register" },
            },
      ],
      optOutUrl: i.optOutUrl,
    },
  };
}
