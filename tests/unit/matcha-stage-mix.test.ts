/**
 * Matcha General expertise: the stage mix of a person's papers (`loadStageMix`, `stageMixText`).
 * Mocks the index.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSearch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ db: { read: {} } }));
vi.mock("@/lib/search", () => ({
  PUBLICATIONS_INDEX: "scholars-publications",
  searchClient: () => ({ search: mockSearch }),
}));

import { loadStageMix, stageMixQuery } from "@/lib/api/matcha-translational-record";
import { stageMixText } from "@/lib/edit/matcha-person-facts";

describe("stageMixText", () => {
  it("says mostly one stage at 60% or more, with the share covered", () => {
    expect(stageMixText({ papers: 180, staged: 120, byStage: { T0: 94, T1: 26 } })).toBe(
      "Mostly basic research (78%), from the 120 of 180 papers with a stage",
    );
  });

  it("names the two largest stages when none is 60%", () => {
    expect(stageMixText({ papers: 40, staged: 20, byStage: { T0: 6, T2: 9, "T3-4": 5 } })).toBe(
      "Clinical efficacy (45%) and basic research (30%), from the 20 of 40 papers with a stage",
    );
  });

  it("says nothing under five staged papers, or when unknown", () => {
    expect(stageMixText({ papers: 30, staged: 4, byStage: { T0: 4 } })).toBeNull();
    expect(stageMixText(undefined)).toBeNull();
  });
});

describe("loadStageMix", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads one query for the pool and keeps only the shown stages", async () => {
    mockSearch.mockResolvedValue({
      body: {
        aggregations: {
          byCwid: {
            buckets: [
              {
                key: "aaa1001",
                doc_count: 50,
                stages: {
                  buckets: [
                    { key: "T0", doc_count: 20 },
                    { key: "T2", doc_count: 5 },
                    { key: "NA", doc_count: 3 },
                  ],
                },
              },
            ],
          },
        },
      },
    });
    const out = await loadStageMix(["aaa1001", "bbb2002", "aaa1001"]);
    expect(mockSearch).toHaveBeenCalledExactlyOnceWith(
      stageMixQuery(["aaa1001", "bbb2002"]),
      expect.anything(),
    );
    expect(out?.get("aaa1001")).toEqual({ papers: 50, staged: 25, byStage: { T0: 20, T2: 5 } });
    expect(out?.get("bbb2002")).toEqual({ papers: 0, staged: 0, byStage: {} });
  });

  it("index down: unknown, not zero", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSearch.mockRejectedValue(new Error("index down"));
    expect(await loadStageMix(["aaa1001"])).toBeNull();
    warn.mockRestore();
  });
});
