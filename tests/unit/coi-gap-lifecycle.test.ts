/**
 * Tests for lib/coi-gap/lifecycle.ts — the daily ETL's reconcile rules that make
 * COI-gap candidates incremental, disavow-able, and self-healing.
 */
import { describe, expect, it } from "vitest";
import type { GapCandidate } from "@/lib/coi-gap/pipeline";
import {
  isResolvedByDisclosure,
  openedAtFor,
  reconcileCandidates,
  toFreshGap,
  type ExistingGap,
  type FreshGap,
} from "@/lib/coi-gap/lifecycle";

function fresh(pmid: string, entity: string, tier: "High" | "Medium" = "High"): FreshGap {
  return {
    pmid,
    normalizedEntity: entity,
    entity: entity,
    tier,
    attribution: "scholar",
    entityScore: 0.9,
    category: "personal",
    sourceSentence: `... ${entity} ...`,
    subjectType: "self",
    subjectMention: "Dr Smith",
    canonicalEntity: null,
    nearestDisclosedEntity: null,
    nearestDisclosedScore: null,
  };
}
function existing(pmid: string, entity: string, status: ExistingGap["status"]): ExistingGap {
  return { pmid, normalizedEntity: entity, status };
}

describe("reconcileCandidates", () => {
  it("inserts a brand-new gap as status 'new'", () => {
    const r = reconcileCandidates([], [fresh("1", "pfizer")]);
    expect(r.upserts).toHaveLength(1);
    expect(r.upserts[0]).toMatchObject({ status: "new", isNew: true, pmid: "1" });
    expect(r.resolve).toHaveLength(0);
  });

  it("keeps a dismissed (disavowed) gap dismissed — never re-nags", () => {
    const r = reconcileCandidates([existing("1", "pfizer", "dismissed")], [fresh("1", "pfizer")]);
    expect(r.upserts).toHaveLength(1);
    expect(r.upserts[0]).toMatchObject({ status: "dismissed", isNew: false });
    expect(r.resolve).toHaveLength(0);
  });

  it("preserves an 'acknowledged' status across runs", () => {
    const r = reconcileCandidates([existing("1", "pfizer", "acknowledged")], [fresh("1", "pfizer")]);
    expect(r.upserts[0].status).toBe("acknowledged");
    expect(r.upserts[0].isNew).toBe(false);
  });

  it("resolves a gap that disappeared (no disclosure context, so cause = other)", () => {
    const r = reconcileCandidates([existing("1", "pfizer", "new")], []);
    expect(r.upserts).toHaveLength(0);
    expect(r.resolve).toEqual([{ pmid: "1", normalizedEntity: "pfizer", resolvedByDisclosure: false }]);
  });

  it("does NOT resolve a dismissed gap that disappeared (leaves it dismissed)", () => {
    const r = reconcileCandidates([existing("1", "pfizer", "dismissed")], []);
    expect(r.upserts).toHaveLength(0);
    expect(r.resolve).toHaveLength(0);
  });

  it("reopens a previously-resolved gap that reappears", () => {
    const r = reconcileCandidates([existing("1", "pfizer", "resolved")], [fresh("1", "pfizer")]);
    expect(r.upserts[0]).toMatchObject({ status: "new", isNew: false });
  });

  it("handles a mixed batch: add one, keep dismissed, resolve a stale, reopen", () => {
    const ex = [
      existing("1", "pfizer", "dismissed"), // still present → stays dismissed
      existing("2", "merck", "new"), // gone → resolved
      existing("3", "gilead", "resolved"), // reappears → reopened to new
    ];
    const fr = [fresh("1", "pfizer"), fresh("3", "gilead"), fresh("4", "novartis")];
    const r = reconcileCandidates(ex, fr);

    const byEntity = Object.fromEntries(r.upserts.map((u) => [u.normalizedEntity, u]));
    expect(byEntity["pfizer"].status).toBe("dismissed");
    expect(byEntity["gilead"].status).toBe("new");
    expect(byEntity["novartis"]).toMatchObject({ status: "new", isNew: true });
    expect(r.resolve).toEqual([{ pmid: "2", normalizedEntity: "merck", resolvedByDisclosure: false }]);
  });
});

