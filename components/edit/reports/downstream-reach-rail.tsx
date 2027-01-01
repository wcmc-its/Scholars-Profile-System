/**
 * Report 27's filter panel (spec E4) and the scope line's items (spec F2),
 * from one set of words so the two cannot disagree.
 *
 * Three sections in order, who, then which papers, then which citations:
 *   - People: Person (several, type-ahead, each a removable tag), then report
 *     9's facets: Person type, Department / division, Centers, Institution
 *     (the primary affiliation, several: any of them).
 *   - Papers: Published (year basis, from and to), then report 9's facets:
 *     Research area (several, papers per area, searchable; a paper matches any
 *     chosen area), Author position and Stage of the cited paper.
 *   - Downstream citations: Citing type, Leave out the authors' own work,
 *     Citation window.
 * Each header is a toggle button with a summary of its values and a dot when
 * it differs from the report's defaults (`reachRailSummaries`); all start
 * open. Every summary here, the facets' too, wraps to two lines before its
 * ellipsis (`wrapSummary`, Paul, 2026-11-30: "Full-time faculty · Weill
 * Cornell Me…" cut off the value that mattered). The facets are report 9's (`RailSection`, `RailChecklist`,
 * `personFacetOptions`, 2026-11-29): each a collapsed section with its value
 * as the summary, none checked = all, and a count of active people per
 * option. Citing type keeps its "All" box and can never be left empty (spec
 * E2, `AtLeastOneChecklist`). The panel is one GET `AutoSubmitForm`: every
 * change is a navigation to the new query string, so the URL stays the
 * state, and "Reset to defaults" is a link to the report's defaults under an
 * explicit `view` (never the bare URL, which lands a unit administrator on
 * their own units).
 *
 * Shares the rail frame (`ReportRail`) and year controls with reports 24 and
 * 25, not their `CitationRail`. Server-safe: the client halves are
 * `downstream-reach-rail-client.tsx`, `downstream-reach-client.tsx` and
 * `rail-checklist.tsx`.
 */
import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import {
  RADIO,
  RADIO_INPUT,
  SELECT,
  YearRange,
} from "@/components/edit/reports/citation-report-parts";
import { AtLeastOneChecklist } from "@/components/edit/reports/downstream-reach-client";
import {
  RailOpenMemory,
  RailToggleSection,
  T0StageChecklist,
  TagPicker,
} from "@/components/edit/reports/downstream-reach-rail-client";
import { personFacetOptions, summarize } from "@/components/edit/reports/person-facets";
import { RailChecklist } from "@/components/edit/reports/rail-checklist";
import { RAIL_GROUP_BODY, RailSection, ReportRail } from "@/components/edit/reports/report-ui";
import type { FilterChip } from "@/lib/edit/report-filter-chip";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import {
  BASIS_LABEL,
  POSITION_LABEL as AUTHOR_POSITION_LABEL,
  type AuthorPosition,
  type YearBasis,
} from "@/lib/edit/article-count-report";
import {
  parseReachParams,
  REACH_TYPE_LABEL,
  REACH_TYPE_ORDER,
  REACH_WINDOWS,
  reachCurrentYear,
  reachPos,
  reachQueryString,
  reachStageLabel,
  reachT0Part,
  reachSubLabel,
  reachWindowLabel,
  STAGE_ANY,
  STAGE_KEYS,
  stageKeyLabel,
  tickedTypes,
  TYPE_SENT,
  type ReachParams,
} from "@/lib/edit/downstream-reach-report";
import { isDefaultPersonTypes } from "@/lib/edit/person-filter";
import { T0_SUBSTAGE_LABELS, T0_SUBSTAGE_STAGE_KEYS, T0_SUBSTAGES, THERAPY_LABEL, THERAPY_PARAM } from "@/lib/edit/t0-substage";
import { fiscalLabel, UNKNOWN_PERSON, yearSpan } from "@/lib/edit/policy-citations-report";
import { institutionDisplayName } from "@/lib/institutions";
import { formatRoleCategory } from "@/lib/role-display";
import { htmlToPlainText } from "@/lib/utils";

