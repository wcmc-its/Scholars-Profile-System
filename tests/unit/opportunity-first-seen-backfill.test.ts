import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {}, disconnect: vi.fn() }));
import { firstSeenDates } from "@/scripts/backfills/2026-12-29-opportunity-first-seen";

it("takes the first copy that holds each grant, plain or gzipped, and skips missing days", async () => {
  const file = (...ids: string[]) =>
    Buffer.from(JSON.stringify(ids.map((opportunity_id) => ({ opportunity_id }))));
  const copies: Record<string, Uint8Array> = {
    "grants/v2026-06-29/opportunities.json": file("a"),
    "grants/v2026-07-01/opportunities.json": gzipSync(file("a", "b")),
  };
  const res = await firstSeenDates(async (k) => copies[k] ?? null, "2026-06-28", "2026-07-02");
  expect(res.copies).toBe(2);
  expect([...res.first]).toEqual([
    ["a", "2026-06-29"],
    ["b", "2026-07-01"],
  ]);
});
