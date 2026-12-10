/**
 * `etl/orcid-candidates` rpm_proposal source (ORCID_RPM_PROPOSAL): pairs a
 * Publication Manager curator sent to Scholars. The live-scholar split, the
 * Not in Scholars rows (only when no row holds the pair), the delete pass scoped
 * to rpm_proposal and to undecided pairs, a person who becomes a scholar, and a
 * failed ORCID fetch that still leaves the row. Every person, CWID and iD here is
 * invented (the iDs are checksum-valid test values).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { mergeForScholars, proposalCandidates, sourcesToPrune } from "@/etl/orcid-candidates/index";
import {
  isRpmProposalEnabled,
  mirrorPersonProposals,
  planPersonRows,
  type Proposal,
  RECORD_REFRESH_DAYS,
  type ProposalStore,
  recordToRegistryRow,
  splitProposals,
  toProposals,
} from "@/etl/orcid-candidates/rpm-proposal";
import type { RecordResponse } from "@/etl/orcid-registry/orcid-api";
import { orcidEvidenceLine } from "@/lib/edit/orcid";
import { ORCID_SOURCE_LABEL } from "@/lib/edit/orcid-queue";

const ID_A = "0000-0000-0000-087X";
const ID_B = "0000-0000-0000-0511";
const T = new Date("2026-12-10T15:00:00Z");

const raw = (over: Record<string, unknown> = {}) => ({
  cwid: "zzq9001",
  orcid: ID_A,
  pmid: 39000001,
  subject_name: "Testa Personne",
  subject_title: "Research Technician",
  subject_department: "Example Lab",
  proposed_by: "cur0001",
  proposed_at: T,
  ...over,
});

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  cwid: "zzq9001",
  orcid: ID_A,
  pmid: 39000001n,
  subjectName: "Testa Personne",
  subjectTitle: null,
  subjectDepartment: null,
  proposedBy: "cur0001",
  proposedAt: T,
  ...over,
});

describe("toProposals", () => {
  it("lowercases the cwid, checks the iD's checksum, keeps one row per iD", () => {
    const { rows, invalid } = toProposals([
      raw({ cwid: " ZZQ9001 ", orcid: "0000-0000-0000-087x" }),
      raw({ cwid: "zzq9002", orcid: "0000-0000-0000-0870" }), // bad checksum
      raw({ cwid: "zzq9003" }), // same iD again
      raw({ cwid: "zzq9004", orcid: ID_B, proposed_by: " " }),
      raw({ cwid: "zzq9005", orcid: ID_B, pmid: null }),
    ]);
    expect(invalid).toBe(3);
    expect(rows.map((r) => [r.cwid, r.orcid, r.pmid])).toEqual([
      ["zzq9001", ID_A, 39000001n],
      ["zzq9005", ID_B, null],
    ]);
  });

  it('reads the source only when ORCID_RPM_PROPOSAL is exactly "on"', () => {
    expect(isRpmProposalEnabled({})).toBe(false);
    for (const v of ["off", "ON", "1", ""])
      expect(isRpmProposalEnabled({ ORCID_RPM_PROPOSAL: v })).toBe(false);
    expect(isRpmProposalEnabled({ ORCID_RPM_PROPOSAL: "on" })).toBe(true);
  });
});

describe("the live-scholar split", () => {
  it("a live scholar's pair goes to orcid_candidate as rpm_proposal; anyone else's to Not in Scholars", () => {
    const p1 = proposal({ cwid: "sch0001" });
    const p2 = proposal({ cwid: "alm0002", orcid: ID_B });
    const { scholar, person } = splitProposals([p1, p2], new Set(["sch0001"]));
    expect(scholar).toEqual([p1]);
    expect(person).toEqual([p2]);
    const rows = proposalCandidates(scholar);
    expect(rows).toEqual([
      {
        cwid: "sch0001",
        orcid: ID_A,
        source: "rpm_proposal",
        articlesAccepted: 0,
        articlesRejected: 0,
        sourceUpdatedAt: T,
        sourceDetail: "PMID 39000001",
      },
    ]);
    // A scholar row on either campus holds it.
    expect(mergeForScholars(rows, new Set(), new Set(["sch0001"])).keep).toHaveLength(1);
  });

  it("has a label and an evidence line", () => {
    expect(ORCID_SOURCE_LABEL.rpm_proposal).toBe("Sent from Publication Manager");
    expect(
      orcidEvidenceLine(
        { source: "rpm_proposal", accepted: 0, rejected: 0, detail: "PMID 7" },
        "Testa",
      ),
    ).toBe("A Publication Manager curator matched this iD to Testa on PMID 7");
  });

  it("the orcid_candidate delete pass covers rpm_proposal, unless its read was not ready", () => {
    expect(sourcesToPrune(false)).toContain("rpm_proposal");
    expect(sourcesToPrune(false, true)).not.toContain("rpm_proposal");
    expect(sourcesToPrune(false, true)).toContain("authorship_byline");
  });
});

describe("planPersonRows", () => {
  it("creates a row only when no row holds the pair: alumni evidence keeps its row", () => {
    const p = proposal({ cwid: "alm0002" });
    expect(planPersonRows([p], [], new Set()).create).toEqual([p]);
    const plan = planPersonRows(
      [p],
      [{ cwid: "alm0002", orcid: ID_A, source: "registry_name" }],
      new Set(),
    );
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it("the delete pass removes only rpm_proposal rows whose proposal is gone, and only undecided ones", () => {
    const plan = planPersonRows(
      [proposal({ cwid: "alm0002" })],
      [
        { cwid: "alm0002", orcid: ID_A, source: "rpm_proposal" }, // still proposed: kept
        { cwid: "gon0003", orcid: ID_B, source: "rpm_proposal" }, // withdrawn: removed
        { cwid: "dec0004", orcid: ID_B, source: "rpm_proposal" }, // withdrawn but decided: kept
        { cwid: "alu0005", orcid: ID_B, source: "registry_name" }, // never ours
      ],
      new Set(["dec0004|" + ID_B]),
    );
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([{ cwid: "gon0003", orcid: ID_B }]);
    expect(plan.keptDecided).toBe(1);
  });

  it("a dismissed pair is not created again by the next mirror; its row and decision stand", () => {
    const p = proposal({ cwid: "alm0002" });
    const existing = [{ cwid: "alm0002", orcid: ID_A, source: "rpm_proposal" }];
    const plan = planPersonRows([p], existing, new Set(["alm0002|" + ID_A]));
    expect(plan).toEqual({ create: [], remove: [], keptDecided: 0 });
  });
});

/** An in-memory store: person rows, decisions, registry records. */
function memStore(opts: { fetchFails?: boolean } = {}) {
  const s = {
    proposals: [] as Proposal[],
    person: [] as Array<{ cwid: string; orcid: string; source: string }>,
    decided: new Set<string>(),
    /** iD -> last_seen_at. */
    records: new Map<string, Date>(),
    fetchRecord: vi.fn(async (orcid: string): Promise<RecordResponse> => {
      if (opts.fetchFails) throw new Error("ORCID HTTP 429");
      return {
        person: {
          name: {
            "given-names": { value: "Testa" },
            "family-name": { value: "Personne" },
            "credit-name": null,
          },
          "other-names": null,
          emails: { email: [{ email: "x@example.org" }] },
        },
        "activities-summary": {
          "last-modified-date": null,
          employments: {
            "affiliation-group": [
              {
                summaries: [
                  {
                    "employment-summary": {
                      organization: {
                        name: "Example University",
                        "disambiguated-organization": null,
                      },
                    },
                  },
                ],
              },
            ],
          },
          educations: null,
          works: null,
        },
        history: null,
        orcid,
      } as unknown as RecordResponse;
    }),
  };
  const store: ProposalStore = {
    replaceProposals: async (rows) => void (s.proposals = rows),
    personRows: async (pairs) =>
      s.person.filter(
        (r) =>
          r.source === "rpm_proposal" ||
          pairs.some((p) => p.cwid === r.cwid && p.orcid === r.orcid),
      ),
    decidedPairs: async (pairs) =>
      new Set(pairs.map((p) => `${p.cwid}|${p.orcid}`).filter((k) => s.decided.has(k))),
    createPersonRows: async (rows) =>
      void s.person.push(
        ...rows.map((p) => ({ cwid: p.cwid, orcid: p.orcid, source: "rpm_proposal" })),
      ),
    removePersonRows: async (pairs) => {
      const before = s.person.length;
      s.person = s.person.filter(
        (r) =>
          !(
            r.source === "rpm_proposal" &&
            pairs.some((p) => p.cwid === r.cwid && p.orcid === r.orcid)
          ),
      );
      return before - s.person.length;
    },
    recordsToFetch: async (orcids, staleBefore) => [
      ...orcids.filter((o) => !s.records.has(o)),
      ...orcids.filter((o) => s.records.has(o) && s.records.get(o)! < staleBefore),
    ],
    saveRecord: async (row, now) => void s.records.set(row.orcid, now),
    fetchRecord: s.fetchRecord,
  };
  return { s, store };
}

