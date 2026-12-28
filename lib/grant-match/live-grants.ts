/** Which grants get matched to people: live, for research, and not a prize for past work. */
import { liveOpportunityWhere } from "@/lib/api/match-opportunities";
import type { Prisma } from "@/lib/generated/prisma/client";

export function liveGrantWhere(now = new Date()) {
  return {
    AND: [
      liveOpportunityWhere(now),
      // Spelled as OR because SQL drops nulls from `not: true`.
      { OR: [{ isHonorific: null }, { isHonorific: false }] },
    ],
    isResearch: true,
    suppressedAt: null,
  } satisfies Prisma.OpportunityWhereInput;
}
