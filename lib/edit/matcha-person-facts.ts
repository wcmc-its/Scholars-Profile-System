/**
 * The per-person facts a Matcha purpose shows beside a ranked person (Donor interest: leadership
 * titles, honors, sees patients; Press comment: times quoted, disclosures on file, possible
 * conflicts inferred from their papers; Industry: the translational record; Donor, with the
 * purpose named: the reach record). CLIENT-SAFE (the panel bundles this file): types and
 * display strings only; the loader is `lib/api/matcha-person-facts.ts`.
 *
 * Facts are read live when the page loads, never frozen into a stored run, and never read by the
 * ranking. They are shown as facts, not as a score: a filter on one only hides people.
 */
import type { CoiGroup } from "@/lib/coi-groups";
import {
  TRANSLATIONAL_STAGES,
  TRANSLATIONAL_STAGE_LABELS,
  type TranslationalStage,
} from "@/lib/translational-stage";
import { pubmedUrl } from "@/lib/edit/coi-office-params";
import { htmlToPlainText } from "@/lib/utils";
import type { MatchaSearchEvidence } from "@/lib/api/matcha-contract";

/** What the loader reads beyond the facts every person gets (leadership, honors, sees patients,
 *  names). A purpose asks for the parts its sections, row flags and filters need
 *  (`factPartsFor`, `lib/edit/matcha-purposes.ts`). */
export type MatchaFactPart =
  | "translational"
  | "disclosures"
  | "conflicts"
  | "quoted"
  | "reach"
  | "stageMix"
  | "tools"
  | "pressRecord"
  | "notable"
  | "clinical";

/** A fact on a person's row, cut to fit (`personFlags`). */
export type MatchaRowFlag =
  | "leadership"
  | "honor"
  | "reach"
  | "onTopicYear"
  | "quoted"
  | "pressGuidelines"
  | "patents"
  | "method"
  | "clinicalReach"
  | "board";

/** One published honor, as the profile shows it. The curator's tier is never part of it. */
export type MatchaHonorFact = { name: string; organization: string; year: number | null };

export type MatchaPersonFacts = {
  /** Unit leadership (chair, chief, center director, program leader) and Vice Chair lines, in
   *  profile order, without the person's own title line. */
  leadershipTitles: string[];
  /** The person's title when it names a professorship (`isEndowed`), else null. */
  namedProfessorship: string | null;
  /** Published honors shown on the profile, newest first (unknown years last). */
  honors: MatchaHonorFact[];
  /** `Scholar.hasClinicalProfile`. */
  seesPatients: boolean;
  /** The name with degrees, as published (`formatPublishedName`). */
  publishedName?: string;
  /** With `quoted` (absent otherwise): outside press clips naming the person (published, shown on the profile, lead
   *  copies only). Clip history starts around Sep 2026, so the count runs low. */
  timesQuoted?: number;
  /** With `disclosures`: disclosures on file, grouped as the profile groups them; empty = none
   *  on file. */
  disclosures?: CoiGroup[];
  /** With `conflicts`, and only while the COI item-level switch is on: possible conflicts inferred
   *  from the disclosure statements in their papers. Absent = not shown. */
  inferredConflicts?: MatchaInferredConflict[];
  /** With `translational` (absent otherwise): what became of the person's work. */
  translational?: MatchaTranslationalRecord;
  /** With `reach` (absent otherwise): trials they
   *  lead that are open, papers cited in guidelines, their newest press clip. */
  reach?: MatchaDonorReach;
  /** With `stageMix` (absent otherwise): the translational stages of the person's papers. Absent:
   *  unknown (the index could not be read). */
  stageMix?: MatchaStageMix;
  /** With `tools` (absent otherwise): the person's tools whose names match the search's
   *  methods, most papers first. Absent: the search named no terms to match. */
  methodTools?: MatchaToolFact[];
  /** With `tools`, for the open person (`papers: true`): their top tools, most papers first. */
  topTools?: MatchaToolFact[];
  /** With `tools`, for the open person: every tool outside the generic families, most papers
   *  first, each with all its papers. */
  allTools?: MatchaToolFact[];
  /** With `tools`, for the open person: the papers of the tools above, by pmid. */
  toolPapers?: Record<string, MatchaToolPaper>;
  /** With `pressRecord` (absent otherwise): the newest paper on the topic, papers cited in guidelines,
   *  and the clips "Quoted N times" counts. */
  pressRecord?: MatchaPressRecord;
  /** With `notable`, for the open person only (`papers: true`): their notable papers on the
   *  search's topic, ranked as the profile's Selected highlights. Absent: not asked for, the topic
   *  is unknown, or the index could not be read. */
  notablePapers?: MatchaNotablePaper[];
  /** With `clinical`: the public physician directory's specialties and board certifications
   *  (POPS) and the clinical profile link; absent for a person without a clinical profile. */
  clinicalProfile?: MatchaClinicalProfile;
  /** With `clinical`: trials they lead on the search's topic, open or completed in the last five
   *  years. Absent when the topic is unknown or the index could not be read. */
  topicTrials?: MatchaLedTrial[];
  /** How a written summary names the person: "Dr. Silva" when their degrees include a doctorate,
   *  else the full name (`referAsName`). */
  referAs?: string;
};

