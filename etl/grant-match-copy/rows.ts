import type { Prisma } from "@/lib/generated/prisma/client";

export type Copy = {
  readings: Prisma.OpportunityReadingCreateManyInput[];
  people: Prisma.OpportunityMatchPersonCreateManyInput[];
  matches: Prisma.OpportunityMatchCreateManyInput[];
};

/** Leave out rows whose grant or person the target doesn't have: the foreign keys would refuse them. */
export function dropMissing(all: Copy, grants: Set<string>, cwids: Set<string>) {
  const copy: Copy = {
    readings: all.readings.filter((r) => grants.has(r.opportunityId)),
    people: all.people.filter((p) => cwids.has(p.cwid)),
    matches: all.matches.filter((m) => grants.has(m.opportunityId) && cwids.has(m.cwid)),
  };
  const missing = (ids: string[], have: Set<string>) => new Set(ids.filter((id) => !have.has(id))).size;
  return {
    copy,
    missingGrants: missing([...all.readings, ...all.matches].map((r) => r.opportunityId), grants),
    missingPeople: missing([...all.people, ...all.matches].map((r) => r.cwid), cwids),
  };
}
