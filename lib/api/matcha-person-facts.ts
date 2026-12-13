/**
 * The per-person facts Matcha shows under a purpose that asks for them
 * (`lib/edit/matcha-person-facts.ts`): ONE batched read over the people on screen, live when the
 * page loads (`POST /api/edit/matcha/facts`) and when a brief or briefing page needs them. Never
 * frozen into a stored run, never read by the ranking.
 *
 * Every fact here is one the public profile already shows, read with the profile's rules
 * (`lib/api/profile.ts`): leadership lines from `OrgUnitRoleAssignment` (leadership roles that
 * are titles, all four unit kinds) and Vice Chair roles (`UnitLeadershipRole`, behind its flag);
 * honors that are published and shown on the profile; `hasClinicalProfile`.
 *
 * Every person also gets the name with degrees. The rest comes in parts (`MatchaFactPart`), which
 * a purpose asks for through its sections, row flags and filters (`factPartsFor`):
 *  - `quoted`: times quoted (outside press clips, published and shown on the profile, lead copies
 *    only).
 *  - `disclosures`: disclosures on file (`coi_activity`, public on the profile, grouped as the
 *    profile groups them).
 *  - `conflicts`: only while `COI_OFFICE_ITEM_LEVEL` is on, the open High-tier possible conflicts
 *    inferred from their papers (`coi_gap_candidate` with `status='new' AND tier='High'`, the
 *    data-quality predicate), each as its paper and verbatim sentence.
 *  - `translational`, `reach`, `stageMix`, `pressRecord`: records from
 *    `lib/api/matcha-translational-record.ts` (what became of the work; open trials led, papers
 *    cited in guidelines and the newest clip; the stage mix of the person's papers; the newest
 *    on-topic paper, papers cited in guidelines and, for the open person, the clips counted).
 *  - `notable`: for the open person only, their notable papers on the search's topic
 *    (`loadNotablePapers`), ranked as the profile's Selected highlights.
 *  - `tools`: the tools matching the search's methods (`lib/api/matcha-tools.ts`), and the open
 *    person's top tools, every tool and their papers.
 *  - `clinical`: trials they lead on the search's topic (`loadTopicTrials`), and, for a person
 *    with a clinical profile, the public physician directory's specialties and board
 *    certifications (POPS, already printed on public search cards) and the profile link.
 *
 * Server-only.
 */
import { db } from "@/lib/db";
import { isCoiOfficeItemLevelEnabled } from "@/lib/auth/coi-office";
import { groupCoiDisclosures } from "@/lib/coi-groups";
import { isUnitLeadershipEnabled } from "@/lib/edit/unit-leadership-flags";
import type {
  MatchaClinicalProfile,
  MatchaFactPart,
  MatchaHonorFact,
  MatchaInferredConflict,
  MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { formatPublishedName } from "@/lib/postnominal";
import {
  loadDonorReach,
  loadNotablePapers,
  loadTopicTrials,
  loadStageMix,
  loadPressRecords,
  loadTranslationalRecords,
} from "@/lib/api/matcha-translational-record";
import { loadMatchaTools } from "@/lib/api/matcha-tools";
import { referAsName } from "@/lib/edit/matcha-person-facts";
import { LEADERSHIP_ENTITY_TYPE, viceChairTitleLine } from "@/lib/api/unit-leadership-roles";
import {
  CENTER_ENTITY_TYPE,
  CENTER_PROGRAM_ENTITY_TYPE,
  formatLeadershipTitle,
} from "@/lib/org-unit-roles";
import { isEndowed } from "@/lib/scholar-title";
import { isMatchaConflictsRollupEnabled } from "@/lib/edit/matcha-purposes";
import { relationshipKinds } from "@/lib/coi-gap/pipeline";
import { humanizeRelationshipKinds } from "@/lib/coi-gap/mention";
import { canonicalizeSponsor } from "@/lib/sponsor-canonicalize";
import { getSponsor } from "@/lib/sponsor-lookup";
import { leadershipTierRank } from "@/lib/unit-leadership";

/** The unit kinds whose leadership roles are profile titles, in the profile's line order. */
const UNIT_ORDER = ["department", "division", CENTER_ENTITY_TYPE, CENTER_PROGRAM_ENTITY_TYPE];

function groupByCwid<T extends { cwid: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.cwid);
    if (list) list.push(r);
    else out.set(r.cwid, [r]);
  }
  return out;
}

