/**
 * Research Dean "Major Funding Digest" email → opportunity URL submissions.
 *
 * Run via `npm run etl:funding-digest`; wired weekly as FundingDigestWeekly in
 * cdk/lib/etl-stack.ts. The Office of the Research Dean mails a weekly digest
 * of ~60 funding opportunities; `funding@scholars-mail.weill.cornell.edu` is
 * subscribed, and SES (cdk/lib/inbound-mail-stack.ts) drops each message into
 * S3 under `funding/`. This step parses each digest item (title, link, section,
 * sponsor, deadline, nomination limit) and submits every NEW link to the same
 * `SUBMISSION` queue the /edit/grant-matcha intake panel writes
 * (lib/edit/opportunity-submission.ts). ReciterAI's daily
 * `ingest_submissions` drain fetches, judges, scores and persists them; the
 * nightly `etl:dynamodb` projection brings them back as `manual_url` rows.
 *
 * It also reads the Research Dean's limited-submission emails (limited-submissions.ts),
 * which arrive under many subjects: an email counts when a program in it has a WCM
 * internal deadline. What the email says travels with the link as `details`, so an
 * unreadable page no longer loses the grant. For a digest link the page still comes first.
 *
 * A limited program returns every year on the same link, so it is submitted once per
 * ROUND (link, title and WCM deadline); ReciterAI updates last year's grant. Everything
 * else is submitted once per link, ever.
 *
 * Dedup is STRICTER than the panel's findDuplicate: a URL already in the
 * corpus, or carrying ANY queue item (rejected and suppressed included), is
 * skipped. The panel lets a person resubmit a rejected URL on purpose; a weekly
 * re-read must not resubmit it every week, or undo a steward's suppression.
 *
 * The queue lives in the ONE `reciterai` table both envs share, so only prod
 * submits. Any other SCHOLARS_ENV (staging, local) parses and logs a dry run.
 *
 * Usage:
 *   npm run etl:funding-digest                   read INBOUND_MAIL_BUCKET/funding/
 *   npm run etl:funding-digest -- a.eml b.eml    parse hand-given emails
 */
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import { withEtlRun } from "@/lib/etl-run";
import {
  listSubmissions,
  normalizeOpportunityUrl,
  putSubmission,
  type OpportunitySubmission,
  type SubmissionDetails,
} from "@/lib/edit/opportunity-submission";
import {
  attachedEmails,
  htmlToLines,
  readBucketEmails,
  readEmail,
  REPLY_RE,
  unwrapLink,
  WCM_FROM_RE,
  type RawEmail,
} from "../news/clips";
import { datesIn, parseLimitedEmail, type LimitedProgram } from "./limited-submissions";

export const FUNDING_PREFIX = "funding/";
const SUBJECT_RE = /\bmajor funding digest\b/i;
const LIMITED_SUBJECT_RE = /\blimited submissions?\b/i;
/** Limited-submission emails have no fixed subject, so their sender is pinned to one mailbox. */
const RESEARCH_DEAN_RE = /(^|<)ResearchDean@med\.cornell\.edu>?\s*$/i;
/** Same stray-email tolerance as the clips step (see etl/news/clips.ts). */
const UNPARSED_FAIL_MS = 36 * 3_600_000;
/** A real digest lists ~60 items. An email carrying more than this is forged
 *  or malformed: its items are dropped and the run fails, since nothing
 *  reviews a submission before ReciterAI fetches it. Per email, so the first
 *  run's 30-day backlog of several real digests never trips it. */
const MAX_ITEMS_PER_EMAIL = 150;
/** The panel caps a note at 500 chars; so does the digest. */
const NOTE_MAX = 500;

/**
 * Bucket mail must pass DMARC at SES. SPF or DKIM alone authenticates some
 * domain, not necessarily the From domain WCM_FROM_RE checks; DMARC ties the
 * two together. `verdict` is sesAuthVerdict()'s string, which is lowercase
 * ("spf=pass dkim=pass dmarc=pass"), so the match ignores case.
 */
