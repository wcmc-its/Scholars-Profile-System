/**
 * Matcha purposes: the question a search is asked for. CLIENT-SAFE (the panel bundles this file);
 * never import `@/lib/db` or anything server-only here.
 *
 * A purpose changes WHO IS SHOWN by default and HOW A PERSON IS WRITTEN UP. It never changes the
 * ranking, which Matcha shares with people search. A new purpose earns a place here only if it
 * changes one of those two things; otherwise it is General expertise with a filter.
 *
 * Sign-in decides which purposes a person may use and which opens first (`matchaPurposesFor`);
 * nobody picks a role.
 */
import type { ResearcherType } from "@/lib/api/matcha-contract";
import type {
  MatchaFactFilter,
  MatchaFactPart,
  MatchaRowFlag,
} from "@/lib/edit/matcha-person-facts";

export type MatchaPurpose = "industry" | "general" | "donor" | "press" | "technical" | "clinical";

/** How a brief is written. A purpose names its style; briefs are stored per style
 *  (`MatchaBrief.style`), so switching to a purpose with another style never shows or overwrites
 *  the other style's write-ups. */
export type MatchaBriefStyle = "industry" | "donor" | "press";

/** A detail-panel section after the brief. Each shows only when the person has its data, and
 *  never says "none" (except Press's disclosures, a gate). `stageMix` is one line that closes the
 *  brief, not a section of its own. */
export type MatchaSection =
  | "stageMix"
  | "methods"
  | "notable"
  | "agreements"
  | "technologies"
  | "industryTrials"
  | "patentsTrials"
  | "relationships"
  | "openTrials"
  | "leadership"
  | "honors"
  | "guidelines"
  | "recentPress"
  | "disclosures"
  | "conflicts"
  | "newestPaper"
  | "clips"
  | "clinicalProfile"
  | "topicTrials";

export type MatchaPurposeConfig = {
  label: string;
  /** Who the purpose is for: the bold lead-in of the line under the picker. */
  lead: string;
  /** The rest of that line: who is shown and how they are described. */
  blurb: string;
  /** Offer the outputs that leave the page (the report, and those named below). False keeps
   *  results on screen, and the page says so. Email is not one of them: every purpose offers it
   *  to a sign-in that may email (`canEmail`). */
  outputs: boolean;
  /** With `outputs`: the spreadsheet downloads (the list and the compact sheet). */
  download: boolean;
  /** With `outputs`: copy names, title lines and write-ups to the clipboard as plain text. */
  copyList: boolean;
  /** The person types (raw role categories, `roleCategoryLabel` keys) shown at first, where the
   *  run has any of them (changeable in the filters). Empty shows every type. */
  defaultPersonTypes: readonly string[];
  /** Start with only laboratory researchers shown (changeable in the filters). */
  defaultLaboratoryOnly: boolean;
  /** Show the fit label ("Strong fit") and fold weak fits under a divider. */
  showFit: boolean;
  /** With `showFit`: what a "strong" fit needs beyond the score. Partnership: a research award
   *  as PI or a CTL technology. Clinical: a trial or a guideline-cited paper on the topic. */
  fitRule: "partnership" | "clinical";
  /** Show every researcher type. False shows only the types that say what a person does
   *  (`POSITIVE_RESEARCHER_TYPES`); a label such as "Unclassified" is a triage note for an
   *  officer, not a description of the person. */
  allTypeLabels: boolean;
  /** Show the partnership angle in the brief, and offer the compact sheet built on it. */
  angle: boolean;
  /** The heading over the brief's first paragraph. */
  whyLabel: string;
  /** The style its briefs are written and stored in. */
  briefStyle: MatchaBriefStyle;
  /** The detail panel's sections after the brief, in order (`MatchaSection`). Facts, never a
   *  fit. */
  sections: readonly MatchaSection[];
  /** The row's facts, in order, cut to fit. */
  rowFlags: readonly MatchaRowFlag[];
  /** "sees patients" beside the researcher type, in the panel's header. */
  seesPatients: boolean;
  /** The heading over the evidence in the detail panel. */
  evidenceLabel: string;
  /** The evidence starts open. Closed where the sections above already make the case. */
  evidenceOpen: boolean;
  /** Show the brief's discussion topics (the brief stores them either way). */
  discussionTopics: boolean;
  /** The rail's "For this purpose" filters. */
  factFilters: readonly MatchaFactFilter[];
  /** The ones of them that start on (a new run and a purpose switch return to these). */
  defaultFactFilters: readonly MatchaFactFilter[];
  /** Draft the write-ups of the top people shown, with no click, once a search's results and
   *  saved write-ups are on screen (for a sign-in that may draft). */
  autoDraft: boolean;
  /** The report's layout: the industry scouting report, or one briefing page per person. Null:
   *  no report under this purpose (the report page refuses it too). */
  report: "scouting" | "briefing" | null;
};

