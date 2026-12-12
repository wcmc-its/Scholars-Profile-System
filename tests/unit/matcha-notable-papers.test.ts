/**
 * Matcha's notable papers on a search's topic (`loadNotablePapers`): the profile's Selected
 * highlights ranking over the person's on-topic papers, with the profile row's "Cited in" line as
 * text (`citedInText`). Mocks the DB and the index. Names and numbers are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { read } = vi.hoisted(() => ({ read: { publication: { findMany: vi.fn() } } }));
vi.mock("@/lib/db", () => ({ db: { read } }));
vi.mock("@/lib/search", () => ({
  PUBLICATIONS_INDEX: "scholars-publications",
  searchClient: () => ({ search: vi.fn() }),
}));

import {
  citedInText,
  loadNotablePapers,
  notablePapersQuery,
} from "@/lib/api/matcha-translational-record";

const NOW = new Date("2026-12-01T00:00:00Z");
const hit = (
  pmid: string,
  impact: number,
  role: string,
  added = "2023-01-15",
  type = "Academic Article",
) => ({
  _source: {
    pmid,
    title: `Paper ${pmid}`,
    journal: "Example Journal",
    year: Number(added.slice(0, 4)),
    publicationType: type,
    dateAddedToEntrez: added,
    impactScore: impact,
    wcmAuthors: [
      { cwid: "other01", role: "first" },
      { cwid: "aaa1001", role },
    ],
  },
});
const search = (hits: unknown[]) => vi.fn(async () => ({ body: { hits: { hits } } }));
const row = (pmid: string, over: Partial<Record<string, unknown>> = {}) => ({
  pmid,
  citationCount: 40,
  authorityBodies: null,
  guidelineCount: 0,
  reviewCount: 0,
  trialCount: 0,
  ...over,
});

beforeEach(() => {
  vi.stubEnv("POLICY_CITATION_BADGES", "on");
  vi.stubEnv("TRIAL_CITATIONS_MODAL", "on");
  read.publication.findMany.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("notablePapersQuery", () => {
  it("reads one person's scored papers under the topic, highest Impact first", () => {
    const q = notablePapersQuery("aaa1001", ["D000001"]) as {
      body: { query: { bool: { filter: object[] } }; sort: object[] };
    };
    expect(q.body.query.bool.filter).toEqual([
      { term: { wcmAuthorCwids: "aaa1001" } },
      { terms: { meshDescriptorUi: ["D000001"] } },
      { exists: { field: "impactScore" } },
    ]);
    expect(q.body.sort).toEqual([{ impactScore: { order: "desc" } }]);
  });
});

describe("loadNotablePapers", () => {
  it("ranks first- and senior-author papers as the profile does, top three, with the person's role", async () => {
    read.publication.findMany.mockImplementation(
      async ({ where }: { where: { pmid: { in: string[] } } }) =>
        where.pmid.in.map((p) => row(p, p === "2" ? { guidelineCount: 2, reviewCount: 1 } : {})),
    );
    const out = await loadNotablePapers(
      "aaa1001",
      ["D000001"],
      search([
        hit("1", 90, "middle"), // middle author: never a highlight
        hit("2", 80, "last"),
        hit("3", 70, "first"),
        hit("4", 95, "last", "2026-10-01"), // under six months old
        hit("5", 60, "sole"),
        hit("6", 50, "first"),
        hit("7", 85, "first", "2023-01-15", "Letter"), // a letter weighs 0
      ]),
      NOW,
    );
    expect(out!.map((p) => [p.pmid, p.role])).toEqual([
      ["2", "senior author"],
      ["3", "first author"],
      ["5", "sole author"],
    ]);
    expect(out![0].citedIn).toBe(
      "Cited in 2 clinical guidelines · 1 systematic review · 40 citations",
    );
    expect(out![1].citedIn).toBe("40 citations");
  });

  it("is unknown with no topic or a failed read, and empty when nothing qualifies", async () => {
    expect(await loadNotablePapers("aaa1001", [], search([]), NOW)).toBeUndefined();
    const failing = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(await loadNotablePapers("aaa1001", ["D000001"], failing, NOW)).toBeUndefined();
    expect(
      await loadNotablePapers("aaa1001", ["D000001"], search([hit("1", 90, "middle")]), NOW),
    ).toEqual([]);
    read.publication.findMany.mockRejectedValue(new Error("db down"));
    expect(
      await loadNotablePapers("aaa1001", ["D000001"], search([hit("2", 80, "last")]), NOW),
    ).toBeUndefined();
  });
});

describe("citedInText", () => {
  it("follows the profile row: authorities, guidelines, trials, reviews, then citations", () => {
    expect(
      citedInText(
        row("1", {
          authorityBodies: [{ body: "WHO", count: 2 }],
          guidelineCount: 1,
          trialCount: 3,
          reviewCount: 2,
          citationCount: 1,
        }),
      ),
    ).toBe(
      "Cited in 2 WHO guidelines · 1 clinical guideline · 3 clinical trials · 2 systematic reviews · 2 citations",
    );
    expect(citedInText(row("1", { citationCount: 0 }))).toBeNull();
  });

  it("shows only the citations while the profile's switches are off", () => {
    vi.stubEnv("POLICY_CITATION_BADGES", "off");
    expect(citedInText(row("1", { guidelineCount: 2 }))).toBe("40 citations");
    vi.stubEnv("POLICY_CITATION_BADGES", "on");
    vi.stubEnv("TRIAL_CITATIONS_MODAL", "off");
    expect(citedInText(row("1", { trialCount: 2 }))).toBe("40 citations");
  });
});