describe("mirrorPersonProposals", () => {
  afterEach(() => vi.restoreAllMocks());

  it("mirrors the proposals, lists a non-scholar, fetches the record the sweep has not kept", async () => {
    const { s, store } = memStore();
    const r = await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    expect(s.proposals).toHaveLength(1);
    expect(s.person).toEqual([{ cwid: "alm0002", orcid: ID_A, source: "rpm_proposal" }]);
    expect(r).toMatchObject({ created: 1, removed: 0, fetched: 1, fetchFailed: 0 });
    expect(s.records.has(ID_A)).toBe(true);
    // Next night: the record is kept, so no fetch; nothing new to create.
    s.fetchRecord.mockClear();
    const again = await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    expect(again).toMatchObject({ created: 0, removed: 0, fetched: 0 });
    expect(s.fetchRecord).not.toHaveBeenCalled();
  });

  it("refetches a kept record the weekly sweep has not seen for RECORD_REFRESH_DAYS", async () => {
    const { s, store } = memStore();
    s.records.set(ID_A, new Date(T.getTime() - (RECORD_REFRESH_DAYS + 1) * 86_400_000));
    const r = await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    expect(r).toMatchObject({ fetched: 1 });
    expect(s.records.get(ID_A)).toEqual(T);
    // Seen recently (by the sweep or this run): left alone.
    s.fetchRecord.mockClear();
    await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    expect(s.fetchRecord).not.toHaveBeenCalled();
  });

  it("a failed ORCID fetch is logged; the row is still listed and the run goes on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { s, store } = memStore({ fetchFails: true });
    const r = await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    expect(r).toMatchObject({ created: 1, fetched: 0, fetchFailed: 1 });
    expect(s.person).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("retried next run"));
  });

  it("a person who becomes a scholar leaves the Not in Scholars list (undecided only)", async () => {
    const { s, store } = memStore();
    await mirrorPersonProposals(store, [proposal({ cwid: "alm0002" })], new Set(), T);
    const r = await mirrorPersonProposals(
      store,
      [proposal({ cwid: "alm0002" })],
      new Set(["alm0002"]),
      T,
    );
    expect(r.removed).toBe(1);
    expect(s.person).toEqual([]);
    // The same pair now goes to orcid_candidate instead.
    expect(
      splitProposals([proposal({ cwid: "alm0002" })], new Set(["alm0002"])).scholar,
    ).toHaveLength(1);

    // Decided first: the row stays with its decision.
    const d = memStore();
    await mirrorPersonProposals(d.store, [proposal({ cwid: "alm0002" })], new Set(), T);
    d.s.decided.add(`alm0002|${ID_A}`);
    await mirrorPersonProposals(d.store, [proposal({ cwid: "alm0002" })], new Set(["alm0002"]), T);
    expect(d.s.person).toHaveLength(1);
  });

  it("off (an empty source): the mirror is emptied, undecided rpm rows go, alumni rows stay", async () => {
    const { s, store } = memStore();
    s.person.push(
      { cwid: "gon0003", orcid: ID_B, source: "rpm_proposal" },
      { cwid: "alu0005", orcid: ID_A, source: "registry_name" },
    );
    await mirrorPersonProposals(store, [], new Set(), T);
    expect(s.proposals).toEqual([]);
    expect(s.person).toEqual([{ cwid: "alu0005", orcid: ID_A, source: "registry_name" }]);
  });
});