const TEST = "downstream-reach";
const LEGEND = "mb-1.5 p-0 text-[13px] font-medium";
const FIELDSET = "m-0 min-w-0 border-0 p-0";
/** Where the rail keeps which sections are open, and the phone sheet that it
 *  is open, across its reloads (sessionStorage; `RailOpenMemory`, `FiltersSheet`). */
export const REACH_RAIL_OPEN_KEY = "downstream-reach-rail-open";
export const REACH_SHEET_OPEN_KEY = "downstream-reach-filters-sheet";
/** Where the rail keeps the page's scroll position across a filter change (`AutoSubmitForm`). */
export const REACH_RAIL_SCROLL_KEY = "downstream-reach-rail-scroll";
/** The Person type-ahead's route (`app/api/edit/reports/downstream-reach/people`). */
export const REACH_PEOPLE_LOOKUP = "/api/edit/reports/downstream-reach/people";

/** A label in running text: "Full-time faculty" → "full-time faculty", "MD students" kept. */
const inline = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
/** One value by name, several by how many: "3 org units". */
const count = (vs: readonly string[], many: string) =>
  vs.length === 1 ? vs[0] : `${vs.length} ${many}`;
/** People as both lines name them: one or two by name, more by how many. */
const peopleText = (v: readonly string[]) =>
  v.length === 1 ? v[0] : v.length === 2 ? `${v[0]} and ${v[1]}` : `${v.length} people`;

/** The names the panel and the scope line show for what the URL holds. */
export type ReachLabels = {
  /** `unitLabels`: departments, divisions, centers, institutions (`inst:CODE`). */
  units: ReadonlyMap<string, string>;
  /** A name for every chosen person (`loadPersonNames`). */
  people: ReadonlyMap<string, string>;
  /** Research areas by topic id. */
  areas: ReadonlyMap<string, string>;
};

const instLabel = (code: string, units: ReadonlyMap<string, string>) =>
  units.get(`inst:${code}`) ?? institutionDisplayName(code);
const personLabel = (cwid: string, people: ReadonlyMap<string, string>) =>
  people.get(cwid) ?? `${UNKNOWN_PERSON} (${cwid})`;
const typeLabel = (t: string) => formatRoleCategory(t) ?? t;

/**
 * The filter chips above the headline (report header standard, as report 26):
 * one per filter that narrows the papers, labelled ("Person type: Full-time
 * faculty", "Published: 2020 or later"). A checkbox group is named only when
 * it is narrower than every option (spec E2); several values of one filter
 * share a chip, joined with "; ". Every chip carries the link that takes it
 * off and keeps the rest: a default that narrows (full-time faculty, 2020 or
 * later, stages T0 and T1) comes off to its explicit "every" value.
 */