// Synthetic entities only (public repo): no real companies.
describe("opened_at (openedAtFor)", () => {
  const now = new Date("2026-12-01T12:00:00Z");

  it("stamps opened_at on a brand-new gap", () => {
    const r = reconcileCandidates([], [fresh("1", "acmeco")]);
    expect(r.upserts[0]).toMatchObject({ isNew: true, reopened: false });
    expect(openedAtFor(r.upserts[0], now)).toEqual(now);
  });

  it("resets opened_at when a resolved gap reopens to new", () => {
    const r = reconcileCandidates([existing("1", "acmeco", "resolved")], [fresh("1", "acmeco")]);
    expect(r.upserts[0]).toMatchObject({ status: "new", isNew: false, reopened: true });
    expect(openedAtFor(r.upserts[0], now)).toEqual(now);
  });

  it("leaves opened_at alone for a gap that stays new, acknowledged or dismissed", () => {
    for (const status of ["new", "acknowledged", "dismissed"] as const) {
      const r = reconcileCandidates([existing("1", "acmeco", status)], [fresh("1", "acmeco")]);
      expect(r.upserts[0].reopened).toBe(false);
      expect(openedAtFor(r.upserts[0], now)).toBeUndefined();
    }
  });
});

describe("resolved_by_disclosure", () => {
  const withEntity = (entity: string, status: ExistingGap["status"] = "new"): ExistingGap => ({
    pmid: "1",
    normalizedEntity: entity.toLowerCase(),
    entity,
    status,
  });

  it("is true when the vanished gap's entity now matches a disclosure", () => {
    const r = reconcileCandidates([withEntity("Zentrova Therapeutics")], [], {
      disclosed: ["Zentrova Therapeutics Inc."],
    });
    expect(r.resolve).toEqual([{ pmid: "1", normalizedEntity: "zentrova therapeutics", resolvedByDisclosure: true }]);
  });

  it("is false when the gap vanished but nothing matching was disclosed", () => {
    const r = reconcileCandidates([withEntity("Zentrova Therapeutics", "acknowledged")], [], {
      disclosed: ["Quillmark Devices"],
    });
    expect(r.resolve[0].resolvedByDisclosure).toBe(false);
  });

  it("is false when no disclosure context is passed", () => {
    const r = reconcileCandidates([withEntity("Zentrova Therapeutics")], []);
    expect(r.resolve[0].resolvedByDisclosure).toBe(false);
  });

  it("counts a canonical-name match as disclosed", () => {
    const canonicalize = (s: string) => (/zentrova|halvex/i.test(s) ? "ZentrovaGroup" : null);
    expect(isResolvedByDisclosure("Halvex Bio", { disclosed: ["Zentrova Therapeutics"], canonicalize })).toBe(true);
    expect(isResolvedByDisclosure("Halvex Bio", { disclosed: ["Zentrova Therapeutics"] })).toBe(false);
  });

  it("uses the near-disclosed threshold (0.6 by default, overridable)", () => {
    // Token overlap 1 of 2 → containment 0.5 * 0.95 = 0.475, below 0.6.
    expect(isResolvedByDisclosure("Zentrova Labs", { disclosed: ["Zentrova Robotics"] })).toBe(false);
    expect(
      isResolvedByDisclosure("Zentrova Labs", { disclosed: ["Zentrova Robotics"], nearDisclosedThreshold: 0.4 }),
    ).toBe(true);
  });

  it("is false with an empty disclosed set", () => {
    expect(isResolvedByDisclosure("Zentrova Therapeutics", { disclosed: [] })).toBe(false);
  });
});

describe("toFreshGap (persistence mapping)", () => {
  function cand(over: Partial<GapCandidate> = {}): GapCandidate & { tier: "High" | "Medium" } {
    return {
      entity: "Zentrova Therapeutics Inc.",
      normalized: "zentrova therapeutics",
      tier: "High",
      attribution: "scholar",
      entityScore: 0.9,
      category: "personal",
      sourceSentence: "Dr Smith consults for Zentrova Therapeutics Inc.",
      subjectType: "self",
      subjectMention: "Dr Smith",
      canonicalEntity: null,
      nearestDisclosed: "",
      nearestScore: 0,
      ...over,
    } as GapCandidate & { tier: "High" | "Medium" };
  }

  it("keeps the nearest disclosed entity and its score when something matched", () => {
    const g = toFreshGap("123", cand({ nearestDisclosed: "Zentrova Robotics", nearestScore: 0.42 }));
    expect(g).toMatchObject({ pmid: "123", nearestDisclosedEntity: "Zentrova Robotics", nearestDisclosedScore: 0.42 });
  });

  it("stores both as null when nothing matched (\"\" / 0)", () => {
    const g = toFreshGap("123", cand());
    expect(g.nearestDisclosedEntity).toBeNull();
    expect(g.nearestDisclosedScore).toBeNull();
  });

  it("passes canonicalEntity and the core fields through", () => {
    const g = toFreshGap("123", cand({ canonicalEntity: "Zentrova" }));
    expect(g).toMatchObject({
      canonicalEntity: "Zentrova",
      normalizedEntity: "zentrova therapeutics",
      entity: "Zentrova Therapeutics Inc.",
      tier: "High",
      subjectType: "self",
      subjectMention: "Dr Smith",
    });
  });
});
