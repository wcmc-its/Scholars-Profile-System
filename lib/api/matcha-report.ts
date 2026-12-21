/**
 * Matcha Phase 4: the printable scouting report (`/edit/matcha/report`), v2 coverage layout.
 *
 * Server-only. Everything here is read from the SAVED search, the paste's `MatchaBrief` rows and
 * live records; the client names a submission and PIs, nothing else. A cwid absent from the stored
 * result is ignored (the brief POST refuses it; a read-only page just drops it), and at most
 * `MATCHA_REPORT_CAP` PIs are rendered.
 *
 * External-safe by construction: this module never SELECTS what the report must not show — no
 * brief note, no researcher email, no score or ask weight, no researcher-type label, no InfoEd
 * routing field, no award amount, no `removedCount`, and not the raw paste. The view can only
 * render what this returns. Contribution ranks reach the view only as coverage marks.
 */
import { db } from "@/lib/db";
import type { EditSession } from "@/lib/auth/superuser";
import {
  loadBriefRecords,
  loadStoredResult,
  matchaSubmissionScope,
  withLiveSources,
  type BriefEdited,
  type BriefGenerated,
  type BriefRecords,
  type BriefTopic,
} from "@/lib/api/matcha-brief";
import { candidateFitTier, fitAnchorScore, type MatchaCandidate, type MatchaFitTier } from "@/lib/api/matcha-contract";
import { loadReportThemes } from "@/lib/api/matcha-report-themes";
import {
  briefAngle,
  briefAngleRole,
  hasAngle,
  briefDataSources,
  briefTopics,
  briefWhy,
  normalizeMethodName,
  type BriefSource,
} from "@/lib/edit/matcha-brief-types";
import {
  computeCoverage,
  type Coverage,
  type ReportTheme,
} from "@/lib/edit/matcha-report-coverage";
import {
  MATCHA_PURPOSES,
  briefStyle,
  toMatchaPurpose,
  type MatchaPurposeConfig,
} from "@/lib/edit/matcha-purposes";
import type { MatchaFactPart, MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";
import { loadMatchaPersonFacts } from "@/lib/api/matcha-person-facts";
import { headshotUrl } from "@/lib/headshot";
import { profilePath } from "@/lib/profile-url";
import { siteBaseUrl } from "@/lib/site-url";
import { fetchDirectoryPeopleByCwid } from "@/lib/sources/ldap";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";

/** The report's selection cap: the same policy cap as every other scholar list leaving SPS. */
export const MATCHA_REPORT_CAP = SCHOLAR_EXPORT_CAP;
/** Key papers per PI. */
export const REPORT_MAX_PAPERS = 3;
/** The officer's directory lookup must never hold the page for long. */
const OFFICER_LOOKUP_TIMEOUT_MS = 3_000;
/** Parallel key-paper reads for PIs whose brief cites too few papers. */
const PAPER_READ_CONCURRENCY = 4;

export type ReportPaper = { pmid: string; title: string; year: number | null };

/** One curated "Methods and data" pill: the brief's own label (printed as given, never recased),
 *  its row, and the strongest paper count among the PI's method records it was drawn from. */
export type ReportMethodPill = { label: string; kind: "data" | "method"; papers: number };

export type ReportPi = {
  cwid: string;
  rank: number;
  /** Display name, with postnominals. */
  name: string;
  /** Preferred name without postnominals: initials, the gaps prose. */
  shortName: string;
  /** Directory headshot URL; "" when the scholar is known to have none (initials only). */
  photoUrl: string;
  title: string | null;
  department: string | null;
  profileUrl: string;
  secondaryAppointments: BriefRecords["secondaryAppointments"];
  centers: string[];
  funding: BriefRecords["funding"];
  translation: BriefRecords["translation"];
  /** "Methods and tools": top `ScholarTool` rows by papers (records, never generated). */
  methods: BriefRecords["methods"];
  /** The brief's curated pills (`generated.methodPills`), in the brief's order; null = none (or a
   *  malformed list), and the view falls back to `methods` split by `brief.dataSources`. */
  methodPills: ReportMethodPill[] | null;
  /** Distinct clinical trials on record; 0 hides the line. */
  trialCount: number;
  fit: MatchaFitTier;
  keyPapers: ReportPaper[];
  /** Briefing layout only (`loadMatchaPersonFacts`, `briefingFactParts`): leadership, honors, sees
   *  patients, reach, and Clinical's specialties and trials led on the topic. Null under the
   *  scouting layout, and for a person with no Scholar row. */
  facts: MatchaPersonFacts | null;
  /** Edited text when present, else generated. Null = no brief drafted for this PI. */
  brief: {
    why: string;
    /** Partnership angle, edited text winning; "" on a brief drafted before angles existed or
     *  whose draft found no laboratory angle (`hasAngle`). */
    angle: string;
    /** Bold role phrase before the angle; "" on a brief drafted before roles existed. */
    angleRole: string;
    /** Method names the brief labelled data sources; [] = no split (all print as Methods). */
    dataSources: string[];
    topics: BriefTopic[];
    /** Donor interest: what the work has already produced; "" when none or an older brief. */
    outcomes: string;
    /** Donor interest: questions for the gift officer (internal); [] on older briefs. */
    questions: string[];
    draftedAt: Date;
  } | null;
};

export type MatchaReport = {
  /** The search's purpose decides it: the industry scouting report, or one briefing page per
   *  person (Donor interest, General expertise). */
  layout: "scouting" | "briefing";
  /** Briefing layout: the heading over each summary (the purpose's `whyLabel`). */
  whyLabel: string;
  /** Briefing layout: the summaries are Donor's plain-language ones. */
  plainLanguage: boolean;
  title: string;
  generatedAt: Date;
  officer: { name: string; email: string | null; dept: string | null };
  pis: ReportPi[];
  /** Every concept member, in stored order, de-duplicated: the footer's full search terms. */
  searchTerms: string[];
  /** Null when grouping failed: the coverage table, gaps callout and gaps card are hidden. */
  themes: ReportTheme[] | null;
  /** Rows align with `pis`; columns with `themes`. Null exactly when `themes` is. */
  coverage: Coverage | null;
  /** "Prepared for": the officer's requester correction, else the model's. Null ⇒ no column. */
  requester: string | null;
};

/** `a,b,c` → distinct, trimmed, plausible cwids in the order given. Uncapped: the cap applies
 *  AFTER validation, so a padded list of unknown cwids cannot push real ones off the end. */
export function parseReportCwids(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const c = part.trim();
    if (c.length === 0 || c.length > 32 || out.includes(c)) continue;
    out.push(c);
    if (out.length >= 500) break; // a query string is not a bulk channel
  }
  return out;
}

