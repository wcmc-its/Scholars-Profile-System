// @vitest-environment jsdom
/** What a new search clears on the page around it: filters, ticks, open rows, title and briefs.
 *  The search itself is `matcha-use-search.test.tsx`. Names and organizations are invented. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { MatchaPanel } from "@/components/edit/matcha-panel";

const concept = (term: string) => ({
  term,
  kind: "concept",
  members: [term],
  centrality: 0.8,
  weightFactor: 1,
});

const person = (n: number) => ({
  cwid: `p${n}`,
  name: `Person 0${n}`,
  profileSlug: `p${n}`,
  title: "Professor",
  department: n === 3 ? "Surgery" : "Medicine",
  mostRecentYear: n === 2 ? 2001 : new Date().getUTCFullYear(),
  fusedScore: 0,
  contributions: [{ term: "Sleep", rank: n }],
  technologyCount: 0,
  searchEvidence: [
    {
      term: "__match__",
      evidence: { kind: "publications", strength: "tagged", text: "1 of 10 tagged", count: 1 },
      pubCount: 10,
      keyPaper: { descriptorUis: ["D_x"], contentQuery: "__match__" },
    },
  ],
});

const SAVED = {
  id: "old",
  description: "an earlier request",
  title: "Earlier",
  engine: "spine",
  candidateCount: 3,
  submittedByName: "Officer One",
  createdAt: "2026-11-01T00:00:00.000Z",
  purpose: "press",
};

/** The server. `answer` overrides the next search's reply; `hold` keeps searches waiting. */
function stub() {
  const server = {
    answer: {} as Record<string, unknown>,
    people: [1, 2, 3],
    hold: false,
    patchOk: true,
    calls: [] as { url: string; method: string; body: Record<string, unknown> | null }[],
    of: (method: string, url = "/api/edit/matcha") =>
      server.calls.filter((c) => c.method === method && c.url === url),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : null;
      server.calls.push({ url, method, body });
      const json = (data: object, ok = true) => ({ ok, json: async () => data });
      if (url === "/api/edit/matcha/facts") return json({ facts: {} });
      if (url.startsWith("/api/edit/matcha/brief")) {
        return method === "GET"
          ? json({ ok: true, canEdit: true, briefs: [], records: {} })
          : json({}, false);
      }
      if (method === "GET") return json({ submissions: [SAVED], scope: "own" });
      if (method === "PATCH") return json({}, server.patchOk);
      if (server.hold) await new Promise(() => {});
      return json({
        concepts: [concept("Sleep"), ...((body.include as string[]) ?? []).map(concept)],
        candidates: server.people.map(person),
        culled: [{ term: "Aging" }, { term: "Diet" }],
        titleSummary: "sleep partners",
        requester: "Northlake Bio",
        submissionId: `sub-${server.of("POST").length}`,
        ...server.answer,
      });
    }),
  );
  return server;
}

const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

/** The older layout (no purposes), after one search. */
async function openOlder(props: Parameters<typeof MatchaPanel>[0] = {}) {
  render(<MatchaPanel matchaBrief {...props} />);
  fireEvent.change(screen.getByLabelText(/the ask/i), { target: { value: "sleep" } });
  click("Rank researchers");
  await screen.findByRole("button", { name: "Expand Person 01" });
}

/** The revised layout, after one search. */
async function openRevised() {
  const purposes = { available: ["general", "industry", "press"], opensOn: "general" };
  render(<MatchaPanel matchaBrief purposes={purposes as never} />);
  fireEvent.change(screen.getByLabelText("Request"), { target: { value: "sleep" } });
  click("Find researchers");
  await screen.findByRole("button", { name: /Open details for ?Person 01/ });
}