export function reachScopeItems(
  p: ReachParams,
  { units, people, areas }: ReachLabels,
  href: (q: string) => string,
): FilterChip[] {
  const out: FilterChip[] = [];
  const add = (group: string, value: string, over: Partial<ReachParams>, mono?: string) =>
    out.push({ group, value, removeHref: href(reachQueryString(p, over)), ...(mono ? { mono } : {}) });
  const unit = (u: string) => units.get(u) ?? u;
  if (p.people.length > 0) {
    // A CWID is never the name: an unresolved one says so, its CWID after the names, in monospace.
    add(
      p.people.length === 1 ? "Person" : "People",
      p.people.map((c) => people.get(c) ?? UNKNOWN_PERSON).join("; "),
      { people: [] },
      p.people.filter((c) => !people.has(c)).join("; "),
    );
  }
  const pos = reachPos(p.positions);
  if (pos !== "any") add("Author position", AUTHOR_POSITION_LABEL[pos], { positions: [] });
  if (p.types.length > 0) add("Person type", p.types.map(typeLabel).join("; "), { types: [] });
  if (p.units.length > 0) add(p.units.length === 1 ? "Org unit" : "Org units", p.units.map(unit).join("; "), { units: [] });
  if (p.insts.length > 0) add("Primary affiliation", p.insts.map((i) => instLabel(i, units)).join("; "), { insts: [] });
  const published = yearSpan(p.from, p.to, fiscalLabel(p));
  if (published) add("Published", published, { from: null, to: null });
  if (p.stages.length > 0) add("Stage", p.stages.map((k) => reachStageLabel(p, k)).join("; "), { stages: [] });
  if (p.substage?.therapy) add(THERAPY_LABEL, "Only", { substage: { ...p.substage, therapy: false } });
  if (p.areas.length > 0) {
    add(p.areas.length === 1 ? "Research area" : "Research areas", p.areas.map((a) => areas.get(a) ?? a).join("; "), { areas: [] });
  }
  if (p.ctypes.length > 0) {
    const v = REACH_TYPE_ORDER.filter((t) => p.ctypes.includes(t)).map((t) => REACH_TYPE_LABEL[t]);
    add(v.length === 1 ? "Citing type" : "Citing types", v.join("; "), { ctypes: [] });
  }
  if (p.includeOwn) add("Authors' own work", "Included", { includeOwn: false });
  if (p.window !== null) add("Cited within", `${p.window} years of publication`, { window: null });
  if (p.pmid) add("Paper", `PMID ${p.pmid}`, { pmid: null });
  for (const id of p.docs) {
    const ref = p.docRefs?.find((r) => r.id === id);
    add("Cited by", ref ? htmlToPlainText(ref.title, 80) : "Unknown citing document", { docs: p.docs.filter((d) => d !== id) });
  }
  // A part of the reach group (the headline's split line, Paul, 2026-11-30):
  // the rail has no control for it, so its chip removes it, back to the
  // whole group.
  if (p.sub) add("Showing", `Papers ${reachSubLabel(p.sub, tickedTypes(p))}`, { sub: null });
  if (p.showAll) add("Listing", "Every paper in scope, cited or not", { showAll: false });
  return out;
}

type Section = { summary: string; changed: boolean };

/**
 * Each section header's one line and dot: the values the section's controls
 * hold, in the scope line's words, and whether any differs from the report's
 * defaults (a bare URL, `parseReachParams`). A checkbox group with every
 * option ticked reads "all …", as its boxes show.
 */
