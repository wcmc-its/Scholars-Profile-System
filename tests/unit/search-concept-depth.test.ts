import { describe, expect, it } from "vitest";
import { reorderByConceptDepth } from "@/lib/api/search";

const UI = "D010300";
const hit = (cwid: string, _score: number, tagged?: number) => ({
  _score,
  _source: { cwid, meshSubtreeCounts: tagged == null ? undefined : { [UI]: tagged } },
});
const order = (hs: Array<{ _source: { cwid: string } }>) => hs.map((h) => h._source.cwid);

describe("reorderByConceptDepth", () => {
  // The reported failure: a mention-only short profile on top of sustained tagged work.
  const pool = [hit("thin", 100, 3), hit("mention", 99), hit("deep", 90, 24), hit("deeper", 60, 42)];

  it("drops a 0-tagged high-BM25 hit below hits with sustained tagged work", () => {
    expect(order(reorderByConceptDepth(pool, UI, 1))).toEqual(["deep", "deeper", "thin", "mention"]);
  });

  it("is the identity when off (alpha 0) or no concept resolved", () => {
    expect(reorderByConceptDepth(pool, UI, 0)).toBe(pool);
    expect(reorderByConceptDepth(pool, "", 1)).toBe(pool);
  });

  it("keeps retrieval order on ties", () => {
    const tied = [hit("a", 10), hit("b", 10), hit("c", 10)];
    expect(order(reorderByConceptDepth(tied, UI, 1))).toEqual(["a", "b", "c"]);
  });
});
