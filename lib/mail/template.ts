/**
 * HTML and plain-text bodies for emails Scholars sends to people (first use:
 * the ORCID invitation, `lib/mail/orcid-invite.ts`). A port of the CViche
 * notification template, so the two read as one family: the WCM ITS logo on a
 * manila ground, a white card with a 4px red top rule holding the wordmark,
 * headline, greeting, copy and one filled button, then the ITS name and an
 * "About" line under the card.
 *
 * Table layout and inline CSS so it holds up in Outlook desktop. The <style>
 * block carries only the small-screen rules and the dark palette; a client
 * that drops it shows the light desktop design. Dark mode is declared
 * (`color-scheme: light dark`) and every colour is set again under
 * `prefers-color-scheme: dark` (Apple Mail, Outlook for Mac / iOS) and under
 * `[data-ogsc]` / `[data-ogsb]` (Outlook.com, new Outlook for Windows).
 *
 * No web fonts and no remote images: the logo is a CID attachment, which
 * Outlook shows without the "download pictures" prompt. `inlineImagesFor`
 * returns exactly the ones the HTML names.
 *
 * Every interpolated value is HTML-escaped.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import type { InlineImage } from "@/lib/edit/mailer";

const WCM_RED = "#B31B1B";
const MANILA = "#F3EAD7";
const CARD_BORDER = "#E6DAC1";
const INK = "#222222";
const MUTED = "#5F5A50";
const FONT = "Arial, Helvetica, sans-serif";
const MAX_WIDTH_PX = 600;

const DARK_GROUND = "#1C1A16";
const DARK_CARD = "#26231E";
const DARK_BORDER = "#3A352C";
const DARK_INK = "#EDE6D8";
const DARK_MUTED = "#B5AC9C";
const DARK_LINK = "#FF9A8F";
const DARK_RED_RULE = "#C8372D";

const ITS_LOGO_CID = "wcm-its-logo";
const DARK_CID_SUFFIX = "-dark";
const ITS_LOGO_WIDTH_PX = 280;
const ITS_LOGO_HEIGHT_PX = 34; // 703x85 scaled to the width

// ponytail: read from the repo at send time. Fine for the ETL image (full
// source tree). A sender inside the Next server bundle would need these traced
// into the standalone output; import them as modules then.
const ASSET_DIR = path.join(process.cwd(), "lib", "mail", "assets");
const LOGO_FILES: Record<string, string> = {
  [ITS_LOGO_CID]: "wcm-its-logo.png",
  [ITS_LOGO_CID + DARK_CID_SUFFIX]: "wcm-its-logo-dark.png",
};

/** ITS's official name, as on its banner. */
export const SIGNATURE = "Weill Cornell Medicine Information Technologies & Services";
export const SUPPORT_EMAIL = "support@med.cornell.edu";
export const ABOUT_TEXT = "Scholars is Weill Cornell Medicine's directory of its researchers and their work.";
export const FALLBACK_GREETING = "Hello,";
const TITLES = new Set(["dr", "dr.", "prof", "prof.", "professor", "mr", "mr.", "ms", "ms.", "mrs", "mrs."]);

/** One paragraph: text, then an optional bold value, then an optional link. */
export type Para = {
  text: string;
  /** Shown in bold after the text (an identifier the reader should recognise). */
  strong?: string;
  link?: { url: string; label: string };
};

export type EmailContent = {
  headline: string;
  greeting?: string;
  paragraphs: Para[];
  cta?: { label: string; url: string };
  /** Smaller, muted paragraphs under the button. */
  after?: Para[];
  /** "Don't email me about this again" link in the footer. */
  optOutUrl?: string;
};

/** `Hi <FirstName>,` from the first word that is not a leading title; `Hello,` when there is none. */
export function greetingFor(displayName: string | null | undefined): string {
  const words = (displayName ?? "").split(/\s+/).filter(Boolean);
  while (words.length && TITLES.has(words[0].toLowerCase())) words.shift();
  return words.length ? `Hi ${words[0]},` : FALLBACK_GREETING;
}

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------- plain text ----------

function paraText(p: Para): string {
  return [p.text, p.strong, p.link ? `${p.link.label}: ${p.link.url}` : undefined].filter(Boolean).join(" ");
}

