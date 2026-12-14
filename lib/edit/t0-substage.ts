/**
 * The T0 substage (report 26 and report 27): T0 shown in two parts, plus a
 * "Tests a therapy" marker. INTERNAL ONLY: the labels say who works in living
 * animals, which Scholars hides from external viewers. So this lives apart from
 * `lib/translational-stage.ts` (which the public About page imports), and only
 * WCM sign-ins see it: a Cornell Ithaca partner session never does.
 *
 * Pure (no database import): safe for client components.
 */

/** The two parts of T0, in display order. */
export const T0_SUBSTAGES = ["mech", "animal"] as const;
export type T0Substage = (typeof T0_SUBSTAGES)[number];
/** A T0 item's part; "unlabelled" when ReCiterAI gave no label (no usable abstract). */
export type T0Part = T0Substage | "unlabelled";

export const T0_SUBSTAGE_LABELS: Record<T0Substage, string> = {
  mech: "Mechanism and discovery",
  animal: "Animal models",
};
export const T0_SUBSTAGE_DEFINITIONS: Record<T0Substage, string> = {
  mech: "T0 work with no experiment in a living animal: cells, molecules, tissue, computation.",
  animal: "T0 work that includes an experiment in a living animal.",
};
export const THERAPY_LABEL = "Tests a therapy";
export const THERAPY_DEFINITION = "The work tests a drug, device, procedure or other intervention, at any stage.";
/** The known limit, stated wherever the labels are explained. */
export const T0_SUBSTAGE_LIMIT =
  "Read from the title and abstract by a language model. Animal work the abstract does not mention is missed.";
export const T0_SUBSTAGE_INTERNAL_NOTE = "For staff use. These labels are not shown on public pages.";

/** Report 27's stage-filter values for the two parts (`stage=T0-mech`). */
export const T0_SUBSTAGE_STAGE_KEYS = { mech: "T0-mech", animal: "T0-animal" } as const;
/** The query parameter that narrows a report to items that test a therapy (`therapy=1`). */
export const THERAPY_PARAM = "therapy";

/** A count of T0 items by part. `unlabelled` is drawn with `mech` and named in the hover. */
export type T0PartCounts = Record<T0Part, number>;
export const emptyT0Parts = (): T0PartCounts => ({ mech: 0, animal: 0, unlabelled: 0 });

/** The part of a displayed-stage-T0 item; null for any other stage. NULL label = unlabelled, never "no". */
export function t0PartOf(stage: string | null | undefined, inVivo: boolean | number | null | undefined): T0Part | null {
  if (stage !== "T0") return null;
  if (inVivo === null || inVivo === undefined) return "unlabelled";
  return inVivo ? "animal" : "mech";
}

/** REPORT_T0_SUBSTAGE === "on". Off: reports 26 and 27 are exactly as before. */
export function isT0SubstageEnabled(): boolean {
  return process.env.REPORT_T0_SUBSTAGE === "on";
}

/** Whether this viewer sees the split: the flag is on and the session is a WCM
 *  sign-in (a partner session's cwid is `netid@cornell.edu`). */
export function canSeeT0Substage(session: { cwid: string }): boolean {
  return isT0SubstageEnabled() && !session.cwid.includes("@");
}