/**
 * The officer named in the header: the session's own directory entry (name + mail), else their
 * Scholar row, else the bare cwid. Never throws; a slow directory falls through.
 */
export async function loadOfficerContact(
  cwid: string,
): Promise<{ name: string; email: string | null; dept: string | null }> {
  try {
    const lookup = fetchDirectoryPeopleByCwid([cwid]);
    lookup.catch(() => {});
    const people = await Promise.race([
      lookup,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), OFFICER_LOOKUP_TIMEOUT_MS)),
    ]);
    const p = people?.find((x) => x.cwid.toLowerCase() === cwid.toLowerCase());
    if (p) {
      const name = [p.firstName, p.lastName].filter(Boolean).join(" ").trim() || p.name?.trim();
      if (name) return { name, email: p.email ?? null, dept: p.dept?.trim() || null };
    }
  } catch {
    /* fall through to the Scholar row */
  }
  try {
    const s = await db.read.scholar.findUnique({
      where: { cwid },
      select: { preferredName: true, email: true },
    });
    if (s) return { name: s.preferredName, email: s.email ?? null, dept: null };
  } catch {
    /* fall through to the cwid */
  }
  return { name: cwid, email: null, dept: null };
}

/** Top impact-scored confirmed papers for one PI: the records-only fallback for key papers. */
async function topPapers(cwid: string, take: number): Promise<ReportPaper[]> {
  const rows = await db.read.publication.findMany({
    where: { impactScore: { not: null }, authors: { some: { cwid, isConfirmed: true } } },
    orderBy: [{ impactScore: { sort: "desc", nulls: "last" } }, { year: "desc" }],
    take,
    select: { pmid: true, title: true, year: true },
  });
  return rows.map((r) => ({ pmid: r.pmid, title: r.title, year: r.year }));
}