export function renderText(c: EmailContent): string {
  const blocks = [
    c.headline,
    c.greeting ?? FALLBACK_GREETING,
    ...c.paragraphs.map(paraText),
    c.cta ? `${c.cta.label}: ${c.cta.url}` : undefined,
    ...(c.after ?? []).map(paraText),
    SIGNATURE,
    `${ABOUT_TEXT} Questions? Contact ${SUPPORT_EMAIL}.`,
    c.optOutUrl ? `Don't email me about this again: ${c.optOutUrl}` : undefined,
  ];
  return blocks.filter(Boolean).join("\n\n") + "\n";
}

// ---------- HTML ----------

function link(url: string, label: string): string {
  return `<a class="lk" href="${esc(url)}" style="color:${WCM_RED};text-decoration:underline;">${esc(label)}</a>`;
}

function row(inner: string, style = "", cls = ""): string {
  return `<tr><td class="tx${cls ? ` ${cls}` : ""}" style="font-family:${FONT};color:${INK};${style}">${inner}</td></tr>`;
}

function paraInner(p: Para): string {
  const strong = p.strong ? ` <strong>${esc(p.strong)}</strong>` : "";
  const a = p.link ? ` ${link(p.link.url, p.link.label)}` : "";
  return `${esc(p.text)}${strong}${a}`;
}

function paraHtml(p: Para): string {
  return row(paraInner(p), "padding:0 0 14px 0;font-size:15px;line-height:22px;");
}

function afterHtml(p: Para): string {
  return row(paraInner(p), `padding:14px 0 0 0;font-size:13px;line-height:19px;color:${MUTED};`, "mu");
}

function img(cid: string, cls: string, display: string): string {
  return (
    `<img class="${cls}" src="cid:${cid}" width="${ITS_LOGO_WIDTH_PX}" height="${ITS_LOGO_HEIGHT_PX}" alt="${esc(SIGNATURE)}" ` +
    `style="display:${display};border:0;outline:none;width:${ITS_LOGO_WIDTH_PX}px;max-width:100%;height:auto;">`
  );
}

/** The light logo plus its dark twin, hidden until the dark rules show it. The
 *  twin is kept from Outlook desktop, which would otherwise show both. */
function itsLogo(): string {
  return `${img(ITS_LOGO_CID, "its lt", "block")}<!--[if !mso]><!-->${img(ITS_LOGO_CID + DARK_CID_SUFFIX, "its dk", "none")}<!--<![endif]-->`;
}

/** A VML rounded rectangle for Outlook desktop, an anchor for everyone else. */
function buttonHtml(label: string, url: string): string {
  const href = esc(url);
  const width = Math.max(160, 48 + 9 * label.length);
  const vml =
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" ` +
    `href="${href}" style="height:44px;v-text-anchor:middle;width:${width}px;" arcsize="14%" stroke="f" fillcolor="${WCM_RED}">` +
    `<w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold;">${esc(label)}</center>` +
    `</v:roundrect><![endif]-->`;
  const anchor =
    `<!--[if !mso]><!--><a class="btn" href="${href}" style="display:inline-block;background-color:${WCM_RED};color:#ffffff;` +
    `font-family:${FONT};font-size:15px;font-weight:bold;line-height:18px;text-decoration:none;padding:13px 24px;` +
    `border-radius:6px;text-align:center;">${esc(label)}</a><!--<![endif]-->`;
  return row(vml + anchor, "padding:8px 0 4px 0;");
}

function footerHtml(c: EmailContent): string {
  const about =
    `<strong class="tx" style="color:${INK};">About Scholars.</strong> ${esc(ABOUT_TEXT)} ` +
    `Questions? Contact ${link(`mailto:${SUPPORT_EMAIL}`, SUPPORT_EMAIL)}.`;
  const muted = `padding:0 4px;font-size:12px;line-height:18px;color:${MUTED};`;
  return (
    row(esc(SIGNATURE), "padding:16px 4px 8px 4px;font-size:13px;line-height:19px;font-weight:bold;") +
    row(about, muted, "mu") +
    (c.optOutUrl ? row(link(c.optOutUrl, "Don't email me about this again"), `${muted}padding-top:10px;`, "mu") : "")
  );
}

