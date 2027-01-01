/**
 * The emails a unit sends about grants: greeting, the grant, "Why I thought of you:", sign-off.
 * `body` is the plain text for the sender's own mail app. `grantEmailParts` is the same message on
 * the Scholars page, for the ones Scholars sends. Mockup 2027-01-01. Client-safe.
 */
import {
  EMAIL_BULLET,
  MATCHA_EMAIL_WHY_LABEL,
  emailSignature,
  linkHtml,
  parseEmailBody,
  personGreeting,
} from "@/lib/edit/matcha-email";
import { effectiveDue, type UnitGrant } from "@/lib/funding/unit-view";
import type { Evidence } from "@/lib/grant-match/best-people";
import { CARD_BORDER, MUTED, buttonHtml, esc, pageHtml, row } from "@/lib/mail/template";
import { formatDue, formatUsd } from "@/lib/match-display";

export type EmailSender = { name: string; dept: string | null };
export type EmailGrant = Pick<
  UnitGrant,
  | "title" | "sponsor" | "url" | "due" | "dueKind" | "forecast" | "allYear" | "about" | "who" | "amount"
  | "wcmLimit" | "wcmDeadline"
>;
/** What the sender can change. The grant goes between the two, and always from our own record. */
export type EmailWords = { subject: string; before: string; after: string };

const LETTER = "letter of intent";

export function dateLine(g: UnitGrant): string {
  if (g.allYear) return "Open all year";
  if (!g.due) return "Deadline: see the call";
  if (g.dueKind === "closing") return `The listing closes ${formatDue(g.due)}. Confirm the deadline in the call.`;
  return `${g.dueKind === LETTER ? "Letter of intent due" : g.forecast ? "Expected" : "Due"}: ${formatDue(g.due)}`;
}

const longDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });

type Fact = { label: string; value: string; note?: string };

/** The date, labelled only with what we know it to be. */
function dateFact(g: EmailGrant): Fact {
  if (g.allYear || !g.due) return { label: "Deadline", value: g.allYear ? "Open all year" : "See the call" };
  const value = longDay(g.due);
  if (g.dueKind === "closing") return { label: "Listing closes", value, note: "The deadline may be earlier." };
  if (g.dueKind === LETTER) return { label: "Letter of intent", value, note: "Due before the full application." };
  if (g.forecast) return { label: "Expected", value, note: "Not open yet." };
  if (g.dueKind === "nomination") return { label: "Nomination due", value };
  if (g.dueKind === "application") return { label: "Application due", value };
  return { label: "Due", value, note: "Check what is due: it may be a first step, not the full application." };
}

const facts = (g: EmailGrant): Fact[] => [
  ...(g.wcmDeadline ? [{ label: "Weill Cornell deadline", value: longDay(g.wcmDeadline) }] : []),
  ...(g.wcmLimit ? [{ label: "Weill Cornell limit", value: g.wcmLimit }] : []),
  dateFact(g),
  { label: "Award size", value: g.amount ? `Up to ${formatUsd(g.amount)}` : "See the call" },
  ...(g.who ? [{ label: "Who can apply", value: g.who }] : []),
];

const CONFIRM = "Confirm dates and eligibility in the call.";