/** A notable paper: the person's role on it, and the profile's "Cited in" line as text. */
export type MatchaNotablePaper = {
  pmid: string;
  title: string | null;
  journal: string | null;
  year: number | null;
  role: "first author" | "senior author" | "sole author" | null;
  citedIn: string | null;
};

/** One paper in a cited-papers list. */
export type MatchaCitedPaper = { pmid: string; title: string | null; year: number | null };

/** The person's PAPERS that something cites (never the number of patents or trials: one patent
 *  family citing two papers would count twice). Only ever present with a count above zero.
 *  Citations grow with a paper's age, so the years of the papers always travel with the count,
 *  and the count is never sorted, filtered or compared on. */
export type MatchaCitedPapers = {
  count: number;
  /** Publication years of the earliest and latest of those papers. */
  fromYear: number;
  toYear: number;
  /** The papers, newest first; at most `CITED_PAPERS_LISTED` of them. Absent until asked for:
   *  the facts of a whole run carry counts and years only, and the one person whose details
   *  are open is read again with the lists (`papers: true` on the facts route). */
  papers?: MatchaCitedPaper[];
};

/** The most papers one cited-papers list carries. */
export const CITED_PAPERS_LISTED = 100;

export type MatchaCitedBy = {
  patents?: MatchaCitedPapers;
  trials?: MatchaCitedPapers;
  guidelines?: MatchaCitedPapers;
};

/** What cites a person's papers. */
export type MatchaCitedKind = keyof MatchaCitedBy;

/** What the public physician directory (POPS) lists, and the clinical profile link. */
export type MatchaClinicalProfile = {
  specialties: string[];
  boardCertifications: { board: string; specialty: string }[];
  url: string | null;
};

/** A trial the person leads. */
export type MatchaLedTrial = {
  /** The registered (official) title: the link text when there is no short title. */
  title: string;
  nctNumber: string | null;
  /** "Example Stent in Example Disease": the first non-placebo intervention and the first
   *  condition. Absent or null when either is missing, so the row falls back to `title`. */
  shortTitle?: string | null;
  /** "Phase 3", "Recruiting", 2023, "Acme Pharma". Absent on facts saved before these fields. */
  phase?: string | null;
  status?: string | null;
  startYear?: number | null;
  sponsor?: string | null;
};

/** Donor's facts on how far the person's work reaches. */
export type MatchaDonorReach = {
  /** Over every paper the person authored, and over their papers on the search's topic (the
   *  guidelines slice only). Absent: unknown, as in `MatchaTranslationalRecord`. */
  career?: MatchaCitedBy;
  onTopic?: MatchaCitedBy;
  /** Open trials the person leads, any sponsor. */
  openTrials: MatchaLedTrial[];
  /** Their newest published press clip, or null. */
  recentClip: { title: string; url: string; outlet: string; year: number | null } | null;
};

