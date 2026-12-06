"use client";

/**
 * The detail panel on the revised Matcha results page: one person at a time. At `lg` and up it
 * sits beside the list, sticky, with its own scroll; below that it opens in a sheet from the
 * right, and focus returns to the person's row when it closes.
 *
 * The content is keyed by person and run, so lazily fetched evidence, the paper de-dup and the
 * brief editors never carry from one person to the next.
 */
import { PubHtml, PubTitle } from "@/components/publication/pub-html";
import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { ExternalLink, X } from "lucide-react";

import {
  BriefNote,
  BriefPanel,
  ContactButton,
  EmailPersonButton,
  EvidenceBlocks,
  EvidenceCountsLine,
  EvidenceExtras,
  PurposeContext,
  TIER_LABEL,
  candidateTitleLine,
  showsResearcherType,
  type BriefRowProps,
} from "@/components/edit/matcha-panel";
import { OtherActivity, type ShownEvidence } from "@/components/edit/matcha/other-activity";
import { STALE_AFTER_YEARS } from "@/components/search/evidence-line";
import { HeadshotAvatar } from "@/components/scholar/headshot-avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  RESEARCHER_TYPE_LABEL,
  candidateFitTier,
  latestEvidenceYear,
  type MatchaCandidate,
  type MatchaConcept,
  type MatchaEmergingItem,
} from "@/lib/api/matcha-contract";
import { pubmedUrl } from "@/lib/edit/coi-office-params";
import type { CoiGroup } from "@/lib/coi-groups";
import {
  citedByText,
  citedPapersText,
  honorText,
  onTopicYearText,
  quotedText,
  stageMixText,
  toolText,
  type MatchaCitedKind,
  type MatchaCitedPapers,
  type MatchaLedTrial,
  type MatchaPersonFacts,
  type MatchaToolFact,
} from "@/lib/edit/matcha-person-facts";
import { profilePath } from "@/lib/profile-url";

const CAP = "text-muted-foreground text-[11px] font-semibold tracking-[0.08em] uppercase";
/** Honors listed before "N more on the profile". */
const HONORS_SHOWN = 3;
const LG = "(min-width: 1024px)";

const LINK = "text-apollo-slate hover:underline";

/** Disclosures on file, one line per group, as the profile groups them. */
function DisclosureList({ groups }: { groups: readonly CoiGroup[] }) {
  return (
    <ul className="mt-1 flex flex-col gap-0.5">
      {groups.map(({ group, entities }) => (
        <li key={group}>
          <span className="text-muted-foreground">{group}:</span> {entities.join(" · ")}
        </li>
      ))}
    </ul>
  );
}

/** One paper: its PMID, linked, then the title and year. */
function PaperLine({
  pmid,
  title,
  year,
}: {
  pmid: string;
  title: string | null;
  year: number | null;
}) {
  return (
    <div>
      <a
        href={pubmedUrl(pmid)}
        target="_blank"
        rel="noreferrer"
        className={`${LINK} font-mono`}
      >
        PMID {pmid}
      </a>
      {title ? (
        <>
          {" · "}
          <PubTitle className="text-foreground font-medium" value={title} />
        </>
      ) : null}
      {year != null ? <span className="tabular-nums">{` · ${year}`}</span> : null}
    </div>
  );
}

/** A count of cited papers that opens the papers it counts. Nothing when there are none: a
 *  zero is never written (recent work has not had time to be cited). */
function CitedPapers({
  papers,
  by,
  onTopic,
}: {
  papers: MatchaCitedPapers | undefined;
  by: MatchaCitedKind;
  onTopic: boolean;
}) {
  const text = citedPapersText(papers, by, onTopic);
  if (!papers || !text) return null;
  return (
    <details data-slot="matcha-detail-cited-papers" className="text-muted-foreground mt-1">
      <summary className="cursor-pointer text-xs">{text}</summary>
      {papers.papers ? (
        <ol className="mt-2 flex flex-col gap-3">
          {papers.papers.map((p) => (
            <li key={p.pmid}>
              <PaperLine {...p} />
            </li>
          ))}
        </ol>
      ) : (
        // The lists are read for the open person only, after the run's counts.
        <p className="mt-2 text-xs">Loading the papers…</p>
      )}
      {papers.papers && papers.count > papers.papers.length ? (
        <p className="mt-2 text-xs">The newest {papers.papers.length} are listed.</p>
      ) : null}
    </details>
  );
}