/** The part between the sender's words, as plain text. */
export const grantText = (grants: EmailGrant[]): string =>
  [
    ...grants.map((g) =>
      [
        g.title,
        g.sponsor,
        g.about,
        ...facts(g).map((f) => `${f.label}: ${f.value}${f.note ? `. ${f.note}` : ""}`),
        g.url,
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    CONFIRM,
  ].join("\n\n");

export const emailBody = (w: Pick<EmailWords, "before" | "after">, grants: EmailGrant[]): string =>
  [w.before.trim(), grantText(grants), w.after.trim()].filter(Boolean).join("\n\n");

/** "Advanced Research Projects Agency for Health (ARPA-H)" → "ARPA-H". */
const funder = (sponsor: string) =>
  sponsor === "National Institutes of Health"
    ? "NIH"
    : (sponsor.match(/\(([A-Z][A-Za-z-]{1,11})\)\s*$/)?.[1] ?? sponsor.replace(/^The /, ""));

function subjectFor(g: EmailGrant): string {
  const first = effectiveDue(g);
  const day = first && new Date(first).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const when =
    first !== null && first === g.wcmDeadline
      ? `, Weill Cornell deadline ${day}`
      : !day || g.allYear || g.dueKind === "closing" || g.forecast
        ? ""
        : g.dueKind === LETTER
          ? `, letter of intent due ${day}`
          : ` due ${day}`;
  return `${funder(g.sponsor)} funding${when}: ${g.title}`;
}

/** "Leads grant", "Led trial" and "Paper" → "Your grant", "Your trial", "Your paper". */
const reason = (e: Evidence) => `${EMAIL_BULLET}Your ${e.kind.toLowerCase().replace(/^(leads|led) /, "")} “${e.title}”`;

/** Some of our reasons are written about the person, not to them: those are left out. */
const ABOUT_THEM =
  /\b(he|she|they|his|her|their|him|them|who|whose)\b|^(runs?|leads?|led|studie[sd]|works?|directs?|develops?|conducts?|has|is|holds?|published)\b/i;
function toReader(why: string | null | undefined): string {
  const line = (why ?? "").replace(/\s*\((co-)?(first|last|senior)[^)]*\)/gi, "").trim();
  return ABOUT_THEM.test(line) ? "" : line;
}

/** `person` = the reader's name, or null for a group. A group's message gives no reasons. */
export function grantEmail({
  grants,
  person,
  why,
  work = [],
  sender,
}: {
  grants: EmailGrant[];
  person: string | null;
  /** Our written reason for the match. */
  why?: string | null;
  work?: Evidence[];
  sender: EmailSender | null;
}): EmailWords {
  const one = grants.length === 1 ? grants[0] : null;
  const reasons = person ? [toReader(why), ...work.map(reason)].filter(Boolean) : [];
  return {
    subject: one ? subjectFor(one) : "Funding opportunities that may suit your work",
    before: [
      person ? personGreeting(person) : "Dear colleague,",
      one
        ? `This ${funder(one.sponsor)} call may fit your work.${one.dueKind === LETTER ? " The first step is a letter of intent, not a full application." : ""}`
        : "These open grants may fit your work.",
    ].join("\n\n"),
    after: [
      reasons.length > 0 ? [MATCHA_EMAIL_WHY_LABEL, ...reasons].join("\n") : "",
      `If ${one ? "it’s not a fit" : "none of them fit"}, just reply and tell me what would be.`,
      emailSignature({ officerName: sender?.name, officerDept: sender?.dept }),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

// ---------- HTML ----------

const TEXT = "font-size:15px;line-height:22px;";
const SMALL = `font-size:13px;line-height:19px;color:${MUTED};`;

/** The sender's words. Bullets, which name the reader's own work, are set small under the reason. */
const wordsHtml = (text: string): string =>
  parseEmailBody(text)
    .map((b) =>
      b.kind === "ul"
        ? row(b.items.map(linkHtml).join("<br>"), `padding:0 0 18px 0;${SMALL}`)
        : row(
            b.lines.map((l) => (l.label ? `<strong>${esc(l.label)}</strong>` : "") + linkHtml(l.text)).join("<br>"),
            `padding:0 0 ${b.lines[0].label ? 6 : 14}px 0;${TEXT}`,
          ),
    )
    .join("");

function grantCard(g: EmailGrant): string {
  const cell = "padding:5px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:20px;vertical-align:top;";
  const table = facts(g)
    .map(
      (f) =>
        `<tr><td width="130" style="${cell}padding-right:12px;color:${MUTED};">${esc(f.label)}</td>` +
        `<td style="${cell}"><strong>${esc(f.value)}</strong>` +
        `${f.note ? `<br><span style="font-size:13px;color:${MUTED};">${esc(f.note)}</span>` : ""}</td></tr>`,
    )
    .join("");
  const inner =
    row(esc(g.title), "font-size:17px;line-height:23px;font-weight:bold;") +
    row(esc(g.sponsor), `padding:2px 0 10px 0;${SMALL}`) +
    (g.about ? row(esc(g.about), `padding:0 0 10px 0;${TEXT}`) : "") +
    row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${table}</table>`) +
    (g.url ? buttonHtml(`View the call on ${new URL(g.url).hostname.replace(/^www\./, "")}`, g.url) : "");
  return row(
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ` +
      `style="border:1px solid ${CARD_BORDER};border-radius:8px;border-collapse:separate;"><tr>` +
      `<td style="padding:16px 18px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
      `${inner}</table></td></tr></table>`,
    "padding:4px 0 20px 0;",
  );
}

const footnote = (senderName: string) =>
  `Matched using your publications, grants and trials in WCM Scholars. ${CONFIRM} Replies go to ${senderName || "the sender"}.`;

/** What Scholars sends. */
export function grantEmailParts(w: EmailWords, grants: EmailGrant[], senderName: string): { text: string; html: string } {
  return {
    text: `${emailBody(w, grants)}\n\n${footnote(senderName)}`,
    html: pageHtml({
      title: w.subject,
      card: wordsHtml(w.before) + grants.map(grantCard).join("") + wordsHtml(w.after),
      footer: row(esc(footnote(senderName)), `padding:16px 4px 8px 4px;font-size:12px;line-height:18px;color:${MUTED};`),
    }),
  };
}