/** One published press clip, as the profile lists it. */
export type MatchaPressClip = { title: string; url: string; outlet: string; year: number | null };

/** Press comment's facts on how current and credible the person is. */
export type MatchaPressRecord = {
  /** Their newest paper on the search's topic (each person's own on-topic descriptors), the hook
   *  for a reporter. Absent: unknown (no descriptors, or the index could not be read). */
  newestOnTopicPaper?: MatchaCitedPaper;
  /** Papers cited in guidelines, as in `MatchaDonorReach`. */
  career?: MatchaCitedBy;
  onTopic?: MatchaCitedBy;
  /** Every clip `timesQuoted` counts, newest first. Absent until asked for (`papers: true`): the
   *  run's facts carry the count only. */
  clips?: MatchaPressClip[];
};

export type MatchaTranslationalRecord = {
  /** Over every paper the person authored. Absent: the publications index could not be read
   *  (unknown, never zero). */
  career?: MatchaCitedBy;
  /** Over their papers on the search's topic. Absent: unknown (the search carries no topic
   *  descriptors, or the index could not be read). */
  onTopic?: MatchaCitedBy;
  /** Technologies on file with technology licensing, by title. */
  technologies: { title: string; url: string; patentStatus: string | null }[];
  /** Open industry-sponsored trials the person leads. */
  industryTrials: MatchaLedTrial[];
  /** Industry agreements on file, newest first. */
  industryAgreements: {
    title: string;
    funder: string;
    role: string;
    startYear: number;
    endYear: number;
  }[];
};

/** "3 papers on this topic cited by patents (2011 to 2017)"; "1 paper cited by trials (2015)".
 *  Null when there is nothing: a zero is never written.
 *  `yearsFirst`, for a place that cuts long text off at the end (the row flag): "3 papers (2011
 *  to 2017) cited by patents, on this topic", so the cut never takes the years from the count. */
export function citedPapersText(
  p: MatchaCitedPapers | undefined,
  by: MatchaCitedKind,
  onTopic: boolean,
  yearsFirst = false,
): string | null {
  if (!p || p.count <= 0) return null;
  const years = p.fromYear === p.toYear ? `${p.toYear}` : `${p.fromYear} to ${p.toYear}`;
  const n = `${p.count} ${p.count === 1 ? "paper" : "papers"}`;
  const cited = citedByText(by);
  return yearsFirst
    ? `${n} (${years}) ${cited}${onTopic ? ", on this topic" : ""}`
    : `${n}${onTopic ? " on this topic" : ""} ${cited} (${years})`;
}

/** "cited by patents", "cited by trials", "cited in guidelines". */
export function citedByText(by: MatchaCitedKind): string {
  return by === "guidelines" ? "cited in guidelines" : `cited by ${by}`;
}

/** "Leads 2 open trials"; null for none. */
export function ledTrialsText(n: number): string | null {
  return n > 0 ? `Leads ${n} open ${n === 1 ? "trial" : "trials"}` : null;
}

/** The Donor reach flag: the open trials they lead, else their papers cited in guidelines (on
 *  this topic when the topic is known, else over the whole career). Count and years first. */
export function reachFlag(f: MatchaPersonFacts | null | undefined): string | null {
  const r = f?.reach;
  if (!r) return null;
  return (
    ledTrialsText(r.openTrials.length) ??
    (r.onTopic
      ? citedPapersText(r.onTopic.guidelines, "guidelines", true, true)
      : citedPapersText(r.career?.guidelines, "guidelines", false, true))
  );
}

/** The Press guideline flag: papers cited in guidelines, on this topic when the topic is known,
 *  else over the whole career. Count and years first. */
export function pressGuidelineFlag(f: MatchaPersonFacts | null | undefined): string | null {
  const r = f?.pressRecord;
  if (!r) return null;
  return r.onTopic
    ? citedPapersText(r.onTopic.guidelines, "guidelines", true, true)
    : citedPapersText(r.career?.guidelines, "guidelines", false, true);
}

