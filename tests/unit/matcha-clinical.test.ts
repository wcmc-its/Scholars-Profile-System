/**
 * Matcha Clinical expertise: the "strong" fit rule, the row flags and filter, the public physician
 * directory listing, and the trials led on the search's topic. Mocks the DB and the index. Names
 * are invented.
 */
import { describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({
  read: { fieldOverride: { findMany: vi.fn(async () => [] as { entityId: string }[]) } },
}));
vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/search", () => ({
  PUBLICATIONS_INDEX: "pubs",
  TRIALS_INDEX: "trials",
  searchClient: () => ({}),
}));

import { candidateFitTier } from "@/lib/api/matcha-contract";
import { clinicalProfile } from "@/lib/api/matcha-person-facts";
import {
  loadTopicTrials,
  topicTrialsQuery,
  topicTrialsSinceMonth,
} from "@/lib/api/matcha-translational-record";
import {
  boardFlag,
  clinicalBacking,
  clinicalReachFlag,
  MATCHA_FACT_FILTERS,
  otherSpecialties,
  type MatchaPersonFacts,
} from "@/lib/edit/matcha-person-facts";
import { MATCHA_PURPOSES, factPartsFor, rowFactPartsFor } from "@/lib/edit/matcha-purposes";

const none: MatchaPersonFacts = {
  leadershipTitles: [],
  namedProfessorship: null,
  honors: [],
  seesPatients: true,
};
const noReach = { onTopic: {}, career: {}, openTrials: [], recentClip: null };
const trial = { title: "An example trial", nctNumber: "NCT00000001" };

describe("Clinical expertise: the strong fit", () => {
  // The top hit scores 1, so its share is 1: "strong" by score alone.
  const top = { fusedScore: 1, measures: { researcherType: "clinical_researcher" as const } };

  it("keeps strong only with a trial or a guideline-cited paper on the topic", () => {
    expect(candidateFitTier({ ...top, clinicalBacked: true }, 1)).toBe("strong");
    expect(candidateFitTier({ ...top, clinicalBacked: false }, 1)).toBe("good");
    // Facts not loaded: the plain tier, never a guess.
    expect(candidateFitTier({ ...top, clinicalBacked: null }, 1)).toBe("strong");
    // Unset (every other purpose): the partnership rule, which this person fails.
    expect(candidateFitTier(top, 1)).toBe("good");
  });

  it("backs a person by trials on the topic, else guideline-cited papers on it", () => {
    expect(clinicalBacking({ ...none, topicTrials: [trial] })).toBe(true);
    expect(
      clinicalBacking({
        ...none,
        topicTrials: [],
        reach: { ...noReach, onTopic: { guidelines: { count: 1, fromYear: 2020, toYear: 2020 } } },
      }),
    ).toBe(true);
    expect(clinicalBacking({ ...none, topicTrials: [], reach: noReach })).toBe(false);
    // Not loaded, or the topic unknown: no verdict.
    expect(clinicalBacking(undefined)).toBeNull();
    expect(clinicalBacking({ ...none, reach: noReach })).toBeNull();
    expect(
      clinicalBacking({ ...none, topicTrials: [], reach: { ...noReach, onTopic: undefined } }),
    ).toBeNull();
  });

  it("shows the fit and reads the clinical part for every row", () => {
    const c = MATCHA_PURPOSES.clinical;
    expect([c.showFit, c.fitRule]).toEqual([true, "clinical"]);
    expect(new Set(rowFactPartsFor(c))).toEqual(new Set(["clinical", "reach"]));
    expect(new Set(factPartsFor(c))).toEqual(new Set(["stageMix", "clinical", "reach", "notable"]));
    for (const [k, p] of Object.entries(MATCHA_PURPOSES)) {
      if (k !== "clinical") expect(p.fitRule).toBe("partnership");
    }
  });
});