export const MATCHA_PURPOSES: Record<MatchaPurpose, MatchaPurposeConfig> = {
  industry: {
    label: "Industry research partnership",
    lead: "For a company's research interests.",
    blurb: "Shows laboratory researchers, adds a fit label and writes a bench partnership angle.",
    outputs: true,
    download: true,
    copyList: false,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: true,
    showFit: true,
    fitRule: "partnership",
    allTypeLabels: true,
    angle: true,
    whyLabel: "Why this PI",
    briefStyle: "industry",
    sections: [
      "stageMix",
      "notable",
      "agreements",
      "technologies",
      "industryTrials",
      "patentsTrials",
      "relationships",
      "methods",
    ],
    rowFlags: ["patents"],
    seesPatients: true,
    evidenceLabel: "More evidence",
    evidenceOpen: false,
    discussionTopics: true,
    factFilters: [],
    defaultFactFilters: [],
    autoDraft: false,
    report: "scouting",
  },
  general: {
    label: "General expertise",
    lead: "For finding who works on a topic.",
    blurb: "Shows all full-time faculty, described neutrally, with no fit label.",
    // Every output, as for the other purposes; sign-in still decides who may take each.
    outputs: true,
    download: true,
    copyList: true,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: false,
    showFit: false,
    fitRule: "partnership",
    allTypeLabels: false,
    angle: false,
    whyLabel: "Why this person",
    // Its write-up is the industry `why`, shown without the angle.
    briefStyle: "industry",
    sections: ["stageMix", "notable", "leadership", "openTrials"],
    rowFlags: [],
    seesPatients: true,
    evidenceLabel: "Evidence by concept",
    evidenceOpen: true,
    discussionTopics: true,
    factFilters: [],
    defaultFactFilters: [],
    autoDraft: false,
    // One page per person: the scouting report is built on fit tiers, and General has no fit.
    report: "briefing",
  },
  donor: {
    label: "Donor interest",
    lead: "For matching a donor's interest to faculty.",
    blurb: "Shows all full-time faculty, clinicians included, with a plain-language summary.",
    // Briefing pages and the copy list; never the sheet under this purpose.
    outputs: true,
    download: false,
    copyList: true,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: false,
    showFit: false,
    fitRule: "partnership",
    allTypeLabels: false,
    angle: false,
    whyLabel: "What they do, in plain language",
    briefStyle: "donor",
    sections: [
      "stageMix",
      "notable",
      "openTrials",
      "leadership",
      "honors",
      "guidelines",
      "recentPress",
    ],
    rowFlags: ["leadership", "honor", "reach"],
    seesPatients: true,
    evidenceLabel: "More evidence",
    evidenceOpen: false,
    discussionTopics: true,
    factFilters: ["leadership", "patients"],
    defaultFactFilters: [],
    autoDraft: false,
    report: "briefing",
  },
  press: {
    label: "Press comment",
    lead: "For finding someone to speak on a news topic.",
    blurb:
      "Shows full-time faculty, clinicians included, who published on the topic in the last five years.",
    // The copy list only; never briefing pages or the sheet under this purpose.
    outputs: true,
    download: false,
    copyList: true,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: false,
    showFit: false,
    fitRule: "partnership",
    allTypeLabels: false,
    angle: false,
    whyLabel: "What they can speak to",
    briefStyle: "press",
    // Disclosures right after the brief: a gate (2026-12-08).
    sections: [
      "disclosures",
      "conflicts",
      "newestPaper",
      "notable",
      "guidelines",
      "openTrials",
      "leadership",
      "honors",
      "clips",
    ],
    rowFlags: ["onTopicYear", "quoted", "pressGuidelines"],
    seesPatients: true,
    evidenceLabel: "More evidence",
    evidenceOpen: true,
    discussionTopics: true,
    factFilters: ["onTopicRecent", "quoted", "patients"],
    defaultFactFilters: ["onTopicRecent"],
    autoDraft: true,
    report: null,
  },
  // Behind `MATCHA_TECHNICAL` (on in both envs): who can do this method, hands-on. Tools
  // exist only for full-time faculty, so it shows only them.
  technical: {
    label: "Technical expertise",
    lead: "For finding who has used a method in their published work.",
    blurb: "Shows full-time faculty, with the tools named in their papers.",
    outputs: false,
    download: false,
    copyList: false,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: false,
    showFit: false,
    fitRule: "partnership",
    allTypeLabels: false,
    angle: false,
    whyLabel: "Why this person",
    // Its write-up is the industry `why`, shown without the angle, as for General.
    briefStyle: "industry",
    sections: ["methods", "notable"],
    rowFlags: ["method"],
    seesPatients: false,
    evidenceLabel: "More evidence",
    evidenceOpen: true,
    discussionTopics: false,
    factFilters: ["hasMethod"],
    defaultFactFilters: [],
    // The picked methods come from the write-up, so the top of the view drafts itself.
    autoDraft: true,
    report: null,
  },
  // Behind `MATCHA_CLINICAL` (staging on, prod off): advisory board and trial-site asks. Trials
  // led on the topic (open, or completed in five years) and the public physician directory's
  // specialties. ponytail: industry-style write-up until a clinical brief style lands.
  clinical: {
    label: "Clinical expertise",
    lead: "For advisory board or trial-site asks.",
    blurb:
      "Shows full-time faculty, clinicians included, with their specialties, trials on the topic and guideline-cited papers.",
    outputs: true,
    download: true,
    copyList: true,
    defaultPersonTypes: ["full_time_faculty"],
    defaultLaboratoryOnly: false,
    // Strong needs a trial or a guideline-cited paper on the topic (`clinicalBacking`).
    showFit: true,
    fitRule: "clinical",
    allTypeLabels: false,
    angle: false,
    whyLabel: "Why this person",
    // Its write-up is the industry `why`, shown without the angle, as for General.
    briefStyle: "industry",
    sections: [
      "stageMix",
      "clinicalProfile",
      "topicTrials",
      "guidelines",
      "notable",
      "leadership",
      "honors",
    ],
    rowFlags: ["clinicalReach", "board", "onTopicYear"],
    seesPatients: true,
    evidenceLabel: "Evidence by concept",
    evidenceOpen: true,
    discussionTopics: true,
    factFilters: ["patients", "board", "onTopicRecent", "leadership"],
    // None on by default: a facts filter treats not-yet-loaded facts as failing.
    defaultFactFilters: [],
    autoDraft: false,
    report: "briefing",
  },
};