// selector -> declarations in dark mode. Order matters: a later rule wins over
// an earlier one of the same specificity (.mu and .wm over .tx).
const DARK_RULES: Array<[string, string]> = [
  [".bg", `background-color:${DARK_GROUND}`],
  [".cardbg", `background-color:${DARK_CARD};border-color:${DARK_BORDER};border-top-color:${DARK_RED_RULE}`],
  [".tx", `color:${DARK_INK}`],
  [".mu", `color:${DARK_MUTED}`],
  [".wm", `color:${DARK_LINK}`],
  [".lk", `color:${DARK_LINK}`],
  [".btn", `background-color:${DARK_INK};color:${DARK_GROUND}`],
  [".lt", "display:none"],
  [".dk", "display:block"],
];

function darkCss(prefix: string): string {
  return DARK_RULES.map(
    ([selector, decls]) => `${prefix}${selector}{${decls.split(";").map((d) => `${d} !important`).join(";")};}`,
  ).join("");
}

const STYLE =
  ":root{color-scheme:light dark;supported-color-schemes:light dark;}" +
  `@media (prefers-color-scheme:dark){${darkCss("")}}` +
  // Outlook.com and new Outlook for Windows mark their dark mode with these attributes.
  darkCss("[data-ogsc] ") +
  darkCss("[data-ogsb] ") +
  "@media only screen and (max-width:480px){" +
  ".outer{padding:20px 12px 28px 12px !important;}" +
  ".card{padding:16px 22px 22px 22px !important;}" +
  ".its{width:220px !important;}" +
  ".h{font-size:24px !important;line-height:30px !important;}" +
  ".btn{display:block !important;width:100% !important;box-sizing:border-box !important;}}";

function cardHtml(c: EmailContent): string {
  const inner =
    // ponytail: a text wordmark until the Scholars wordmark PNG pair exists;
    // swap for a second CID logo then (same pattern as the ITS one).
    row("Scholars", `padding:0 0 22px 0;font-size:22px;line-height:26px;font-weight:bold;color:${WCM_RED};`, "wm") +
    row(esc(c.headline), "padding:0 0 16px 0;font-size:28px;line-height:34px;font-weight:bold;", "h") +
    row(esc(c.greeting ?? FALLBACK_GREETING), "padding:0 0 14px 0;font-size:15px;line-height:22px;") +
    c.paragraphs.map(paraHtml).join("") +
    (c.cta ? buttonHtml(c.cta.label, c.cta.url) : "") +
    (c.after ?? []).map(afterHtml).join("");
  return (
    `<table class="cardbg" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ` +
    `style="background-color:#ffffff;border:1px solid ${CARD_BORDER};border-top:4px solid ${WCM_RED};border-radius:8px;` +
    `border-collapse:separate;"><tr><td class="card" style="padding:30px 36px 36px 36px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${inner}</table></td></tr></table>`
  );
}

/** The HTML part. The logo is referenced as a `cid:` image; send it with `inlineImagesFor(html)`. */
export function renderHtml(c: EmailContent): string {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">' +
    `<title>${esc(c.headline)}</title><style>${STYLE}</style></head>` +
    `<body class="bg" style="margin:0;padding:0;background-color:${MANILA};">` +
    `<table class="bg" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${MANILA};">` +
    `<tr><td class="outer" align="center" style="padding:32px 24px 40px 24px;">` +
    `<table role="presentation" width="${MAX_WIDTH_PX}" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${MAX_WIDTH_PX}px;">` +
    `<tr><td style="padding:0 0 16px 0;">${itsLogo()}</td></tr>` +
    `<tr><td>${cardHtml(c)}</td></tr>` +
    footerHtml(c) +
    "</table></td></tr></table></body></html>"
  );
}

/** The CID images `html` references, and only those, read from `lib/mail/assets`. */
export function inlineImagesFor(html: string): InlineImage[] {
  return Object.entries(LOGO_FILES)
    .filter(([cid]) => html.includes(`cid:${cid}"`))
    .map(([cid, filename]) => ({ cid, filename, content: readFileSync(path.join(ASSET_DIR, filename)) }));
}