export function reachRailSummaries(
  p: ReachParams,
  { units, people, areas }: ReachLabels,
): { people: Section; papers: Section; citations: Section } {
  const d = parseReachParams(new URLSearchParams());
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.length === b.length && a.every((x) => b.includes(x));

  const who = [
    ...(p.people.length > 0 ? [peopleText(p.people.map((c) => personLabel(c, people)))] : []),
    ...(p.types.length > 0 ? [count(p.types.map(typeLabel), "person types")] : []),
    ...(p.units.length > 0
      ? [
          count(
            p.units.map((u) => units.get(u) ?? u),
            "org units",
          ),
        ]
      : []),
    ...(p.insts.length > 0
      ? [
          count(
            p.insts.map((i) => instLabel(i, units)),
            "institutions",
          ),
        ]
      : []),
  ];
  const pos = reachPos(p.positions);
  const part = reachT0Part(p);
  const papers = [
    pos === "any" ? "any author position" : inline(AUTHOR_POSITION_LABEL[pos]),
    yearSpan(p.from, p.to, fiscalLabel(p)) ?? "any year",
    p.stages.length > 0
      ? `stage ${p.stages.map((k) => (k === "none" ? "no stage" : k === "T0" && part ? `T0 ${T0_SUBSTAGE_LABELS[part]}` : k)).join(", ")}`
      : "all stages",
    ...(p.substage?.therapy ? ["tests a therapy"] : []),
    ...(p.areas.length > 0
      ? [
          count(
            p.areas.map((a) => areas.get(a) ?? a),
            "research areas",
          ),
        ]
      : []),
  ];
  const ticked = tickedTypes(p);
  const citations = [
    p.ctypes.length === 0
      ? "all citing types"
      : ticked.length === 1
        ? REACH_TYPE_LABEL[ticked[0]]
        : `${ticked.length} citing types`,
    p.includeOwn ? "own work included" : "own work left out",
    p.window === null ? "any time" : `within ${p.window} years`,
  ];
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  return {
    people: {
      summary: who.length > 0 ? who.join(" · ") : "Anyone",
      changed:
        !same(p.people, d.people) ||
        !isDefaultPersonTypes(p.types, p.units) ||
        !same(p.units, d.units) ||
        !same(p.insts, d.insts),
    },
    papers: {
      summary: cap(papers.join(" · ")),
      changed:
        !same(p.positions, d.positions) ||
        p.basis !== d.basis ||
        p.from !== d.from ||
        p.to !== d.to ||
        !same(p.stages, d.stages) ||
        part !== null ||
        p.substage?.therapy === true ||
        !same(p.areas, d.areas),
    },
    citations: {
      summary: cap(citations.join(" · ")),
      changed: !same(p.ctypes, d.ctypes) || p.includeOwn !== d.includeOwn || p.window !== d.window,
    },
  };
}

/**
 * How many filters differ from the report's defaults (a bare URL): the phone
 * "Filters (N)" button's N, so it shows no number while "Reset to defaults"
 * has nothing to reset. One per filter, whatever it holds: a default left as
 * it is counts nothing, and one emptied ("every person type") counts. The
 * header's cited-by or group filter is one more.
 */
export function reachActiveFilters(p: ReachParams): number {
  const d = parseReachParams(new URLSearchParams());
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.length === b.length && a.every((x) => b.includes(x));
  return [
    !same(p.people, d.people),
    !isDefaultPersonTypes(p.types, p.units),
    !same(p.units, d.units),
    !same(p.insts, d.insts),
    !same(p.positions, d.positions),
    p.basis !== d.basis || p.from !== d.from || p.to !== d.to,
    !same(p.stages, d.stages) || reachT0Part(p) !== null,
    p.substage?.therapy === true,
    !same(p.areas, d.areas),
    !same(p.ctypes, d.ctypes),
    p.includeOwn !== d.includeOwn,
    p.window !== d.window,
    p.pmid !== null,
    p.docs.length > 0,
    p.cby !== null || p.grp !== null,
  ].filter(Boolean).length;
}

type RailProps = {
  basePath: string;
  params: ReachParams;
  facets: DataQualityFacets;
  labels: ReachLabels;
  /** Most papers first (`loadReachAreas`). */
  areas: ReadonlyArray<{ id: string; label: string; count: number }>;
  resetHref: string | null;
  /** The chosen people the Person type filter leaves out (`loadPeopleOutsideTypes`). */
  outsideTypes?: readonly string[];
};

/** The view state the form carries along, as hidden inputs. */
function ViewState({ params }: { params: ReachParams }) {
  return (
    <>
      <input type="hidden" name="view" value={params.view} />
      <input type="hidden" name="sort" value={params.sort} />
      {params.cby && <input type="hidden" name="cby" value={params.cby} />}
      {params.grp && <input type="hidden" name="grp" value={params.grp} />}
      {params.sub && <input type="hidden" name="sub" value={params.sub} />}
      {params.showReviews && <input type="hidden" name="rev" value="1" />}
      <input type="hidden" name="dsort" value={params.docSort} />
      {params.peopleSort !== "beyond" && <input type="hidden" name="psort" value={params.peopleSort} />}
      {params.q && <input type="hidden" name="q" value={params.q} />}
      {params.pmid && <input type="hidden" name="pmid" value={params.pmid} />}
      {params.docs.map((d) => (
        <input key={d} type="hidden" name="doc" value={d} />
      ))}
      {params.showAll && <input type="hidden" name="show" value="all" />}
      {/* The form was submitted: no stage ticked then means every stage, not the default. */}
      <input type="hidden" name="stage" value={STAGE_ANY} />
      {/* Sent always; the ticked box below adds "out", which wins. */}
      <input type="hidden" name="own" value="in" />
    </>
  );
}

