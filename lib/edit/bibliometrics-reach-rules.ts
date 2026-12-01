/**
 * Report 27's counting rules for the Bibliometrics tab, by import: the type
 * order, the reach groups, Furthest reach, the headline share and the type
 * definitions. `bibliometrics.ts` reaches the client, and report 27's module
 * is server code (`@/lib/db`), so the loader hands these to the report
 * builder as a value. Server-only.
 */
import type { ReachRules } from "@/lib/edit/bibliometrics";
import {
  REACH_STRIP_YEARS,
  REACH_TYPE_DEFINITION,
  REACH_TYPE_NOUN,
  REACH_TYPE_ORDER,
  reachGroupLabel,
  reachGroupOf,
  reachGroupShort,
  reachPhrase,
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
  // Report 27's own names for the types and the reach groups: one wording across the reports.
  phrase: reachPhrase,
  groupLabel: reachGroupLabel,
  groupShort: reachGroupShort,
  noun: REACH_TYPE_NOUN,
  definition: REACH_TYPE_DEFINITION,
  stripYears: REACH_STRIP_YEARS,
};
