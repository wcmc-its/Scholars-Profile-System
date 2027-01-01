"use client";

/** The results rail's filters: what is ticked, the options and counts each group offers, the chips,
 *  and the one predicate the list and the counts share. Ranking, the year cutoff and the rows
 *  themselves are `use-results.ts`. */
import { useCallback, useMemo, useState } from "react";

import { toggled } from "@/components/edit/matcha/shared";
import {
  RESEARCHER_TYPE_LABEL,
  type MatchaConcept,
  type MatchaMeasures,
  type MatchaPreference,
  type rerankCandidates,
} from "@/lib/api/matcha-contract";
import type { CareerStage } from "@/lib/career-stage";
import {
  MATCHA_FACT_FILTERS,
  type MatchaFactFilter,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import type { MatchaPurposeConfig } from "@/lib/edit/matcha-purposes";
import { careerStageLabel, roleCategoryLabel } from "@/lib/match-display";
import { RESEARCH_TYPE_LABELS, toggleResearchTypeValue } from "@/lib/research-type";

/** Facet groups stay scannable: top-N by researcher coverage. As a vertical checkbox panel
 *  (rather than the old wrapping chip row) an uncapped department list runs to ~20 rows on a
 *  broad paste and swamps the rail — and the tail is all count-1 departments, which are the
 *  least useful thing to filter by. Both groups cap the same way. */
const CONCEPT_FACET_MAX = 12;
const DEPT_FACET_MAX = 12;

/** Facet order is the career ladder, not a count ranking — a stage list that reordered itself
 *  per search would be unreadable. */
const CAREER_STAGE_ORDER: readonly CareerStage[] = ["grad", "postdoc", "early", "mid", "senior"];

/** "Funded, kind unclear": a research award as PI, but too few first/last-author papers of
 *  either kind to say which (archetype `funded_investigator`). Also the export's Research kind
 *  cell for that person. */
export const KIND_FUNDED = "Funded, kind unclear";
export const KIND_NONE = "No research activity found";

/**
 * The Research filter: one nested group in place of the old flat "Researcher type" and "Research
 * kind" groups. Keys, not labels, because "Physician-scientist" sits under both parents.
 *
 * A parent selects everyone with that kind; a child narrows to physicians (`isPhysician`) or
 * non-physicians within it. A person with both kinds counts under both parents. The per-person
 * label (`researcherType`) is untouched: it stays on the card, the brief and the export.
 */
type ResearchKey =
  | "lab"
  | "lab:physician"
  | "lab:other"
  | "clinical"
  | "clinical:physician"
  | "clinical:other"
  | "funded"
  | "none";

export const RESEARCH_PARENTS: readonly {
  key: ResearchKey;
  label: string;
  children: readonly { key: ResearchKey; label: string }[];
}[] = [
  {
    key: "lab",
    label: RESEARCH_TYPE_LABELS.lab,
    children: [
      { key: "lab:physician", label: RESEARCHER_TYPE_LABEL.physician_scientist },
      { key: "lab:other", label: RESEARCHER_TYPE_LABEL.basic_scientist },
    ],
  },
  {
    key: "clinical",
    label: RESEARCH_TYPE_LABELS.clinical,
    children: [
      { key: "clinical:physician", label: RESEARCHER_TYPE_LABEL.physician_scientist },
      { key: "clinical:other", label: RESEARCHER_TYPE_LABEL.clinical_researcher },
    ],
  },
  { key: "funded", label: KIND_FUNDED, children: [] },
  { key: "none", label: KIND_NONE, children: [] },
];

/** Chip text: "Laboratory researcher" or "Laboratory researcher: Physician-scientist". */
const RESEARCH_CHIP_LABEL: ReadonlyMap<string, string> = new Map(
  RESEARCH_PARENTS.flatMap((p) => [
    [p.key, p.label] as const,
    ...p.children.map((c) => [c.key, `${p.label}: ${c.label}`] as const),
  ]),
);

/** The sponsor console's default: laboratory research only. Funded-but-kind-unknown is left out
 *  because on a staging run it admitted clinical chiefs at the top of an industry ask; it and
 *  clinical research stay one click away. */
const DEFAULT_RESEARCH: ReadonlySet<string> = new Set<ResearchKey>(["lab"]);

/** The Research keys this candidate matches. Empty when `researchKinds` is absent (an older
 *  stored run): not computed, so it can satisfy no Research filter. A missing `isPhysician`
 *  matches the parent only. */
function researchKeys(m: MatchaMeasures | undefined): ResearchKey[] {
  if (!m?.researchKinds) return [];
  const keys: ResearchKey[] = [];
  for (const k of m.researchKinds) {
    keys.push(k);
    if (m.isPhysician === true) keys.push(`${k}:physician`);
    else if (m.isPhysician === false) keys.push(`${k}:other`);
  }
  if (m.researchKinds.length === 0)
    keys.push(m.researcherType === "funded_investigator" ? "funded" : "none");
  return keys;
}

/** Toggle one Research box (`toggleResearchTypeValue`): a ticked parent reads as both children
 *  ticked, unticking one child leaves the other, ticking both children is the parent. */
export function toggledResearch(set: ReadonlySet<string>, key: string): Set<string> {
  return new Set(toggleResearchTypeValue([...set], key));
}

/** A filter group of the rail, for `passesFacets`' skip. */
type MatchaFacetGroup = "dept" | "concept" | "ctl" | "fact" | "stage" | "research" | "role";

type Row = ReturnType<typeof rerankCandidates>[number];

export function useFilters({
  ranked,
  rankedInYear,
  concepts,
  preferences,
  personFacts,
  purposeCfg,
  grantPath,
  revised,
}: {
  /** Everyone ranked, and the same less anyone the year cutoff hides. */
  ranked: readonly Row[];
  rankedInYear: readonly Row[];
  concepts: readonly MatchaConcept[];
  preferences: readonly MatchaPreference[];
  personFacts: ReadonlyMap<string, MatchaPersonFacts> | null;
  purposeCfg: MatchaPurposeConfig;
  grantPath: boolean;
  revised: boolean;
}) {
  const [deptSel, setDeptSel] = useState<ReadonlySet<string>>(new Set());
  const [conceptSel, setConceptSel] = useState<ReadonlySet<string>>(new Set());
  const [ctlOnly, setCtlOnly] = useState(false);
  // "For this purpose" (`purposeCfg.factFilters`). They read the per-person facts (and the
  // on-topic year), hide people and never re-rank. Null = the purpose's defaults
  // (`defaultFactFilters`), which a new run and a purpose switch return to.
  const [factSel, setFactSel] = useState<ReadonlySet<MatchaFactFilter> | null>(null);
  const factSelEffective = useMemo<ReadonlySet<MatchaFactFilter>>(
    () => factSel ?? new Set(purposeCfg.defaultFactFilters),
    [factSel, purposeCfg],
  );
  // #1654 — selection is keyed by the DISPLAY label (what FacetGroup renders and toggles),
  // so the filter compares labels too. One vocabulary, no id↔label map to drift.
  const [stageSel, setStageSel] = useState<ReadonlySet<string>>(new Set());
  // Research (nested; `ResearchKey`s). `null` = untouched, which means the DEFAULT selection on
  // the sponsor path (see `researchSelEffective`); an explicit empty set means "show everyone".
  const [researchSel, setResearchSel] = useState<ReadonlySet<string> | null>(null);
  // Person type. `null` = untouched ⇒ the sponsor-path default (see `roleSelEffective`).
  const [roleSel, setRoleSel] = useState<ReadonlySet<string> | null>(null);

  function clearFilters() {
    setDeptSel(new Set());
    setConceptSel(new Set());
    setCtlOnly(false);
    setFactSel(new Set());
    setStageSel(new Set());
    setResearchSel(new Set());
    setRoleSel(new Set());
  }

  // Person type. Same discipline as the two above: only rows that CARRY a role are counted, so
  // a candidate with no Scholar row is absent from the facet rather than invented into one.
  // Ordered by count — unlike career stage there is no natural ladder to preserve.
  const roleFacet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of ranked) {
      const label = roleCategoryLabel(c.measures?.roleCategory);
      if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [ranked]);
  // Sponsor-path default: the purpose's person types (full-time faculty for every purpose today).
  // Only the ones the run actually has (else it would hide every row), and never on Grant Matcha,
  // whose opportunities can target postdocs and trainees.
  const defaultRoleKey = purposeCfg.defaultPersonTypes
    .map(roleCategoryLabel)
    .filter((l) => roleFacet.some(([x]) => x === l))
    .join("\n");
  const roleSelEffective = useMemo<ReadonlySet<string>>(
    () =>
      roleSel ?? (!grantPath && defaultRoleKey ? new Set(defaultRoleKey.split("\n")) : new Set()),
    [roleSel, grantPath, defaultRoleKey],
  );

  // Revised list: the other groups count the people in scope, so no count can exceed the list.
  // These pools set each group's options; the numbers shown are `facetCounts` (below).
  const facetPool = useMemo(
    () =>
      revised && roleSelEffective.size > 0
        ? ranked.filter((c) => roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)))
        : ranked,
    [ranked, revised, roleSelEffective],
  );
  const facetPoolInYear = useMemo(
    () =>
      revised && roleSelEffective.size > 0
        ? rankedInYear.filter((c) =>
            roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory)),
          )
        : rankedInYear,
    [rankedInYear, revised, roleSelEffective],
  );

  // Facet over the POOL (see RESULT_MAX) — which under a year cutoff IS the year-restricted pool.
  // A facet offering "Neurology · 12" that filters down to 9 because 3 were hidden by the cutoff
  // would be lying about its own result set.
  const deptFacet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of facetPoolInYear)
      if (c.department) counts.set(c.department, (counts.get(c.department) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, DEPT_FACET_MAX);
  }, [facetPoolInYear]);

  // Facet over the concepts people actually MATCHED (their contributions), not the whole
  // rail — a concept nobody ranked under is not a useful filter. Counts are over the full
  // re-ranked pool, pre-filter — `ranked` is the whole pool now, which is what makes that
  // sentence true. It was written when it was not.
  const conceptFacet = useMemo(() => {
    const label = new Map(concepts.map((c) => [c.term, c]));
    const counts = new Map<string, number>();
    for (const c of facetPool)
      for (const term of new Set(c.contributions.map((x) => x.term)))
        if (label.has(term)) counts.set(term, (counts.get(term) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, CONCEPT_FACET_MAX);
  }, [facetPool, concepts]);

  // The "For this purpose" rows, by label (what the facet toggles), with their counts.
  const factFacet = useMemo(() => {
    // "Has this method on file" matches tool names against the request's methods (or, when
    // it names none, its topic terms). Offered only when it matches someone: a filter that
    // keeps nobody is a dead end, and the extractor can call a topic ("translational
    // research") a method.
    return purposeCfg.factFilters
      .map((k) => {
        const n = facetPool.filter((c) =>
          MATCHA_FACT_FILTERS[k].test(personFacts?.get(c.cwid), c),
        ).length;
        return [k, MATCHA_FACT_FILTERS[k].label, n] as const;
      })
      .filter(([k, , n]) => k !== "hasMethod" || n > 0)
      .map(([, label, n]) => [label, n] as const);
  }, [purposeCfg, facetPool, personFacts]);

  // #1654 — the mockup's two remaining groups, now that `measures` has a producer. Both
  // count only rows that actually CARRY the measure: a candidate with no Scholar row is
  // absent from the facet rather than silently counted as "not a clinician" / unstaged.
  const stageFacet = useMemo(() => {
    const counts = new Map<CareerStage, number>();
    for (const c of facetPool) {
      const s = c.measures?.careerStage;
      if (s) counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    return CAREER_STAGE_ORDER.filter((s) => counts.has(s)).map(
      (s) => [careerStageLabel(s), counts.get(s)!] as const,
    );
  }, [facetPool]);

  // Research. Offered only when the run carries `researchKinds`; a stored run from before the
  // field has none, so it gets no group and no default (a default there would hide every row).
  // A person with both kinds counts under both parents, so counts can sum past the total.
  const researchCounts = useMemo(() => {
    const counts = new Map<string, number>();
    let carried = false;
    for (const c of facetPool) {
      if (!c.measures?.researchKinds) continue;
      carried = true;
      for (const k of researchKeys(c.measures)) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return carried ? counts : null;
  }, [facetPool]);
  // An ask that singles out clinicians is not looking for a laboratory: no default then.
  const clinicianAsk = preferences.some(
    (p) =>
      p.measure === "isClinician" ||
      (p.measure === "researcherType" && p.types.includes("clinician")),
  );
  // Like the Person type default: applied only when it would leave someone to look at. Grant
  // Matcha states its own eligibility, so it starts unfiltered.
  const defaultResearchLeavesSomeone = (researchCounts?.get("lab") ?? 0) > 0;
  const researchSelEffective = useMemo<ReadonlySet<string>>(
    () =>
      researchSel ??
      (!grantPath &&
      purposeCfg.defaultLaboratoryOnly &&
      defaultResearchLeavesSomeone &&
      !clinicianAsk
        ? DEFAULT_RESEARCH
        : new Set()),
    [researchSel, grantPath, purposeCfg, defaultResearchLeavesSomeone, clinicianAsk],
  );

  // The rail's filters as one predicate; `skip` leaves one group out, for that group's counts.
  // `filtered` below reads it with no skip, so the counts and the list cannot disagree.
  const passesFacets = useCallback(
    (c: Row, skip?: MatchaFacetGroup) =>
      (skip === "dept" ||
        deptSel.size === 0 ||
        (c.department != null && deptSel.has(c.department))) &&
      (skip === "concept" ||
        conceptSel.size === 0 ||
        c.contributions.some((x) => conceptSel.has(x.term))) &&
      (skip === "ctl" || !ctlOnly || c.technologyCount > 0) &&
      // A person whose facts have not loaded fails a facts filter, like a missing measure.
      (skip === "fact" ||
        [...factSelEffective].every((k) =>
          MATCHA_FACT_FILTERS[k].test(personFacts?.get(c.cwid), c),
        )) &&
      // A row with no measure fails a measure filter — it cannot be shown to satisfy a
      // constraint we have no evidence it meets.
      (skip === "stage" ||
        stageSel.size === 0 ||
        (c.measures?.careerStage != null &&
          stageSel.has(careerStageLabel(c.measures.careerStage)))) &&
      (skip === "research" ||
        researchSelEffective.size === 0 ||
        researchKeys(c.measures).some((k) => researchSelEffective.has(k))) &&
      (skip === "role" ||
        roleSelEffective.size === 0 ||
        roleSelEffective.has(roleCategoryLabel(c.measures?.roleCategory))),
    [
      deptSel,
      conceptSel,
      ctlOnly,
      factSelEffective,
      personFacts,
      stageSel,
      researchSelEffective,
      roleSelEffective,
    ],
  );
  // Disjunctive counts: each group counts the rows that pass every OTHER group's selection (over
  // the same pool as above), so an unticked option says who ticking it would add. The options and
  // their order stay those of the facets above, so a ticked option never drops out of the rail;
  // only the numbers change.
  const facetCounts = useMemo(() => {
    const tally = <K>(rows: readonly Row[], keys: (c: Row) => Iterable<K>) => {
      const counts = new Map<K, number>();
      for (const c of rows) for (const k of keys(c)) counts.set(k, (counts.get(k) ?? 0) + 1);
      return counts;
    };
    const pool = (rows: readonly Row[], g: MatchaFacetGroup) =>
      rows.filter((c) => passesFacets(c, g));
    const factPool = pool(facetPool, "fact");
    return {
      role: tally(pool(ranked, "role"), (c) => [roleCategoryLabel(c.measures?.roleCategory)]),
      dept: tally(pool(facetPoolInYear, "dept"), (c) => (c.department ? [c.department] : [])),
      concept: tally(
        pool(facetPool, "concept"),
        (c) => new Set(c.contributions.map((x) => x.term)),
      ),
      ctl: pool(facetPool, "ctl").filter((c) => c.technologyCount > 0).length,
      // Facts are ALL-of within the group, so a fact counts under the other ticked facts too.
      fact: new Map(
        purposeCfg.factFilters.map((k) => [
          MATCHA_FACT_FILTERS[k].label,
          factPool.filter((c) =>
            [...factSelEffective, k].every((f) =>
              MATCHA_FACT_FILTERS[f].test(personFacts?.get(c.cwid), c),
            ),
          ).length,
        ]),
      ),
      stage: tally(pool(facetPool, "stage"), (c) =>
        c.measures?.careerStage ? [careerStageLabel(c.measures.careerStage)] : [],
      ),
      research: tally<string>(pool(facetPool, "research"), (c) =>
        c.measures?.researchKinds ? researchKeys(c.measures) : [],
      ),
    };
  }, [ranked, facetPool, facetPoolInYear, passesFacets, purposeCfg, factSelEffective, personFacts]);
  const recount = <T extends readonly (readonly [string, number])[]>(
    facet: T,
    counts: ReadonlyMap<string, number>,
  ) => facet.map(([v]) => [v, counts.get(v) ?? 0] as const);
  const roleFacetShown = recount(roleFacet, facetCounts.role);
  const deptFacetShown = recount(deptFacet, facetCounts.dept);
  const conceptFacetShown = recount(conceptFacet, facetCounts.concept);
  const factFacetShown = recount(factFacet, facetCounts.fact);
  const stageFacetShown = recount(stageFacet, facetCounts.stage);
  const researchCountsShown = researchCounts ? facetCounts.research : null;

  const hasFilters =
    deptSel.size > 0 ||
    conceptSel.size > 0 ||
    ctlOnly ||
    factSelEffective.size > 0 ||
    stageSel.size > 0 ||
    researchSelEffective.size > 0 ||
    roleSelEffective.size > 0;

  // Active filters, as removable chips above the results (mockup) — the rail's checkboxes are how
  // you SET a filter; the chips are what is currently ON, one click to drop. Keyed and labelled by
  // the same display value the facet toggles, so a chip's ✕ is exactly the checkbox's toggle.
  const filterChips: { key: string; label: string; onRemove: () => void }[] = [
    ...[...deptSel].map((v) => ({
      key: `dept:${v}`,
      label: v,
      onRemove: () => setDeptSel(toggled(deptSel, v)),
    })),
    ...[...conceptSel].map((v) => ({
      key: `concept:${v}`,
      label: v,
      onRemove: () => setConceptSel(toggled(conceptSel, v)),
    })),
    ...[...stageSel].map((v) => ({
      key: `stage:${v}`,
      label: v,
      onRemove: () => setStageSel(toggled(stageSel, v)),
    })),
    ...[...roleSelEffective].map((v) => ({
      key: `role:${v}`,
      label: v,
      onRemove: () => setRoleSel(toggled(roleSelEffective, v)),
    })),
    ...[...researchSelEffective].map((v) => ({
      key: `research:${v}`,
      label: RESEARCH_CHIP_LABEL.get(v) ?? v,
      onRemove: () => setResearchSel(toggled(researchSelEffective, v)),
    })),
    ...(ctlOnly
      ? [{ key: "ctl", label: "Holds a licensed technology", onRemove: () => setCtlOnly(false) }]
      : []),
    ...[...factSelEffective].map((k) => ({
      key: `fact:${k}`,
      label: MATCHA_FACT_FILTERS[k].label,
      onRemove: () => setFactSel(toggled(factSelEffective, k)),
    })),
  ];

  return {
    setDeptSel,
    deptSel,
    conceptSel,
    setConceptSel,
    ctlOnly,
    setCtlOnly,
    factSelEffective,
    setFactSel,
    stageSel,
    setStageSel,
    researchSelEffective,
    setResearchSel,
    roleSelEffective,
    setRoleSel,
    clearFilters,
    roleFacet,
    roleFacetShown,
    deptFacetShown,
    conceptFacetShown,
    factFacetShown,
    stageFacetShown,
    researchCountsShown,
    ctlHolderCount: facetCounts.ctl,
    hasFilters,
    filterChips,
    passesFacets,
  };
}
