/**
 * The emails a unit sends about grants: greeting, the grant, "Why I thought of you:", sign-off.
 * `emailBody` is the plain text for the sender's own mail app. `grantEmailParts` is the same message
 * in HTML, for the ones Scholars sends: a plain letter with the grant in a card, no logo or colored
 * page, so it reads as from a person (Paul, 2027-01-01). Client-safe.
 */
import {
  EMAIL_BULLET,
  MATCHA_EMAIL_WHY_LABEL,
  emailSignature,
  focusPhrase,
  linkHtml,
  parseEmailBody,
  personGreeting,
} from "@/lib/edit/matcha-email";
import { effectiveDue, isFirstStep, stepName, type UnitGrant } from "@/lib/funding/unit-view";
import type { Evidence } from "@/lib/grant-match/best-people";
import { formatDue, formatUsd } from "@/lib/match-display";

export type EmailSender = { name: string; dept: string | null };
export type EmailGrant = Pick<
  UnitGrant,
  | "title" | "sponsor" | "url" | "due" | "dueKind" | "dueStep" | "dueTime" | "dueRequired" | "subject"
  | "forecast" | "allYear" | "about" | "who" | "amount" | "wcmLimit" | "wcmDeadline"
>;
/** What the sender can change. The grant goes between the two, and always from our own record. */
export type EmailWords = { subject: string; before: string; after: string };

export function dateLine(g: UnitGrant): string {
  if (g.allYear) return "Open all year";
  if (!g.due) return "Deadline: see the call";
  if (g.dueKind === "closing") return `The listing closes ${formatDue(g.due)}. Confirm the deadline in the call.`;
  return `${isFirstStep(g) ? `${stepName(g)} due` : g.forecast ? "Expected" : "Due"}: ${formatDue(g.due)}`;
}

const longDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });

type Fact = { label: string; value: string; note?: string };

/** The date, labelled only with what we know it to be. */
function dateFact(g: EmailGrant): Fact {
  if (g.allYear || !g.due) return { label: "Deadline", value: g.allYear ? "Open all year" : "See the call" };
  const day = longDay(g.due);
  if (g.dueKind === "closing") return { label: "Listing closes", value: day, note: "The deadline may be earlier." };
  if (g.forecast) return { label: "Expected", value: day, note: "Not open yet." };
  const value = g.dueTime ? `${day}, ${g.dueTime}` : day;
  const step = stepName(g);
  if (!step) return { label: "Due", value, note: "Check what is due: it may be a first step, not the full application." };
  const note = `${g.dueRequired ? "Required" : "Due"} before the full application.`;
  return { label: `${step} due`, value, ...(isFirstStep(g) ? { note } : {}) };
}

