// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useSearch } from "@/components/edit/matcha/use-search";
import type { MatchaPurposeAccess } from "@/lib/edit/matcha-purposes";

const concept = (term: string, centrality = 1, members = [term]) => ({
  term,
  kind: "concept",
  centrality,
  weightFactor: 1,
  members,
});

const ANSWER = {
  candidates: [{ cwid: "abc1001" }],
  concepts: [concept("Sleep"), concept("Aging")],
  culled: [{ term: "Memory" }, { term: " sleep " }],
  emergingWork: { marker: "emerging" },
  preferences: [{ label: "Early career" }],
  titleSummary: "Sleep and aging",
  requester: "Harbor Labs",
  asOf: "2027-01-01T00:00:00Z",
  submissionId: "s1",
};

type Reply = { ok?: boolean; status?: number; body?: unknown } | Error;

/** The hook, with every request recorded. `reply` is what the next request answers; a promise holds
 *  the search in flight until it resolves. */
function open(props: Partial<Parameters<typeof useSearch>[0]> = {}) {
  const sent: Record<string, unknown>[] = [];
  const server: { reply: Reply | Promise<Reply> } = { reply: { body: ANSWER } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      const r = await server.reply;
      if (r instanceof Error) throw r;
      return { ok: r.ok ?? true, status: r.status ?? 200, json: async () => r.body };
    }),
  );
  const calls = {
    setPurpose: vi.fn(),
    guardUnsaved: vi.fn((action: () => void) => action()),
    onStart: vi.fn(),
    onNewText: vi.fn(),
    onGrants: vi.fn(),
    onPeople: vi.fn(),
  };
  const { result } = renderHook(() =>
    useSearch({
      purpose: "industry",
      purposes: undefined,
      eligibilitySignals: false,
      matchaBrief: true,
      revised: true,
      ...calls,
      ...props,
    }),
  );
  return { result, sent, server, ...calls };
}

const access = (...available: string[]) => ({ available }) as unknown as MatchaPurposeAccess;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("holds what a people search answered and hands the same answer back", async () => {
  const { result, sent, onStart, onNewText, onPeople, onGrants } = open();
  const answer = await act(() => result.current.runSearch("sleep study"));
  expect(sent).toEqual([{ description: "sleep study", include: [], target: "people" }]);
  expect(result.current).toMatchObject({
    status: { kind: "ok" },
    pending: false,
    editing: false,
    candidates: ANSWER.candidates,
    concepts: ANSWER.concepts,
    emerging: ANSWER.emergingWork,
    titleSummary: "Sleep and aging",
    asOf: ANSWER.asOf,
    preferences: ANSWER.preferences,
    matchedText: "sleep study",
    runId: 1,
    submissionId: "s1",
  });
  expect([...result.current.activePrefs]).toEqual(["Early career"]);
  // A term already searched is not offered again.
  expect(result.current.culledVisible).toEqual([{ term: "Memory" }]);
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(onNewText).toHaveBeenCalledTimes(1);
  expect(onGrants).not.toHaveBeenCalled();
  expect(onPeople).toHaveBeenCalledWith(ANSWER, {
    purpose: "industry",
    keepTicks: false,
    finished: true,
  });
  expect(answer).toEqual({
    submissionId: "s1",
    concepts: ANSWER.concepts,
    preferences: ANSWER.preferences,
    titleSummary: "Sleep and aging",
    requester: "Harbor Labs",
    titleOverride: null,
    requesterOverride: null,
  });
});

it("drops the last answer as soon as different text is sent, and ignores a second search meanwhile", async () => {
  const { result, sent, server, onNewText } = open();
  await act(() => result.current.runSearch("first"));
  await act(async () => result.current.addCulled("Memory"));
  let release!: (r: Reply) => void;
  server.reply = new Promise<Reply>((r) => (release = r));
  let running!: Promise<unknown>;
  act(() => {
    running = result.current.runSearch("second");
  });
  expect(result.current).toMatchObject({
    pending: true,
    matchedText: "second",
    concepts: [],
    culledVisible: [],
    included: [],
    emerging: undefined,
    titleSummary: undefined,
    asOf: undefined,
    preferences: [],
  });
  expect(result.current.activePrefs.size).toBe(0);
  expect(await act(() => result.current.runSearch("third"))).toBeNull();
  act(() => result.current.addCulled("Memory"));
  expect(sent).toHaveLength(3);
  await act(async () => {
    release({ body: ANSWER });
    await running;
  });
  expect(onNewText).toHaveBeenCalledTimes(2);
  expect(result.current.runId).toBe(3);
});

it("keeps the answer on screen while the same text runs again, and sends nothing for blank text", async () => {
  const { result, sent, server, onNewText, onStart } = open();
  await act(() => result.current.runSearch("first"));
  let release!: (r: Reply) => void;
  server.reply = new Promise<Reply>((r) => (release = r));
  let running!: Promise<unknown>;
  act(() => {
    running = result.current.runSearch("first", { fresh: true });
  });
  expect(result.current.concepts).toEqual(ANSWER.concepts);
  await act(async () => {
    release({ body: ANSWER });
    await running;
  });
  expect(sent[1]).toMatchObject({ fresh: true });
  expect(onNewText).toHaveBeenCalledTimes(1);
  await act(() => result.current.runSearch("  "));
  expect(onStart).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(2);
});

