/**
 * A grant's own disease areas on NCI Table 2a (report 2): which codes it may
 * carry and what makes a valid (codes, primary) pair. Shared by the Sonnet
 * draft script, the PATCH route and the table, so all three agree. Pure and
 * client-safe.
 */
import { diseaseLabel } from "@/lib/cancer-center-disease-labels";

export const GRANT_DISEASE_MULTI = "MULTI";
export const GRANT_DISEASE_NONE = "NONE";

/** The live person-rollup disease codes (retired GYN left out), in display order. */
export const GRANT_DISEASE_CODES = [
  "BREAST",
  "LUNG",
  "GI_COLORECTAL",
  "GI_PANCREAS",
  "GI_LIVER",
  "GI_UPPER",
  "GU_PROSTATE",
  "GU_OTHER",
  "GYN_OVARIAN",
  "GYN_UTERINE",
  "GYN_CERVICAL",
  "GYN_RARE",
  "HEME_LEUK",
  "HEME_LYMPH",
  "HEME_MYELOMA",
  "HEME_MDS_MPN",
  "NEURO",
  "HEAD_NECK",
  "SKIN",
  "SARCOMA",
  "ENDO",
  "HEREDITARY",
] as const;

const KNOWN = new Set<string>(GRANT_DISEASE_CODES);

/** Codes in the order people read them: alphabetical by label. */
export const byLabel = (codes: readonly string[]) =>
  [...codes].sort((a, b) => diseaseLabel(a).localeCompare(diseaseLabel(b)));

export type GrantDisease = { codes: string[]; primary: string };

/**
 * The pair as it should be stored, or null when it is not a valid one:
 * codes must be known (deduped, in display order); primary is one of them,
 * MULTI (needs two or more codes) or NONE (needs no codes). One code and no
 * primary named is not guessed at: the caller passes what it means.
 */
export function cleanGrantDisease(codes: unknown, primary: unknown): GrantDisease | null {
  if (!Array.isArray(codes) || typeof primary !== "string") return null;
  if (!codes.every((c) => typeof c === "string" && KNOWN.has(c))) return null;
  const set = new Set(codes as string[]);
  const ordered = GRANT_DISEASE_CODES.filter((c) => set.has(c));
  if (primary === GRANT_DISEASE_NONE) return ordered.length === 0 ? { codes: [], primary } : null;
  if (primary === GRANT_DISEASE_MULTI) return ordered.length >= 2 ? { codes: ordered, primary } : null;
  return set.has(primary) ? { codes: ordered, primary } : null;
}