/** Trials the person leads, each linked to ClinicalTrials.gov when registered there. */
function TrialList({ trials }: { trials: readonly MatchaLedTrial[] }) {
  return (
    <ul className="mt-1 flex flex-col gap-0.5">
      {trials.map((t, i) => (
        <li key={i}>
          {t.nctNumber ? (
            <a
              href={`https://clinicaltrials.gov/study/${encodeURIComponent(t.nctNumber)}`}
              target="_blank"
              rel="noreferrer"
              className={LINK}
            >
              {t.title}
            </a>
          ) : (
            t.title
          )}
        </li>
      ))}
    </ul>
  );
}

/** A tool and its paper count, which opens the papers once they are loaded (the open person's
 *  facts carry them). */
function ToolLine({ tool }: { tool: MatchaToolFact }) {
  if (!tool.pmids?.length) return <>{toolText(tool)}</>;
  return (
    <details>
      <summary className="cursor-pointer">{toolText(tool)}</summary>
      <ul className="text-muted-foreground mt-1 flex flex-wrap gap-x-2 text-xs">
        {tool.pmids.map((pmid) => (
          <li key={pmid}>
            <a
              href={pubmedUrl(pmid)}
              target="_blank"
              rel="noreferrer"
              className={`${LINK} font-mono`}
            >
              PMID {pmid}
            </a>
          </li>
        ))}
      </ul>
    </details>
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
  /** The rank among everyone in scope: "rank 5 of 156 full-time faculty". */
  rankText: string;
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
  /** Asks to close; the panel owner may ask about unsaved edits first. */
  onClose: () => void;
  /** Told when a brief or note editor holds unsaved text. */
  onDirtyChange: (dirty: boolean) => void;
};

function DetailContent({
  candidate,
  rankText,
  concepts,
  topScore,
  runId,
  brief,
  emergingItems,
  facts: personFacts,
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
  // What "Evidence by concept" shows, so "Other relevant activity" can leave it out.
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
  // The year of the person's latest matching work, when the results carry one. Press reads the
  // newest paper on THIS topic instead (the other is their latest paper on any subject).
  const latestYear = latestEvidenceYear(candidate);
  const press = purposeCfg.personFacts === "press";
  const donor = purposeCfg.personFacts === "donor";
  const facts = [
    type && showsResearcherType(purposeCfg, type) ? RESEARCHER_TYPE_LABEL[type] : null,
    purposeCfg.showFit ? TIER_LABEL[candidateFitTier(candidate, topScore)] : null,
    rankText,
    press ? onTopicYearText(candidate) : latestYear != null ? `latest ${latestYear}` : null,
    // Press: "Quoted N times" opens its clips in the section below.
    (donor || press) && personFacts?.seesPatients ? "sees patients" : null,
  ].filter(Boolean);
  const leadership =
    donor && personFacts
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
  const honors = donor ? (personFacts?.honors ?? []) : [];
  // Press: disclosures on file (absent until the facts load) and possible conflicts inferred from
  // their papers (absent while the COI item-level switch is off).
  const disclosures = press ? personFacts?.disclosures : undefined;
  const inferred = press ? (personFacts?.inferredConflicts ?? []) : [];
  // Industry: the translational record. Each part shows only when the person has it; nothing
  // here says "none", and nothing here is a fit.
  const record = purposeCfg.personFacts === "industry" ? personFacts?.translational : undefined;
  const relationships =
    purposeCfg.personFacts === "industry" ? (personFacts?.disclosures ?? []) : [];
  const citedBlocks = record
    ? (["patents", "trials"] as const).filter(
        (by) => record.onTopic?.[by] != null || record.career?.[by] != null,
      )
    : [];
  // Donor: how far the work reaches. Each part shows only when the person has it.
  const reach = donor ? personFacts?.reach : undefined;
  const hasGuidelines =
    reach?.onTopic?.guidelines != null || reach?.career?.guidelines != null;
  const hasReach =
    reach != null && (reach.openTrials.length > 0 || hasGuidelines || reach.recentClip != null);
  // General: one line on the kind of work, under the write-up.
  const stageMix =
    purposeCfg.personFacts === "general" ? stageMixText(personFacts?.stageMix) : null;
  // Technical: the tools named in their papers, those matching the ask first.
  const technical = purposeCfg.personFacts === "technical";
  const methodTools = technical ? (personFacts?.methodTools ?? []) : [];
  const topTools = technical ? personFacts?.topTools : undefined;
  // Press: the hook and what makes them credible. Each part shows only when the person has it.
  const pressRecord = press ? personFacts?.pressRecord : undefined;
  const pressGuidelines =
    pressRecord?.onTopic?.guidelines != null || pressRecord?.career?.guidelines != null;
  const quoted = press ? quotedText(personFacts) : null;
  const hasPress = pressRecord?.newestOnTopicPaper != null || pressGuidelines || quoted != null;
  const hasRecord =
    record != null &&
    (citedBlocks.length > 0 ||
      record.technologies.length > 0 ||
      record.industryTrials.length > 0 ||
      record.industryAgreements.length > 0 ||
      relationships.length > 0);

  return (
    <div data-slot="matcha-detail" className="flex flex-col gap-3.5">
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
          <p data-slot="matcha-detail-facts" className="text-muted-foreground mt-0.5 text-xs">
            {facts.join(" · ")}
          </p>
        </div>
        {closeButton ? (
          <button
            type="button"
            aria-label="Close details"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground shrink-0 rounded-sm p-1"
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {/* One or the other, by role and purpose; either way the address is fetched on click. */}
        {brief?.onEmail && purposeCfg.outputs && purposeCfg.email ? (
          <EmailPersonButton onEmail={brief.onEmail} />
        ) : (
          <ContactButton cwid={candidate.cwid} />
        )}
        <Button asChild variant="ghost" size="sm">
          <a
            href={profilePath(encodeURIComponent(candidate.profileSlug))}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open profile
            <ExternalLink className="size-3.5" aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </Button>
      </div>

      {leadership.length > 0 || honors.length > 0 ? (
        <section
          data-slot="matcha-detail-person-facts"
          aria-label="Leadership and honors"
          className="flex flex-col gap-2 text-[13px]"
        >
          {leadership.length > 0 ? (
            <div>
              <h3 className={CAP}>Leadership</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {leadership.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {honors.length > 0 ? (
            <div>
              <h3 className={CAP}>Honors · {honors.length}</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {honors.slice(0, HONORS_SHOWN).map((h, i) => (
                  <li key={i}>{honorText(h)}</li>
                ))}
              </ul>
              {honors.length > HONORS_SHOWN ? (
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {honors.length - HONORS_SHOWN} more on the profile
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {reach && hasReach ? (
        <section
          data-slot="matcha-detail-reach"
          aria-label="Reach"
          className="flex flex-col gap-2 text-[13px]"
        >
          {reach.openTrials.length > 0 ? (
            <div>
              <h3 className={CAP}>Open trials led · {reach.openTrials.length}</h3>
              <TrialList trials={reach.openTrials} />
            </div>
          ) : null}
          {hasGuidelines ? (
            <div>
              <h3 className={CAP}>Papers {citedByText("guidelines")}</h3>
              <CitedPapers papers={reach.onTopic?.guidelines} by="guidelines" onTopic />
              <CitedPapers papers={reach.career?.guidelines} by="guidelines" onTopic={false} />
            </div>
          ) : null}
          {reach.recentClip ? (
            <div>
              <h3 className={CAP}>Recent press</h3>
              <p className="mt-1">
                <a href={reach.recentClip.url} target="_blank" rel="noreferrer" className={LINK}>
                  {reach.recentClip.title}
                </a>
                <span className="text-muted-foreground">
                  {` · ${reach.recentClip.outlet}`}
                  {reach.recentClip.year != null ? ` · ${reach.recentClip.year}` : ""}
                </span>
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      {hasPress ? (
        <section
          data-slot="matcha-detail-press"
          aria-label="On the record"
          className="flex flex-col gap-2 text-[13px]"
        >
          {pressRecord?.newestOnTopicPaper ? (
            <div>
              <h3 className={CAP}>Newest paper on this topic</h3>
              <div className="mt-1">
                <PaperLine {...pressRecord.newestOnTopicPaper} />
              </div>
            </div>
          ) : null}
          {pressRecord && pressGuidelines ? (
            <div>
              <h3 className={CAP}>Papers {citedByText("guidelines")}</h3>
              <CitedPapers papers={pressRecord.onTopic?.guidelines} by="guidelines" onTopic />
              <CitedPapers
                papers={pressRecord.career?.guidelines}
                by="guidelines"
                onTopic={false}
              />
            </div>
          ) : null}
          {quoted ? (
            <div>
              <h3 className={CAP}>Press clips</h3>
              <details data-slot="matcha-detail-clips" className="text-muted-foreground mt-1">
                <summary className="cursor-pointer text-xs">{quoted}</summary>
                {pressRecord?.clips ? (
                  <ul className="mt-2 flex flex-col gap-1">
                    {pressRecord.clips.map((c, i) => (
                      <li key={i}>
                        <a href={c.url} target="_blank" rel="noreferrer" className={LINK}>
                          {c.title}{/* pub-html-ok: press clip headline */}
                        </a>
                        {` · ${c.outlet}`}
                        {c.year != null ? ` · ${c.year}` : ""}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs">Loading the clips…</p>
                )}
              </details>
            </div>
          ) : null}
        </section>
      ) : null}

      {disclosures ? (
        <section
          data-slot="matcha-detail-disclosures"
          aria-label="Disclosures"
          className="flex flex-col gap-2 text-[13px]"
        >
          <div>
            <h3 className={CAP}>Disclosures on file</h3>
            {disclosures.length > 0 ? (
              <DisclosureList groups={disclosures} />
            ) : (
              <p className="text-muted-foreground mt-1">None on file</p>
            )}
          </div>
          {inferred.length > 0 ? (
            <details data-slot="matcha-detail-inferred" className="text-muted-foreground">
              <summary className="cursor-pointer text-xs">
                {inferred.length} possible {inferred.length === 1 ? "conflict" : "conflicts"}{" "}
                inferred from their papers
              </summary>
              {/* The COI office's rendering rule: the paper and its sentence, verbatim, so the
                  reader judges it. No tier, status or verdict. */}
              <ol className="mt-2 flex flex-col gap-3">
                {inferred.map((e, i) => (
                  <li key={`${e.pmid}:${i}`}>
                    <PaperLine pmid={e.pmid} title={e.title} year={e.year} />
                    <PubHtml
                      as="blockquote"
                      className="border-apollo-border-strong text-apollo-ink-2 mt-1 border-l-2 pl-3 italic"
                      value={e.sourceSentence}
                    />
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-xs">
                Inferred automatically from the disclosure statements in their papers. Not
                confirmed, and it may be wrong.
              </p>
            </details>
          ) : null}
        </section>
      ) : null}

      {record && hasRecord ? (
        <section
          data-slot="matcha-detail-translational"
          aria-label="Translational record"
          className="flex flex-col gap-2 text-[13px]"
        >
          {citedBlocks.map((by) => (
            <div key={by}>
              <h3 className={CAP}>Papers {citedByText(by)}</h3>
              <CitedPapers papers={record.onTopic?.[by]} by={by} onTopic />
              <CitedPapers papers={record.career?.[by]} by={by} onTopic={false} />
            </div>
          ))}
          {record.technologies.length > 0 ? (
            <div>
              <h3 className={CAP}>Technologies on file · {record.technologies.length}</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {record.technologies.map((t) => (
                  <li key={t.url}>
                    <a href={t.url} target="_blank" rel="noreferrer" className={LINK}>
                      {t.title}
                    </a>
                    {t.patentStatus ? (
                      <span className="text-muted-foreground">{` · ${t.patentStatus}`}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {record.industryTrials.length > 0 ? (
            <div>
              <h3 className={CAP}>
                Open industry-sponsored trials led · {record.industryTrials.length}
              </h3>
              <TrialList trials={record.industryTrials} />
            </div>
          ) : null}
          {record.industryAgreements.length > 0 ? (
            <div>
              <h3 className={CAP}>Industry agreements · {record.industryAgreements.length}</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {record.industryAgreements.map((g, i) => (
                  <li key={i}>
                    {g.title}
                    <span className="text-muted-foreground">
                      {` · ${g.funder} · ${g.role} · `}
                      <span className="tabular-nums">
                        {g.startYear === g.endYear ? g.endYear : `${g.startYear} to ${g.endYear}`}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {relationships.length > 0 ? (
            <div>
              <h3 className={CAP}>Company relationships on file</h3>
              <DisclosureList groups={relationships} />
            </div>
          ) : null}
        </section>
      ) : null}

      {brief ? (
        brief.state.kind === "none" && brief.canEdit ? (
          <div
            data-slot="matcha-brief-empty"
            className="border-apollo-border-strong flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-[13px]"
          >
            <span className="text-muted-foreground">Brief · not drafted yet</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`Draft brief for ${name}`}
              onClick={brief.onDraft}
            >
              Draft brief
            </Button>
          </div>
        ) : (
          <BriefPanel name={name} brief={brief} onDirtyChange={setBriefDirty} />
        )
      ) : null}

      {technical && (methodTools.length > 0 || (topTools?.length ?? 0) > 0) ? (
        <section
          data-slot="matcha-detail-tools"
          aria-label="Tools on file"
          className="flex flex-col gap-2 text-[13px]"
        >
          {methodTools.length > 0 ? (
            <div>
              <h3 className={CAP}>On this method · {methodTools.length}</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {methodTools.map((t) => (
                  <li key={t.name}>
                    <ToolLine tool={t} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {topTools && topTools.length > 0 ? (
            <div>
              <h3 className={CAP}>Top tools in their papers</h3>
              <ul className="mt-1 flex flex-col gap-0.5">
                {topTools.map((t) => (
                  <li key={t.name}>
                    <ToolLine tool={t} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {stageMix ? (
        <p data-slot="matcha-detail-stage-mix" className="text-muted-foreground text-xs">
          {stageMix}
        </p>
      ) : null}

      <section
        aria-label="Evidence by concept"
        // Evidence marks take the request's blue, translucent so a mark's padding cannot paint
        // over the hyphen between two marks.
        className="[&_mark]:bg-[color-mix(in_srgb,var(--color-facet-topic-border)_12%,transparent)]"
      >
        <h3 className={CAP}>Evidence by concept</h3>
        <div className="mt-1">
          <EvidenceCountsLine candidate={candidate} concepts={concepts} labelled />
        </div>
        <EvidenceBlocks
          candidate={candidate}
          concepts={concepts}
          runId={runId}
          inView
          onShown={onShown}
        />
        {/* The one colour here with no other explanation. */}
        <p data-slot="matcha-year-legend" className="text-muted-foreground mt-2 text-[11px]">
          <span className="text-[var(--color-facet-position-count)]">Amber year</span>:{" "}
          {STALE_AFTER_YEARS} or more years old
        </p>
        <EvidenceExtras candidate={candidate} emergingItems={emergingItems} />
      </section>

      {brief?.records && brief.state.kind !== "drafting" ? (
        <OtherActivity
          records={brief.records}
          concepts={concepts}
          candidate={candidate}
          shown={shown}
        />
      ) : null}

      {brief ? <BriefNote name={name} brief={brief} onDirtyChange={setNoteDirty} /> : null}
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