/** Key papers: the brief's own cited papers first (they are the ones about THIS ask), then the
 *  engine's evidence papers, then the PI's top impact-scored papers. */
function papersFrom(topics: readonly BriefTopic[], candidate: MatchaCandidate): ReportPaper[] {
  const out: ReportPaper[] = [];
  const add = (p: ReportPaper) => {
    if (out.length < REPORT_MAX_PAPERS && !out.some((q) => q.pmid === p.pmid)) out.push(p);
  };
  for (const t of topics) {
    for (const s of t.sources)
      if (s.kind === "pub") add({ pmid: s.pmid, title: s.title, year: s.year });
  }
  for (const p of candidate.evidence?.papers ?? [])
    add({ pmid: p.pmid, title: p.title, year: p.year });
  return out;
}

/** True when any topic cites a paper: the impact-scored top-up is then skipped, so a paper is
 *  never listed only for being highly cited when the brief names the ones that matter. */
function topicsCitePapers(topics: readonly BriefTopic[]): boolean {
  return topics.some((t) => t.sources.some((s) => s.kind === "pub"));
}

type Award = BriefRecords["funding"][number];

/** Whether a brief's grant source names this award (the same match `withLiveSources` uses). */
function citesAward(s: BriefSource, a: Award): boolean {
  if (s.kind !== "grant") return false;
  return s.applId != null
    ? a.applId === s.applId
    : a.funder === s.funder && a.mechanism === s.mechanism && a.endYear === s.endYear;
}

/**
 * Awards in report order: the ones the brief's topics cite first (in topic, then citation,
 * order), then by end year, latest first; ties keep the records' order.
 */
export function orderFunding(funding: readonly Award[], topics: readonly BriefTopic[]): Award[] {
  const cites = topics.flatMap((t) => t.sources.filter((s) => s.kind === "grant"));
  const citedAt = (a: Award) => {
    const i = cites.findIndex((s) => citesAward(s, a));
    return i < 0 ? Number.POSITIVE_INFINITY : i;
  };
  return funding
    .map((a, i) => ({ a, i, c: citedAt(a) }))
    .sort(
      (x, y) => (x.c === y.c ? 0 : x.c < y.c ? -1 : 1) || y.a.endYear - x.a.endYear || x.i - y.i,
    )
    .map((x) => x.a);
}

/**
 * `generated.methodPills`, read defensively from the stored JSON: an array of
 * `{ label, kind: "data" | "method", from: string[] }`. Anything else, an empty list, or a single
 * malformed entry ⇒ null (the caller keeps the records split). Each pill's paper count is the
 * strongest among the PI's method records whose normalized name matches one of its `from` names.
 */
export function curatedMethodPills(
  generated: unknown,
  methods: BriefRecords["methods"],
): ReportMethodPill[] | null {
  const raw =
    generated && typeof generated === "object"
      ? (generated as { methodPills?: unknown }).methodPills
      : undefined;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const papersBy = new Map<string, number>();
  for (const m of methods) {
    const k = normalizeMethodName(m.name);
    papersBy.set(k, Math.max(papersBy.get(k) ?? 0, m.papers));
  }
  const out: ReportMethodPill[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") return null;
    const { label, kind, from } = p as { label?: unknown; kind?: unknown; from?: unknown };
    if (typeof label !== "string" || !label.trim()) return null;
    if (kind !== "data" && kind !== "method") return null;
    if (!Array.isArray(from) || !from.every((f) => typeof f === "string")) return null;
    const papers = Math.max(0, ...from.map((f) => papersBy.get(normalizeMethodName(f)) ?? 0));
    out.push({ label: label.trim(), kind, papers });
  }
  return out;
}

/** The facts a briefing page reads: the reach record for every purpose, and the clinical record
 *  (specialties, trials led on the topic) when the purpose's panel shows it. */
