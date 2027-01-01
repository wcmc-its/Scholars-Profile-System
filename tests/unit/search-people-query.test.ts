/**
 * #4151 — people-search bodies built with nothing mocked: no search client, no database.
 * What the bodies contain is pinned in search-people-golden.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  buildPeopleCountBody,
  buildPeopleSearchBody,
  MESH_ADMIT_CLAUSE,
  planPeopleSearch,
} from "@/lib/api/search-people-query";

const plan = planPeopleSearch({
  q: "tylenol",
  shape: "topic",
  meshDescendantUis: ["D000082"],
  meshMatchedFormLength: 7,
});
const lookups = { grantMatchedCwids: [], exactPubCwids: [], exactGrantCwids: [] };
const json = JSON.stringify;

describe("people-search query construction", () => {
  it("admits on the concept tag only when escalated, in both bodies", () => {
    expect(plan.meshConceptEligible).toBe(true);
    for (const build of [buildPeopleCountBody, buildPeopleSearchBody]) {
      const lexical = json(build(plan, lookups, false));
      expect(lexical).not.toContain(MESH_ADMIT_CLAUSE);
      expect(json(build(plan, lookups, true))).toContain(MESH_ADMIT_CLAUSE);
      // Escalation used to rewrite a shared object; a rebuild must start clean.
      expect(json(build(plan, lookups, false))).toBe(lexical);
    }
  });
});
