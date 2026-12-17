/**
 * Limited-submission programs in a Research Dean email. Rules only, no AI.
 *
 * Every program has an "Internal Deadline" line (WCM's own competition); its title is the
 * line above, and labelled fields follow ("Number of Applications:", "Budget:", ...). The
 * rules were proven on 245 archived emails, 2018 to 2026, before they were ported here.
 *
 * ponytail: one 2018 layout puts labels and values in separate columns, so its limit comes
 * out empty. No current email uses it.
 */
import { htmlToLines, readEmail, unwrapLink } from "../news/clips";

export type LimitedProgram = {
  title: string;
  description: string;
  eligibility: string;
  budget: string;
  limit: string;
  /** null = the email does not say. */
  sharedWithIthaca: boolean | null;
  /** ISO day; "" when the email says to ask the department. */
  internalDeadline: string;
  /** ISO day; "" when not stated. */
  sponsorDeadline: string;
  /** The sponsor has not opened it yet. */
  anticipated: boolean;
  /** The program's own page on the WCM funding site. */
  wcmPage: string;
  funderUrl: string;
  /** What looked wrong in the email, for the log. */
  flags: string[];
};

const DAY_MS = 86_400_000;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const DAYS = "sun mon tue wed thu fri sat".split(" ");
const DATE_RE =
  /(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? +)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? +(\d{1,2})(?:st|nd|rd|th)?(?:,? +(20\d\d))?/gi;

const ANCHOR_RE =
  /^\W*(?:WCM )?Internal (?:(?:Applications?|Review|Nomination) )?Deadline(?: Extended)?(?: to)?(\s*:)?(.*)$/i;
const LABELS: ReadonlyArray<[field: string, pattern: string]> = [
  ["description", "(?:programs? )?(?:description|objectives?)(?: of (?:the )?programs?)?|summary|foundation focus|grant focus|purpose|mission|foundation description"],
  ["limit", "number of (?:applications?(?: allowed)?|submissions? allowed|nominations?)|wcm submissions allowed|(?:internal )?nomination limit|limit on number of proposals per organization|(?:# of|allowed) institutional nominees"],
  ["budget", "budget|level of support|award amount|funding amount"],
  ["eligibility", "eligib\\w+(?: (?:criteria|of programs?))?(?: for \\w+)?|eligible candidates"],
  ["external", "(?:external|letter of inquiry \\(loi\\)|loi|sponsor|pre-proposal submission|foundation) deadline"],
  ["other", "how to submit(?: internal application)?|number of awards(?: given)?|selection criteria|ineligibility criteria|internal application requirements|(?:foundation|program) website|internal submission details|more information|important links|scope of research|application receipt date\\(s\\)|replaces|reminder|please note"],
];
const LABEL_RES = LABELS.map(([field, p]) => [field, new RegExp(`^\\W*(?:${p})\\s*:\\s*(.*)$`, "i")] as const);
const FOOTER_RE =
  /look out for our correspondence|^connect with us|^to subscribe|access new funding database|^new limited submission funding|^other funding|^every (sunday|monday|tuesday)|^federal open submission|^foundation (funding|open)|^unsubscribe/i;
