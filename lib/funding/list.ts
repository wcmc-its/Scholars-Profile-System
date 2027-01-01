/**
 * The signed-in funding list (`/edit/funding`): every live grant, for anyone signed in.
 *
 * Kept apart from `GET /api/opportunities`, which is for staff and returns who hid a grant and
 * why. Nothing about staff leaves here. 🔴 The WCM limits do, so never serve this from a public
 * route. Server only (`db`); the client component imports the type alone.
 */
import { decodeEntities, stripHtmlTags } from "@/components/search/highlight-snippet";
import { liveOpportunityWhere } from "@/lib/api/match-opportunities";
import { db } from "@/lib/db";
import { careerStagesOf } from "@/lib/funding/screening";
import type { Prisma } from "@/lib/generated/prisma/client";

export type FundingListItem = {
  id: string;
  title: string;
  sponsor: string;
  /** The funder's page; null when we hold no usable web address. */
  url: string | null;
  status: string;
  /** YYYY-MM-DD; null when open all year or not given. */
  due: string | null;
  dueKind: string | null;
  /** What the funder calls what is due, such as "Solution Summary", and the time it gives. */
  dueStep: string | null;
  dueTime: string | null;
  dueRequired: boolean | null;
  /** What it pays to study, for a headline: "autism". Null = any field, or not read yet. */
  subject: string | null;
  /** A federal agency, wherever we found the grant. */
  federal: boolean;
  /** From Grants.gov, which gives a posting date and is read again every night. */
  grantsGov: boolean;
  prize: boolean;
  limited: boolean;
  /** Federal, and not about medicine. Hidden until asked for. */
  outsideMedicine: boolean;
  who: string[];
  area: string | null;
  amount: number | null;
  synopsis: string;
  eligibility: string;
  wcmLimit: string | null;
  wcmDeadline: string | null;
  confirmed: string | null;
  /** When the grant was posted (Grants.gov) or first saved here. */
  added: string | null;
};

const WHO: ReadonlyArray<[string, ReadonlySet<string>]> = [
  [
    "Faculty",
    new Set([
      "early_career_faculty",
      "mid_career_faculty",
      "senior_faculty",
      "any_faculty",
      "clinician",
    ]),
  ],
  ["Postdocs", new Set(["postdoc", "late_stage_postdoc"])],
  ["Fellows and residents", new Set(["clinical_fellow", "resident"])],
  ["Students", new Set(["graduate_student", "undergraduate"])],
];

// The AI verdict is wrong about broad health notices: it rejects NIOSH and FDA research grants,
// and could reject any NIH parent grant, whose text names no topic. A health agency's grant is
// never "outside medicine", whatever the verdict.
const HEALTH_AGENCY =
  /health|disease control|food and drug|medicare|community living|preparedness|veterans|usamraa/i;

const day = (d: Date | null): string | null => d?.toISOString().slice(0, 10) ?? null;

// A "<" that starts no tag ("<45 years and >2 years") is escaped first, so it is not stripped as
// one. Decoded twice: some titles arrive escaped two times ("&amp;ndash;").
export const clean = (s: string): string =>
  decodeEntities(decodeEntities(stripHtmlTags(s.replace(/<(?![/!a-z])/gi, "&lt;"))))
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/&rsquo;/g, "’")
    .trim();

/** Some funding emails give the limit as a bare number. */
function limitText(limit: string | null): string | null {
  if (!limit || !/^\d+$/.test(limit)) return limit;
  return `limit of ${limit} ${limit === "1" ? "application" : "applications"}`;
}