/** The copy list's hook line: "Newest paper on this: <title> (2024), PubMed 12345678". Null when
 *  unknown. The title is plain text (index titles may carry inline markup). */
export function newestPaperLine(f: MatchaPersonFacts | null | undefined): string | null {
  const p = f?.pressRecord?.newestOnTopicPaper;
  if (!p) return null;
  // Plain text for the clipboard (index titles may carry inline markup).
  const title = htmlToPlainText(p.title ?? "", Number.POSITIVE_INFINITY).trim();
  return [
    "Newest paper on this:",
    title || null,
    p.year != null ? `(${p.year})` : null,
    pubmedUrl(p.pmid),
  ]
    .filter(Boolean)
    .join(" ");
}

/** A doctorate in a degree string ("MD, MPH", "PhD"; dots dropped first): addressed as "Dr." */
const DOCTORATE =
  /\b(?:MD|PhD|DO|DPhil|ScD|DSc|DrPH|DVM|VMD|DDS|DMD|PharmD|PsyD|EdD|DNP|DNSc|MBBS|MBChB|MBBCh)\b/;

/** Lowercase surname particles kept with the surname ("de Jong", "van der Berg"). */
const SURNAME_PARTICLES = new Set([
  "da",
  "das",
  "de",
  "del",
  "della",
  "der",
  "den",
  "di",
  "do",
  "dos",
  "du",
  "la",
  "le",
  "ten",
  "ter",
  "van",
  "von",
  "y",
]);
/** Generational suffixes skipped when picking the surname. */
const NAME_SUFFIXES = /^(Jr|Sr|I{1,3}|IV|V|VI{0,3}|Esq)\.?,?$/i;

/** "Jane Q. Doe Jr" → "Doe"; "Ype P. de Jong" → "de Jong". "" for no name. */
export function nameSurname(name: string): string {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  let end = tokens.length;
  while (end > 1 && NAME_SUFFIXES.test(tokens[end - 1])) end -= 1;
  let start = end - 1;
  while (start > 1 && SURNAME_PARTICLES.has(tokens[start - 1])) start -= 1;
  return tokens.slice(Math.max(start, 0), end).join(" ").replace(/,$/, "");
}

/** "Dr. Silva" when `degrees` names a doctorate, else the full name. */
export function referAsName(name: string, degrees: string | null | undefined): string {
  const surname = nameSurname(name);
  return surname && DOCTORATE.test((degrees ?? "").replace(/\./g, ""))
    ? `Dr. ${surname}`
    : name.trim();
}

/** The Industry row flag: papers cited by patents, on this topic when the topic is known, else
 *  over the whole career. Count and years first: the row's flag pill truncates. */
export function translationalFlag(f: MatchaPersonFacts | null | undefined): string | null {
  const r = f?.translational;
  if (!r) return null;
  return r.onTopic
    ? citedPapersText(r.onTopic.patents, "patents", true, true)
    : citedPapersText(r.career?.patents, "patents", false, true);
}

/** The stage mix of a person's papers over their whole career: how many papers in all, how many
 *  carry a stage (the model was not unsure; `displayStage`), and how many sit at each stage. */
export type MatchaStageMix = {
  papers: number;
  staged: number;
  byStage: Partial<Record<TranslationalStage, number>>;
};

/** Fewer papers with a stage than this say nothing about a person's work. */
export const STAGE_MIX_MIN_PAPERS = 5;
/** One stage at or over this share of the staged papers is "mostly" that stage. */
const STAGE_MIX_MOSTLY = 0.6;

/** "Mostly basic research (78%), from the 120 of 180 papers with a stage"; with no stage that
 *  large, the two largest: "Clinical efficacy (45%) and basic research (30%), from …". Null under
 *  `STAGE_MIX_MIN_PAPERS`. A description of the work, never a rank: no stage is better. */
