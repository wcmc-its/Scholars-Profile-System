/**
 * The revised Matcha results page (request strip, rail, toolbar, selection bar, compact list,
 * detail panel). It is on wherever the purpose picker is; names and organizations are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { MatchaPanel } from "@/components/edit/matcha-panel";
import type { MatchaCandidate, MatchaConcept } from "@/lib/api/matcha-contract";

const concept = (term: string, centrality: number): MatchaConcept => ({
  term,
  kind: "concept",
  members: [term],
  centrality,
  weightFactor: 1.0,
});
const CONCEPTS = [concept("Immuno-oncology", 0.9), concept("Cancer Metabolism", 0.8)];

function pool(n: number): MatchaCandidate[] {
  return Array.from({ length: n }, (_, i) => {
    const rank = i + 1;
    return {
      cwid: `p${rank}`,
      name: `Person ${String(rank).padStart(2, "0")}`,
      profileSlug: `slug-p${rank}`,
      title: "Professor",
      department: "Medicine",
      fusedScore: 0,
      contributions: [
        { term: "Immuno-oncology", rank },
        { term: "Cancer Metabolism", rank },
      ],
      technologyCount: 0,
      searchEvidence: [
        {
          term: "__match__",
          evidence: { kind: "publications", strength: "tagged", text: "1 of 10 tagged", count: 1 },
          pubCount: 10,
          keyPaper: { descriptorUis: ["D_x"], contentQuery: "__match__" },
        },
      ],
    } as MatchaCandidate;
  });
}

const savedBrief = (cwid: string, note: string | null = null) => ({
  cwid,
  generated: { why: `Why ${cwid}. More.`, angle: `Angle ${cwid}.`, topics: [], removedCount: 0 },
  edited: null,
  note,
  model: "m",
  draftedAt: "2026-10-03T12:00:00.000Z",
  updatedAt: "2026-10-03T12:00:00.000Z",
});
const RECORDS = {
  funding: [],
  translation: [],
  secondaryAppointments: [],
  centers: [],
  methods: [],
  trialCount: 0,
};

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const PURPOSES = { available: ["general", "industry"], opensOn: "industry" } as const;
const REQUEST = "Northlake Bio wants Immuno-oncology and cancer metabolism partners.";

function stub(opts: { saved?: ReturnType<typeof savedBrief>[]; n?: number } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ url, method, body });
      const json = (data: unknown) => ({ ok: true, json: async () => data });
      if (url.startsWith("/api/edit/matcha/brief")) {
        const saved = opts.saved ?? [];
        return json({
          ok: true,
          canEdit: true,
          briefs: saved,
          records: Object.fromEntries(saved.map((b) => [b.cwid, RECORDS])),
        });
      }
      if (method === "GET") return json({ ok: true, submissions: [], scope: "own" });
      if (method === "PATCH") {
        return json({
          ok: true,
          title: "saved",
          titleOverride: (body?.title as string) || null,
          requesterOverride: (body?.requester as string) || null,
        });
      }
      // The search. A re-run that includes a concept comes back with it, at the default weights.
      const include = (body?.include as string[] | undefined) ?? [];
      return json({
        ok: true,
        concepts: [...CONCEPTS, ...include.map((t) => concept(t, 0.5))],
        candidates: pool(opts.n ?? 12),
        submissionId: "sub-1",
        titleOverride: null,
        titleSummary: "immune metabolism partners",
        requester: "Northlake Bio",
        culled: include.length > 0 ? [] : [{ term: "Ferroptosis", kind: "concept" }],
      });
    }),
  );
  return calls;
}

async function open(purposes: { available: readonly string[]; opensOn: string } = PURPOSES) {
  render(<MatchaPanel matchaBrief purposes={purposes as never} />);
  fireEvent.change(screen.getByLabelText("Request"), { target: { value: REQUEST } });
  fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
  await screen.findByRole("button", { name: "Open details for Person 01" });
}
const slot = (name: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const searches = (calls: Call[]) =>
  calls.filter((c) => c.url === "/api/edit/matcha" && c.method === "POST");

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Matcha revised results page", () => {
  it("shows the request collapsed, and opens the original text on demand", async () => {
    stub();
    await open();
    const strip = slot("matcha-request-strip")!;
    expect(slot("matcha-requester", strip)!.textContent).toContain("Northlake Bio");
    expect(slot("matcha-request-original", strip)).toBeNull();
    const toggle = within(strip).getByRole("button", { name: "Show original text" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(slot("matcha-ask-quote", strip)!.textContent).toContain("cancer metabolism partners");
    expect(slot("matcha-request-legend", strip)).not.toBeNull();
    fireEvent.click(within(strip).getByRole("button", { name: "Hide original text" }));
    expect(slot("matcha-request-original", strip)).toBeNull();
  });

  it("Edit request saves the requester, then the title, and never searches", async () => {
    const calls = stub();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    fireEvent.change(within(dialog).getByLabelText("Requester"), {
      target: { value: "Harbor Row Labs" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Title/), {
      target: { value: "Metabolism partners" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(slot("matcha-request-edit", document.body)).toBeNull());
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches.map((c) => c.body)).toEqual([
      { submissionId: "sub-1", requester: "Harbor Row Labs" },
      { submissionId: "sub-1", title: "Metabolism partners" },
    ]);
    expect(searches(calls)).toHaveLength(1);
    expect(slot("matcha-requester")!.textContent).toContain("Harbor Row Labs");
  });

  it("opens a person's details from the row and marks that row", async () => {
    stub();
    await open();
    expect(slot("matcha-detail-panel")).toBeNull();
    const row = screen.getByRole("button", { name: "Open details for Person 02" });
    fireEvent.click(row);

    const panel = slot("matcha-detail-panel")!;
    within(panel).getByRole("heading", { name: "Person 02" });
    expect(slot("matcha-detail-facts", panel)!.textContent).toContain("rank 2 of 12 shown");
    const link = within(panel).getByRole("link", { name: /Open profile/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(row.closest("li")!.getAttribute("data-selected")).toBe("true");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(document.querySelectorAll('li[data-selected="true"]')).toHaveLength(1);

    // One person at a time: another row replaces the content; Close empties the panel.
    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 03" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 03" });
    expect(row.closest("li")!.getAttribute("data-selected")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close details" }));
    expect(slot("matcha-detail-panel")).toBeNull();
  });

  it("shows the selection bar only while rows are ticked", async () => {
    stub();
    await open();
    expect(screen.queryByRole("region", { name: "Selection" })).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Person 01"));
    fireEvent.click(screen.getByLabelText("Select Person 04"));

    const bar = screen.getByRole("region", { name: "Selection" });
    expect(bar.textContent).toContain("2 selected");
    within(bar).getByRole("button", { name: "Export selected (2)" });
    // Ticking does not open the detail panel.
    expect(slot("matcha-detail-panel")).toBeNull();

    fireEvent.click(within(bar).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Selection" })).toBeNull();
  });

  it("offers no export menu, email or report under General", async () => {
    stub({ saved: [savedBrief("p1")] });
    await open({ available: ["general", "industry"], opensOn: "general" });
    expect(screen.queryByRole("button", { name: /^Export/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Select Person 01"));

    const bar = screen.getByRole("region", { name: "Selection" });
    expect(bar.textContent).toContain("1 selected");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Clear"]);
    expect(screen.queryByRole("button", { name: /Email|Report|Export/ })).toBeNull();
  });

  it("says where the briefs stand, with none and with some", async () => {
    stub();
    await open();
    expect(slot("matcha-brief-toolbar")!.textContent).toBe("Briefs: none drafted");
    expect(screen.queryByRole("img", { name: "Brief drafted" })).toBeNull();
    cleanup();

    stub({ saved: [savedBrief("p1"), savedBrief("p3"), savedBrief("p12")] });
    await open();
    await waitFor(() =>
      expect(slot("matcha-brief-toolbar")!.textContent).toContain(
        "Briefs: 2 of top 10 drafted · 1 more",
      ),
    );
    expect(screen.getAllByRole("img", { name: "Brief drafted" })).toHaveLength(3);
  });

  it("hides the rank numbers when the list is sorted by name", async () => {
    stub();
    await open();
    const ranks = () =>
      [...document.querySelectorAll('li[data-slot="matcha-compact-row"]')].map((li) =>
        li.textContent!.match(/^\d+/)?.[0] ?? null,
      );
    expect(ranks().slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(slot("matcha-list-head")!.textContent).toContain("#");
    expect(slot("matcha-list-legend")!.textContent).toMatch(/# is rank among/);

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(ranks().every((r) => r === null)).toBe(true);
    expect(slot("matcha-list-head")!.textContent).not.toContain("#");
    expect(slot("matcha-list-legend")!.textContent).not.toMatch(/rank among/);
  });

  it("adding a concept keeps the slider positions and the ticks that survive", async () => {
    const calls = stub();
    await open();
    const slider = () => screen.getByLabelText("Immuno-oncology centrality") as HTMLInputElement;
    fireEvent.change(slider(), { target: { value: "0.35" } });
    fireEvent.click(screen.getByLabelText("Select Person 02"));

    fireEvent.click(screen.getByRole("button", { name: "Add Ferroptosis to the search" }));
    await screen.findByLabelText("Ferroptosis centrality");

    expect(searches(calls)).toHaveLength(2);
    expect(searches(calls)[1].body).toMatchObject({ include: ["Ferroptosis"] });
    expect(slider().value).toBe("0.35");
    expect((screen.getByLabelText("Ferroptosis centrality") as HTMLInputElement).value).toBe("0.5");
    expect((screen.getByLabelText("Select Person 02") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("region", { name: "Selection" }).textContent).toContain("1 selected");
  });

  it("calls the note shared, never private", async () => {
    stub({ saved: [savedBrief("p1", "Met at the spring symposium."), savedBrief("p2")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });

    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 01" }));
    const withNote = slot("matcha-detail-panel")!;
    expect(withNote.textContent).toContain("Shared note");
    expect(withNote.textContent).toContain("Visible to anyone who opens this search");
    expect(withNote.textContent).not.toMatch(/private/i);

    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 02" }));
    const noNote = slot("matcha-detail-panel")!;
    within(noNote).getByRole("button", { name: /Add a shared note/ });
    expect(noNote.textContent).not.toMatch(/private/i);
  });

  it("asks before discarding an unsaved note when another person is opened", async () => {
    stub({ saved: [savedBrief("p1", "First note.")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 01" }));
    const panel = slot("matcha-detail-panel")!;
    fireEvent.click(within(panel).getByRole("button", { name: /Edit.*note/i }));
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "Changed." } });

    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 02" }));
    const prompt = slot("matcha-discard-prompt", document.body)!;
    fireEvent.click(within(prompt).getByRole("button", { name: "Keep editing" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 01" });

    fireEvent.click(screen.getByRole("button", { name: "Open details for Person 02" }));
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Discard edits",
      }),
    );
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 02" });
  });
});
