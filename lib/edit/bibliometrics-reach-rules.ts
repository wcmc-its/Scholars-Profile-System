/**
 * Report 27's counting rules for the Bibliometrics tab, by import: the type
 * order, the reach groups, Furthest reach, the headline share and the type
 * definitions. `bibliometrics.ts` reaches the client, and report 27's module
 * is server code (`@/lib/db`), so the loader hands these to the report
 * builder as a value. Server-only.
 */
import type { ReachRules } from "@/lib/edit/bibliometrics";
import {
  REACH_LEGACY_WORDING,
  REACH_STRIP_YEARS,
  REACH_TYPE_DEFINITION,
  REACH_TYPE_ORDER,
  reachGroupOf,
  reachRank,
  reachShare,
  reachTotal,
} from "@/lib/edit/downstream-reach-report";

export const BIBLIOMETRICS_REACH_RULES: ReachRules = {
  order: REACH_TYPE_ORDER,
  groupOf: reachGroupOf,
  rank: reachRank,
  total: reachTotal,
  share: reachShare,
  // The words this tab has always shown: report 27's own names changed on
  // report 27 alone (`REACH_LEGACY_WORDING`).
  phrase: REACH_LEGACY_WORDING.phrase,
  groupLabel: REACH_LEGACY_WORDING.groupLabel,
  groupShort: REACH_LEGACY_WORDING.groupShort,
  noun: REACH_LEGACY_WORDING.noun,
  definition: REACH_TYPE_DEFINITION,
  stripYears: REACH_STRIP_YEARS,
};