describe("recordToRegistryRow", () => {
  it("keeps names and institutions; an email only as a boolean", () => {
    const row = recordToRegistryRow(ID_A, {
      person: {
        name: {
          "given-names": { value: " Testa " },
          "family-name": { value: "Personne" },
          "credit-name": null,
        },
        "other-names": { "other-name": [{ content: "T. Personne" }, { content: " " }] },
        emails: { email: [{ email: "x@example.org" }] },
      },
      "activities-summary": {
        "last-modified-date": null,
        employments: {
          "affiliation-group": [
            {
              summaries: [
                {
                  "employment-summary": {
                    organization: {
                      name: "Example University",
                      "disambiguated-organization": null,
                    },
                  },
                },
              ],
            },
          ],
        },
        educations: {
          "affiliation-group": [
            {
              summaries: [
                {
                  "education-summary": {
                    organization: {
                      name: "Example University",
                      "disambiguated-organization": null,
                    },
                  },
                },
              ],
            },
          ],
        },
        works: null,
      },
    });
    expect(row).toEqual({
      orcid: ID_A,
      givenNames: "Testa",
      familyNames: "Personne",
      creditName: null,
      otherNames: ["T. Personne"],
      institutionNames: ["Example University"],
      hasPublicEmail: true,
    });
    expect(JSON.stringify(row)).not.toContain("example.org");
  });
});