/** The loader parts each section reads. Leadership, honors and sees patients come with every
 *  person. Guidelines read the reach record (Press's record carries the same counts). */
const SECTION_PARTS: Record<MatchaSection, readonly MatchaFactPart[]> = {
  stageMix: ["stageMix"],
  methods: ["tools"],
  notable: ["notable"],
  agreements: ["translational"],
  technologies: ["translational"],
  industryTrials: ["translational"],
  patentsTrials: ["translational"],
  relationships: ["disclosures"],
  openTrials: ["reach"],
  leadership: [],
  honors: [],
  guidelines: ["reach"],
  recentPress: ["reach"],
  disclosures: ["disclosures"],
  conflicts: ["conflicts"],
  newestPaper: ["pressRecord"],
  clips: ["pressRecord", "quoted"],
  clinicalProfile: ["clinical"],
  topicTrials: ["clinical"],
};
const ROW_FLAG_PARTS: Record<MatchaRowFlag, readonly MatchaFactPart[]> = {
  leadership: [],
  honor: [],
  reach: ["reach"],
  onTopicYear: [],
  quoted: ["quoted"],
  pressGuidelines: ["pressRecord"],
  patents: ["translational"],
  method: ["tools"],
  // Trials on the topic, else guideline-cited papers on it.
  clinicalReach: ["clinical", "reach"],
  // The search's own match line.
  board: [],
};
const FILTER_PARTS: Record<MatchaFactFilter, readonly MatchaFactPart[]> = {
  leadership: [],
  patients: [],
  onTopicRecent: [],
  quoted: ["quoted"],
  hasMethod: ["tools"],
  board: ["clinical"],
};

/** What the facts loader reads for every person on screen: the parts the row flags and filters
 *  need. The sections' own parts are read for the open person only (`factPartsFor`). */
export function rowFactPartsFor(cfg: MatchaPurposeConfig): MatchaFactPart[] {
  return [
    ...new Set([
      ...cfg.rowFlags.flatMap((k) => ROW_FLAG_PARTS[k]),
      ...cfg.factFilters.flatMap((k) => FILTER_PARTS[k]),
    ]),
  ];
}

/** What the facts loader reads for the open person: the parts its sections, row flags and
 *  filters need. */