const NOTE_RE =
  /^\W*(please note|note:|\(?short.?fuse|reminder|the programs? (listed|announced)|this is a|see below|WCM candidates|-{3,}|\*{3}|location:|(non- ?)?covid-19-related|\[\[(click|access|faq))/i;
const SECTION_RE = /^(federal|foundation|non-federal)? ?limited submissions?( programs?| (funding|research) opportunit\w+)?$/i;
/** WCM's own forms and pages, and lists of past winners. */
const NOT_PROGRAM_RE = /weill|qualtrics|med\.cornell|zoom\.us|winner|awardee|recipient/i;
const LINK_RE = /\[\[(.*?)\]\]<(.*?)>/g;
/** The sponsor has not opened the round: "(Anticipated)", "(Tentative)", "- Anticipated". */
const PENDING_RE = /\s*(?:\(\s*(?:anticipated|tentative)\s*\)|[-–]\s*(?:anticipated|tentative)\s*$)/gi;

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (isoDay: string) => Date.parse(`${isoDay}T00:00:00Z`);

type FoundDate = { day: string; weekday: string };

/** Every date in `s`. A missing year means the next time that day comes after the email. */
export function datesIn(s: string, sent: string): FoundDate[] {
  const out: FoundDate[] = [];
  for (const [, weekday, month, d, year] of s.matchAll(DATE_RE)) {
    const m = MONTHS.indexOf(month.toLowerCase().slice(0, 3));
    let y = Number(year ?? sent.slice(0, 4));
    if (!year && (dayMs(sent) - Date.UTC(y, m, Number(d))) / DAY_MS > 14) y += 1;
    const ms = Date.UTC(y, m, Number(d));
    if (new Date(ms).getUTCMonth() !== m) continue; // February 30
    out.push({ day: iso(ms), weekday: (weekday ?? "").toLowerCase().slice(0, 3) });
  }
  return out;
}

/** `[[text]]<url>` → `text`, with bullets and padding trimmed. */
function plain(s: string): string {
  return s.replace(LINK_RE, "$1").replace(/\s+/g, " ").replace(/^[\s•·*]+|[\s•·*]+$/g, "");
}

function labelled(line: string): { field: string; value: string } | null {
  for (const [field, re] of LABEL_RES) {
    const m = re.exec(line);
    if (m) return { field, value: m[1] };
  }
  return null;
}

/** Undo Outlook and Proofpoint link wrapping; "" for anything that is not a web link. */
function unwrap(href: string): string {
  const v3 = /urldefense[^/]*\/v3\/__(.+?)__;/.exec(href);
  if (v3) return unwrap(v3[1]);
  if (/urldefense[^/]*\/v2\//.test(href)) {
    const u = /[?&]u=([^&]+)/.exec(href)?.[1];
    if (u) {
      try {
        return unwrap(decodeURIComponent(u.replace(/-/g, "%").replace(/_/g, "/")));
      } catch {
        return "";
      }
    }
  }
  const url = unwrapLink(href) ?? "";
  return url !== href && url.includes("urldefense") ? unwrap(url) : url; // wrapped twice
}

/** An email's HTML as lines, each link written `[[text]]<url>`. */
export function limitedLines(html: string): string[] {
  const marked = html
    .replace(/<!--[\s\S]*?-->/g, "")
    // htmlToLines breaks a line where a block ends; a block can also start mid-line.
    .replace(/<(?=(?:p|div|li|tr|td|h[1-4]|ul|ol|table)\b)/gi, "<br><")
    .replace(/<a\b(?=[^>]*\bhref)/gi, "[[$&");
  return toLines(htmlToLines(marked));
}

/** Text in htmlToLines' shape, where a link is `text<url>`, to this parser's lines. */
function toLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/\[\[([^<]*)<([^>]*)>/g, (_, t: string, u: string) => (t.trim() || u ? `[[${t}]]<${unwrap(u)}>` : ""))
        .replace(/[\s\u200b\ufeff]+/g, " ")
        .trim(),
    )
    .filter((l) => l && !/^\[\[\s*\]\]<.*>$/.test(l));
}

type Anchor = { titleAt: number; at: number; title: string; dates: FoundDate[] };

function findAnchors(lines: string[], sent: string): Anchor[] {
  const anchors: Anchor[] = [];
  lines.forEach((line, i) => {
    const m = ANCHOR_RE.exec(plain(line));
    if (!m) return;
    const rest = m[2].trim();
    if (rest.endsWith(":") && !m[1]) return; // the summary at the top: "Internal Deadline May 1:"
    const next = lines[i + 1] ?? "";
    if (!m[1] && !(labelled(next) || NOTE_RE.test(next) || ANCHOR_RE.test(plain(next)))) return;

    let dates = datesIn(rest, sent);
    for (let j = i + 1; j < Math.min(i + 6, lines.length) && !dates.length && !rest; j++) {
      dates = datesIn(lines[j], sent); // the value is on a later line
    }
    const askDepartment = /contact/i.test(rest);
    if (!dates.length && !askDepartment) {
      // Wrong text after the label: take the date on this program's apply link.
      for (const l of lines.slice(i + 1)) {
        if (ANCHOR_RE.test(plain(l))) break;
        if (/click here to (apply|submit)/i.test(l) && datesIn(plain(l), sent).length) {
          dates = datesIn(plain(l), sent);
          break;
        }
      }
      if (!dates.length) return;
    }

    // The title is the nearest line above that is not a note or a label.
    let t = i - 1;
    while (t > 0 && i - t < 7 && (NOTE_RE.test(lines[t]) || labelled(lines[t]) || plain(lines[t]).length > 260)) t--;
    if (t < 0 || ANCHOR_RE.test(plain(lines[t]))) return;
    let title = plain(lines[t]);
    const count = (c: string) => title.split(c).length - 1;
    while (t > 0 && (title.startsWith("(") || /^(for |and )/.test(title) || count(")") > count("("))) {
      t -= 1; // wrapped over two lines
      title = `${plain(lines[t])} ${title}`;
    }
    if (t > 0) {
      const joined = `${plain(lines[t - 1])} - ${title}`;
      if (lines.slice(0, t - 1).some((l) => plain(l) === joined)) {
        title = joined; // funder on one line, program on the next; the summary shows both
        t -= 1;
      }
    }
    if (!SECTION_RE.test(title)) anchors.push({ titleAt: t, at: i, title, dates });
  });
  return anchors;
}

function ithaca(limit: string): boolean | null {
  if (/\bnot (?:including|shared with|involving) ithaca|ithaca not involved|does not involve ithaca/i.test(limit)) return false;
  if (/\b(?:including|shared with) ithaca|single entity/i.test(limit)) return true;
  return null;
}

/** Text that becomes public on the grant must not carry a staff mailbox. */
const publicText = (s: string) => s.replace(/\S+@\S+\.\S+/g, "").replace(/ {2,}/g, " ").trim().slice(0, 4000);

export function parseLimitedLines(lines: string[], sent: string): LimitedProgram[] {
  const anchors = findAnchors(lines, sent);
  return anchors.map(({ titleAt, at, title, dates }, k) => {
    let end = anchors[k + 1]?.titleAt ?? lines.length;
    for (let j = at + 1; j < end; j++) if (FOOTER_RE.test(plain(lines[j]))) end = j;
    const block = lines.slice(titleAt, end);

    const fields: Record<string, string[]> = {};
    let current: string | null = null;
    for (const l of block) {
      const label = labelled(plain(l));
      let value = plain(l);
      if (label) {
        current = label.field;
        value = label.value;
      } else if (ANCHOR_RE.test(plain(l)) || /^\W*(\[\[)?click here/i.test(l)) {
        current = null;
      }
      if (current && value) (fields[current] ??= []).push(value);
    }
    const field = (name: string) => (fields[name] ?? []).join("\n");
    const links = block.flatMap((l) => [...l.matchAll(LINK_RE)].map(([, text, url]) => ({ text, url }))).filter((x) => x.url);

    const flags: string[] = [];
    let internalDeadline = "";
    if (dates.length) {
      // The deadline line wins; the apply link is used only when the line cannot be right.
      const plausible = (day: string) => {
        const ahead = (dayMs(day) - dayMs(sent)) / DAY_MS;
        return ahead >= -10 && ahead <= 400;
      };
      const onApplyLink = links.filter((x) => /apply|submit/i.test(x.text)).flatMap((x) => datesIn(x.text, sent).map((d) => d.day));
      internalDeadline = dates[0].day;
      const better = onApplyLink.find(plausible);
      if (!plausible(internalDeadline) && better) {
        flags.push(`deadline line said ${internalDeadline}, used the apply link`);
        internalDeadline = better;
      } else if (onApplyLink[0] && onApplyLink[0] !== internalDeadline) {
        flags.push(`apply link says ${onApplyLink[0]}`);
      }
      if (!plausible(internalDeadline)) flags.push("deadline is far from the email date");
      const { weekday, day } = dates[0];
      if (weekday && day === internalDeadline && DAYS[new Date(dayMs(day)).getUTCDay()] !== weekday) {
        flags.push(`weekday does not match (${weekday})`);
      }
    } else {
      flags.push("no internal date given");
    }

    const heading = lines.slice(titleAt, at + 2).map(plain).join(" ");
    const limit = field("limit");
    return {
      title: title.replace(PENDING_RE, "").trim().slice(0, 300),
      description: publicText(field("description")),
      eligibility: publicText(field("eligibility")),
      budget: publicText(field("budget")),
      limit: limit.slice(0, 1000),
      sharedWithIthaca: ithaca(limit),
      internalDeadline,
      sponsorDeadline: datesIn((fields.external ?? []).join(" "), sent)[0]?.day ?? "",
      anticipated: /anticipated|\(tentative\)|not (yet )?(issued|release)/i.test(heading),
      wcmPage: links.find((x) => /research\.weill\.cornell\.edu\S*funding-opportunities\/(?!wcm-funding-database)/i.test(x.url))?.url ?? "",
      funderUrl: links.find((x) => !NOT_PROGRAM_RE.test(x.url))?.url ?? "",
      flags,
    };
  });
}

/** Programs in a raw email, from its HTML part when there is one. */
export function parseLimitedEmail(raw: string, sent: string): LimitedProgram[] {
  const e = readEmail(raw);
  if (e.html) return parseLimitedLines(limitedLines(e.html), sent);
  // Outlook's plain part writes a link `text<url>`; mark it the same way.
  return e.plain ? parseLimitedLines(toLines(e.plain.replace(/(^|\n)([^<\n]*)<(?=https?:)/g, "$1[[$2<")), sent) : [];
}