export function bucketAuthPasses(verdict: string): boolean {
  return /\bdmarc=pass\b/i.test(verdict);
}

export type DigestItem = {
  url: string;
  /** normalizeOpportunityUrl's key — https only, tracking params stripped. */
  normalizedUrl: string;
  title: string;
  section: string | null;
  sponsor: string | null;
  deadline: string | null;
  nominationLimit: string | null;
};

/** Opportunity listings start at the first of these headers ... */
const START_RE = /^(federal limited submission|nih funding opportunities|department of (war|defense))/i;
/** ... and end where the events section or the footer begins. */
const STOP_RE = /^(webinars\b|look out for our correspondence)/i;
/** A section header ("Industry Open Submission Programs"). */
const SECTION_RE = /(opportunities|programs)$/i;
const LINK_RE = /<([^\s<>]+)>/g;
/** Link text that points at a list, a booking page or a mailbox, not an opportunity. */
const NOISE_TEXT_RE = /\b(here|book now|click|rsvp|learn more|read more|more info(rmation)?|register)\b/i;
const NOISE_HOST_RE = /(^|\.)sharepoint\.com$/i;
const FIELD_RE = /^(?:(external|internal)\s+)?(deadline|nomination limit|loi deadline)\s*:\s*(.+)$/i;
const BULLET_RE = /^[•·▪*-]\s*/;

function opportunityLink(line: string): string | null {
  for (const m of line.matchAll(LINK_RE)) {
    const url = unwrapLink(m[1]);
    if (!url) continue;
    const u = new URL(url);
    // A route in the fragment ("portal/#competitionDetail/1", InfoReady-style)
    // is an SPA page: normalizeOpportunityUrl strips the fragment, so every such
    // item would collapse onto the portal root, which is SSO-gated and
    // unfetchable by the drain anyway.
    if (NOISE_HOST_RE.test(u.hostname) || /^#\/?[a-z]/i.test(u.hash)) continue;
    return url;
  }
  return null;
}

/** Parse one digest body (already in `Title<link>` line shape). */
export function parseDigestLines(text: string): DigestItem[] {
  const items: DigestItem[] = [];
  const seen = new Set<string>();
  let started = false;
  let section: string | null = null;
  let sponsor: string | null = null;
  let cur: DigestItem | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, " ").trim().replace(BULLET_RE, "");
    if (!line) continue;
    if (!started) {
      if (!START_RE.test(line)) continue;
      started = true;
    }
    if (STOP_RE.test(line)) break;

    const text = line.replace(LINK_RE, "").replace(/\s+/g, " ").trim();
    const url = opportunityLink(line);
    if (url) {
      // "Bone Marrow Failure Research Program<url> - Deadline: October 7, 2026"
      const [title, inlineDeadline] = text.split(/\s+-\s+deadline\s*:\s*/i);
      if (NOISE_TEXT_RE.test(title) || /^please\b/i.test(title)) continue;
      const norm = normalizeOpportunityUrl(url);
      if (!norm.ok || seen.has(norm.normalized)) {
        cur = null;
        continue;
      }
      seen.add(norm.normalized);
      cur = {
        url,
        normalizedUrl: norm.normalized,
        title: title.replace(/[.\s]+$/, "").slice(0, 300),
        section,
        sponsor,
        deadline: inlineDeadline?.trim() ?? null,
        nominationLimit: null,
      };
      items.push(cur);
      continue;
    }
    if (line.includes("<")) continue; // only noise links (mailto, "here", SharePoint)

    const f = text.match(FIELD_RE);
    if (f) {
      if (!cur) continue;
      const [, qualifier, field, value] = f;
      if (/nomination/i.test(field)) cur.nominationLimit = value;
      // The EXTERNAL deadline is the sponsor's; the internal one is WCM routing.
      else if (!qualifier || /external/i.test(qualifier)) cur.deadline = value;
      continue;
    }
    if (SECTION_RE.test(text) && text.length <= 80) {
      section = text;
      sponsor = null;
      cur = null;
      continue;
    }
    // A plain line is a topic or sponsor heading; the one nearest the item wins.
    // ponytail: topic headings ("Cancer Research") also land here, and the
    // sponsor line that follows overwrites them. Good enough for a note.
    // Instructions ("Please click on the program link …") are sentences, not headings.
    if (text.length <= 120 && !/^please\b/i.test(text) && !/[.:]$/.test(text)) sponsor = text;
  }
  return items;
}