export function stageMixText(m: MatchaStageMix | undefined): string | null {
  if (!m || m.staged < STAGE_MIX_MIN_PAPERS) return null;
  const ranked = TRANSLATIONAL_STAGES.map((s) => [s, m.byStage[s] ?? 0] as const)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const part = ([s, n]: readonly [TranslationalStage, number]) =>
    `${TRANSLATIONAL_STAGE_LABELS[s].toLowerCase()} (${Math.round((100 * n) / m.staged)}%)`;
  const [top, next] = ranked;
  if (!top) return null;
  const head =
    top[1] / m.staged >= STAGE_MIX_MOSTLY || !next
      ? `Mostly ${part(top)}`
      : `${part(top)} and ${part(next)}`;
  const from = `from the ${m.staged} of ${m.papers} ${m.papers === 1 ? "paper" : "papers"} with a stage`;
  return `${head.charAt(0).toUpperCase()}${head.slice(1)}, ${from}`;
}

/** A tool, method or instrument named in the person's papers (`ScholarTool`). */
export type MatchaToolFact = {
  name: string;
  papers: number;
  /** The newest year among the papers counted (the on-topic ones when `onTopicPapers` is set). */
  lastYear: number | null;
  /** Set when the tool is listed for the search's topic: how many of `papers` are on topic. */
  onTopicPapers?: number;
  /** The papers, for the open person only (`papers: true`): the on-topic ones when
   *  `onTopicPapers` is set. */
  pmids?: string[];
};

/** One paper a tool is named in. `role` is the person's: null is unknown, never "middle" (a
 *  missing first/last flag proves nothing). */
export type MatchaToolPaper = {
  title: string;
  journal: string | null;
  year: number | null;
  role: "first" | "last" | null;
};

/** "Patch-clamp electrophysiology · 3 papers, last in 2024", or for the search's topic
 *  "Pyrosequencing · 4 on-topic papers of 9, last in 2024". */
export function toolText(t: MatchaToolFact): string {
  const n =
    t.onTopicPapers != null
      ? `${t.onTopicPapers} on-topic ${t.onTopicPapers === 1 ? "paper" : "papers"} of ${t.papers}`
      : `${t.papers} ${t.papers === 1 ? "paper" : "papers"}`;
  return `${t.name} · ${t.lastYear != null ? `${n}, last in ${t.lastYear}` : n}`;
}

/** The Technical row flag: the matching tool in the most papers. "Uses organoids in 2 papers,
 *  last in 2025". */
export function methodFlag(f: MatchaPersonFacts | null | undefined): string | null {
  const t = f?.methodTools?.[0];
  if (!t) return null;
  const n = `${t.papers} ${t.papers === 1 ? "paper" : "papers"}`;
  return `Uses ${t.name} in ${n}${t.lastYear != null ? `, last in ${t.lastYear}` : ""}`;
}

/** One possible conflict inferred from a paper's disclosure statement: the paper and the
 *  sentence, verbatim, so the reader judges it. Never a verdict. */
export type MatchaInferredConflict = {
  pmid: string;
  title: string | null;
  year: number | null;
  sourceSentence: string;
  /** While the conflicts rollup is on: the companies the sentence names, one name across
   *  spellings, foundations and agencies dropped. Absent = rollup off. */
  companies?: string[];
  /** While the rollup is on: the relationship kinds the sentence states ("consulting"). */
  kinds?: string[];
};

/** One company across the inferred conflicts: what kind of tie, in how many papers, when. */
export type MatchaConflictCompany = {
  company: string;
  kinds: string[];
  papers: number;
  years: string | null;
};

/** "2019 to 2023", "2023", or null with no years. */
export function yearSpan(years: readonly (number | null)[]): string | null {
  const ys = years.filter((y): y is number => y != null);
  if (ys.length === 0) return null;
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  return lo === hi ? `${hi}` : `${lo} to ${hi}`;
}