describe("Clinical expertise: row flags and filter", () => {
  it("flags trials led on the topic first, else guideline-cited papers on it", () => {
    expect(
      clinicalReachFlag({ ...none, topicTrials: [trial, { ...trial, nctNumber: "N2" }] }),
    ).toBe("Led 2 trials on this topic");
    expect(
      clinicalReachFlag({
        ...none,
        topicTrials: [],
        reach: { ...noReach, onTopic: { guidelines: { count: 1, fromYear: 2021, toYear: 2021 } } },
      }),
    ).toBe("1 paper (2021) cited in guidelines, on this topic");
    expect(clinicalReachFlag({ ...none, topicTrials: [], reach: noReach })).toBeNull();
  });

  it("flags the board certification the search matched, and only that", () => {
    const ev = (evidence: object) => ({
      searchEvidence: [{ term: "t", evidence, pubCount: 1, keyPaper: null }],
    });
    expect(
      boardFlag(ev({ kind: "clinical", specialty: "Cardiology", boardCertified: true }) as never),
    ).toBe("Board certified in Cardiology");
    expect(
      boardFlag(ev({ kind: "clinical", specialty: "Cardiology", boardCertified: false }) as never),
    ).toBeNull();
    expect(boardFlag({})).toBeNull();
  });

  it("filters to the board certified", () => {
    const test = MATCHA_FACT_FILTERS.board.test;
    const profile = { specialties: [], url: null };
    expect(
      test(
        {
          ...none,
          clinicalProfile: {
            ...profile,
            boardCertifications: [{ board: "Example Board", specialty: "Cardiology" }],
          },
        },
        {},
      ),
    ).toBe(true);
    expect(test({ ...none, clinicalProfile: { ...profile, boardCertifications: [] } }, {})).toBe(
      false,
    );
    expect(test(null, {})).toBe(false);
  });
});

describe("Clinical expertise: the physician directory listing", () => {
  it("lists specialties, board certifications and the link for a person with a clinical profile", () => {
    expect(
      clinicalProfile({
        hasClinicalProfile: true,
        clinicalProfileUrl: "https://example.org/doctors/1",
        popsSpecialties: ["Cardiology", "", 7],
        popsBoardCertifications: [
          { board: "Example Board", specialty: "Cardiology" },
          { board: "Another Board" },
        ],
      }),
    ).toEqual({
      specialties: ["Cardiology"],
      boardCertifications: [{ board: "Example Board", specialty: "Cardiology" }],
      url: "https://example.org/doctors/1",
    });
  });

  it("shows nothing without a clinical profile, or with nothing listed", () => {
    expect(
      clinicalProfile({ hasClinicalProfile: false, popsSpecialties: ["Cardiology"] }),
    ).toBeUndefined();
    expect(
      clinicalProfile({
        hasClinicalProfile: true,
        clinicalProfileUrl: null,
        popsSpecialties: null,
        popsBoardCertifications: null,
      }),
    ).toBeUndefined();
  });

  it("lists as other specialties only those no board certification names, case aside", () => {
    expect(
      otherSpecialties({
        specialties: ["cardiology", "Imaging"],
        boardCertifications: [{ board: "Example Board", specialty: "Cardiology" }],
        url: null,
      }),
    ).toEqual(["Imaging"]);
    expect(otherSpecialties(undefined)).toEqual([]);
  });
});