/** Parse a raw digest email: HTML part when it yields items, else plain. */
export function parseFundingDigest(raw: string): DigestItem[] {
  const e = readEmail(raw);
  const fromHtml = e.html ? parseDigestLines(htmlToLines(e.html)) : [];
  return fromHtml.length ? fromHtml : e.plain ? parseDigestLines(e.plain) : [];
}

export function digestNote(item: DigestItem, digestDate: string): string {
  return [
    `Research Dean funding digest ${digestDate}`,
    item.section,
    item.sponsor,
    item.deadline ? `Deadline: ${item.deadline}` : null,
    item.nominationLimit ? `Nomination limit: ${item.nominationLimit}` : null,
  ]
    .filter(Boolean)
    .join(" · ")
    .slice(0, NOTE_MAX);
}

/** One thing to queue, from either kind of email. */
export type QueueItem = {
  url: string;
  normalizedUrl: string;
  title: string;
  note: string;
  /** Null sends the link alone, and ReciterAI reads the page as before. */
  details: SubmissionDetails | null;
};

const SENTENCE_RE = /^(there|for|have|if|please|visit|see)\b/i;

/** A digest's NIH deadline can be the notice's expiry date, years away; the page knows better. */
const MAX_DEADLINE_DAYS = 400;

export function digestQueueItem(item: DigestItem, date: string): QueueItem {
  const day = datesIn(item.deadline ?? "", date)[0]?.day ?? "";
  const near = day && (Date.parse(day) - Date.parse(date)) / 86_400_000 <= MAX_DEADLINE_DAYS;
  return {
    url: item.url,
    normalizedUrl: item.normalizedUrl,
    title: item.title,
    note: digestNote(item, date),
    // A digest line is often an instruction, not a name ("Have questions about ...").
    details: item.title.length > 150 || SENTENCE_RE.test(item.title)
      ? null
      : {
          title: item.title,
          // The nearest heading may be a topic ("Cancer Research"), so it stays in the note.
          sponsor: "",
          description: "",
          eligibility: "",
          budget: "",
          limit: item.nominationLimit ?? "",
          shared_with_ithaca: null,
          internal_deadline: "",
          sponsor_deadline: near ? day : "",
          anticipated: false,
          email_date: date,
          wcm_page: "",
          // Its page may list several awards and names them better than the digest does.
          page_first: true,
        },
  };
}

/** Null when the email gives the program no usable link: the queue is keyed on one. */
export function limitedQueueItem(p: LimitedProgram, date: string): QueueItem | null {
  for (const link of [p.funderUrl, p.wcmPage]) {
    const url = link.replace(/^http:/i, "https:");
    const norm = normalizeOpportunityUrl(url);
    if (!norm.ok) continue;
    return {
      url,
      normalizedUrl: norm.normalized,
      title: p.title,
      note: [
        `Research Dean limited submission ${date}`,
        p.internalDeadline && `WCM deadline: ${p.internalDeadline}`,
        p.sponsorDeadline && `Sponsor deadline: ${p.sponsorDeadline}`,
        p.limit && `Limit: ${p.limit}`,
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, NOTE_MAX),
      details: {
        title: p.title,
        sponsor: "",
        description: p.description,
        eligibility: p.eligibility,
        budget: p.budget,
        limit: p.limit,
        shared_with_ithaca: p.sharedWithIthaca,
        internal_deadline: p.internalDeadline,
        sponsor_deadline: p.sponsorDeadline,
        anticipated: p.anticipated,
        email_date: date,
        wcm_page: p.wcmPage,
        page_first: false,
      },
    };
  }
  return null;
}

const titleKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Both readings of one email. A program found by both keeps the limited-submission one,
 *  which knows WCM's deadline. */
export function mergeItems(limited: QueueItem[], digest: QueueItem[]): QueueItem[] {
  const urls = new Set(limited.map((i) => i.normalizedUrl));
  const titles = new Set(limited.map((i) => titleKey(i.title)));
  return [...limited, ...digest.filter((i) => !urls.has(i.normalizedUrl) && !titles.has(titleKey(i.title)))];
}

/** Links whose path is bare: a portal where every program shares one normalized link. */
const isPortal = (normalizedUrl: string) => new URL(normalizedUrl).pathname === "/";

/**
 * The items to submit. With no WCM deadline: not already in the corpus, and not carrying
 * ANY queue item, whatever its status (see the module doc for why this is stricter than
 * the panel's findDuplicate). With one: not already queued for this round; the corpus is
 * not asked, because it holds last year's round. A suppressed link stays blocked for good.
 */
export function newSubmissions(
  items: QueueItem[],
  corpusUrls: Iterable<string>,
  submissions: ReadonlyArray<Pick<OpportunitySubmission, "normalizedUrl" | "round"> & { status?: string }>,
): QueueItem[] {
  const known = new Set(submissions.map((s) => s.normalizedUrl));
  for (const u of corpusUrls) {
    const n = normalizeOpportunityUrl(u);
    if (n.ok) known.add(n.normalized);
  }
  const roundKey = (url: string, title: string, deadline: string) => [url, titleKey(title), deadline].join("|");
  const rounds = new Set(
    submissions.flatMap((s) => (s.round ? [roundKey(s.normalizedUrl, s.round.title, s.round.internalDeadline)] : [])),
  );
  const suppressed = submissions.filter((s) => s.status === "suppressed");
  const isSuppressed = (it: QueueItem) =>
    suppressed.some(
      (s) =>
        s.normalizedUrl === it.normalizedUrl &&
        (!s.round || !isPortal(it.normalizedUrl) || titleKey(s.round.title) === titleKey(it.title)),
    );
  const out: QueueItem[] = [];
  for (const it of items) {
    const deadline = it.details?.internal_deadline;
    if (deadline) {
      const key = roundKey(it.normalizedUrl, it.title, deadline);
      if (rounds.has(key) || isSuppressed(it)) continue;
      rounds.add(key);
    } else if (known.has(it.normalizedUrl)) continue;
    known.add(it.normalizedUrl); // the same link in two digests submits once
    out.push(it);
  }
  return out;
}

function isoDate(header: string | null, fallbackMs: number): string {
  const t = header ? Date.parse(header) : NaN;
  return new Date(Number.isNaN(t) ? fallbackMs : t).toISOString().slice(0, 10);
}

