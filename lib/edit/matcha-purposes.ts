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

export type MatchaPurpose = "industry" | "general";

export type MatchaPurposeConfig = {
  label: string;
  /** Who the purpose is for: the bold lead-in of the line under the picker. */
  lead: string;
  /** The rest of that line: who is shown and how they are described. */
  blurb: string;
  /** Offer the outputs that leave the page (export, report, email). False keeps results on
   *  screen, and the page says so. */
  outputs: boolean;
  /** Start with only laboratory researchers shown (changeable in the filters). */
  defaultLaboratoryOnly: boolean;
  /** Show the fit label ("Strong fit") and fold weak fits under a divider. */
  showFit: boolean;
  /** Show every researcher type. False shows only the types that say what a person does
   *  (`POSITIVE_RESEARCHER_TYPES`); a label such as "Unclassified" is a triage note for an
   *  officer, not a description of the person. */
  allTypeLabels: boolean;
  /** Show the partnership angle in the brief, and offer the compact sheet built on it. */
  angle: boolean;
  /** The heading over the brief's first paragraph. */
  whyLabel: string;
};

export const MATCHA_PURPOSES: Record<MatchaPurpose, MatchaPurposeConfig> = {
  industry: {
    label: "Industry research partnership",
    lead: "For a company's research interests.",
    blurb: "Shows laboratory researchers, adds a fit label and writes a bench partnership angle.",
    outputs: true,
    defaultLaboratoryOnly: true,
    showFit: true,
    allTypeLabels: true,
    angle: true,
    whyLabel: "Why this PI",
  },
  general: {
    label: "General expertise",
    lead: "For finding who works on a topic.",
    blurb: "Shows all full-time faculty, described neutrally, with no fit label.",
    outputs: false,
    defaultLaboratoryOnly: false,
    showFit: false,
    allTypeLabels: false,
    angle: false,
    whyLabel: "Why this person",
  },
};

/** Tab order, the same for everyone. */
export const MATCHA_PURPOSE_ORDER: readonly MatchaPurpose[] = ["general", "industry"];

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

/** Dark by default; staging on first (`cdk/lib/app-stack.ts`). Server-side only: the page passes
 *  the verdict to the panel, and the data route re-checks it. */
export function isMatchaPurposesEnabled(): boolean {
  return process.env.MATCHA_PURPOSES === "on";
}

export type MatchaPurposeAccess = {
  /** In tab order. One entry means no picker. */
  available: MatchaPurpose[];
  opensOn: MatchaPurpose;
};

/**
 * The purposes a sign-in may use and the one it opens on. Flag off: Industry only, which is
 * Matcha as it was. Flag on: everyone with Matcha gets every purpose; the development role (how
 * technology licensing staff are admitted today) opens on Industry, superusers and observers on
 * General. This is the one place a narrower sign-in would be added.
 */
export function matchaPurposesFor(
  session: { isSuperuser: boolean; isDeveloper?: boolean },
  enabled: boolean,
): MatchaPurposeAccess {
  if (!enabled) return { available: [DEFAULT_MATCHA_PURPOSE], opensOn: DEFAULT_MATCHA_PURPOSE };
  return {
    available: [...MATCHA_PURPOSE_ORDER],
    opensOn: session.isDeveloper === true && !session.isSuperuser ? "industry" : "general",
  };
}