function humanize(slug: string): string {
  const words = slug.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What the date is for. Grants.gov gives the day a listing closes, often long after the next
 *  application date. */
export const dueKindOf = (r: { source: string; status: string; dueDateKind: string | null }): string | null =>
  r.dueDateKind ?? (r.source === "grants_gov" && r.status !== "forecasted" ? "closing" : null);

/** A date this many years off stands for "no set deadline": the NSF enters 2076 in Grants.gov, others 2099. */
const PLACEHOLDER_YEARS = 10;

/** Federal agencies whose grants we also find on their own sites. Checked against the live list on
 *  2027-01-01, which held no state agency. Not every .gov: ny.gov and nyc.gov aren't federal. */
const FEDERAL_SITE = /^https?:\/\/([\w-]+\.)*(grants|nih|nsf|arpa-h|cdc|hhs|ahrq|va|energy)\.gov(?=[/:?#]|$)/i;

export const isFederal = (r: { source: string; sourceUrl: string }): boolean =>
  r.source === "grants_gov" || FEDERAL_SITE.test(r.sourceUrl);

/** Null unless it is a web address. */
export const webUrl = (url: string): string | null => (/^https?:\/\//i.test(url) ? url : null);

/** `where` replaces the live rule, for the dashboard's closed grants. */
export async function loadFundingList(
  now: Date,
  where: Prisma.OpportunityWhereInput = liveOpportunityWhere(now),
): Promise<FundingListItem[]> {
  const [rows, topics] = await Promise.all([
    db.read.opportunity.findMany({
      where: { isResearch: true, suppressedAt: null, ...where },
      select: {
        opportunityId: true,
        title: true,
        sponsor: true,
        source: true,
        sourceUrl: true,
        status: true,
        openDate: true,
        dueDate: true,
        dueDateKind: true,
        dueStepName: true,
        dueTime: true,
        dueStepRequired: true,
        subject: true,
        isHonorific: true,
        isBiomedicalRelevant: true,
        awardCeiling: true,
        primaryTopicId: true,
        synopsis: true,
        eligibilityRaw: true,
        eligibilityFlags: true,
        eligibility: true,
        wcmInternalDeadline: true,
        wcmApplicationLimit: true,
        ingestedAt: true,
        lastConfirmed: true,
      },
    }),
    db.read.topic.findMany({ select: { id: true, label: true } }),
  ]);
  const placeholder = new Date(now);
  placeholder.setFullYear(now.getFullYear() + PLACEHOLDER_YEARS);
  const topicLabel = new Map(topics.map((t) => [t.id, t.label]));

  return rows.map((r) => {
    const grantsGov = r.source === "grants_gov";
    const stages = careerStagesOf(r.eligibility);
    const flags = Array.isArray(r.eligibilityFlags) ? r.eligibilityFlags : [];
    const eligibility = clean(r.eligibilityRaw);
    return {
      id: r.opportunityId,
      title: clean(r.title),
      sponsor: clean(r.sponsor) || "Sponsor not recorded",
      url: webUrl(r.sourceUrl),
      status: r.status,
      due: r.status === "continuous" || (r.dueDate && r.dueDate > placeholder) ? null : day(r.dueDate),
      dueKind: dueKindOf(r),
      dueStep: r.dueStepName,
      dueTime: r.dueTime,
      dueRequired: r.dueStepRequired,
      subject: r.subject,
      federal: isFederal(r),
      grantsGov,
      // Unlabelled rows are nearly all prizes (see `app/api/opportunities/route.ts`).
      prize: r.isHonorific !== false,
      limited: flags.includes("internal_limited_submission") || r.wcmApplicationLimit !== null,
      outsideMedicine:
        grantsGov && r.isBiomedicalRelevant === false && !HEALTH_AGENCY.test(r.sponsor),
      who: WHO.filter(([, keys]) => stages.some((s) => keys.has(s))).map(([label]) => label),
      area: r.primaryTopicId
        ? (topicLabel.get(r.primaryTopicId) ?? humanize(r.primaryTopicId))
        : null,
      // Below $1,000 it is a placeholder, not an award size.
      amount: r.awardCeiling !== null && r.awardCeiling >= 1000n ? Number(r.awardCeiling) : null,
      synopsis: clean(r.synopsis),
      // Whole texts run to 7,000 characters; the funder's page has the rest.
      eligibility:
        eligibility.length > 500 ? `${eligibility.slice(0, 500).trimEnd()} …` : eligibility,
      wcmLimit: limitText(r.wcmApplicationLimit),
      wcmDeadline: day(r.wcmInternalDeadline),
      confirmed: day(r.lastConfirmed ?? (grantsGov ? r.ingestedAt : null)),
      // `ingestedAt` is renewed nightly for Grants.gov, so it can't say what is new there.
      added: day(grantsGov ? r.openDate : r.ingestedAt),
    };
  });
}
