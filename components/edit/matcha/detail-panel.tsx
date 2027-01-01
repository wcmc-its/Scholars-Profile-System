"use client";

/**
 * The detail panel on the revised Matcha results page: one person at a time. At `lg` and up it
 * sits beside the list, sticky, with its own scroll; below that it opens in a sheet from the
 * right, and focus returns to the person's row when it closes.
 *
 * The content is keyed by person and run, so lazily fetched evidence, the paper de-dup and the
 * brief editors never carry from one person to the next.
 */
import { PubHtml, PubJournal, PubTitle } from "@/components/publication/pub-html";
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";

import { BriefNote, BriefPanel, type BriefRowProps } from "@/components/edit/matcha/brief-panel";
import {
  EvidenceBlocks,
  EvidenceCountsLine,
  EvidenceExtras,
} from "@/components/edit/matcha/evidence-blocks";
import { ContactButton, EmailPersonButton } from "@/components/edit/matcha/researcher-row";
import {
  PurposeContext,
  TIER_CLASS_REVISED,
  TIER_LABEL,
  candidateTitleLine,
  showsResearcherType,
} from "@/components/edit/matcha/shared";
import { FeedbackLine, type MatchaFeedback } from "@/components/edit/matcha/feedback";
import {
  DISCLOSURE,
  HEAD,
  LINK,
  META,
  MethodsSection,
} from "@/components/edit/matcha/methods-section";
import { OtherActivity, type ShownEvidence } from "@/components/edit/matcha/other-activity";
import { methodsView } from "@/lib/edit/matcha-methods-view";
import { STALE_AFTER_YEARS } from "@/components/search/evidence-line";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { Caret } from "@/components/ui/caret";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  RESEARCHER_TYPE_LABEL,
  candidateFitTier,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingItem,
} from "@/lib/api/matcha-contract";
import { pubmedUrl } from "@/lib/edit/coi-office-params";
import type { CoiGroup } from "@/lib/coi-groups";
import {
  honorText,
  nameSurname,
  otherSpecialties as otherSpecialtiesOf,
  quotedText,
  rollupConflicts,
  yearSpan,
  stageMixText,
  type MatchaCitedKind,
  type MatchaCitedPapers,
  type MatchaLedTrial,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { profilePath } from "@/lib/profile-url";
import type { MatchaSection } from "@/lib/edit/matcha-purposes";

/** Honors listed before "N more on the profile". */
const HONORS_SHOWN = 3;
/** Papers a cited-papers list shows before its "N more" row. */
const PAPERS_SHOWN = 4;
const LG = "(min-width: 1024px)";

/** One panel section: a hairline, 16px, the heading with its count in a muted pill. */
function Section({
  label,
  count,
  slot,
  id,
  aside,
  children,
}: {
  label: string;
  count?: number;
  slot: string;
  id?: string;
  /** Right of the heading (a two-way control). */
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      data-slot={slot}
      aria-label={label}
      className="border-apollo-border flex scroll-mt-4 flex-col gap-2.5 border-t pt-4 text-[13px]"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className={HEAD}>
          {label}
          {count != null ? (
            <span className="bg-apollo-surface-2 text-muted-foreground ml-1.5 rounded-full px-[7px] py-px font-medium tracking-normal">
              {count}
            </span>
          ) : null}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Disclosures on file, one line per group, as the profile groups them. */
function DisclosureList({ groups }: { groups: readonly CoiGroup[] }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {groups.map(({ group, entities }) => (
        <li key={group}>
          <span className="text-muted-foreground">{group}:</span> {entities.join(" · ")}
        </li>
      ))}
    </ul>
  );
}

/** One paper: the title is the link, then year and PMID on a muted line. */
function PaperRow({ pmid, title, year }: { pmid: string; title: string | null; year: number | null }) {
  return (
    <div>
      <a href={pubmedUrl(pmid)} target="_blank" rel="noreferrer" className={`${LINK} line-clamp-2`}>
        {title ? <PubTitle value={title} /> : `PMID ${pmid}`}
      </a>
      <div className={`${META} tabular-nums`}>
        {[year, `PMID ${pmid}`].filter((x) => x != null).join(" · ")}
      </div>
    </div>
  );
}

/** A trial the person leads: the short title is the link (the registered title on hover, and the
 *  link when there is no short title), then a meta line. Industry leads with the sponsor; Donor
 *  with phase, status and start year. */
function TrialRows({
  trials,
  meta,
}: {
  trials: readonly MatchaLedTrial[];
  meta: "industry" | "donor";
}) {
  return (
    <ul className="flex flex-col gap-2.5">
      {trials.map((t, i) => {
        const label = t.shortTitle || t.title;
        const line = (
          meta === "industry"
            ? [t.sponsor, t.phase, t.nctNumber]
            : [t.phase, t.status, t.startYear != null ? `started ${t.startYear}` : null, t.nctNumber]
        ).filter((x) => x != null && x !== "");
        return (
          <li key={t.nctNumber ?? i}>
            {t.nctNumber ? (
              <a
                href={`https://clinicaltrials.gov/study/${encodeURIComponent(t.nctNumber)}`}
                target="_blank"
                rel="noreferrer"
                title={label === t.title ? undefined : t.title}
                className={`${LINK} line-clamp-2`}
              >
                {label}
              </a>
            ) : (
              <span className="line-clamp-2" title={label === t.title ? undefined : t.title}>
                {label}
              </span>
            )}
            {line.length > 0 ? <div className={`${META} tabular-nums`}>{line.join(" · ")}</div> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Agreements on file, company first, active ones first (an agreement is active through its end
 *  year), newest first within each. */
export function sortedAgreements<T extends { endYear: number }>(
  agreements: readonly T[],
  year = new Date().getFullYear(),
): (T & { active: boolean })[] {
  return agreements
    .map((g) => ({ ...g, active: g.endYear >= year }))
    .sort((a, b) => Number(b.active) - Number(a.active));
}

/** Distinct companies across disclosure groups. */
export function companiesOnFile(groups: readonly CoiGroup[] | undefined): number {
  return new Set((groups ?? []).flatMap((g) => g.entities)).size;
}

/** "1 active agreement", "8 companies on file". */
function countText(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A list of papers, four shown, the rest behind one row. Lists load for the open person only,
 *  after the run's counts. */
function PaperList({ papers }: { papers: MatchaCitedPapers }) {
  const [all, setAll] = useState(false);
  if (!papers.papers) return <p className={`${META} m-0`}>Loading the papers…</p>;
  const shown = all ? papers.papers : papers.papers.slice(0, PAPERS_SHOWN);
  const rest = papers.papers.slice(PAPERS_SHOWN);
  const restYears = rest.map((p) => p.year).filter((y): y is number => y != null);
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {shown.map((p) => (
          <li key={p.pmid}>
            <PaperRow {...p} />
          </li>
        ))}
      </ol>
      {rest.length > 0 ? (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
          className="text-muted-foreground flex min-h-8 items-center gap-1.5 text-left text-[13px]"
        >
          <Caret open={all} />
          {all
            ? "Show fewer"
            : `${rest.length} more${
                restYears.length > 0
                  ? ` (${Math.min(...restYears) === Math.max(...restYears) ? restYears[0] : `${Math.min(...restYears)} to ${Math.max(...restYears)}`})`
                  : ""
              }`}
        </button>
      ) : null}
      {all && papers.count > papers.papers.length ? (
        <p className={`${META} m-0`}>The newest {papers.papers.length} are listed.</p>
      ) : null}
    </>
  );
}

/** Papers something cites, as one section: "On this topic" and "All" are two views of one list,
 *  never two stacked lists. When every cited paper is on topic, one list and a note. A zero is
 *  never written (recent work has not had time to be cited). */
function CitedSection({
  by,
  onTopic,
  career,
}: {
  by: MatchaCitedKind;
  onTopic: MatchaCitedPapers | undefined;
  career: MatchaCitedPapers | undefined;
}) {
  const [view, setView] = useState<"topic" | "all">(onTopic?.count ? "topic" : "all");
  const label = `Cited by ${by}`;
  const topicN = onTopic?.count ?? 0;
  const allN = career?.count ?? 0;
  if (topicN === 0 && allN === 0) return null;
  const both = topicN > 0 && allN > topicN;
  const papers = both ? (view === "topic" ? onTopic : career) : topicN > 0 ? onTopic : career;
  const tab = (v: "topic" | "all", text: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === v}
      onClick={() => setView(v)}
      className={`h-7 rounded-md px-2.5 text-xs ${
        view === v
          ? "bg-apollo-surface text-foreground font-medium shadow-[0_0_0_1px_var(--apollo-border-strong)]"
          : "text-muted-foreground"
      }`}
    >
      {text}
    </button>
  );
  return (
    <Section
      label={label}
      slot="matcha-detail-cited-papers"
      {...(both ? {} : { count: topicN || allN })}
      aside={
        both ? (
          <div
            role="tablist"
            aria-label="Which papers"
            className="bg-apollo-surface-2 inline-flex shrink-0 gap-0.5 rounded-lg p-0.5 whitespace-nowrap"
          >
            {tab("topic", `On this topic · ${topicN}`)}
            {tab("all", `All · ${allN}`)}
          </div>
        ) : null
      }
    >
      {topicN > 0 && topicN === allN ? (
        <p className={`${META} m-0`}>All {topicN} are on this topic</p>
      ) : null}
      {papers ? <PaperList key={view} papers={papers} /> : null}
    </Section>
  );
}

/** True at `lg` and up, and wherever the question cannot be asked. */
function useIsWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const mq = window.matchMedia(LG);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => (typeof window.matchMedia === "function" ? window.matchMedia(LG).matches : true),
    () => true,
  );
}

type DetailProps = {
  candidate: MatchaCandidate;
  /** Where the person sits: `nav` among the rows shown, `rank` among everyone in scope. */
  position: { nav: string | null; rank: string };
  /** Opens the previous (-1) or next (1) person in the list. */
  onStep: (by: -1 | 1) => void;
  canStep: { prev: boolean; next: boolean };
  concepts: readonly MatchaConcept[];
  topScore: number;
  runId: number;
  /** Absent: briefs are off for this search, so no brief, records or note. */
  brief?: BriefRowProps;
  /** This person's conference abstracts and preprints that match the request. */
  emergingItems?: MatchaEmergingItem[];
  /** The purpose's per-person facts (leadership, honors, sees patients). Absent: the purpose
   *  shows none; null: not loaded (yet). */
  facts?: MatchaPersonFacts | null;
  /** Feedback is on and this person is in the list: the question under the fit line. */
  feedback?: { state: MatchaFeedback; onNext: () => void };
  /** Asks to close; the panel owner may ask about unsaved edits first. */
  onClose: () => void;
  /** Told when a brief or note editor holds unsaved text. */
  onDirtyChange: (dirty: boolean) => void;
};

function DetailContent({
  candidate,
  position,
  onStep,
  canStep,
  concepts,
  topScore,
  runId,
  brief,
  emergingItems,
  facts: personFacts,
  feedback,
  onClose,
  onDirtyChange,
  closeButton,
}: DetailProps & {
  /** False in the sheet, which draws its own close button. */
  closeButton: boolean;
}) {
  const purposeCfg = useContext(PurposeContext);
  const [briefDirty, setBriefDirty] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  // What "Evidence by concept" shows, so "Other activity" can leave it out.
  const [shown, setShown] = useState<ShownEvidence>({ pmids: new Set(), grantTitles: new Set() });
  const onShown = useCallback((next: { pmids: string[]; grantTitles: string[] }) => {
    setShown((prev) => {
      const pmids = new Set([...prev.pmids, ...next.pmids]);
      const grantTitles = new Set([...prev.grantTitles, ...next.grantTitles]);
      return pmids.size === prev.pmids.size && grantTitles.size === prev.grantTitles.size
        ? prev
        : { pmids, grantTitles };
    });
  }, []);
  const dirty = briefDirty || noteDirty;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  // Closing or moving to another person drops the editors with this content.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const name = candidate.name;
  const type = candidate.measures?.researcherType;
  const titleLine = candidateTitleLine(candidate);
  const has = (k: MatchaSection) => purposeCfg.sections.includes(k);
  // Who this is, and nothing else: fit and rank have their own row.
  const identity = [
    type && showsResearcherType(purposeCfg, type) ? RESEARCHER_TYPE_LABEL[type] : null,
    purposeCfg.seesPatients && personFacts?.seesPatients ? "sees patients" : null,
  ].filter(Boolean);
  const tier = purposeCfg.showFit ? candidateFitTier(candidate, topScore) : null;
  // Each section's data, only under a purpose that shows the section (`purposeCfg.sections`).
  // Each part shows only when the person has it; nothing says "none" (Press's disclosures
  // aside), and nothing here is a fit.
  const leadership =
    has("leadership") && personFacts
      ? [
          ...personFacts.leadershipTitles,
          ...(personFacts.namedProfessorship
            ? [
                personFacts.namedProfessorship === candidate.title
                  ? "Named professorship"
                  : personFacts.namedProfessorship,
              ]
            : []),
        ]
      : [];
  const honors = has("honors") ? (personFacts?.honors ?? []) : [];
  // Disclosures on file (absent until the facts load) and possible conflicts inferred from their
  // papers (absent while the COI item-level switch is off).
  const disclosures = has("disclosures") ? personFacts?.disclosures : undefined;
  const inferred = has("conflicts") ? (personFacts?.inferredConflicts ?? []) : [];
  // The translational record.
  const record = personFacts?.translational;
  const relationships = has("relationships") ? (personFacts?.disclosures ?? []) : [];
  const citedBlocks =
    has("patentsTrials") && record
      ? (["patents", "trials"] as const).filter(
          (by) => record.onTopic?.[by] != null || record.career?.[by] != null,
        )
      : [];
  const technologies = has("technologies") ? (record?.technologies ?? []) : [];
  const industryTrials = has("industryTrials") ? (record?.industryTrials ?? []) : [];
  const agreements = has("agreements") && record ? sortedAgreements(record.industryAgreements) : [];
  // How far the work reaches.
  const reach = personFacts?.reach;
  const openTrials = has("openTrials") ? (reach?.openTrials ?? []) : [];
  // Clinical: trials led on this topic, and the public physician directory's listing.
  const topicTrials = has("topicTrials") ? (personFacts?.topicTrials ?? []) : [];
  const clinical = has("clinicalProfile") ? personFacts?.clinicalProfile : undefined;
  // Specialties the board certifications above do not already name.
  const otherSpecialties = otherSpecialtiesOf(clinical);
  const recentClip = has("recentPress") ? (reach?.recentClip ?? null) : null;
  // Papers cited in guidelines: the reach record's, else Press's record (the same counts).
  const pressRecord = personFacts?.pressRecord;
  const guidelinesFrom = has("guidelines") ? (reach ?? pressRecord) : undefined;
  const hasGuidelines =
    guidelinesFrom?.onTopic?.guidelines != null || guidelinesFrom?.career?.guidelines != null;
  // One line on the kind of work, closing the brief.
  const stageMix = has("stageMix") ? stageMixText(personFacts?.stageMix) : null;
  // Press: the hook and what makes them credible.
  const newestPaper = has("newestPaper") ? pressRecord?.newestOnTopicPaper : undefined;
  // The open person's notable papers on this topic (the profile's highlights ranking).
  const notablePapers = has("notable") ? (personFacts?.notablePapers ?? []) : [];
  const quoted = has("clips") ? quotedText(personFacts) : null;
  // What the purpose sections below the evidence list, so the evidence does not repeat it.
  const listedAbove = {
    pmids: [...(newestPaper ? [newestPaper.pmid] : []), ...notablePapers.map((p) => p.pmid)],
    ncts: new Set(
      [...industryTrials, ...openTrials, ...topicTrials]
        .map((t) => t.nctNumber)
        .filter((n): n is string => n != null),
    ),
  };
  const techShown = technologies.length > 0;
  const inferredPapers = {
    count: new Set(inferred.map((e) => e.pmid)).size,
    years: yearSpan(inferred.map((e) => e.year)),
  };
  // Per company, only while the rollup is on (the facts carry companies only then). The first
  // four, plus any named in more than one paper; the rest, each in one paper, folded together.
  const inferredCompanies = rollupConflicts(inferred);
  const companiesShown = inferredCompanies.filter((c, i) => i < 4 || c.papers > 1);
  const companiesFolded = inferredCompanies.slice(companiesShown.length);
  // The ties line: Industry's ties, or Press's disclosures gate.
  const industryTies = has("agreements") || has("relationships");
  // One line under the actions, each part leading to its section. Industry: ties. Press: the
  // disclosures gate.
  const rootRef = useRef<HTMLDivElement>(null);
  const goTo = (slot: string) =>
    rootRef.current
      ?.querySelector(`[data-slot="${slot}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  const activeAgreements = agreements.filter((g) => g.active).length;
  const companies = companiesOnFile(industryTies ? relationships : disclosures);
  const tieParts: { text: string; slot: string }[] = industryTies
    ? [
        ...(activeAgreements > 0
          ? [
              {
                text: countText(activeAgreements, "active agreement", "active agreements"),
                slot: "matcha-detail-agreements",
              },
            ]
          : []),
        ...(companies > 0
          ? [
              {
                text: `${countText(companies, "company", "companies")} on file`,
                slot: "matcha-detail-relationships",
              },
            ]
          : []),
      ]
    : disclosures
      ? [
          {
            text:
              companies > 0
                ? `${countText(companies, "company", "companies")} on file`
                : "none on file",
            slot: "matcha-detail-disclosures",
          },
          ...(inferredPapers.count > 0
            ? [
                {
                  text:
                    inferredCompanies.length > 0
                      ? `${inferredCompanies.length}${companies > 0 ? " more" : ""} inferred from papers, not confirmed`
                      : `possible conflicts in ${countText(inferredPapers.count, "paper", "papers")}, not confirmed`,
                  slot: "matcha-detail-inferred",
                },
              ]
            : []),
        ]
      : [];

  const stepButton = (by: -1 | 1) => (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="text-muted-foreground size-8"
      aria-label={by < 0 ? "Previous researcher" : "Next researcher"}
      disabled={!(by < 0 ? canStep.prev : canStep.next)}
      onClick={() => onStep(by)}
    >
      {by < 0 ? <ChevronLeft aria-hidden /> : <ChevronRight aria-hidden />}
    </Button>
  );

  const methodPills =
    brief?.state.kind === "ready" ? (brief.state.brief.generated.methodPills ?? []) : null;
  // A purpose that drafts on its own (Technical) shows the interim list while its write-up is
  // pending. Any other (Industry) has nothing pending: methods show from a ready write-up's
  // picks, and only when there is something to list.
  const methodsShown =
    purposeCfg.autoDraft ||
    (methodPills !== null &&
      personFacts?.allTools !== undefined &&
      methodsView({
        pills: methodPills,
        allTools: personFacts.allTools,
        namesMethod: concepts.some((c) => c.kind === "method"),
        methodTools: personFacts.methodTools,
        topTools: personFacts.topTools ?? [],
        toolPapers: personFacts.toolPapers ?? {},
      }).kind !== "none");
  // Each section's content; the purpose's list sets which show, and in what order.
  const sectionNodes: Record<MatchaSection, React.ReactNode> = {
    // Closes the brief (above), never a section of its own.
    stageMix: null,
    methods: methodsShown ? (
      <MethodsSection
        pills={methodPills}
        allTools={personFacts?.allTools}
        namesMethod={concepts.some((c) => c.kind === "method")}
        methodTools={personFacts?.methodTools}
        topTools={personFacts?.topTools}
        toolPapers={personFacts?.toolPapers}
      />
    ) : null,
    notable:
      notablePapers.length > 0 ? (
        <Section label="Notable papers on this topic" slot="matcha-detail-notable">
          <p className={`${META} m-0`}>
            First- or senior-author papers since 2020, ranked as on the profile: impact, then
            publication type and age.
          </p>
          {notablePapers.map((p) => (
            <div key={p.pmid}>
              <a
                href={pubmedUrl(p.pmid)}
                target="_blank"
                rel="noreferrer"
                className={`${LINK} line-clamp-2`}
              >
                {p.title ? <PubTitle value={p.title} /> : `PMID ${p.pmid}`}
              </a>
              <div className={`${META} tabular-nums`}>
                {p.journal ? <PubJournal value={p.journal} /> : null}
                {[p.journal ? "" : null, p.year, p.role].filter((x) => x != null).join(" · ")}
              </div>
              {p.citedIn ? <div className={`${META} tabular-nums`}>{p.citedIn}</div> : null}
            </div>
          ))}
        </Section>
      ) : null,
    agreements:
      agreements.length > 0 ? (
        <Section
          label="Industry agreements"
          count={agreements.length}
          slot="matcha-detail-agreements"
        >
          {agreements.map((g, i) => (
            <div key={i}>
              <div className="font-medium">
                {g.funder}{" "}
                <span className="text-muted-foreground text-xs font-normal">
                  {`· ${g.role} · `}
                  <span className="tabular-nums">
                    {g.startYear === g.endYear ? g.endYear : `${g.startYear} to ${g.endYear}`}
                  </span>
                  {` · ${g.active ? "active" : "ended"}`}
                </span>
              </div>
              <div className="text-apollo-ink-2 line-clamp-2">{g.title}</div>
            </div>
          ))}
        </Section>
      ) : null,
    technologies:
      technologies.length > 0 ? (
        <Section
          label="Technologies on file"
          count={technologies.length}
          slot="matcha-detail-technologies"
        >
          {technologies.map((t) => (
            <div key={t.url}>
              <a href={t.url} target="_blank" rel="noreferrer" className={LINK}>
                {t.title}
              </a>
              {t.patentStatus ? <div className={META}>{t.patentStatus}</div> : null}
            </div>
          ))}
        </Section>
      ) : null,
    industryTrials:
      industryTrials.length > 0 ? (
        <Section
          label="Industry-sponsored trials led"
          count={industryTrials.length}
          slot="matcha-detail-industry-trials"
        >
          <TrialRows trials={industryTrials} meta="industry" />
        </Section>
      ) : null,
    patentsTrials: record
      ? citedBlocks.map((by) => (
          <CitedSection
            key={by}
            by={by}
            onTopic={record.onTopic?.[by]}
            career={record.career?.[by]}
          />
        ))
      : null,
    relationships:
      relationships.length > 0 ? (
        <Section label="Company relationships on file" slot="matcha-detail-relationships">
          <DisclosureList groups={relationships} />
        </Section>
      ) : null,
    clinicalProfile: clinical ? (
      <Section label="Clinical profile" slot="matcha-detail-clinical">
        {clinical.boardCertifications.length > 0 ? (
          <ul className="flex flex-col gap-0.5">
            {/* The specialty only, as public search cards show it. */}
            {clinical.boardCertifications.map((b, i) => (
              <li key={i}>Board certified in {b.specialty}</li>
            ))}
          </ul>
        ) : null}
        {otherSpecialties.length > 0 ? (
          <div>Specialties: {otherSpecialties.join(", ")}</div>
        ) : null}
        {clinical.url ? (
          <a
            href={clinical.url}
            target="_blank"
            rel="noreferrer"
            className={`${LINK} self-start text-xs`}
          >
            Clinical profile on weillcornell.org
          </a>
        ) : null}
      </Section>
    ) : null,
    topicTrials:
      topicTrials.length > 0 ? (
        <Section
          label="Trials led on this topic"
          count={topicTrials.length}
          slot="matcha-detail-topic-trials"
        >
          <p className={`${META} m-0`}>Open, or completed in the last five years.</p>
          <TrialRows trials={topicTrials} meta="donor" />
        </Section>
      ) : null,
    openTrials:
      openTrials.length > 0 ? (
        <Section label="Open trials led" count={openTrials.length} slot="matcha-detail-reach">
          <TrialRows trials={openTrials} meta="donor" />
        </Section>
      ) : null,
    leadership:
      leadership.length > 0 ? (
        <Section label="Leadership" slot="matcha-detail-leadership">
          <ul className="flex flex-col gap-0.5">
            {leadership.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </Section>
      ) : null,
    honors:
      honors.length > 0 ? (
        <Section label="Honors" count={honors.length} slot="matcha-detail-honors">
          <ul className="flex flex-col gap-0.5">
            {honors.slice(0, HONORS_SHOWN).map((h, i) => (
              <li key={i}>{honorText(h)}</li>
            ))}
          </ul>
          {honors.length > HONORS_SHOWN ? (
            <a
              href={`${profilePath(encodeURIComponent(candidate.profileSlug))}#honors`}
              target="_blank"
              rel="noreferrer"
              className={`${LINK} self-start text-xs`}
            >
              {honors.length - HONORS_SHOWN} more on the profile
            </a>
          ) : null}
        </Section>
      ) : null,
    guidelines:
      guidelinesFrom && hasGuidelines ? (
        <CitedSection
          by="guidelines"
          onTopic={guidelinesFrom.onTopic?.guidelines}
          career={guidelinesFrom.career?.guidelines}
        />
      ) : null,
    recentPress: recentClip ? (
      <Section label="Recent press" slot="matcha-detail-recent-press">
        <div>
          <a href={recentClip.url} target="_blank" rel="noreferrer" className={LINK}>
            {recentClip.title}
          </a>
          <div className={META}>
            {recentClip.outlet}
            {recentClip.year != null ? ` · ${recentClip.year}` : ""}
          </div>
        </div>
      </Section>
    ) : null,
    disclosures: disclosures ? (
      <Section label="Disclosures on file" slot="matcha-detail-disclosures">
        {disclosures.length > 0 ? (
          <DisclosureList groups={disclosures} />
        ) : (
          <p className="text-muted-foreground m-0">None on file</p>
        )}
      </Section>
    ) : null,
    conflicts:
      inferred.length > 0 ? (
        <Section label="Possible conflicts from papers" slot="matcha-detail-inferred">
          {/* The caveat leads. The COI office's rendering rule holds for what follows: the paper
              and its sentence, verbatim, so the reader judges it. No tier, status or verdict. */}
          <p className="border-apollo-border-strong bg-apollo-surface-2 m-0 rounded-md border px-3 py-2 text-xs">
            Not confirmed. Read automatically from disclosure statements in{" "}
            {countText(inferredPapers.count, "paper", "papers")}
            {inferredPapers.years ? ` (${inferredPapers.years})` : ""}.
            {inferredCompanies.length > 0 && nameSurname(name)
              ? ` Only statements naming ${nameSurname(name)} are counted.`
              : ""}{" "}
            It may be wrong; check before relying on it.
          </p>
          {companiesShown.length > 0 ? (
            <ul
              className="m-0 flex list-none flex-col gap-1 p-0"
              data-slot="matcha-detail-inferred-companies"
            >
              {companiesShown.map((c) => (
                <li key={c.company}>
                  <span className="font-medium">{c.company}</span>
                  {c.kinds.length > 0 ? `, ${c.kinds.join(", ")}` : ""}
                  <span className="text-muted-foreground">
                    {" "}
                    · {countText(c.papers, "paper", "papers")}
                    {c.years ? ` (${c.years})` : ""}
                  </span>
                </li>
              ))}
              {companiesFolded.length > 0 ? (
                <li className="text-muted-foreground">
                  {companiesFolded.length} more named in 1 paper each:{" "}
                  {companiesFolded.map((c) => c.company).join(", ")}
                </li>
              ) : null}
            </ul>
          ) : null}
          <details>
            <summary className={DISCLOSURE}>
              <Caret />
              Show the {countText(inferred.length, "source statement", "source statements")}
            </summary>
            <ol className="mt-1 flex flex-col gap-3 pl-5">
              {inferred.map((e, i) => (
                <li key={`${e.pmid}:${i}`}>
                  <PaperRow pmid={e.pmid} title={e.title} year={e.year} />
                  <PubHtml
                    as="blockquote"
                    className="border-apollo-border-strong text-apollo-ink-2 mt-1 border-l-2 pl-3 italic"
                    value={e.sourceSentence}
                  />
                </li>
              ))}
            </ol>
          </details>
        </Section>
      ) : null,
    newestPaper: newestPaper ? (
      <Section label="Newest paper on this topic" slot="matcha-detail-press">
        <PaperRow {...newestPaper} />
      </Section>
    ) : null,
    clips: quoted ? (
      <Section label="Press clips" slot="matcha-detail-clips">
        <details>
          <summary className={DISCLOSURE}>
            <Caret />
            {quoted}
          </summary>
          {pressRecord?.clips ? (
            <ul className="mt-1 flex flex-col gap-2 pl-5">
              {pressRecord.clips.map((c, i) => (
                <li key={i}>
                  <a href={c.url} target="_blank" rel="noreferrer" className={LINK}>
                    {c.title}{/* pub-html-ok: press clip headline */}
                  </a>
                  <div className={META}>
                    {c.outlet}
                    {c.year != null ? ` · ${c.year}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={`${META} m-0 pl-5`}>Loading the clips…</p>
          )}
        </details>
      </Section>
    ) : null,
  };

  return (
    <div ref={rootRef} data-slot="matcha-detail" className="flex flex-col gap-[18px]">
      <div className="-mb-2 flex items-center justify-between">
        {position.nav ? (
          <div className="text-muted-foreground flex items-center gap-0.5 text-xs">
            {stepButton(-1)}
            <span data-slot="matcha-detail-position" className="tabular-nums">
              {position.nav}
            </span>
            {stepButton(1)}
          </div>
        ) : (
          <span />
        )}
        {closeButton ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close details"
            onClick={onClose}
            className="text-muted-foreground size-8"
          >
            <X className="size-[18px]" aria-hidden />
          </Button>
        ) : null}
      </div>

      <div className="flex items-start gap-3">
        <HeadshotAvatar
          size="md"
          cwid={candidate.cwid}
          preferredName={name}
          identityImageEndpoint={candidate.identityImageEndpoint ?? ""}
        />
        <div className="min-w-0 grow">
          <h2 className="text-[17px] leading-tight font-semibold">{name}</h2>
          {titleLine ? <p className="text-muted-foreground mt-0.5 text-[13px]">{titleLine}</p> : null}
          {identity.length > 0 ? (
            <p data-slot="matcha-detail-facts" className="text-muted-foreground mt-0.5 text-xs">
              {identity.join(" · ")}
            </p>
          ) : null}
        </div>
      </div>

      <div data-slot="matcha-detail-fit" className="-mt-2 flex flex-wrap items-center gap-2 text-xs">
        {tier ? (
          <span
            className={`inline-flex h-[22px] items-center rounded-full border px-2 font-medium ${
              tier === "strong"
                ? "border-[var(--elig-border)] bg-[var(--elig-fill)] text-[var(--elig-text)]"
                : TIER_CLASS_REVISED[tier]
            }`}
          >
            {TIER_LABEL[tier]}
          </span>
        ) : null}
        <span className="text-muted-foreground">{position.rank}</span>
      </div>

      {feedback ? (
        <FeedbackLine feedback={feedback.state} cwid={candidate.cwid} onNext={feedback.onNext} />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {/* One or the other, by role and purpose; either way the address is fetched on click. */}
        {brief?.onEmail ? (
          <EmailPersonButton onEmail={brief.onEmail} />
        ) : (
          <ContactButton cwid={candidate.cwid} />
        )}
        <Button asChild variant="outline" size="sm">
          <a
            href={profilePath(encodeURIComponent(candidate.profileSlug))}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open profile
            <ExternalLink className="size-3" aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </Button>
      </div>

      {tieParts.length > 0 ? (
        <p data-slot="matcha-detail-ties" className="-mt-2 mb-0 text-xs">
          <span className="text-muted-foreground">
            {industryTies ? "Industry ties" : "Disclosures"}:{" "}
          </span>
          {tieParts.map((t, i) => (
            <span key={t.slot}>
              {i > 0 ? <span className="text-muted-foreground"> · </span> : null}
              <button type="button" className={LINK} onClick={() => goTo(t.slot)}>
                {t.text}
              </button>
            </span>
          ))}
        </p>
      ) : null}

      {/* The brief is always the first content block, the shared note right under it. */}
      {brief ? (
        brief.state.kind === "none" ? (
          <div
            data-slot="matcha-brief-empty"
            className="border-apollo-border-strong bg-apollo-surface-2 flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3.5 py-1.5 text-[13px]"
          >
            <span className="text-muted-foreground">No brief drafted for this purpose</span>
            {brief.canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Draft brief for ${name}`}
                onClick={brief.onDraft}
              >
                Draft brief
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <BriefPanel
              name={name}
              brief={brief}
              onDirtyChange={setBriefDirty}
              footer={stageMix}
            />
            <BriefNote name={name} brief={brief} onDirtyChange={setNoteDirty} />
          </>
        )
      ) : stageMix ? (
        <p data-slot="matcha-detail-stage-mix" className={`${META} m-0`}>
          {stageMix}
        </p>
      ) : null}

      {/* Right under the brief in every purpose (Paul, 12-13); the purpose sections follow. */}
      <section
        aria-label="Evidence by concept"
        data-evidence
        // Marks take the slate tint, translucent so a mark's padding cannot paint over the
        // hyphen between two marks.
        className="border-apollo-border border-t pt-4 [&_mark]:bg-[color-mix(in_srgb,var(--apollo-slate)_10%,transparent)]"
      >
        <details open data-slot="matcha-detail-evidence">
          <summary className={`${DISCLOSURE} flex-wrap`}>
            <Caret />
            <h3 className={HEAD}>Evidence by concept</h3>
            <EvidenceCountsLine candidate={candidate} concepts={concepts} labelled />
          </summary>
          <div className="flex flex-col gap-1">
          {listedAbove.ncts.size > 0 ? (
            <p className={`${META} m-0`}>Trials listed below are not repeated here.</p>
          ) : null}
          <EvidenceBlocks
            candidate={candidate}
            concepts={concepts}
            runId={runId}
            inView
            onShown={onShown}
            listedAbove={listedAbove}
          />
          {/* The one colour here with no other explanation: shown only when an amber year is. */}
          <p
            data-slot="matcha-year-legend"
            className="mt-2 hidden text-xs text-[var(--color-facet-position-count)] [[data-evidence]:has([data-stale-year])_&]:block"
          >
            Years in amber: {STALE_AFTER_YEARS} or more years ago
          </p>
          <EvidenceExtras candidate={candidate} emergingItems={emergingItems} />
          </div>
        </details>
      </section>

      {purposeCfg.sections.map((k) => (
        <Fragment key={k}>{sectionNodes[k]}</Fragment>
      ))}


      {brief?.records && brief.state.kind !== "drafting" ? (
        <OtherActivity
          records={brief.records}
          concepts={concepts}
          candidate={candidate}
          shown={shown}
          omit={techShown ? ["Technologies"] : []}
        />
      ) : null}
    </div>
  );
}

export function DetailPanel(props: DetailProps) {
  const wide = useIsWide();
  const { candidate, runId, onClose } = props;
  const focusRow = useCallback(() => {
    [...document.querySelectorAll<HTMLElement>("[data-detail-row]")]
      .find((el) => el.dataset.detailRow === candidate.cwid)
      ?.focus();
  }, [candidate.cwid]);
  const key = `${candidate.cwid}:${runId}`;

  if (wide) {
    return (
      <aside
        aria-label={`Details for ${candidate.name}`}
        data-slot="matcha-detail-panel"
        className="border-apollo-border bg-apollo-surface sticky top-[4.5rem] max-h-[calc(100vh-5.5rem)] w-[380px] shrink-0 overflow-y-auto rounded-xl border p-4"
      >
        <DetailContent
          key={key}
          {...props}
          closeButton
          onClose={() => {
            focusRow();
            onClose();
          }}
        />
      </aside>
    );
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        data-slot="matcha-detail-panel"
        aria-describedby={undefined}
        className="overflow-y-auto p-4 pt-10"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          focusRow();
        }}
      >
        <SheetTitle className="sr-only">Details for {candidate.name}</SheetTitle>
        <DetailContent key={key} {...props} closeButton={false} />
      </SheetContent>
    </Sheet>
  );
}
