/**
 * `ratePeople` stops fetching once enough /record fetches have failed that it
 * will write nothing anyway (2026-12-20: 553 failures retried for 2 h 21 min).
 * Invented people and iDs only.
 */
import { describe, expect, it, vi } from "vitest";

const { none, pairs, fetchRecord } = vi.hoisted(() => ({
  none: { findMany: async () => [] },
  pairs: Array.from({ length: 200 }, (_, i) => ({
    cwid: `zzz${1000 + i}`,
    orcid: `0000-0000-0000-${String(1000 + i)}`,
    personKind: "faculty",
    givenAgrees: true,
  })),
  fetchRecord: vi.fn(async () => {
    throw new Error("ORCID HTTP 503");
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    write: {
      personOrcidCandidate: { findMany: async () => pairs },
      personOrcidTie: none,
      personOrcidDismissal: none,
      department: none,
      division: none,
      wcmAppointment: none,
      postdocMentorRelationship: none,
      studentPhdProgram: none,
      phdMentorRelationship: none,
      aocMentee: none,
    },
  },
}));
vi.mock("@/lib/sources/reciterdb", () => ({
  withReciterConnection: vi.fn(async (fn: (c: unknown) => Promise<void>) =>
    fn({
      query: async () => [
        {
          personIdentifier: "zzz1000",
          pmid: 1,
          doi: null,
          articleTitle: "t",
          articleYear: 2020,
          journalTitleVerbose: "j",
        },
      ],
    }),
  ),
}));
vi.mock("@/etl/orcid-registry/orcid-api", async (orig) => ({
  ...(await orig<typeof import("@/etl/orcid-registry/orcid-api")>()),
  fetchRecord: () => fetchRecord(),
}));

import { ratePeople } from "@/etl/orcid-evidence/former";

describe("ratePeople early stop", () => {
  it("throws after the failure limit instead of fetching every record", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(ratePeople({ known: new Map(), dryRun: true })).rejects.toThrow(/stopped early/);
    // 200 iDs: limit max(2, ceil(2% of 200)) = 4, so the 5th failure stops it.
    expect(fetchRecord).toHaveBeenCalledTimes(5);
  });
});