async function main(): Promise<number> {
  const files = process.argv.slice(2);
  const fromBucket = files.length === 0;
  const raws: RawEmail[] = fromBucket
    ? await readBucketEmails(FUNDING_PREFIX)
    : files.map((f) => ({ raw: readFileSync(f).toString("latin1"), receivedAt: Date.now() }));

  const found: { item: QueueItem; date: string }[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const unparsed: string[] = [];
  const oversized: string[] = [];
  let skipped = 0;
  for (const { raw: delivered, receivedAt } of raws) {
    const outer = readEmail(delivered);
    // The delivered email, then any digests attached to it (attachedEmails).
    for (const raw of [delivered, ...attachedEmails(delivered)]) {
      const e = raw === delivered ? outer : readEmail(raw);
      // Noise filter, not a trust boundary: the drain's judge decides what
      // becomes an opportunity, and a steward can suppress any submission.
      const authentic =
        !fromBucket ||
        (!REPLY_RE.test(e.subject) &&
          WCM_FROM_RE.test(outer.from) &&
          bucketAuthPasses(outer.authVerdict) &&
          outer.virusVerdict !== "FAIL" &&
          outer.spamVerdict !== "FAIL");
      const isDigest = SUBJECT_RE.test(e.subject);
      const isLimited = LIMITED_SUBJECT_RE.test(e.subject);
      const date = isoDate(e.date, receivedAt);
      const programs =
        authentic && !REPLY_RE.test(e.subject) && RESEARCH_DEAN_RE.test(e.from.trim())
          ? parseLimitedEmail(raw, date)
          : [];
      if (!authentic || !(isDigest || isLimited || programs.length)) {
        // Unlike clips, submissions go to ReciterAI's fetcher with no human in
        // between, so bucket mail must also pass DMARC (the From header is
        // forgeable; see bucketAuthPasses). Logged, so a real digest the list server fails auth on is
        // visible rather than silently lost.
        if (fromBucket && (isDigest || isLimited)) {
          console.warn(`[FundingDigest] skipped "${e.subject}" from ${outer.from} (${outer.authVerdict})`);
        }
        skipped++;
        continue;
      }
      const limited: QueueItem[] = [];
      for (const p of programs) {
        if (p.flags.length) console.warn(`[FundingDigest] check "${p.title}" (${date}): ${p.flags.join("; ")}`);
        const item = limitedQueueItem(p, date);
        if (item) limited.push(item);
        else console.warn(`[FundingDigest] no usable link for "${p.title}" (${date}); not submitted`);
      }
      const items = mergeItems(limited, isDigest ? parseFundingDigest(raw).map((i) => digestQueueItem(i, date)) : []);
      if (items.length > MAX_ITEMS_PER_EMAIL) {
        oversized.push(`${e.subject} (${items.length} items)`);
        continue;
      }
      if (items.length === 0 && programs.length === 0 && Date.now() - receivedAt <= UNPARSED_FAIL_MS) unparsed.push(e.subject);
      for (const item of items) {
        const closes = item.details?.internal_deadline;
        if (!closes || closes >= today) found.push({ item, date });
      }
    }
  }
  // Oldest first: ReciterAI drains in order, so an extended deadline lands after the first one.
  found.sort((a, b) => a.date.localeCompare(b.date));

  const corpus = await db.write.opportunity.findMany({ select: { sourceUrl: true } });
  const queue = await listSubmissions();
  const fresh = newSubmissions(
    found.map((f) => f.item),
    corpus.map((c) => c.sourceUrl),
    queue,
  );
  const dateOf = new Map(found.map((f) => [f.item, f.date]));

  const submit = process.env.SCHOLARS_ENV === "prod";
  let submitted = 0;
  if (submit) {
    for (const it of fresh) {
      await putSubmission({
        url: it.url,
        normalizedUrl: it.normalizedUrl,
        note: it.note,
        submittedBy: `digest:${dateOf.get(it)!}`,
        details: it.details,
      });
      submitted++;
    }
  }
  console.log(
    `[FundingDigest] ${JSON.stringify({ event: "funding_digest_complete", dryRun: !submit, emails: raws.length, skipped, items: found.length, new: fresh.length, submitted })}`,
  );
  if (!submit) for (const it of fresh) {
    const closes = it.details?.internal_deadline;
    console.log(`[FundingDigest] would submit ${it.url} — ${it.title}${closes ? ` (WCM deadline ${closes})` : ""}`);
  }
  if (oversized.length) {
    throw new Error(`[FundingDigest] dropped email(s) over the ${MAX_ITEMS_PER_EMAIL}-item cap: ${oversized.join(" | ")}`);
  }
  if (unparsed.length) {
    throw new Error(`[FundingDigest] ${unparsed.length} digest(s) parsed to zero items: ${unparsed.join(" | ")}`);
  }
  return submitted;
}

if (process.env.NODE_ENV !== "test" && process.argv[1] && /etl[\\/]opportunities[\\/]funding-digest/.test(process.argv[1])) {
  withEtlRun("FundingDigest", main)
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => db.write.$disconnect());
}