const facts = (g: EmailGrant): Fact[] => [
  ...(g.wcmDeadline ? [{ label: "Weill Cornell deadline", value: longDay(g.wcmDeadline) }] : []),
  ...(g.wcmLimit ? [{ label: "Weill Cornell limit", value: g.wcmLimit }] : []),
  dateFact(g),
  ...(g.amount ? [{ label: "Award size", value: `Up to ${formatUsd(g.amount)}` }] : []),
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

/** "solution summary due Jan 19", or "" when the date is not a deadline. */
function dueShort(g: EmailGrant): string {
  const first = effectiveDue(g);
  if (!first) return "";
  const day = new Date(first).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  if (first === g.wcmDeadline) return `Weill Cornell deadline ${day}`;
  if (g.allYear || g.dueKind === "closing" || g.forecast) return "";
  return `${focusPhrase(stepName(g) ?? "")} due ${day}`.trim();
}

function subjectFor(g: EmailGrant): string {
  const due = dueShort(g);
  if (g.subject) return `${funder(g.sponsor)} ${g.subject} funding: ${due || g.title}`;
  return `${funder(g.sponsor)} funding${due ? `${due.startsWith("due") ? "" : ","} ${due}` : ""}: ${g.title}`;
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

/** First words that keep their capital inside a sentence.
 *  ponytail: a short list. The sender sees the sentence and can edit it; add a name when one is missed. */
const PROPER =
  /^(African|Alzheimer|American|Asian|Barrett|Bayesian|Black|Chinese|Crohn|Down syndrome|Duchenne|Ewing|Gaucher|Hispanic|Hodgkin|Huntington|Kaposi|Latin[aox]|Lewy|Lynch|Marfan|Medicaid|Medicare|Mendelian|Parkinson|Sj(o|ö)gren)/;
const midSentence = (reason: string) => (PROPER.test(reason) ? reason : focusPhrase(reason)).replace(/\.$/, "");

const withArticle = (step: string) => `${/^([aeiou]|LOI)/.test(step) ? "an" : "a"} ${step}`;
const opening = (g: EmailGrant, reason: string): string =>
  [
    `This ${[funder(g.sponsor), g.subject].filter(Boolean).join(" ")} call ` +
      (reason ? `made me think of your work on ${midSentence(reason)}.` : "may fit your work."),
    isFirstStep(g) ? `The first step is ${withArticle(focusPhrase(stepName(g)!))}, not a full application.` : "",
  ]
    .filter(Boolean)
    .join(" ");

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
  const works = person ? work.map(reason) : [];
  return {
    subject: one ? subjectFor(one) : "Funding opportunities that may suit your work",
    before: [
      person ? personGreeting(person) : "Dear colleague,",
      one ? opening(one, person ? toReader(why) : "") : "These open grants may fit your work.",
    ].join("\n\n"),
    after: [
      works.length > 0 ? [MATCHA_EMAIL_WHY_LABEL, ...works].join("\n") : "",
      `If ${one ? "it’s not a fit" : "none of them fit"}, just reply and tell me what would be.`,
      emailSignature({ officerName: sender?.name, officerDept: sender?.dept }),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

// ---------- HTML ----------

const RED = "#B31B1B";
const MUTED = "#5F6368";
const FONT = "font-family:Arial,Helvetica,sans-serif;";
const TEXT = "font-size:15px;line-height:22px;";
const SMALL = `font-size:13px;line-height:19px;color:${MUTED};`;

const esc = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const TABLE = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';
const row = (inner: string, style = "") => `<tr><td style="${FONT}color:#222222;${style}">${inner}</td></tr>`;

/** The padding is on the link, so the whole button can be clicked. Outlook's older Windows app ignores
 *  that and uses `mso-padding-alt`: the button looks the same there, but only its words are the link. */
const buttonHtml = (label: string, url: string) =>
  row(
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td bgcolor="${RED}" style="background-color:${RED};border-radius:6px;mso-padding-alt:12px 22px;">` +
      `<a href="${esc(url)}" style="display:inline-block;padding:12px 22px;${FONT}font-size:15px;line-height:18px;` +
      `font-weight:bold;color:#ffffff;text-decoration:none;">${esc(label)}</a></td></tr></table>`,
    "padding:8px 0 4px 0;",
  );

/** The line an inbox shows after the subject, then blanks so it doesn't go on into the greeting. */
function previewHtml(grants: EmailGrant[]): string {
  const lines = grants.map((g) => {
    const { label, value } = dateFact(g);
    return `${g.subject ? `${g.subject[0].toUpperCase()}${g.subject.slice(1)}` : g.title}. ${label}: ${value}.`;
  });
  return (
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${esc(lines.join(" ").slice(0, 200))}` +
    `${"&#847;&zwnj;&nbsp;".repeat(60)}</div>`
  );
}

/** The sender's words. Bullets, which name the reader's own work, are set small under the reason. */
const wordsHtml = (text: string): string =>
  parseEmailBody(text)
    .map((b) =>
      b.kind === "ul"
        ? b.items.map((i) => row(linkHtml(i), `padding:0 0 6px 0;${SMALL}`)).join("") + row("", "height:12px;line-height:12px;font-size:1px;")
        : row(
            b.lines.map((l) => (l.label ? `<strong>${esc(l.label)}</strong>` : "") + linkHtml(l.text)).join("<br>"),
            `padding:0 0 ${b.lines[0].label ? 6 : 14}px 0;${TEXT}`,
          ),
    )
    .join("");

function grantCard(g: EmailGrant): string {
  const cell = `padding:5px 0;${FONT}color:#222222;font-size:14px;line-height:20px;vertical-align:top;`;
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
    row(`${TABLE}>${table}</table>`) +
    (g.url ? buttonHtml(`View the call on ${new URL(g.url).hostname.replace(/^www\./, "")}`, g.url) : "");
  return row(
    `${TABLE} style="border:1px solid #D5D8DC;border-radius:8px;border-collapse:separate;"><tr>` +
      `<td style="padding:16px 18px;">${TABLE}>` +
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
    html:
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      `<title>${esc(w.subject)}</title></head><body style="margin:0;padding:0;">${previewHtml(grants)}` +
      `${TABLE} style="max-width:600px;"><tr><td style="padding:16px;">${TABLE}>` +
      wordsHtml(w.before) +
      grants.map(grantCard).join("") +
      wordsHtml(w.after) +
      row(esc(footnote(senderName)), `padding:12px 0 0 0;font-size:12px;line-height:18px;color:${MUTED};`) +
      "</table></td></tr></table></body></html>",
  };
}