/** The inferred conflicts per company, most papers first. Empty while the rollup is off. */
export function rollupConflicts(items: readonly MatchaInferredConflict[]): MatchaConflictCompany[] {
  const by = new Map<string, { kinds: string[]; pmids: Set<string>; years: (number | null)[] }>();
  for (const c of items) {
    for (const company of c.companies ?? []) {
      const e = by.get(company) ?? { kinds: [], pmids: new Set<string>(), years: [] };
      for (const k of c.kinds ?? []) if (!e.kinds.includes(k)) e.kinds.push(k);
      if (!e.pmids.has(c.pmid)) {
        e.pmids.add(c.pmid);
        e.years.push(c.year);
      }
      by.set(company, e);
    }
  }
  return [...by]
    .map(([company, e]) => ({
      company,
      kinds: e.kinds,
      papers: e.pmids.size,
      years: yearSpan(e.years),
    }))
    .sort((a, b) => b.papers - a.papers || a.company.localeCompare(b.company));
}

/** Where "Quoted N times" starts counting: the clip history's first month. */
export const QUOTED_SINCE = "Sep 2026";

/** The first year "Published on this since" keeps: the current year minus 4 (five years). */
export function onTopicSinceYear(now: Date = new Date()): number {
  return now.getFullYear() - 4;
}
const ON_TOPIC_SINCE = onTopicSinceYear();

/** "Published on this in 2024": the newest on-topic paper, when known. */
export function onTopicYearText(c: { latestOnTopicYear?: number }): string | null {
  return c.latestOnTopicYear != null ? `Published on this in ${c.latestOnTopicYear}` : null;
}

/** "Quoted 3 times since Sep 2026", when the person has been quoted at all. */
export function quotedText(f: MatchaPersonFacts | null | undefined): string | null {
  const n = f?.timesQuoted ?? 0;
  return n > 0 ? `Quoted ${n} ${n === 1 ? "time" : "times"} since ${QUOTED_SINCE}` : null;
}

/** Holds a leadership title or a named professorship. */
export function hasLeadershipRole(f: MatchaPersonFacts): boolean {
  return f.leadershipTitles.length > 0 || f.namedProfessorship != null;
}

/** "Member, National Academy of Medicine, 2020": name, then the body when it is not already in
 *  the name, then the year when known. */
export function honorText(h: MatchaHonorFact): string {
  const org = h.organization.trim();
  const name = h.name.trim();
  const withOrg = org && !name.toLowerCase().includes(org.toLowerCase()) ? `${name}, ${org}` : name;
  return h.year != null ? `${withOrg}, ${h.year}` : withOrg;
}

/** The row's leadership flag: the first leadership title, else "Named professorship". */
export function leadershipFlag(f: MatchaPersonFacts): string | null {
  return f.leadershipTitles[0] ?? (f.namedProfessorship ? "Named professorship" : null);
}

/** The row's honors flag: the newest honor, and how many more there are. */
export function honorFlag(f: MatchaPersonFacts): string | null {
  const newest = f.honors[0];
  if (!newest) return null;
  const more = f.honors.length - 1;
  return more > 0 ? `${honorText(newest)} (+${more} more)` : honorText(newest);
}

/** "Led 2 trials on this topic". */
export function topicTrialsText(n: number): string | null {
  return n > 0 ? `Led ${n} ${n === 1 ? "trial" : "trials"} on this topic` : null;
}

/** The directory's specialties that its board certifications do not already name. */
export function otherSpecialties(c: MatchaClinicalProfile | null | undefined): string[] {
  const boarded = new Set((c?.boardCertifications ?? []).map((b) => b.specialty.toLowerCase()));
  return (c?.specialties ?? []).filter((x) => !boarded.has(x.toLowerCase()));
}

/** The Clinical reach flag: trials led on this topic, else papers on this topic cited in
 *  guidelines. */
export function clinicalReachFlag(f: MatchaPersonFacts | null | undefined): string | null {
  return (
    topicTrialsText(f?.topicTrials?.length ?? 0) ??
    citedPapersText(f?.reach?.onTopic?.guidelines, "guidelines", true, true)
  );
}