export function factPartsFor(cfg: MatchaPurposeConfig): MatchaFactPart[] {
  return [
    ...new Set([
      ...cfg.sections.flatMap((k) => SECTION_PARTS[k]),
      ...cfg.rowFlags.flatMap((k) => ROW_FLAG_PARTS[k]),
      ...cfg.factFilters.flatMap((k) => FILTER_PARTS[k]),
    ]),
  ];
}

/** Tab order, the same for everyone. */
export const MATCHA_PURPOSE_ORDER: readonly MatchaPurpose[] = [
  "general",
  "industry",
  "donor",
  "press",
  "technical",
  "clinical",
];

/** What every search was before purposes existed, and what a stored row with no purpose means. */
export const DEFAULT_MATCHA_PURPOSE: MatchaPurpose = "industry";

export const POSITIVE_RESEARCHER_TYPES: ReadonlySet<ResearcherType> = new Set<ResearcherType>([
  "basic_scientist",
  "physician_scientist",
  "clinical_researcher",
  "funded_investigator",
]);

export function isMatchaPurpose(v: unknown): v is MatchaPurpose {
  return typeof v === "string" && Object.hasOwn(MATCHA_PURPOSES, v);
}

/** A stored or posted value as a purpose; anything else (null, an unknown string) is the default. */
export function toMatchaPurpose(v: unknown): MatchaPurpose {
  return isMatchaPurpose(v) ? v : DEFAULT_MATCHA_PURPOSE;
}

/** The brief style for a stored or posted purpose (null and unknown values read as Industry). */
export function briefStyle(purpose: unknown): MatchaBriefStyle {
  return MATCHA_PURPOSES[toMatchaPurpose(purpose)].briefStyle;
}

/** Dark by default; staging on first (`cdk/lib/app-stack.ts`). Server-side only: the page passes
 *  the verdict to the panel, and the data route re-checks it. */
export function isMatchaPurposesEnabled(): boolean {
  return process.env.MATCHA_PURPOSES === "on";
}

/** The Technical expertise purpose (`cdk/lib/app-stack.ts`: on in both envs). Only
 *  with purposes on. Server-side only. */
export function isMatchaTechnicalEnabled(): boolean {
  return process.env.MATCHA_TECHNICAL === "on";
}

/** The Clinical expertise purpose (`cdk/lib/app-stack.ts`: staging on, prod off). Only with
 *  purposes on. Server-side only. */
export function isMatchaClinicalEnabled(): boolean {
  return process.env.MATCHA_CLINICAL === "on";
}

/** Unit administrators in Matcha (`cdk/lib/app-stack.ts`: staging on, prod off). Only with
 *  purposes on. Server-side only. */
export function isMatchaUnitAdminsEnabled(): boolean {
  return process.env.MATCHA_UNIT_ADMINS === "on";
}

/** Press: possible conflicts rolled up per company (`cdk/lib/app-stack.ts`: staging on, prod
 *  off). Only with `COI_OFFICE_ITEM_LEVEL`. Server-side only: the facts carry companies only
 *  while it is on, and the panel rolls up when they do. */
export function isMatchaConflictsRollupEnabled(): boolean {
  return process.env.MATCHA_CONFLICTS_ROLLUP === "on";
}

/** The sign-in facts Matcha access reads. `isObserver` is only true on a READ session; a write
 *  route's session has it stripped (`lib/edit/matcha-access.ts` asks the directory instead). */
export type MatchaSignIn = {
  isSuperuser: boolean;
  isDeveloper?: boolean;
  isObserver?: boolean;
  /** An External Affairs grant, either function (`lib/auth/communications.ts`). */
  isCommunications?: boolean;
  /** That grant carries Development and not Communications: opens on Donor, not Press. Set only
   *  by the page (`matchaAccessFor`); elsewhere absent, which changes nothing but the opening tab. */
  isFundraisingOnly?: boolean;
  /** Holds any `unit_admin` grant, either role, any source. Not on `EditSession`: resolved
   *  server-side (`withMatchaVerdicts`, `lib/edit/matcha-access.ts`); absent is false. */
  isUnitAdmin?: boolean;
};

/** External Affairs is admitted to Matcha only while purposes are on. */
export function admitsMatchaCommunications(
  session: MatchaSignIn,
  enabled: boolean = isMatchaPurposesEnabled(),
): boolean {
  return enabled && session.isCommunications === true;
}

/** A unit administrator is admitted to Matcha only while purposes AND `MATCHA_UNIT_ADMINS` are
 *  on. */
export function admitsMatchaUnitAdmin(
  session: MatchaSignIn,
  enabled: boolean = isMatchaPurposesEnabled(),
): boolean {
  return enabled && isMatchaUnitAdminsEnabled() && session.isUnitAdmin === true;
}