it("adds a concept by running again, with the earlier additions and the slider positions", async () => {
  const { result, sent, server, guardUnsaved, onPeople } = open();
  await act(() => result.current.runSearch("first"));
  act(() => result.current.setCentrality("Sleep", 0.25));
  server.reply = { body: { ...ANSWER, concepts: [...ANSWER.concepts, concept("Memory")] } };
  await act(async () => result.current.addCulled("Memory"));
  expect(guardUnsaved).toHaveBeenCalledTimes(1);
  expect(sent[1]).toMatchObject({ description: "first", include: ["Memory"] });
  expect(result.current.concepts.map((c) => c.centrality)).toEqual([0.25, 1, 1]);
  expect(onPeople.mock.calls[1][1]).toMatchObject({ keepTicks: true });
  await act(async () => result.current.addCulled("Stress"));
  expect(sent[2]).toMatchObject({ include: ["Memory", "Stress"] });
  // A search that is not an addition starts over.
  await act(() => result.current.runSearch("first"));
  expect(result.current.included).toEqual([]);
});

it("on the older layout an added concept returns the sliders and ticks to their defaults", async () => {
  const { result, onPeople } = open({ revised: false });
  await act(() => result.current.runSearch("first"));
  act(() => result.current.setCentrality("Sleep", 0.25));
  await act(async () => result.current.addCulled("Memory"));
  expect(result.current.concepts[0].centrality).toBe(1);
  expect(onPeople.mock.calls[1][1]).toMatchObject({ keepTicks: false });
});

it("reaches the cap by counting the terms merged into each concept", async () => {
  const { result, server } = open();
  const merged = (n: number) => concept("Sleep", 1, Array.from({ length: n }, (_, i) => `t${i}`));
  server.reply = { body: { ...ANSWER, concepts: [merged(11)] } };
  await act(() => result.current.runSearch("a"));
  expect(result.current.atCap).toBe(false);
  server.reply = { body: { ...ANSWER, concepts: [merged(12)] } };
  await act(() => result.current.runSearch("b"));
  expect(result.current.atCap).toBe(true);
});

it("opens a saved search under its own purpose only when this sign-in may use it", async () => {
  const { result, sent, setPurpose, onPeople } = open({ purposes: access("industry", "press") });
  await act(() => result.current.runSearch("a", { purpose: "press" }));
  expect(setPurpose).toHaveBeenCalledWith("press");
  expect(sent[0]).toMatchObject({ purpose: "press" });
  expect(onPeople.mock.calls[0][1]).toMatchObject({ purpose: "press", finished: false });
  await act(() => result.current.runSearch("a", { purpose: "press", fresh: true }));
  expect(onPeople.mock.calls[1][1]).toMatchObject({ finished: true });
  setPurpose.mockClear();
  await act(() => result.current.runSearch("a", { purpose: "technical" }));
  expect(setPurpose).not.toHaveBeenCalled();
  expect(sent[2]).toMatchObject({ purpose: "industry" });
});

it("searches funding opportunities, leaving no people, preferences or saved search behind", async () => {
  const { result, sent, server, onGrants, onPeople } = open({ eligibilitySignals: true });
  await act(() => result.current.runSearch("first"));
  await act(async () => result.current.addCulled("Memory"));
  act(() => {
    result.current.setTarget("grants");
    result.current.setEditing(true);
  });
  const grants = [{ opportunityId: "g1", fusedScore: 1 }];
  server.reply = {
    body: {
      candidates: grants,
      concepts: [concept("Stress")],
      culled: [{ term: "Diet" }],
      titleSummary: "Grants",
      requester: "Northlake",
    },
  };
  expect(await act(() => result.current.runSearch("first"))).toBeNull();
  expect(sent[2]).toMatchObject({ target: "grants", eligibilitySignals: true });
  expect(result.current).toMatchObject({
    status: { kind: "ok" },
    grantCandidates: grants,
    editing: false,
    candidates: [],
    concepts: [concept("Stress")],
    culledVisible: [{ term: "Diet" }],
    included: [],
    emerging: undefined,
    titleSummary: "Grants",
    asOf: undefined,
    preferences: [],
    runId: 3,
    submissionId: null,
  });
  expect(result.current.activePrefs.size).toBe(0);
  expect(onGrants).toHaveBeenCalledWith("Northlake");
  expect(onPeople).toHaveBeenCalledTimes(2);
  act(() => result.current.setTarget("people"));
  server.reply = { body: ANSWER };
  await act(() => result.current.runSearch("first"));
  expect(result.current.grantCandidates).toEqual([]);
});

it("says what failed: no access, a refused search, or no connection", async () => {
  const { result, server, onPeople } = open();
  const message = () =>
    result.current.status.kind === "error" ? result.current.status.message : null;
  server.reply = { ok: false, status: 403 };
  expect(await act(() => result.current.runSearch("a"))).toBeNull();
  expect(message()).toBe("You don't have access to Matcha.");
  server.reply = { ok: false, status: 500 };
  await act(() => result.current.runSearch("a"));
  expect(message()).toBe("Couldn't rank researchers. Please try again.");
  act(() => result.current.setTarget("grants"));
  server.reply = new Error("offline");
  await act(() => result.current.runSearch("a"));
  expect(message()).toBe("Couldn't rank opportunities. Please try again.");
  expect(onPeople).not.toHaveBeenCalled();
});