async function openSaved(item: string) {
  click(/^Recent searches/);
  fireEvent.click(await screen.findByRole("button", { name: "Actions for search: Earlier" }));
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("running the same text again closes what was open, drops the filters and reloads Recent", async () => {
  const server = stub();
  await openOlder();
  click("Expand Person 01");
  click("Show full text");
  click("Edit requester");
  fireEvent.click(screen.getByRole("checkbox", { name: /Medicine/ }));
  expect(screen.queryByText("Person 03")).toBeNull();
  const loads = server.of("GET").length;

  server.answer = { requesterOverride: "Harbor Row Labs", titleOverride: "Wave one" };
  click("Re-run match");
  await screen.findByText("Wave one");
  screen.getByRole("button", { name: "Expand Person 01" });
  screen.getByRole("button", { name: "Show full text" });
  expect(screen.queryByLabelText("Requester (who is asking)")).toBeNull();
  expect(slot("matcha-requester")!.textContent).toContain("Harbor Row Labs");
  screen.getByText("Person 03");
  expect(server.of("GET").length).toBe(loads + 1);
});

it.each([null, "Harbor Row Labs"])(
  "a different text drops the last requester at once (corrected to %s)",
  async (requesterOverride) => {
    const server = stub();
    server.answer = { requesterOverride, titleOverride: "Wave one" };
    await openOlder();
    expect(slot("matcha-requester")!.textContent).toContain(requesterOverride ?? "Northlake Bio");
    click("Show full text");
    server.hold = true;
    await openSaved("Open results");
    await waitFor(() => expect(slot("matcha-ask-quote")!.textContent).toBe("an earlier request"));
    expect(slot("matcha-requester")!.textContent).toBe("Add requester");
    screen.getByRole("button", { name: "Show full text" });
  },
);

it("a different text closes the requester box at once", async () => {
  const server = stub();
  server.answer = { titleOverride: "Wave one" };
  await openOlder();
  click("Edit requester");
  server.hold = true;
  await openSaved("Open results");
  await waitFor(() => expect(slot("matcha-ask-quote")!.textContent).toBe("an earlier request"));
  expect(screen.queryByLabelText("Requester (who is asking)")).toBeNull();
});

it("a funding opportunities search names its own requester and starts clamped", async () => {
  const server = stub();
  server.answer = { requesterOverride: "Harbor Row Labs" };
  await openOlder({ grantMatcha: true });
  click("Show full text");
  click("Edit paste");
  fireEvent.click(screen.getByTestId("matcha-target-grants"));
  server.answer = { candidates: [], requester: "Elm Fund" };
  click("Rank opportunities");
  await waitFor(() => expect(slot("matcha-ask")?.textContent).toBe("Elm Fund — sleep partners"));
  screen.getByRole("button", { name: "Show full text" });
});

it("matching an opportunity again folds its source text", async () => {
  const server = stub();
  render(<MatchaPanel initialDescription="sleep" autoRun eligibility={{} as never} />);
  fireEvent.click(await screen.findByRole("button", { name: /Show source text/ }));
  click("Match researchers again");
  await waitFor(() => expect(server.of("POST")).toHaveLength(2));
  await screen.findByRole("button", { name: /Show source text/ });
});

it("refreshing closes the open person, the year limit, the copy note and the failed-save message", async () => {
  const server = stub();
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => {} } });
  await openRevised();
  // A new text whose title could not be saved leaves the message up.
  server.patchOk = false;
  click("Edit request");
  const dialog = within(slot("matcha-request-edit")!);
  fireEvent.change(dialog.getByLabelText(/^Title/), { target: { value: "Mine" } });
  fireEvent.change(dialog.getByLabelText(/^Text/), { target: { value: "sleep more" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save and search again" }));
  await waitFor(() => expect(slot("matcha-request-edit-failed")).not.toBeNull());

  const since = () => slot("matcha-published-since") as HTMLSelectElement;
  fireEvent.change(since(), {
    target: { value: [...since().options].map((o) => o.value).find((v) => v !== "")! },
  });
  fireEvent.click(screen.getByLabelText("Select Person 01"));
  click("Copy list");
  await waitFor(() => expect(slot("matcha-copy-note")).not.toBeNull());
  click(/Open details for ?Person 01/);
  expect(slot("matcha-detail-panel")).not.toBeNull();

  click("Refresh");
  await waitFor(() => expect(server.of("POST")).toHaveLength(3));
  await screen.findByRole("button", { name: /Open details for ?Person 02/ });
  expect(since().value).toBe("");
  expect(slot("matcha-copy-note")).toBeNull();
  expect(slot("matcha-detail-panel")).toBeNull();
  expect(slot("matcha-request-edit-failed")).toBeNull();
});

it("a ticked person an added concept drops does not come back ticked", async () => {
  const server = stub();
  await openRevised();
  fireEvent.click(screen.getByLabelText("Select Person 01"));
  fireEvent.click(screen.getByLabelText("Select Person 02"));
  server.people = [1, 3];
  click("Add Aging to the search");
  await screen.findByLabelText("Aging centrality");
  expect(screen.queryByLabelText("Select Person 02")).toBeNull();
  server.people = [1, 2, 3];
  click("Add Diet to the search");
  const back = (await screen.findByLabelText("Select Person 02")) as HTMLInputElement;
  expect(back.checked).toBe(false);
  expect((screen.getByLabelText("Select Person 01") as HTMLInputElement).checked).toBe(true);
});

it("running a saved Press search again from another purpose drafts its write-ups", async () => {
  const server = stub();
  await openRevised();
  expect(server.of("POST", "/api/edit/matcha/brief")).toHaveLength(0);
  await openSaved("Run again");
  await waitFor(() => expect(server.of("POST", "/api/edit/matcha/brief")).toHaveLength(3));
});