/** Newest first, unknown years last; ties keep the query order (name). */
function byYearDesc(a: MatchaHonorFact, b: MatchaHonorFact): number {
  if (a.year === b.year) return 0;
  if (a.year === null) return 1;
  if (b.year === null) return -1;
  return b.year - a.year;
}

export async function loadMatchaPersonFacts(
  cwids: readonly string[],
  opts: {
    /** The parts to read beyond the facts every person gets (`factPartsFor`). */
    parts?: readonly MatchaFactPart[];
    /** Each person's own on-topic MeSH descriptor UIs; absent or empty = unknown. */
    descriptorUisByCwid?: ReadonlyMap<string, readonly string[]>;
    /** With `tools`: the search's method terms, matched against each person's tools. */
    methodTerms?: readonly string[];
    /** Also list the papers (and Press's clips) each cited-papers count counts. */
    listPapers?: boolean;
  } = {},
): Promise<Map<string, MatchaPersonFacts>> {
  const out = new Map<string, MatchaPersonFacts>();
  const ids = [...new Set(cwids)];
  if (ids.length === 0) return out;
  const client = db.read;
  const parts = new Set(opts.parts ?? []);
  const quotedOn = parts.has("quoted");
  const disclosuresOn = parts.has("disclosures");
  const translationalOn = parts.has("translational");
  const reachOn = parts.has("reach");
  const stageMixOn = parts.has("stageMix");
  const toolsOn = parts.has("tools");
  const pressRecordOn = parts.has("pressRecord");
  const clinicalOn = parts.has("clinical");
  // The open person only: one index read and one ranking per person.
  const notableOn = parts.has("notable") && opts.listPapers === true && ids.length === 1;
  const conflictsOn = parts.has("conflicts") && isCoiOfficeItemLevelEnabled();
  const rollupOn = conflictsOn && isMatchaConflictsRollupEnabled();

  const [
    scholars,
    assignments,
    viceChairs,
    honors,
    quoted,
    disclosures,
    conflicts,
    newsHidden,
    translational,
    reach,
    stageMix,
    tools,
    pressRecord,
    notable,
    topicTrials,
  ] = await Promise.all([
      client.scholar.findMany({
        where: { cwid: { in: ids } },
        select: {
          cwid: true,
          preferredName: true,
          postnominal: true,
          roleCategory: true,
          primaryTitle: true,
          workingTitle: true,
          edPrimaryTitle: true,
          hasClinicalProfile: true,
          ...(clinicalOn
            ? {
                clinicalProfileUrl: true,
                popsSpecialties: true,
                popsBoardCertifications: true,
              }
            : {}),
        },
      }),
      client.orgUnitRoleAssignment.findMany({
        where: {
          cwid: { in: ids },
          entityType: { in: UNIT_ORDER },
          role: { roleGroup: "leadership", profileTitle: true },
        },
        select: {
          cwid: true,
          entityType: true,
          entityId: true,
          interim: true,
          role: { select: { label: true } },
        },
        orderBy: [{ sortOrder: "asc" }, { entityId: "asc" }],
      }),
      isUnitLeadershipEnabled()
        ? client.unitLeadershipRole.findMany({
            where: { cwid: { in: ids }, entityType: LEADERSHIP_ENTITY_TYPE, showOnProfile: true },
            select: { cwid: true, entityId: true, displayTitle: true, tier: true },
          })
        : Promise.resolve([]),
      client.honor.findMany({
        where: { cwid: { in: ids }, status: "published", showOnProfile: true },
        select: { cwid: true, name: true, organization: true, year: true },
        orderBy: [{ year: "desc" }, { name: "asc" }],
      }),
      quotedOn
        ? client.newsMention.groupBy({
            by: ["cwid"],
            where: {
              cwid: { in: ids },
              outlet: { not: null },
              status: "published",
              showOnProfile: true,
              duplicateOf: null,
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      disclosuresOn
        ? client.coiActivity.findMany({
            where: { cwid: { in: ids } },
            select: { cwid: true, entity: true, activityGroup: true },
          })
        : Promise.resolve([]),
      conflictsOn
        ? client.coiGapCandidate.findMany({
            where: { cwid: { in: ids }, status: "new", tier: "High" },
            select: {
              cwid: true,
              pmid: true,
              sourceSentence: true,
              entity: true,
              canonicalEntity: true,
            },
            orderBy: [{ pmid: "asc" }, { id: "asc" }],
          })
        : Promise.resolve([]),
      // A scholar who hid their news section on the profile (`hideNews`) is not counted as quoted.
      quotedOn
        ? client.fieldOverride.findMany({
            where: {
              entityType: "scholar",
              entityId: { in: ids },
              fieldName: "hideNews",
              value: "true",
            },
            select: { entityId: true },
          })
        : Promise.resolve([]),
      translationalOn
        ? loadTranslationalRecords(ids, opts.descriptorUisByCwid, opts.listPapers)
        : Promise.resolve(null),
      reachOn
        ? loadDonorReach(ids, opts.descriptorUisByCwid, opts.listPapers)
        : Promise.resolve(null),
      stageMixOn ? loadStageMix(ids) : Promise.resolve(null),
      toolsOn
        ? loadMatchaTools(ids, opts.methodTerms ?? [], opts.listPapers, {
            uisByCwid: opts.descriptorUisByCwid,
          })
        : Promise.resolve(null),
      pressRecordOn
        ? loadPressRecords(ids, opts.descriptorUisByCwid, opts.listPapers)
        : Promise.resolve(null),
      notableOn
        ? loadNotablePapers(ids[0], opts.descriptorUisByCwid?.get(ids[0]) ?? [])
        : Promise.resolve(undefined),
      clinicalOn
        ? loadTopicTrials(ids, opts.descriptorUisByCwid ?? new Map())
        : Promise.resolve(null),
    ]);
  // The inferred conflicts' papers, for the title and year beside each PMID.
  const conflictPmids = [...new Set(conflicts.map((c) => c.pmid))];
  const papers = conflictPmids.length
    ? await client.publication.findMany({
        where: { pmid: { in: conflictPmids } },
        select: { pmid: true, title: true, year: true },
      })
    : [];
  const paperBy = new Map(papers.map((p) => [p.pmid, p]));

  // Unit names, one batched read per kind; the assignment carries only the unit's code.
  const codes = (kind: string) => [
    ...new Set(assignments.filter((a) => a.entityType === kind).map((a) => a.entityId)),
  ];
  const deptCodes = [...new Set([...codes("department"), ...viceChairs.map((v) => v.entityId)])];
  const programPairs = codes(CENTER_PROGRAM_ENTITY_TYPE).map((id) => {
    const [centerCode, code] = id.split(":");
    return { centerCode: centerCode ?? "", code: code ?? "" };
  });
  const [depts, divs, centers, programs] = await Promise.all([
    deptCodes.length
      ? client.department.findMany({
          where: { code: { in: deptCodes } },
          select: { code: true, name: true, officialName: true },
        })
      : Promise.resolve([]),
    codes("division").length
      ? client.division.findMany({
          where: { code: { in: codes("division") } },
          select: { code: true, name: true },
        })
      : Promise.resolve([]),
    codes(CENTER_ENTITY_TYPE).length
      ? client.center.findMany({
          where: { code: { in: codes(CENTER_ENTITY_TYPE) } },
          select: { code: true, name: true, officialName: true },
        })
      : Promise.resolve([]),
    programPairs.length
      ? client.centerProgram.findMany({
          where: { OR: programPairs },
          select: {
            centerCode: true,
            code: true,
            label: true,
            center: { select: { name: true, officialName: true } },
          },
        })
      : Promise.resolve([]),
  ]);
  const deptBy = new Map(depts.map((d) => [d.code, d]));
  const unitName = new Map<string, string>([
    ...depts.map((d) => [`department|${d.code}`, d.officialName ?? d.name] as const),
    ...divs.map((d) => [`division|${d.code}`, d.name] as const),
    ...centers.map((c) => [`${CENTER_ENTITY_TYPE}|${c.code}`, c.officialName ?? c.name] as const),
    ...programs.map(
      (p) =>
        [
          `${CENTER_PROGRAM_ENTITY_TYPE}|${p.centerCode}:${p.code}`,
          `${p.label} (${p.center.officialName ?? p.center.name})`,
        ] as const,
    ),
  ]);

  const assignmentsBy = groupByCwid(assignments);
  const viceBy = groupByCwid(viceChairs);
  const honorsBy = groupByCwid(honors);
  const hidesNews = new Set(newsHidden.map((r) => r.entityId));
  const quotedBy = new Map(
    quoted.filter((q) => !hidesNews.has(q.cwid)).map((q) => [q.cwid, q._count._all]),
  );
  const disclosuresBy = groupByCwid(disclosures);
  const conflictsBy = groupByCwid(conflicts);
  for (const s of scholars) {
    const mine = assignmentsBy.get(s.cwid) ?? [];
    const line = (kind: string) =>
      mine
        .filter((a) => a.entityType === kind)
        .flatMap((a) => {
          const name = unitName.get(`${kind}|${a.entityId}`);
          // A row whose unit vanished contributes no line rather than a half-rendered one.
          return name ? [`${formatLeadershipTitle(a.role.label, a.interim)}, ${name}`] : [];
        });
    const vice = [...(viceBy.get(s.cwid) ?? [])]
      .sort(
        (a, b) =>
          leadershipTierRank(a.tier) - leadershipTierRank(b.tier) ||
          a.displayTitle.localeCompare(b.displayTitle),
      )
      .flatMap((v) => {
        const d = deptBy.get(v.entityId);
        return d ? [viceChairTitleLine(v.displayTitle, d.officialName ?? d.name, d.name)] : [];
      });
    // The profile's order: department, Vice Chair, division, center, program.
    const titles = [
      ...line("department"),
      ...vice,
      ...line("division"),
      ...line(CENTER_ENTITY_TYPE),
      ...line(CENTER_PROGRAM_ENTITY_TYPE),
    ].filter((t, i, all) => t !== s.primaryTitle && all.indexOf(t) === i);
    const named =
      [s.primaryTitle, s.workingTitle, s.edPrimaryTitle].find(
        (t): t is string => typeof t === "string" && isEndowed(t),
      ) ?? null;
    out.set(s.cwid, {
      leadershipTitles: titles,
      namedProfessorship: named,
      honors: (honorsBy.get(s.cwid) ?? [])
        .map((h) => ({ name: h.name, organization: h.organization, year: h.year }))
        .sort(byYearDesc),
      seesPatients: s.hasClinicalProfile,
      referAs: referAsName(s.preferredName, s.postnominal),
      publishedName: formatPublishedName(s.preferredName, s.postnominal, s.roleCategory),
      ...(reachOn ? { reach: reach?.get(s.cwid) } : {}),
      ...(stageMixOn ? { stageMix: stageMix?.get(s.cwid) } : {}),
      ...(toolsOn ? tools?.get(s.cwid) : {}),
      ...(quotedOn ? { timesQuoted: quotedBy.get(s.cwid) ?? 0 } : {}),
      ...(pressRecordOn ? { pressRecord: pressRecord?.get(s.cwid) } : {}),
      ...(disclosuresOn
        ? { disclosures: groupCoiDisclosures(disclosuresBy.get(s.cwid) ?? []) }
        : {}),
      ...(conflictsOn
        ? {
            inferredConflicts: inferredConflicts(conflictsBy.get(s.cwid) ?? [], paperBy, rollupOn),
          }
        : {}),
      ...(translationalOn ? { translational: translational?.get(s.cwid) } : {}),
      ...(notable ? { notablePapers: notable } : {}),
      ...(clinicalOn
        ? {
            clinicalProfile: clinicalProfile(s),
            topicTrials: topicTrials?.get(s.cwid),
          }
        : {}),
    });
  }
  return out;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
}

/** The public physician directory's specialties and board certifications, and the clinical
 *  profile link, as the profile and search cards show them: only for a person with a clinical
 *  profile, and only when there is something to show. */
export function clinicalProfile(s: {
  hasClinicalProfile: boolean;
  clinicalProfileUrl?: string | null;
  popsSpecialties?: unknown;
  popsBoardCertifications?: unknown;
}): MatchaClinicalProfile | undefined {
  if (!s.hasClinicalProfile) return undefined;
  const boards = Array.isArray(s.popsBoardCertifications)
    ? s.popsBoardCertifications.flatMap((b) => {
        const r = (b ?? {}) as { board?: unknown; specialty?: unknown };
        const specialty = typeof r.specialty === "string" ? r.specialty.trim() : "";
        return specialty
          ? [{ board: typeof r.board === "string" ? r.board.trim() : "", specialty }]
          : [];
      })
    : [];
  const out = {
    specialties: strings(s.popsSpecialties),
    boardCertifications: boards,
    url: s.clinicalProfileUrl ?? null,
  };
  return out.specialties.length || out.boardCertifications.length || out.url ? out : undefined;
}

/** One item per paper and sentence (two companies named in one sentence read as one item),
 *  newest paper first. With the rollup on, each item also carries the companies it names
 *  (foundations and agencies dropped) and the relationship kinds its sentence states. The
 *  sentence is already the researcher's own clause: the ETL only rates a row High when the
 *  clause names them (`lib/coi-gap/pipeline.ts`). */
function inferredConflicts(
  rows: readonly {
    pmid: string;
    sourceSentence: string;
    entity: string;
    canonicalEntity: string | null;
  }[],
  paperBy: ReadonlyMap<string, { title: string; year: number | null }>,
  rollup = false,
): MatchaInferredConflict[] {
  const byKey = new Map<string, MatchaInferredConflict>();
  for (const r of rows) {
    const key = `${r.pmid}|${r.sourceSentence}`;
    let item = byKey.get(key);
    if (!item) {
      const paper = paperBy.get(r.pmid);
      item = {
        pmid: r.pmid,
        title: paper?.title ?? null,
        year: paper?.year ?? null,
        sourceSentence: r.sourceSentence,
        ...(rollup
          ? { companies: [], kinds: humanizeRelationshipKinds(relationshipKinds(r.sourceSentence)) }
          : {}),
      };
      byKey.set(key, item);
    }
    const company = rollup ? conflictCompany(r.entity, r.canonicalEntity) : null;
    if (company && !item.companies!.includes(company)) item.companies!.push(company);
  }
  return [...byKey.values()].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
}

/** Not a company: foundations, societies, universities, agencies. */
const NOT_A_COMPANY =
  /\b(foundation|society|association|alliance|institutes?|university|college|council|academy|trust|charity|hospital|national|federal|department of)\b/i;

/** The company a row names, one name across spellings ("BMS", "Bristol Myers Squibb Inc."):
 *  the sponsor lookup's full name, canonicalized at read time so a new alias applies without a
 *  recompute. Null for a foundation or agency. */
export function conflictCompany(entity: string, canonicalEntity: string | null): string | null {
  const sponsor = getSponsor(canonicalizeSponsor(entity) ?? canonicalEntity);
  if (sponsor) return sponsor.category === "Industry" ? sponsor.full : null;
  // ponytail: name-shape filter for entities outside the lookup; add lookup entries when one slips.
  return NOT_A_COMPANY.test(entity) ? null : entity.trim();
}