describe("Clinical expertise: trials led on the topic", () => {
  const now = new Date("2026-12-12T00:00:00Z");
  const hit = (over: object) => ({
    _source: {
      trialId: "T1",
      nctNumber: "NCT00000001",
      title: "An example trial",
      piCwids: ["a"],
      meshDescriptorUi: ["D1"],
      statusKey: "recruiting",
      phase: "phase3",
      startYear: 2024,
      principalSponsor: " Example Pharma ",
      ...over,
    },
  });

  it("counts completed trials back five years", () => {
    expect(topicTrialsSinceMonth(now)).toBe("2021-12");
    const q = JSON.stringify(topicTrialsQuery(["a"], ["D1"], "2021-12").body);
    expect(q).toContain('"statusBucket":"active"');
    // Completed only, never terminated, and ended in the window.
    expect(q).toContain('"statusKey":"completed"');
    expect(q).toContain('"endDate":{"gte":"2021-12"}');
    expect(q).toContain('"track_total_hits":true');
  });

  it("matches each person's trials under their OWN descriptors, once per trial", async () => {
    const search = vi.fn(async () => ({
      body: {
        hits: {
          hits: [
            hit({ piCwids: ["a", "b"] }),
            // The same trial again (two protocols, one NCT): once.
            hit({ trialId: "T1b", piCwids: ["a"] }),
            // Tagged only under b's topic: not a's.
            hit({
              trialId: "T2",
              nctNumber: "NCT00000002",
              meshDescriptorUi: ["D2"],
              piCwids: ["a", "b"],
            }),
            // A PI outside the pool, or with no known topic: nothing.
            hit({ trialId: "T3", nctNumber: "NCT00000003", piCwids: ["z", "c"] }),
          ],
        },
      },
    }));
    const uis = new Map([
      ["a", ["D1"]],
      ["b", ["D1", "D2"]],
      ["c", []],
    ]);
    const out = await loadTopicTrials(["a", "b", "c"], uis, search, now);
    expect(out!.get("a")!.map((t) => t.nctNumber)).toEqual(["NCT00000001"]);
    expect(out!.get("b")!.map((t) => t.nctNumber)).toEqual(["NCT00000001", "NCT00000002"]);
    // Unknown topic: no entry (unknown, not none).
    expect(out!.has("c")).toBe(false);
    expect(out!.get("a")![0]).toEqual({
      title: "An example trial",
      nctNumber: "NCT00000001",
      phase: "Phase 3",
      status: "Recruiting",
      startYear: 2024,
      sponsor: "Example Pharma",
    });
    // Only people with a known topic are asked about, under the union of their descriptors.
    const body = JSON.stringify(search.mock.calls[0]);
    expect(body).toContain('"piCwids":["a","b"]');
    expect(body).toContain('"meshDescriptorUi":["D1","D2"]');
  });

  it("leaves out a scholar who hides Clinical research, read live", async () => {
    read.fieldOverride.findMany.mockResolvedValueOnce([{ entityId: "a" }]);
    const search = vi.fn(async () => ({
      body: { hits: { total: { value: 1 }, hits: [hit({})] } },
    }));
    const out = await loadTopicTrials(
      ["a", "b"],
      new Map([
        ["a", ["D1"]],
        ["b", ["D1"]],
      ]),
      search,
      now,
    );
    expect(out!.has("a")).toBe(false);
    expect(out!.get("b")).toEqual([]);
    expect(JSON.stringify(search.mock.calls[0])).toContain('"piCwids":["b"]');
  });

  it("is unknown, not empty, when the page does not hold every hit", async () => {
    const search = vi.fn(async () => ({
      body: { hits: { total: { value: 1001 }, hits: [hit({})] } },
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await loadTopicTrials(["a"], new Map([["a", ["D1"]]]), search, now)).toBeNull();
    warn.mockRestore();
  });

  it("is unknown, not empty, when the index cannot be read", async () => {
    const search = vi.fn(async () => {
      throw new Error("down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await loadTopicTrials(["a"], new Map([["a", ["D1"]]]), search, now)).toBeNull();
    warn.mockRestore();
  });
});

describe("fitAnchorScore", () => {
  it("is the third best in a real-sized pool, the top in a small one, 0 for none", async () => {
    const { fitAnchorScore, FIT_ANCHOR_MIN_POOL } = await import("@/lib/api/matcha-contract");
    // Two outliers, then the pack: the pack is measured against the third, not the outliers.
    const pool = [0.31, 1, 0.26, 0.98, ...Array.from({ length: FIT_ANCHOR_MIN_POOL }, () => 0.1)];
    expect(fitAnchorScore(pool)).toBe(0.31);
    expect(fitAnchorScore([0.3, 0.9, 0.1])).toBe(0.9);
    expect(fitAnchorScore([])).toBe(0);
  });
});