export function DownstreamReachRail({
  basePath,
  params,
  facets,
  labels,
  areas,
  resetHref,
  outsideTypes = [],
}: RailProps) {
  const opts = personFacetOptions(facets, params, labels.units, { typeLabel });
  // The primary affiliation is its own filter (`inst`, codes): report 26's
  // checklist, none ticked = any. A chosen code no option carries still
  // shows, so it can be cleared.
  const instOptions = opts.institutions.map((i) => ({ ...i, value: i.value.replace(/^inst:/, "") }));
  for (const i of params.insts) {
    if (!instOptions.some((o) => o.value === i)) instOptions.push({ value: i, label: instLabel(i, labels.units), count: 0 });
  }
  const unitNames = (prefixes: string[]) =>
    params.units.filter((u) => prefixes.some((x) => u.startsWith(x))).map((u) => labels.units.get(u) ?? u);
  const pos = reachPos(params.positions);
  const part = reachT0Part(params);
  const sum = reachRailSummaries(params, labels);
  return (
    <ReportRail
      resetHref={resetHref}
      help="Filters apply automatically. Numbers next to options count active people."
      testId={`${TEST}-rail`}
    >
      <AutoSubmitForm action={basePath} className="group" keepScrollKey={REACH_RAIL_SCROLL_KEY} data-testid={`${TEST}-filters`}>
        <ViewState params={params} />
        <RailOpenMemory storageKey={REACH_RAIL_OPEN_KEY} />
        <RailToggleSection
          title="People"
          {...sum.people}
          wrapSummary
          rememberKey={REACH_RAIL_OPEN_KEY}
          testId={`${TEST}-section-people`}
        >
          <TagPicker
            name="person"
            label="Person"
            selected={params.people.map((c) => ({
              value: c,
              label: personLabel(c, labels.people),
            }))}
            lookup={REACH_PEOPLE_LOOKUP}
            placeholder="Add a person by name or CWID"
            noun="active scholar"
            hint="Counted only if their person type is ticked, or none is."
            testId={`${TEST}-person`}
          />
          {outsideTypes.length > 0 && (
            <p className="text-muted-foreground m-0 text-[13px]" data-testid={`${TEST}-person-outside`}>
              {peopleText(outsideTypes.map((c) => personLabel(c, labels.people)))}{" "}
              {outsideTypes.length === 1 ? "is" : "are"} not{" "}
              {params.types.length === 1 ? inline(typeLabel(params.types[0])) : "of a ticked person type"}, so{" "}
              their papers are left out.{" "}
              <a
                href={`${basePath}?${reachQueryString(params, { types: [] })}`}
                className="text-primary underline underline-offset-2"
                data-testid={`${TEST}-person-outside-any`}
              >
                Include every person type
              </a>
            </p>
          )}
          {/* Report 9's facets, edge to edge as on its rail. */}
          <div className={RAIL_GROUP_BODY}>
            {opts.types.length > 0 && (
              <RailSection
              wrapSummary
                label="Person type"
                summary={summarize(params.types.map(typeLabel))}
                testId={`${TEST}-person-type`}
              >
                {/* Says the group was submitted: no type ticked then means
                    every type, not the full-time faculty default. */}
                <input type="hidden" name="type" value={TYPE_SENT} />
                <RailChecklist
                  name="type"
                  roomy
                  options={opts.types}
                  selected={params.types}
                  countLabel="People"
                />
                <span className="text-muted-foreground text-xs">None checked = all.</span>
              </RailSection>
            )}
            {/* Spec E4's "Include sub-units" box (on by default) is not built: a
                department always includes its divisions (`personFilterSql`
                matches its column), and what "off" should mean (only people in
                no division?) is open. The note says what the filter does. */}
            {opts.units.length > 0 && (
              <RailSection
              wrapSummary
                label="Department / division"
                summary={summarize(unitNames(["dept:", "div:"]))}
                testId={`${TEST}-org-unit`}
              >
                <RailChecklist
                  name="unit"
                  roomy
                  options={opts.units}
                  selected={params.units}
                  searchPlaceholder="Search departments…"
                  collapseAfter={8}
                  countLabel="People"
                />
                <span className="text-muted-foreground text-xs">A department includes its divisions.</span>
              </RailSection>
            )}
            {opts.centers.length > 0 && (
              <RailSection
              wrapSummary
                label="Centers"
                summary={summarize(unitNames(["center:"]))}
                testId={`${TEST}-centers`}
              >
                <RailChecklist
                  name="unit"
                  roomy
                  options={opts.centers}
                  selected={params.units}
                  searchPlaceholder="Search centers…"
                  collapseAfter={6}
                  countLabel="People"
                />
              </RailSection>
            )}
            {instOptions.length > 0 && (
              <RailSection
              wrapSummary
                label="Institution"
                summary={summarize(params.insts.map((i) => instLabel(i, labels.units)))}
                testId={`${TEST}-affiliation`}
              >
                <RailChecklist
                  name="inst"
                  roomy
                  options={instOptions}
                  selected={params.insts}
                  searchPlaceholder="Search institutions…"
                  collapseAfter={5}
                  countLabel="People"
                />
                <span className="text-muted-foreground text-xs">The primary affiliation: any of those ticked.</span>
              </RailSection>
            )}
          </div>
        </RailToggleSection>
        <RailToggleSection
          title="Papers"
          {...sum.papers}
          wrapSummary
          rememberKey={REACH_RAIL_OPEN_KEY}
          testId={`${TEST}-section-papers`}
        >
          <fieldset className={`${FIELDSET} flex flex-col gap-2`} data-testid={`${TEST}-years`}>
            <legend className={LEGEND}>Published</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {(Object.keys(BASIS_LABEL) as YearBasis[]).map((b) => (
                <label key={b} className={RADIO}>
                  <input
                    type="radio"
                    name="basis"
                    value={b}
                    defaultChecked={params.basis === b}
                    className={RADIO_INPUT}
                  />
                  {BASIS_LABEL[b]}
                </label>
              ))}
            </div>
            <YearRange
              from={{ name: "from", value: params.from }}
              to={{ name: "to", value: params.to }}
              label={fiscalLabel(params)}
              what="publication year"
              max={reachCurrentYear(params.basis)}
            />
            {params.basis === "fy" && (
              <p className="text-muted-foreground m-0 text-xs">
                Fiscal years run July–June and are named by the year they end, by the date the
                article was added to PubMed.
              </p>
            )}
          </fieldset>
          <div className={RAIL_GROUP_BODY}>
            <RailSection
              wrapSummary
              label="Research area"
              summary={summarize(params.areas.map((a) => labels.areas.get(a) ?? a))}
              testId={`${TEST}-area`}
            >
              <RailChecklist
                name="area"
                roomy
                // A chosen area no longer offered (retired, hand-typed) still lists, ticked, so it can be unticked.
                options={[
                  ...areas.map((a) => ({ value: a.id, label: a.label, count: a.count })),
                  ...[...new Set(params.areas)]
                    .filter((a) => !areas.some((o) => o.id === a))
                    .map((a) => ({ value: a, label: labels.areas.get(a) ?? a, count: 0 })),
                ]}
                selected={params.areas}
                searchPlaceholder="Search research areas…"
                collapseAfter={8}
                countLabel="Papers"
              />
              <span className="text-muted-foreground text-xs">
                A paper matches if it is in any of the chosen areas. None checked = all.
              </span>
            </RailSection>
            <RailSection
              wrapSummary
              label="Author position"
              summary={AUTHOR_POSITION_LABEL[pos]}
              testId={`${TEST}-position`}
            >
              <div className="flex flex-col gap-2">
                {(Object.keys(AUTHOR_POSITION_LABEL) as AuthorPosition[]).map((k) => (
                  <label key={k} className={RADIO}>
                    <input
                      type="radio"
                      name="pos"
                      value={k}
                      defaultChecked={pos === k}
                      className={RADIO_INPUT}
                    />
                    {AUTHOR_POSITION_LABEL[k]}
                  </label>
                ))}
              </div>
            </RailSection>
            <RailSection
              wrapSummary
              label="Stage of the cited paper"
              summary={summarize(params.stages.map((k) => reachStageLabel(params, k)))}
              testId={`${TEST}-stage`}
            >
              {params.substage ? (
                // The T0 split (internal only, a viewer who can see it): T0's two parts carry its value.
                <T0StageChecklist
                  name="stage"
                  options={STAGE_KEYS.map((k) => ({ value: k, label: stageKeyLabel(k) }))}
                  selected={params.stages}
                  parts={T0_SUBSTAGES.map((s) => ({
                    value: T0_SUBSTAGE_STAGE_KEYS[s],
                    label: T0_SUBSTAGE_LABELS[s],
                    checked: params.stages.includes("T0") && (part === null || part === s),
                  }))}
                />
              ) : (
                <RailChecklist
                  name="stage"
                  roomy
                  options={STAGE_KEYS.map((k) => ({ value: k, label: stageKeyLabel(k) }))}
                  selected={params.stages}
                />
              )}
              <span className="text-muted-foreground text-xs">None checked = all.</span>
              {params.substage && (
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name={THERAPY_PARAM}
                    value="1"
                    defaultChecked={params.substage.therapy}
                    className="accent-apollo-maroon size-4"
                    data-testid={`${TEST}-therapy`}
                  />
                  {THERAPY_LABEL} only
                </label>
              )}
            </RailSection>
          </div>
        </RailToggleSection>
        <RailToggleSection
          title="Downstream citations"
          {...sum.citations}
          wrapSummary
          rememberKey={REACH_RAIL_OPEN_KEY}
          testId={`${TEST}-section-citations`}
        >
          <fieldset className={FIELDSET} data-testid={`${TEST}-ctype`}>
            <legend className={LEGEND}>Citing type</legend>
            <AtLeastOneChecklist
              name="ctype"
              options={REACH_TYPE_ORDER.map((t) => ({ value: t, label: REACH_TYPE_LABEL[t] }))}
              selected={tickedTypes(params)}
            />
          </fieldset>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="own"
              value="out"
              defaultChecked={!params.includeOwn}
              className="accent-apollo-maroon size-4"
              data-testid={`${TEST}-own`}
            />
            Leave out the authors&rsquo; own work
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium">Citation window</span>
            <select
              name="win"
              defaultValue={params.window ?? ""}
              className={SELECT}
              data-testid={`${TEST}-window`}
            >
              <option value="">Any time</option>
              {REACH_WINDOWS.map((w) => (
                <option key={w} value={w}>
                  {reachWindowLabel(w)} of publication
                </option>
              ))}
            </select>
          </label>
        </RailToggleSection>
        {/* No-JS fallback; the island hides it once hydrated. */}
        <div className="px-[18px] pb-4 group-data-[hydrated=true]:hidden">
          <button
            type="submit"
            className="border-foreground/40 hover:bg-apollo-surface-2 rounded border px-3 py-1.5 text-sm"
          >
            Apply
          </button>
        </div>
      </AutoSubmitForm>
    </ReportRail>
  );
}