export function briefingFactParts(cfg: MatchaPurposeConfig): MatchaFactPart[] {
  return cfg.sections.some((k) => k === "clinicalProfile" || k === "topicTrials")
    ? ["reach", "clinical"]
    : ["reach"];
}

/** The layout a submission's report takes, for the page's tab title; null when the submission is
 *  not in the caller's scope or its purpose has no report. */
export async function matchaReportLayout(
  session: Pick<EditSession, "cwid" | "isSuperuser" | "isDeveloper">,
  submissionId: string,
): Promise<MatchaReport["layout"] | null> {
  const sub = await db.read.sponsorMatchSubmission.findUnique({
    where: { id: submissionId, ...matchaSubmissionScope(session), deletedAt: null },
    select: { purpose: true },
  });
  return sub ? MATCHA_PURPOSES[toMatchaPurpose(sub.purpose)].report : null;
}

/**
 * The report, or null when the submission is not in the caller's scope (or has no stored
 * answer to check the selection against, or its purpose has no report). Caller enforces the
 * flag and the read gate.
 */
export async function loadMatchaReport(
  session: Pick<EditSession, "cwid" | "isSuperuser" | "isDeveloper">,
  submissionId: string,
  requested: readonly string[],
): Promise<MatchaReport | null> {
  const sub = await db.read.sponsorMatchSubmission.findUnique({
    where: { id: submissionId, ...matchaSubmissionScope(session), deletedAt: null },
    // NEVER `description`: the raw paste is not part of the report.
    select: {
      descriptionHash: true,
      title: true,
      titleOverride: true,
      requesterOverride: true,
      purpose: true,
    },
  });
  if (!sub) return null;
  const stored = await loadStoredResult(sub.descriptionHash, requested);
  if (!stored) return null;

  const byCwid = new Map(stored.candidates.map((c) => [c.cwid, c]));
  const cwids = requested.filter((c) => byCwid.has(c)).slice(0, MATCHA_REPORT_CAP);
  const topScore = fitAnchorScore(stored.candidates.map((c) => c.fusedScore));

  const cfg = MATCHA_PURPOSES[toMatchaPurpose(sub.purpose)];
  const layout = cfg.report;
  // A purpose with no report (Press comment) has no report page either.
  if (!layout) return null;
  const [briefRows, records, scholars, officer, themes, personFacts] = await Promise.all([
    cwids.length
      ? db.read.matchaBrief.findMany({
          where: {
            descriptionHash: sub.descriptionHash,
            cwid: { in: cwids },
            style: briefStyle(sub.purpose),
          },
          // NEVER `note`: the report is the external copy.
          select: { cwid: true, generated: true, edited: true, createdAt: true },
        })
      : Promise.resolve([]),
    loadBriefRecords(cwids),
    cwids.length
      ? db.read.scholar.findMany({
          where: { cwid: { in: cwids } },
          // NEVER `email`: the officer's is the only one on the page.
          select: {
            cwid: true,
            preferredName: true,
            postnominal: true,
            primaryTitle: true,
            primaryDepartment: true,
            slug: true,
            hasHeadshot: true,
          },
        })
      : Promise.resolve([]),
    loadOfficerContact(session.cwid),
    // Never throws: null hides the coverage section for this view.
    cwids.length ? loadReportThemes(sub.descriptionHash, stored.concepts ?? []) : Promise.resolve(null),
    layout === "briefing"
      ? loadMatchaPersonFacts(cwids, {
          parts: briefingFactParts(cfg),
          // Each person's own concepts, as the panel sends them: never the run's union.
          descriptorUisByCwid: new Map(
            cwids.map((cwid) => [
              cwid,
              [
                ...new Set(
                  (byCwid.get(cwid)?.searchEvidence ?? []).flatMap(
                    (e) => e.keyPaper.descriptorUis,
                  ),
                ),
              ],
            ]),
          ),
          listPapers: true,
        })
      : Promise.resolve(null),
  ]);
  const briefBy = new Map(briefRows.map((b) => [b.cwid, b]));
  const scholarBy = new Map(scholars.map((s) => [s.cwid, s]));

  const pis: ReportPi[] = cwids.map((cwid, i) => {
    const c = byCwid.get(cwid)!;
    const s = scholarBy.get(cwid);
    const rec = records.get(cwid) ?? {
      funding: [],
      translation: [],
      secondaryAppointments: [],
      centers: [],
      methods: [],
      trialCount: 0,
    };
    const row = briefBy.get(cwid);
    const wire = row
      ? {
          generated: row.generated as BriefGenerated,
          edited: (row.edited ?? null) as BriefEdited | null,
        }
      : null;
    // The "no laboratory angle" sentence is the officer's empty state in the console, never report
    // copy: it prints as no angle (and so no role).
    const angle = wire && hasAngle(briefAngle(wire)) ? briefAngle(wire).trim() : "";
    const brief = wire
      ? {
          why: briefWhy(wire),
          angle,
          angleRole: angle ? briefAngleRole(wire).trim() : "",
          dataSources: briefDataSources(wire),
          // A grant suppressed (or hideFunding set) since drafting must not ride along as a source.
          topics: withLiveSources(briefTopics(wire), rec),
          outcomes: wire.generated.outcomes?.trim() ?? "",
          questions: wire.generated.questions ?? [],
          draftedAt: row!.createdAt,
        }
      : null;
    const name = s
      ? s.postnominal
        ? `${s.preferredName}, ${s.postnominal}`
        : s.preferredName
      : c.name;
    return {
      cwid,
      rank: i + 1,
      name,
      shortName: s?.preferredName ?? c.name,
      photoUrl: headshotUrl(cwid, s?.hasHeadshot),
      title: s?.primaryTitle ?? c.title,
      department: s?.primaryDepartment ?? c.department,
      profileUrl: new URL(profilePath(s?.slug ?? c.profileSlug), siteBaseUrl()).toString(),
      secondaryAppointments: rec.secondaryAppointments,
      centers: rec.centers,
      funding: orderFunding(rec.funding, brief?.topics ?? []),
      translation: rec.translation,
      methods: rec.methods,
      methodPills: row ? curatedMethodPills(row.generated, rec.methods) : null,
      trialCount: rec.trialCount,
      fit: candidateFitTier(c, topScore),
      keyPapers: papersFrom(brief?.topics ?? [], c),
      facts: personFacts?.get(cwid) ?? null,
      brief,
    };
  });

  // Top up short paper lists from the PI's own record, a few reads at a time — only when the
  // brief cites no paper: impact alone never displaces (or pads) the papers the topics chose.
  const short = pis.filter(
    (p) => p.keyPapers.length < 2 && !topicsCitePapers(p.brief?.topics ?? []),
  );
  for (let i = 0; i < short.length; i += PAPER_READ_CONCURRENCY) {
    await Promise.all(
      short.slice(i, i + PAPER_READ_CONCURRENCY).map(async (p) => {
        try {
          for (const paper of await topPapers(p.cwid, REPORT_MAX_PAPERS)) {
            if (p.keyPapers.length >= REPORT_MAX_PAPERS) break;
            if (!p.keyPapers.some((q) => q.pmid === paper.pmid)) p.keyPapers.push(paper);
          }
        } catch {
          /* papers are a supplement; the section says "Not evident" without them */
        }
      }),
    );
  }

  const searchTerms: string[] = [];
  for (const concept of stored.concepts ?? []) {
    for (const m of concept.members?.length ? concept.members : [concept.term]) {
      const t = m.trim();
      if (t && !searchTerms.some((x) => x.toLowerCase() === t.toLowerCase())) searchTerms.push(t);
    }
  }
  const coverage = themes
    ? computeCoverage(
        cwids.map((cwid) => ({ cwid, contributions: byCwid.get(cwid)!.contributions ?? [] })),
        themes,
      )
    : null;

  return {
    layout,
    whyLabel: cfg.whyLabel,
    plainLanguage: cfg.briefStyle === "donor",
    title: sub.titleOverride ?? sub.title ?? "Untitled search",
    generatedAt: new Date(),
    officer,
    pis,
    searchTerms,
    themes: coverage ? themes : null,
    coverage,
    requester: sub.requesterOverride?.trim() || stored.requester?.trim() || null,
  };
}