/** Whether a READ session may open Matcha (the page, the report, the data and brief GETs, the
 *  nav). Write routes use `canUseMatchaForWrite`, which re-asks the directory for the observer. */
export function canOpenMatcha(session: MatchaSignIn): boolean {
  return (
    session.isSuperuser ||
    session.isDeveloper === true ||
    session.isObserver === true ||
    admitsMatchaCommunications(session) ||
    admitsMatchaUnitAdmin(session)
  );
}

/** What External Affairs (either function) may use when it holds no other Matcha role. */
export const EXTERNAL_AFFAIRS_PURPOSES: readonly MatchaPurpose[] = [
  "general",
  "donor",
  "press",
  "clinical",
];

/** What a unit administrator may use when it holds no other Matcha role. */
export const UNIT_ADMIN_PURPOSES: readonly MatchaPurpose[] = ["general", "technical", "clinical"];

export type MatchaPurposeAccess = {
  /** In tab order. One entry means no picker. */
  available: MatchaPurpose[];
  opensOn: MatchaPurpose;
  /** Sign-in permissions, the union over the roles held. The server enforces each one (export,
   *  contacts and pitch, report page, brief POST/PATCH); the purpose's own `outputs` setting
   *  still decides what each tab offers. */
  canDownload: boolean;
  canEmail: boolean;
  canReport: boolean;
  canDraft: boolean;
};

/**
 * The purposes a sign-in may use, the one it opens on, and what it may take away. Flag off:
 * Industry only, which is Matcha as it was, and External Affairs holds nothing. Flag on: every
 * Matcha sign-in gets every purpose (Technical expertise only while `MATCHA_TECHNICAL` is on,
 * Clinical expertise only while `MATCHA_CLINICAL` is on),
 * except External Affairs alone, which gets `EXTERNAL_AFFAIRS_PURPOSES`: Industry is company
 * partnership scouting for technology licensing, and Technical an experiment of theirs; and a
 * unit administrator alone (`MATCHA_UNIT_ADMINS`), which gets `UNIT_ADMIN_PURPOSES`. Purposes
 * are the union over the roles held. Opens on: superuser General; the development LDAP role
 * (technology licensing staff, not EA Development) Industry; External Affairs Press, or Donor
 * for a Development-only grant; everyone else General.
 *
 * | Sign-in          | Purposes                | Download | Email | Report | Draft |
 * | Superuser        | all                     | yes      | yes   | yes    | yes   |
 * | Development role | all                     | yes      | yes   | yes    | yes   |
 * | Observer         | all                     | yes      | no    | yes    | no    |
 * | External Affairs | General, Donor, Press,  | no       | no    | yes    | yes   |
 * |                  | Clinical                |          |       |        |       |
 * | Unit admin       | General, Technical,     | no       | no    | no     | yes   |
 * |                  | Clinical                |          |       |        |       |
 */
export function matchaPurposesFor(
  session: MatchaSignIn,
  enabled: boolean,
  technical: boolean = isMatchaTechnicalEnabled(),
  clinical: boolean = isMatchaClinicalEnabled(),
): MatchaPurposeAccess {
  const su = session.isSuperuser;
  const dev = session.isDeveloper === true;
  const obs = session.isObserver === true;
  const comms = admitsMatchaCommunications(session, enabled);
  const unitAdmin = admitsMatchaUnitAdmin(session, enabled);
  const permissions = {
    canDownload: su || dev || obs,
    canEmail: su || dev,
    canReport: su || dev || obs || comms,
    canDraft: su || dev || comms || unitAdmin,
  };
  if (!enabled) {
    return { available: [DEFAULT_MATCHA_PURPOSE], opensOn: DEFAULT_MATCHA_PURPOSE, ...permissions };
  }
  // Only the restricted roles held: their purposes, unioned.
  const restricted = (comms || unitAdmin) && !(su || dev || obs);
  const allowed = (p: MatchaPurpose) =>
    !restricted ||
    (comms && EXTERNAL_AFFAIRS_PURPOSES.includes(p)) ||
    (unitAdmin && UNIT_ADMIN_PURPOSES.includes(p));
  return {
    available: MATCHA_PURPOSE_ORDER.filter(
      (p) => (technical || p !== "technical") && (clinical || p !== "clinical") && allowed(p),
    ),
    opensOn: su
      ? "general"
      : dev
        ? "industry"
        : comms
          ? session.isFundraisingOnly === true
            ? "donor"
            : "press"
          : "general",
    ...permissions,
  };
}