/** "Board certified in Cardiovascular Disease": the board certification the search matched (the
 *  search's own clinical match line), else nothing. */
export function boardFlag(c: { searchEvidence?: readonly MatchaSearchEvidence[] }): string | null {
  for (const e of c.searchEvidence ?? []) {
    const ev = e.evidence;
    if (ev.kind === "clinical" && ev.boardCertified && ev.specialty) {
      return `Board certified in ${ev.specialty}`;
    }
  }
  return null;
}

/** Clinical expertise's backing for a "strong" fit: a trial or a guideline-cited paper on the
 *  topic. Null while the facts that say so have not loaded. */
export function clinicalBacking(f: MatchaPersonFacts | null | undefined): boolean | null {
  if ((f?.topicTrials?.length ?? 0) > 0) return true;
  // The person's topic unknown (no on-topic descriptors), or not loaded yet: no verdict.
  if (f?.topicTrials == null || f.reach?.onTopic == null) return null;
  return (f.reach.onTopic.guidelines?.count ?? 0) > 0;
}

/** What a row flag or filter reads from the candidate itself. */
type RowCandidate = {
  latestOnTopicYear?: number;
  searchEvidence?: readonly MatchaSearchEvidence[];
};

const ROW_FLAG_TEXT: Record<
  MatchaRowFlag,
  (f: MatchaPersonFacts | null | undefined, c: RowCandidate) => string | null
> = {
  leadership: (f) => (f ? leadershipFlag(f) : null),
  honor: (f) => (f ? honorFlag(f) : null),
  reach: (f) => reachFlag(f),
  onTopicYear: (_f, c) => onTopicYearText(c),
  quoted: (f) => quotedText(f),
  pressGuidelines: (f) => pressGuidelineFlag(f),
  patents: (f) => translationalFlag(f),
  method: (f) => methodFlag(f),
  clinicalReach: (f) => clinicalReachFlag(f),
  board: (_f, c) => boardFlag(c),
};

/** The row's flags (`MatchaPurposeConfig.rowFlags`), in order; a flag with nothing to say is left
 *  out. */
export function personFlags(
  flags: readonly MatchaRowFlag[],
  f: MatchaPersonFacts | null | undefined,
  c: RowCandidate,
): string[] {
  return flags.map((k) => ROW_FLAG_TEXT[k](f, c)).filter((t): t is string => t != null);
}

/** A "For this purpose" filter in the rail. It hides people, never re-ranks. */
export type MatchaFactFilter =
  "leadership" | "patients" | "onTopicRecent" | "quoted" | "hasMethod" | "board";

/** A filter reads the person's facts (null: not loaded, which fails a facts filter, like a
 *  missing measure) and the candidate's own on-topic year. */
export const MATCHA_FACT_FILTERS: Record<
  MatchaFactFilter,
  {
    label: string;
    test: (f: MatchaPersonFacts | null | undefined, c: RowCandidate) => boolean;
  }
> = {
  leadership: { label: "Has a leadership role", test: (f) => f != null && hasLeadershipRole(f) },
  patients: { label: "Sees patients", test: (f) => f?.seesPatients === true },
  // A pool filter only: never `recency`, never the re-rank. No year (keyword-only concepts, a
  // stored run from before the field) is unknown, so the person is kept.
  onTopicRecent: {
    label: `Published on this since ${ON_TOPIC_SINCE}`,
    test: (_f, c) => c.latestOnTopicYear == null || c.latestOnTopicYear >= ON_TOPIC_SINCE,
  },
  quoted: { label: "Quoted in the press before", test: (f) => (f?.timesQuoted ?? 0) > 0 },
  hasMethod: {
    label: "Has this method on file",
    test: (f) => (f?.methodTools?.length ?? 0) > 0,
  },
  board: {
    label: "Board certified",
    test: (f) => (f?.clinicalProfile?.boardCertifications.length ?? 0) > 0,
  },
};
