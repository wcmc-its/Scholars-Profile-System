/**
 * Copy for the "authenticate your ORCID iD" email. One message per person,
 * addressed to them by name; when we already have an iD on file for them it
 * is printed in the body so they can see at a glance whether it is theirs.
 *
 * Pure: builds the subject and the template content. Nothing here sends.
 */
import { greetingFor, type EmailContent, type Para } from "@/lib/mail/template";

export type OrcidInvite = {
  displayName: string | null;
  /** The iD on file for them, if any (`0000-0000-0000-0000`). Decides confirm vs connect. */
  orcid: string | null;
  /** With no iD on file: the iD the Identifiers & profiles card offers them, if any. */
  suggestedOrcid?: string | null;
  kind: "invite" | "reminder";
  /** Where the button goes: the signed-in Identifiers & profiles tab. */
  connectUrl: string;
  /** Their public Scholars profile. Absent for people who have none (MD / MS students, staff). */
  profileUrl?: string;
  /** Arrived in the last month: open with a welcome line. Needs `profileUrl`. */
  newArrival?: boolean;
  optOutUrl?: string;
};

export type OrcidInviteVariant = "confirm" | "suggested" | "connect";

/** An iD on file → confirm; none on file but one offered → suggested; else connect. */
export function orcidInviteVariant(i: { orcid: string | null; suggestedOrcid?: string | null }): OrcidInviteVariant {
  return i.orcid ? "confirm" : i.suggestedOrcid ? "suggested" : "connect";
}

const steps = (button: string) => `sign in to Scholars, select ${button}, and sign in to ORCID. That's all.`;
const idPara = (text: string, orcid: string) => ({ text, strong: orcid, strongUrl: `https://orcid.org/${orcid}` });
// For readers who will not follow a link in an email: the same place, by hand.
const BY_HAND =
  "Prefer not to use a link in an email? Go to scholars.weill.cornell.edu, sign in, and choose Edit my profile, then Identifiers & profiles.";
const SAFE = "Scholars receives only your iD. It cannot see anything private in your ORCID record and cannot change it.";

export function orcidInviteEmail(i: OrcidInvite): { subject: string; content: EmailContent } {
  const variant = orcidInviteVariant(i);
  // Each variant names the button the Identifiers & profiles card shows in that state.
  const v = {
    confirm: {
      verb: "confirm",
      done: "confirmed",
      subject: "Confirm your ORCID iD in WCM Scholars",
      headline: "Confirm your ORCID iD",
      cta: "Confirm my ORCID iD",
      lead: () => [
        idPara("We have this ORCID iD on file for you:", i.orcid!),
        { text: `Confirming it takes about a minute: ${steps("Sign in to ORCID to verify")}` },
      ],
      last: {
        text: "Not your iD? Sign in to ORCID with your own account and Scholars will replace the one on file. You don't need to remove it first.",
      } as Para,
    },
    suggested: {
      verb: "confirm",
      done: "confirmed",
      subject: "Is this your ORCID iD? Confirm it in WCM Scholars",
      headline: "Is this your ORCID iD?",
      cta: "Review my ORCID iD",
      lead: () => [
        idPara("We think this may be your ORCID iD:", i.suggestedOrcid!),
        { text: `If it is yours, confirming it takes about a minute: ${steps("Sign in to ORCID to confirm")}` },
      ],
      last: {
        text: "Not your iD? Select Not me on the same page. If you have a different iD, sign in to ORCID with your own account and Scholars will record that one.",
      } as Para,
    },
    connect: {
      verb: "connect",
      done: "connected",
      subject: "Connect your ORCID iD to WCM Scholars",
      headline: "Connect your ORCID iD",
      cta: "Connect my ORCID iD",
      lead: () => [
        { text: `Scholars doesn't have an ORCID iD for you yet. Connecting one takes about a minute: ${steps("Connect your ORCID iD")}` },
        { text: "If you don't have an ORCID iD yet, you can create one for free during the same step." },
      ],
      last: {
        text: "No ORCID iD? Registering is free and takes a few minutes:",
        link: { url: "https://orcid.org/register", label: "orcid.org/register" },
      } as Para,
    },
  }[variant];

  const used = i.profileUrl
    ? `Your iD is how we keep track of what you publish. Those publications appear on your Scholars profile, help people find you in search, shape the funding opportunities we recommend to you, and count in department and institutional reports. A ${v.done} iD means the right papers are credited to you.`
    : `Your iD is how Weill Cornell Medicine keeps track of what you publish, so your papers are credited to you and counted in your program's reports.`;

  const opening =
    i.kind === "reminder"
      ? { text: `A month ago we asked you to ${v.verb} your ORCID iD. It still takes about a minute.` }
      : i.newArrival && i.profileUrl
        ? { text: "Welcome to Weill Cornell Medicine. Your Scholars profile is ready:", link: { url: i.profileUrl, label: "see your profile" } }
        : null;

  return {
    subject: i.kind === "reminder" ? `Reminder: ${v.subject}` : v.subject,
    content: {
      headline: v.headline,
      greeting: greetingFor(i.displayName),
      paragraphs: [...(opening ? [opening] : []), ...v.lead(), { text: used }, { text: SAFE }],
      cta: { label: v.cta, url: i.connectUrl },
      after: [{ text: BY_HAND }, v.last],
      optOutUrl: i.optOutUrl,
    },
  };
}
