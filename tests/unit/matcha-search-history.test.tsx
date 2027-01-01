// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useSearchHistory } from "@/components/edit/matcha/use-search-history";

const row = (id: string, description: string) => ({
  id,
  description,
  title: `Title ${id}`,
  engine: "spine",
  candidateCount: 3,
  submittedByName: "Officer One",
  createdAt: "2026-11-01T00:00:00.000Z",
});
const ROWS = [row("s1", "heat waves"), row("s2", "sleep"), row("s3", "asthma")];

async function load(matchedText = "") {
  const server = { ok: true };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: server.ok,
      json: async () => (server.ok ? { submissions: ROWS, scope: "own" } : { ok: false }),
    })),
  );
  const { result } = renderHook(() => useSearchHistory({ matchedText }));
  await waitFor(() => expect(result.current.history).toHaveLength(3));
  return { result, server };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps a search listed when the server refuses to delete it", async () => {
  const { result, server } = await load();
  server.ok = false;
  await act(() => result.current.deleteSubmission("s1"));
  expect(result.current.history).toHaveLength(3);
  server.ok = true;
  await act(() => result.current.deleteSubmission("s1"));
  expect(result.current.history.map((h) => h.id)).toEqual(["s2", "s3"]);
});

it("keeps the list when a reload fails", async () => {
  const { result, server } = await load();
  server.ok = false;
  await act(() => result.current.loadHistory());
  expect(result.current.history).toHaveLength(3);
});

it("relabels the entry by its id, and the one holding the searched text", async () => {
  const { result } = await load("sleep");
  act(() => result.current.relabelHistory("s1", "New title"));
  expect(result.current.history.map((h) => h.title)).toEqual([
    "New title",
    "New title",
    "Title s3",
  ]);
});

it("closing the drawer also closes its row menu and delete prompt", async () => {
  const { result } = await load();
  act(() => {
    result.current.setDrawerOpen(true);
    result.current.setRecentMenuFor("s1");
    result.current.setRecentConfirmFor("s2");
  });
  act(() => result.current.closeRecentDrawer());
  expect(result.current.drawerOpen).toBe(false);
  expect(result.current.recentMenuFor).toBeNull();
  expect(result.current.recentConfirmFor).toBeNull();
});
