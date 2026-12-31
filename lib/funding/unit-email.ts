/**
 * The emails a unit sends about grants, in the form of Matcha's targeted message: greeting, the
 * grant, "Why I thought of you:", sign-off. Client-safe. Nothing is sent from Scholars.
 */
import { EMAIL_BULLET, MATCHA_EMAIL_WHY_LABEL, emailSignature, personGreeting } from "@/lib/edit/matcha-email";
import type { UnitGrant } from "@/lib/funding/unit-view";
import type { Evidence } from "@/lib/grant-match/best-people";
import { formatDue } from "@/lib/match-display";

export type EmailSender = { name: string; dept: string | null };

export function dateLine(g: UnitGrant): string {
  if (g.allYear) return "Open all year";
  if (!g.due) return "Deadline: see the call";
  if (g.dueKind === "closing") return `The listing closes ${formatDue(g.due)}. Confirm the deadline in the call.`;
  return `${g.dueKind === "letter of intent" ? "Letter of intent due" : g.forecast ? "Expected" : "Due"}: ${formatDue(g.due)}`;
}

const entry = (g: UnitGrant) =>
  [g.title, g.sponsor, dateLine(g), g.who && `Who can apply: ${g.who}`, g.url].filter(Boolean).join("\n");

/** "Leads grant", "Led trial" and "Paper" → "Your grant", "Your trial", "Your paper". */
const reason = (e: Evidence) => `${EMAIL_BULLET}Your ${e.kind.toLowerCase().replace(/^(leads|led) /, "")} “${e.title}”`;

/** `person` = the reader's name, or null for a group. A group's message gives no reasons. */
export function grantEmail({
  grants,
  person,
  work = [],
  sender,
}: {
  grants: UnitGrant[];
  person: string | null;
  work?: Evidence[];
  sender: EmailSender | null;
}): { subject: string; body: string } {
  const one = grants.length === 1;
  return {
    subject: one ? `Funding opportunity: ${grants[0].title}` : "Funding opportunities that may suit your work",
    body: [
      person ? personGreeting(person) : "Dear colleague,",
      one ? "I came across this grant and thought it might suit your work." : "These open grants may suit your work.",
      ...grants.map(entry),
      person && work.length > 0 ? [MATCHA_EMAIL_WHY_LABEL, ...work.map(reason)].join("\n") : "",
      `Please check ${one ? "the" : "each"} call for eligibility and dates before you start.`,
      emailSignature({ officerName: sender?.name, officerDept: sender?.dept }),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}
