/**
 * The revised Matcha results page (request strip, rail, toolbar, selection bar, compact list,
 * detail panel). It is on wherever the purpose picker is; names and organizations are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { MatchaPanel, detailPosition } from "@/components/edit/matcha-panel";
import { columnLabel, fittingColumns } from "@/components/edit/matcha/results-list";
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

function stub(
  opts: {
    saved?: ReturnType<typeof savedBrief>[];
    n?: number;
    /** Last publication year by cwid; absent for everyone else. */
    years?: Record<string, number>;
    /** People ranked far down both concepts, so they fall under the weaker-matches fold. */
    weak?: readonly string[];
    /** Department by cwid; everyone else is in Medicine. */
    departments?: Record<string, string>;
    /** Role category by cwid; absent for everyone else. */
    roles?: Record<string, string>;
    /** Each search is stored under its own id (sub-1, sub-2, ...) instead of always sub-1. */
    idPerSearch?: boolean;
    /** Holds every PATCH reply until the returned `release()` is called. */
    holdPatch?: boolean;
    /** The per-person facts by cwid; none for everyone else. */
    facts?: Record<string, unknown>;
  } = {},
) {
  const calls: Call[] = [];
  let searchCount = 0;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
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
      // The Industry facts (the translational record): none for these people.
      if (url === "/api/edit/matcha/facts") return json({ ok: true, facts: opts.facts ?? {} });
      if (method === "GET") return json({ ok: true, submissions: [], scope: "own" });
      if (method === "PATCH") {
        if (opts.holdPatch) await held;
        return json({
          ok: true,
          title: "saved",
          titleOverride: (body?.title as string) || null,
          requesterOverride: (body?.requester as string) || null,
        });
      }
      // The search. A re-run that includes a concept comes back with it, at the default weights.
      const include = (body?.include as string[] | undefined) ?? [];
      searchCount += 1;
      return json({
        ok: true,
        concepts: [...CONCEPTS, ...include.map((t) => concept(t, 0.5))],
        candidates: pool(opts.n ?? 12).map((c) => ({
          ...c,
          ...(opts.years?.[c.cwid] ? { mostRecentYear: opts.years[c.cwid] } : {}),
          ...(opts.departments?.[c.cwid] ? { department: opts.departments[c.cwid] } : {}),
          ...(opts.roles?.[c.cwid] ? { measures: { roleCategory: opts.roles[c.cwid] } } : {}),
          ...(opts.weak?.includes(c.cwid)
            ? { contributions: c.contributions.map((x) => ({ ...x, rank: 500 })) }
            : {}),
        })),
        submissionId: opts.idPerSearch ? `sub-${searchCount}` : "sub-1",
        titleOverride: null,
        titleSummary: "immune metabolism partners",
        requester: "Northlake Bio",
        culled: include.length > 0 ? [] : [{ term: "Ferroptosis", kind: "concept" }],
      });
    }),
  );
  return Object.assign(calls, { release: () => release() });
}

async function open(purposes: { available: readonly string[]; opensOn: string } = PURPOSES) {
  render(<MatchaPanel matchaBrief purposes={purposes as never} />);
  fireEvent.change(screen.getByLabelText("Request"), { target: { value: REQUEST } });
  fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
  await screen.findByRole("button", { name: /Open details for ?Person 01/ });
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
    // The title field holds the topic only, as the strip shows it.
    const title = within(dialog).getByLabelText(/^Title/) as HTMLInputElement;
    expect(title.value).toBe("immune metabolism partners");
    fireEvent.change(within(dialog).getByLabelText("Requester"), {
      target: { value: "Harbor Row Labs" },
    });
    fireEvent.change(title, { target: { value: "Metabolism partners" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(slot("matcha-request-edit", document.body)).toBeNull());
    const patches = calls.filter((c) => c.method === "PATCH");
    // The stored title leads with the new requester, never the old one.
    expect(patches.map((c) => c.body)).toEqual([
      { submissionId: "sub-1", requester: "Harbor Row Labs" },
      { submissionId: "sub-1", title: "Harbor Row Labs — Metabolism partners" },
    ]);
    expect(searches(calls)).toHaveLength(1);
    expect(slot("matcha-requester")!.textContent).toContain("Harbor Row Labs");
    expect(slot("matcha-ask")!.textContent).toBe("Metabolism partners");
  });

  it("Edit request with only a new requester leaves the title alone", async () => {
    const calls = stub();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    fireEvent.change(within(dialog).getByLabelText("Requester"), {
      target: { value: "Harbor Row Labs" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(slot("matcha-request-edit", document.body)).toBeNull());
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
      { submissionId: "sub-1", requester: "Harbor Row Labs" },
    ]);
    expect(slot("matcha-ask")!.textContent).toBe("immune metabolism partners");
  });

  it("New request goes back to an empty box with Try an example, keeps the purpose, and never searches", async () => {
    const calls = stub();
    await open();
    expect(slot("matcha-request-strip")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New request" }));

    const box = screen.getByLabelText("Request") as HTMLTextAreaElement;
    expect(box.value).toBe("");
    expect(slot("matcha-request-strip")).toBeNull();
    expect(screen.getByRole("button", { name: "Try an example" })).not.toBeNull();
    expect(
      (screen.getByRole("radio", { name: "Industry research partnership" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(searches(calls)).toHaveLength(1);
  });

  it("shows the topic as the title, and the original text has no edit link of its own", async () => {
    stub();
    await open();
    const strip = slot("matcha-request-strip")!;
    // Stored as "Northlake Bio — immune metabolism partners"; the requester has its own line.
    expect(slot("matcha-ask", strip)!.textContent).toBe("immune metabolism partners");
    // The controls sit in one right-hand group; Recent searches is not in the strip.
    const actions = slot("matcha-request-actions", strip)!;
    expect(within(actions).getByRole("button", { name: "Edit request" })).not.toBeNull();
    expect(within(strip).queryByRole("button", { name: /^Recent searches/ })).toBeNull();

    fireEvent.click(within(strip).getByRole("button", { name: "Show original text" }));
    expect(within(strip).queryByRole("button", { name: /Edit text/ })).toBeNull();
  });

  it("Edit request holds the text too, and an unchanged text saves without searching", async () => {
    const calls = stub();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    const text = within(dialog).getByLabelText(/^Text/) as HTMLTextAreaElement;
    expect(text.value).toBe(REQUEST);
    expect(dialog.textContent).toContain("Changing the text runs the search again.");
    within(dialog).getByRole("button", { name: "Save" });

    fireEvent.change(within(dialog).getByLabelText(/^Title/), {
      target: { value: "Metabolism partners" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(slot("matcha-request-edit", document.body)).toBeNull());
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
      { submissionId: "sub-1", title: "Northlake Bio — Metabolism partners" },
    ]);
    expect(searches(calls)).toHaveLength(1);
  });

  it("Edit request with a changed text searches again, once, and saves nothing else", async () => {
    const calls = stub();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    const next = `${REQUEST} Also ferroptosis.`;
    fireEvent.change(within(dialog).getByLabelText(/^Text/), { target: { value: next } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and search again" }));

    await waitFor(() => expect(searches(calls)).toHaveLength(2));
    expect(searches(calls)[1].body).toMatchObject({ description: next });
    await waitFor(() => expect(slot("matcha-request-edit", document.body)).toBeNull());
    await screen.findByRole("button", { name: /Open details for ?Person 01/ });
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Show original text" }));
    expect(slot("matcha-ask-quote")!.textContent).toContain("Also ferroptosis.");
  });

  it("Edit request with a changed text keeps a title and requester typed with it", async () => {
    const calls = stub({ idPerSearch: true });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    const next = `${REQUEST} Also ferroptosis.`;
    fireEvent.change(within(dialog).getByLabelText("Requester"), {
      target: { value: "Harbor Row Labs" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Title/), {
      target: { value: "Metabolism partners" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Text/), { target: { value: next } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and search again" }));

    // After the search, on the search that came back; never a second search.
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
        { submissionId: "sub-2", requester: "Harbor Row Labs" },
        { submissionId: "sub-2", title: "Harbor Row Labs — Metabolism partners" },
      ]),
    );
    expect(searches(calls)).toHaveLength(2);
    const order = calls
      .filter((c) => c.url === "/api/edit/matcha" && c.method !== "GET")
      .map((c) => c.method);
    expect(order).toEqual(["POST", "POST", "PATCH", "PATCH"]);
    await waitFor(() => expect(slot("matcha-ask")!.textContent).toBe("Metabolism partners"));
    expect(slot("matcha-requester")!.textContent).toContain("Harbor Row Labs");
  });

  it("a title saved after the screen moved to another search is not written onto it", async () => {
    const calls = stub({ idPerSearch: true, holdPatch: true });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const dialog = slot("matcha-request-edit", document.body)!;
    fireEvent.change(within(dialog).getByLabelText(/^Title/), {
      target: { value: "Metabolism partners" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Text/), {
      target: { value: `${REQUEST} Also ferroptosis.` },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and search again" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));

    // A third search lands while the title PATCH for the second is still out.
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const again = slot("matcha-request-edit", document.body)!;
    fireEvent.change(within(again).getByLabelText(/^Text/), {
      target: { value: `${REQUEST} Also autophagy.` },
    });
    fireEvent.click(within(again).getByRole("button", { name: "Save and search again" }));
    await waitFor(() => expect(searches(calls)).toHaveLength(3));
    await screen.findByRole("button", { name: /Open details for ?Person 01/ });

    calls.release();
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));
    expect(calls.find((c) => c.method === "PATCH")!.body).toMatchObject({ submissionId: "sub-2" });
    // The strip keeps the third search's own generated title.
    await new Promise((r) => setTimeout(r, 0));
    expect(slot("matcha-ask")!.textContent).not.toBe("Metabolism partners");
  });

  it("Edit request asks before a changed text discards an unsaved note", async () => {
    const calls = stub({ saved: [savedBrief("p1", "First note.")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    fireEvent.click(within(panel).getByRole("button", { name: /Edit.*note/i }));
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "Changed." } });

    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    const next = `${REQUEST} Also ferroptosis.`;
    const textField = () =>
      within(slot("matcha-request-edit", document.body)!).getByLabelText(
        /^Text/,
      ) as HTMLTextAreaElement;
    fireEvent.change(textField(), { target: { value: next } });
    fireEvent.click(
      within(slot("matcha-request-edit", document.body)!).getByRole("button", {
        name: "Save and search again",
      }),
    );
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Keep editing",
      }),
    );
    // Nothing ran, and what was typed is still in the dialog.
    expect(searches(calls)).toHaveLength(1);
    await waitFor(() =>
      expect(
        (
          within(slot("matcha-request-edit", document.body)!).getByRole("button", {
            name: "Save and search again",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect(textField().value).toBe(next);

    fireEvent.click(
      within(slot("matcha-request-edit", document.body)!).getByRole("button", {
        name: "Save and search again",
      }),
    );
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Discard edits",
      }),
    );
    await waitFor(() => expect(searches(calls)).toHaveLength(2));
    expect(searches(calls)[1].body).toMatchObject({ description: next });
  });

  it("opens a person's details from the row and marks that row", async () => {
    stub();
    await open();
    expect(slot("matcha-detail-panel")).toBeNull();
    const row = screen.getByRole("button", { name: /Open details for ?Person 02/ });
    fireEvent.click(row);

    const panel = slot("matcha-detail-panel")!;
    within(panel).getByRole("heading", { name: "Person 02" });
    expect(slot("matcha-detail-fit", panel)!.textContent).toMatch(/fitRanked 2 of 12 people$/);
    expect(slot("matcha-detail-position", panel)!.textContent).toBe("2 of 12");
    // Previous and next walk the list.
    fireEvent.click(within(panel).getByRole("button", { name: "Next researcher" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 03" });
    fireEvent.click(within(slot("matcha-detail-panel")!).getByRole("button", { name: "Previous researcher" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 02" });
    const link = within(panel).getByRole("link", { name: /Open profile/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(row.closest("li")!.getAttribute("data-selected")).toBe("true");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(document.querySelectorAll('li[data-selected="true"]')).toHaveLength(1);

    // One person at a time: another row replaces the content; Close empties the panel.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 03/ }));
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

  it("the Export menu reports on everyone with a brief, with nothing ticked", async () => {
    stub({ saved: [savedBrief("p1"), savedBrief("p3")] });
    const opened = vi.fn();
    vi.stubGlobal("open", opened);
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    expect(screen.queryByRole("region", { name: "Selection" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const menu = slot("matcha-export-menu", document.body)!;
    fireEvent.click(
      within(menu).getByRole("button", { name: "Report (PDF): everyone with a brief" }),
    );
    expect(opened).toHaveBeenCalledTimes(1);
    const href = decodeURIComponent(String(opened.mock.calls[0][0]));
    expect(href).toContain("sub-1");
    expect(href).toMatch(/p1.*p3/);
    expect(href).not.toContain("p2");

    // Ticked rows do not narrow it: the selection bar has its own report for those.
    fireEvent.click(screen.getByLabelText("Select Person 02"));
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    fireEvent.click(
      within(slot("matcha-export-menu", document.body)!).getByRole("button", {
        name: "Report (PDF): everyone with a brief",
      }),
    );
    expect(opened).toHaveBeenCalledTimes(2);
    expect(decodeURIComponent(String(opened.mock.calls[1][0]))).not.toContain("p2");
  });

  it("leaves the whole-list report off the Export menu while no brief exists", async () => {
    stub();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const menu = slot("matcha-export-menu", document.body)!;
    expect(within(menu).queryByRole("button", { name: /Report \(PDF\)/ })).toBeNull();
  });

  it("offers email, briefing pages, the copy list and the export under General", async () => {
    stub({ saved: [savedBrief("p1")] });
    await open({ available: ["general", "industry"], opensOn: "general" });
    expect(screen.queryByRole("button", { name: /^Export/ })).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Select Person 01"));

    const bar = screen.getByRole("region", { name: "Selection" });
    expect(bar.textContent).toContain("1 selected");
    await within(bar).findByRole("button", { name: "Email (BCC)" });
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Email (BCC)",
      "Email individually",
      "Briefing pages",
      "Copy list",
      "Export selected (1)",
      "Clear",
    ]);
    // Never the fit-tiered scouting report.
    expect(screen.queryByRole("button", { name: /Report \(PDF\)/ })).toBeNull();
  });

  it("offers a unit administrator on General the copy list only: no report, download or email", async () => {
    stub({ saved: [savedBrief("p1")] });
    await open({
      available: ["general", "technical"],
      opensOn: "general",
      canDownload: false,
      canEmail: false,
      canReport: false,
      canDraft: true,
    } as never);
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const menu = slot("matcha-export-menu", document.body)!;
    expect(
      within(menu)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([expect.stringMatching(/^Copy list/)]);
    fireEvent.keyDown(menu, { key: "Escape" });
    fireEvent.click(screen.getByLabelText("Select Person 01"));
    const bar = screen.getByRole("region", { name: "Selection" });
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Copy list", "Clear"]);
  });

  it("offers email, the report and the export for ticked rows under Industry", async () => {
    stub();
    await open();
    fireEvent.click(screen.getByLabelText("Select Person 01"));
    const bar = screen.getByRole("region", { name: "Selection" });
    await within(bar).findByRole("button", { name: "Email (BCC)" });
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Email (BCC)",
      "Email individually",
      "Report (PDF)",
      "Export selected (1)",
      "Clear",
    ]);
    expect(
      (within(bar).getByRole("button", { name: "Email (BCC)" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("refuses email for more than 50 ticked people, and fetches no address", async () => {
    const calls = stub({ n: 51 });
    await open();
    const weak = screen.queryByRole("button", { name: /Weaker matches/ });
    if (weak) fireEvent.click(weak);
    for (let i = 1; i <= 51; i++) {
      fireEvent.click(screen.getByLabelText(`Select Person ${String(i).padStart(2, "0")}`));
    }
    const bar = screen.getByRole("region", { name: "Selection" });
    expect(bar.textContent).toContain("51 selected");
    const bcc = (await within(bar).findByRole("button", {
      name: "Email (BCC)",
    })) as HTMLButtonElement;
    const each = within(bar).getByRole("button", {
      name: "Email individually",
    }) as HTMLButtonElement;
    expect(bcc.disabled).toBe(true);
    expect(each.disabled).toBe(true);
    expect(bar.textContent).toContain("Email addresses are available for 50 or fewer people.");
    fireEvent.click(bcc);
    fireEvent.click(each);
    expect(calls.filter((c) => c.url.startsWith("/api/edit/matcha/contacts"))).toHaveLength(0);

    // One fewer is allowed again.
    fireEvent.click(screen.getByLabelText("Select Person 51"));
    expect(bcc.disabled).toBe(false);
    expect(bar.textContent).not.toContain("or fewer people");
  });

  it("Published since hides people with nothing since that year, and Any year restores them", async () => {
    const thisYear = new Date().getUTCFullYear();
    stub({ years: { p1: thisYear, p2: 2001, p3: thisYear } });
    await open();
    const since = slot("matcha-published-since") as HTMLSelectElement;
    expect(since.value).toBe("");
    const year = [...since.options].map((o) => o.value).find((v) => v !== "")!;

    fireEvent.change(since, { target: { value: year } });
    expect(screen.queryByRole("button", { name: /Open details for ?Person 02/ })).toBeNull();
    screen.getByRole("button", { name: /Open details for ?Person 01/ });
    expect(slot("matcha-list")!.textContent).toContain(`1 hidden · no publication since ${year}`);

    fireEvent.change(since, { target: { value: "" } });
    screen.getByRole("button", { name: /Open details for ?Person 02/ });
    expect(slot("matcha-list")!.textContent).not.toContain("no publication since");
  });

  it("Technical: one methods section under the brief, and no discussion topics", async () => {
    const saved = savedBrief("p1");
    Object.assign(saved.generated, {
      topics: [{ text: "An invented topic to raise", sources: [] }],
      methodPills: [
        { label: "Mycobiota sequencing", kind: "method", from: ["ITS sequencing", "fungal genomics"] },
        { label: "Off the request", kind: "method", from: ["glow assay"], onRequest: false },
      ],
    });
    const base = { leadershipTitles: [], namedProfessorship: null, honors: [], seesPatients: false };
    const tool = (name: string, pmids: string[]) => ({ name, papers: pmids.length, lastYear: 2024, pmids });
    const paper = (year: number, role: string | null) => ({
      title: `An invented paper of ${year}`,
      journal: "Invented Mycology",
      year,
      role,
    });
    stub({
      saved: [saved],
      facts: {
        p1: {
          ...base,
          methodTools: [tool("ITS sequencing", ["31", "32"])],
          topTools: [],
          allTools: [
            tool("ITS sequencing", ["31", "32"]),
            tool("fungal genomics", ["32", "33"]),
            tool("glow assay", ["34"]),
          ],
          toolPapers: { "31": paper(2020, "last"), "32": paper(2022, null), "33": paper(2024, "first"), "34": paper(2019, null) },
        },
        p2: { ...base, methodTools: [tool("ITS sequencing", ["41"])] },
      },
    });
    await open({ available: ["industry", "technical"], opensOn: "technical" });
    await screen.findAllByRole("img", { name: "Brief drafted" });
    // The drafted person's row carries the methods that bear on the request; nobody else's does.
    const rowMethods = [...document.querySelectorAll('[data-slot="matcha-row-methods"]')];
    expect(rowMethods.map((m) => m.textContent)).toEqual(["Mycobiota sequencing"]);
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    await waitFor(() =>
      expect(slot("matcha-detail-methods", panel)!.getAttribute("data-state")).toBe("methods"),
    );
    const methods = slot("matcha-detail-methods", panel)!;
    // The stubbed request names a topic and no method.
    expect(methods.querySelector("h3")!.textContent).toBe("How they study this");
    expect(methods.textContent).toContain("Mycobiota sequencing");
    expect(methods.textContent).not.toContain("Named in the request");
    expect(document.body.textContent).toContain("Has this method on file");
    expect(methods.textContent).toContain("3 papers · 2020 to 2024 · first author on 1 · last author on 1");
    expect(methods.textContent).toContain("2 spellings on file: ITS sequencing · fungal genomics");
    expect(methods.textContent).toContain("Picked by the AI draft from the tools named in their papers.");
    expect(methods.textContent).not.toContain("Off the request");
    // Papers are linked by title, never by a bare PMID.
    expect(within(methods).getAllByRole("link", { name: "An invented paper of 2024" })[0].getAttribute("href")).toContain("33");
    expect(methods.textContent).not.toContain("PMID");
    expect(slot("matcha-detail-all-tools", methods)!.textContent).toContain("All tools on file (3)");
    // The brief (and its note), then the evidence, then the methods.
    const order = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const evidence = slot("matcha-detail-evidence", panel)!;
    expect(order(within(panel).getByText("Why p1. More."), evidence)).toBe(true);
    expect(order(evidence, methods)).toBe(true);
    // The brief stores a topic; Technical does not show it.
    expect(panel.textContent).not.toContain("Discussion topic");
    expect(panel.textContent).not.toContain("An invented topic to raise");
    for (const old of ["matcha-detail-picked-tools", "matcha-detail-tools", "matcha-detail-top-tools"]) {
      expect(slot(old, panel)).toBeNull();
    }

    // No brief: the interim name matches.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    await waitFor(() =>
      expect(slot("matcha-detail-methods", slot("matcha-detail-panel")!)!.textContent).toContain(
        "ITS sequencing",
      ),
    );
    const interim = slot("matcha-detail-methods", slot("matcha-detail-panel")!)!;
    expect(interim.getAttribute("data-state")).toBe("interim");
    expect(interim.textContent).toContain("Interim: from name and topic match. AI picks pending.");
  });

  it("Industry keeps the discussion topics and shows a write-up's methods, never pending, and no row methods", async () => {
    const saved = savedBrief("p1");
    Object.assign(saved.generated, {
      topics: [{ text: "An invented topic to raise", sources: [] }],
      methodPills: [{ label: "Mycobiota sequencing", kind: "method", from: ["ITS sequencing"] }],
    });
    const tool = { name: "ITS sequencing", papers: 1, lastYear: 2024, pmids: ["31"] };
    const facts = {
      leadershipTitles: [],
      namedProfessorship: null,
      honors: [],
      seesPatients: false,
      methodTools: [tool],
      topTools: [],
      allTools: [tool],
      toolPapers: {},
    };
    stub({ saved: [saved], facts: { p1: facts, p2: facts } });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    expect(document.querySelector('[data-slot="matcha-row-methods"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    expect(panel.textContent).toContain("Discussion topic");
    expect(panel.textContent).toContain("An invented topic to raise");
    await waitFor(() => expect(slot("matcha-detail-methods", panel)).not.toBeNull());
    expect(slot("matcha-detail-methods", panel)!.textContent).toContain("Mycobiota sequencing");
    // No write-up: Industry never drafts on its own, so nothing is pending and nothing shows.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    await waitFor(() =>
      expect(slot("matcha-brief-empty", slot("matcha-detail-panel")!)).not.toBeNull(),
    );
    expect(slot("matcha-detail-methods", slot("matcha-detail-panel")!)).toBeNull();
  });

  it("drafts a brief for the open person from the detail panel", async () => {
    const calls = stub({ saved: [savedBrief("p1")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    const panel = slot("matcha-detail-panel")!;
    expect(slot("matcha-brief-empty", panel)!.textContent).toContain("No brief drafted for this purpose");
    fireEvent.click(within(panel).getByRole("button", { name: "Draft brief for Person 02" }));

    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.url === "/api/edit/matcha/brief" && c.method === "POST")
          .map((c) => c.body),
      ).toEqual([{ submissionId: "sub-1", cwids: ["p2"] }]),
    );
  });

  it("opens a person from the weaker-matches fold in the detail panel", async () => {
    stub({ weak: ["p12"] });
    await open();
    const fold = screen.getByRole("button", { name: /Weaker matches/ });
    expect(fold.textContent).toBe("Weaker matches1");
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: /Open details for ?Person 12/ })).toBeNull();
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 12/ }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 12" });
  });

  it("names the row by its content, so the brief and fit are read out", async () => {
    stub({ saved: [savedBrief("p1")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    const row = screen.getByRole("button", { name: /Open details for ?Person 01/ });
    expect(row.getAttribute("aria-label")).toBeNull();
    screen.getByRole("button", { name: /Open details for ?Person 01.*Brief drafted.*strong/i });
    expect(
      screen.queryByRole("button", { name: /Open details for ?Person 02.*Brief drafted/ }),
    ).toBeNull();
  });

  it("shows as many concept columns as the list has room for", () => {
    // Unmeasured: every column.
    expect(fittingColumns(4, 6, null, true)).toBe(4);
    expect(fittingColumns(4, 6, 900, true)).toBe(4);
    // Beside the open detail panel at the widest page, and on a 1280px window.
    expect(fittingColumns(4, 6, 586, true)).toBe(2);
    expect(fittingColumns(4, 6, 498, true)).toBe(1);
    expect(fittingColumns(4, 6, 300, true)).toBe(0);
    // No "+N more" column to make room for when every concept has its own.
    expect(fittingColumns(2, 2, 530, true)).toBe(2);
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
        "Briefs: 2 of 10, 1 below",
      ),
    );
    expect(screen.getAllByRole("img", { name: "Brief drafted" })).toHaveLength(3);
    cleanup();

    // Nothing below the top 10: no suffix.
    stub({ saved: [savedBrief("p1"), savedBrief("p3")] });
    await open();
    await waitFor(() =>
      expect(slot("matcha-brief-toolbar")!.textContent).toBe("Briefs: 2 of 10"),
    );
  });

  it("counts briefs below the top 10 among the people shown, not ones a filter hides", async () => {
    stub({
      saved: [savedBrief("p1"), savedBrief("p3"), savedBrief("p12")],
      departments: { p2: "Surgery", p5: "Surgery" },
    });
    await open();
    await waitFor(() =>
      expect(slot("matcha-brief-toolbar")!.textContent).toContain(
        "Briefs: 2 of 10, 1 below",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Department/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Surgery/ }));
    // Nobody shown has a brief, so none is said to sit below the top 10.
    expect(slot("matcha-brief-toolbar")!.textContent).toBe("Briefs: 0 of 10");
    expect(screen.queryByRole("img", { name: "Brief drafted" })).toBeNull();
  });

  it("hides the rank numbers when the list is sorted by name", async () => {
    stub();
    await open();
    const ranks = () =>
      [...document.querySelectorAll('li[data-slot="matcha-compact-row"]')].map(
        (li) => li.textContent!.match(/^\d+/)?.[0] ?? null,
      );
    expect(ranks().slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(slot("matcha-list-head")!.textContent).toContain("#");
    expect(slot("matcha-list-legend")!.textContent).toContain("# is rank among people shown");

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(ranks().every((r) => r === null)).toBe(true);
    expect(slot("matcha-list-head")!.textContent).not.toContain("#");
    expect(slot("matcha-list-legend")!.textContent).not.toMatch(/rank among/);
    // The panel still gives the rank among everyone in scope.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 05/ }));
    expect(slot("matcha-detail-fit")!.textContent).toContain("Ranked 5 of 12 people");
  });

  it("numbers the rows shown 1, 2, 3 under a filter, through the fold, and the panel keeps the true rank", async () => {
    stub({
      departments: { p2: "Surgery", p5: "Surgery", p9: "Surgery", p12: "Surgery" },
      weak: ["p12"],
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^Department/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Surgery/ }));
    fireEvent.click(screen.getByRole("button", { name: /Weaker matches/ }));

    const rows = [...document.querySelectorAll('li[data-slot="matcha-compact-row"]')];
    // The number, the avatar's initials, then the name.
    expect(
      rows.map((li) => li.textContent!.match(/^(\d+)\S*?Open details for (Person \d+)/)!.slice(1)),
    ).toEqual([
      ["1", "Person 02"],
      ["2", "Person 05"],
      ["3", "Person 09"],
      ["4", "Person 12"],
    ]);
    expect(slot("matcha-list-legend")!.textContent).toContain("# is rank among people shown");
    expect(slot("matcha-list-legend")!.textContent).not.toContain("before other filters");

    // Both ranks under a filter: the row's own number, then the rank among everyone in scope.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 05/ }));
    expect(slot("matcha-detail-position")!.textContent).toBe("2 of 4 shown");
    expect(slot("matcha-detail-fit")!.textContent).toContain("Ranked 5 of 12 people");
  });

  it("gives the true rank among full-time faculty under the default scope, with a filter on", async () => {
    const roles: Record<string, string> = {};
    for (let i = 1; i <= 12; i++) roles[`p${i}`] = "full_time_faculty";
    roles.p3 = "postdoc";
    roles.p7 = "postdoc";
    stub({ roles, departments: { p2: "Surgery", p5: "Surgery", p9: "Surgery" } });
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^Department/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Surgery/ }));

    const rows = [...document.querySelectorAll('li[data-slot="matcha-compact-row"]')];
    expect(rows.map((li) => li.textContent!.match(/^\d+/)?.[0])).toEqual(["1", "2", "3"]);
    // Person 05 is second shown, and fourth of the ten full-time faculty (Person 03 is not one).
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 05/ }));
    expect(slot("matcha-detail-position")!.textContent).toBe("2 of 3 shown");
    expect(slot("matcha-detail-fit")!.textContent).toContain("Ranked 4 of 10 full-time faculty");
  });

  it("keeps the latest matching-work year out of the panel header and the rows", async () => {
    stub({ years: { p1: 2019 } });
    await open();
    expect(slot("matcha-list")!.textContent).not.toMatch(/latest \d{4}/i);
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    // The header says who this is; the evidence carries the years.
    expect(slot("matcha-detail-fit")!.textContent).toMatch(/fitRanked \d+ of 12 people$/);
    expect(slot("matcha-detail-facts")).toBeNull();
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

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const withNote = slot("matcha-detail-panel")!;
    expect(withNote.textContent).toContain("Shared note");
    expect(withNote.textContent).toContain("Visible to anyone who opens this search");
    expect(withNote.textContent).not.toMatch(/private/i);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    const noNote = slot("matcha-detail-panel")!;
    within(noNote).getByRole("button", { name: /Add a shared note/ });
    expect(noNote.textContent).not.toMatch(/private/i);
  });

  it("asks before discarding an unsaved note when another person is opened", async () => {
    stub({ saved: [savedBrief("p1", "First note.")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    fireEvent.click(within(panel).getByRole("button", { name: /Edit.*note/i }));
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "Changed." } });

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    const prompt = slot("matcha-discard-prompt", document.body)!;
    fireEvent.click(within(prompt).getByRole("button", { name: "Keep editing" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 01" });

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Discard edits",
      }),
    );
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 02" });
  });

  it("asks before a new search discards an unsaved note", async () => {
    const calls = stub({ saved: [savedBrief("p1", "First note.")] });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    fireEvent.click(within(panel).getByRole("button", { name: /Edit.*note/i }));
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "Changed." } });

    // Search again and Add a concept both replace the results.
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Keep editing",
      }),
    );
    expect(searches(calls)).toHaveLength(1);
    expect(
      (within(slot("matcha-detail-panel")!).getByRole("textbox") as HTMLTextAreaElement).value,
    ).toBe("Changed.");

    fireEvent.click(screen.getByRole("button", { name: "Add Ferroptosis to the search" }));
    expect(searches(calls)).toHaveLength(1);
    fireEvent.click(
      within(slot("matcha-discard-prompt", document.body)!).getByRole("button", {
        name: "Discard edits",
      }),
    );
    await waitFor(() => expect(searches(calls)).toHaveLength(2));
    expect(searches(calls)[1].body).toMatchObject({ include: ["Ferroptosis"] });
  });

  it("keeps the panel open while a person with an unsaved note is filtered out of the list", async () => {
    const thisYear = new Date().getUTCFullYear();
    stub({
      saved: [savedBrief("p2", "First note.")],
      years: { p1: thisYear, p2: 2001, p3: thisYear },
    });
    await open();
    await screen.findAllByRole("img", { name: "Brief drafted" });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    fireEvent.click(
      within(slot("matcha-detail-panel")!).getByRole("button", { name: /Edit.*note/i }),
    );
    fireEvent.change(within(slot("matcha-detail-panel")!).getByRole("textbox"), {
      target: { value: "Changed." },
    });

    const since = slot("matcha-published-since") as HTMLSelectElement;
    const year = [...since.options].map((o) => o.value).find((v) => v !== "")!;
    fireEvent.change(since, { target: { value: year } });
    expect(screen.queryByRole("button", { name: /Open details for ?Person 02/ })).toBeNull();
    const held = slot("matcha-detail-panel")!;
    within(held).getByRole("heading", { name: "Person 02" });
    expect(slot("matcha-detail-fit", held)!.textContent).toContain("Not in the list shown");
    expect((within(held).getByRole("textbox") as HTMLTextAreaElement).value).toBe("Changed.");

    // Dropping the edit lets the panel close, as it does for anyone who leaves the list.
    fireEvent.click(within(held).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(slot("matcha-detail-panel")).toBeNull());
  });
});

describe("Matcha results page, round 2", () => {
  it("a title a person typed survives a change to the text, and can be reset", async () => {
    const calls = stub({ idPerSearch: true });
    await open();
    // Type a title: it is stored as an override on the first search.
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    let dialog = slot("matcha-request-edit", document.body)!;
    expect(slot("matcha-reset-title", dialog)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText(/^Title/), {
      target: { value: "Metabolism partners" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(slot("matcha-ask")!.textContent).toBe("Metabolism partners"));

    // Change only the text: the typed title goes onto the search that comes back.
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    dialog = slot("matcha-request-edit", document.body)!;
    fireEvent.change(within(dialog).getByLabelText(/^Text/), {
      target: { value: `${REQUEST} Also ferroptosis.` },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and search again" }));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === "PATCH" && c.body?.submissionId === "sub-2").map((c) => c.body),
      ).toEqual([{ submissionId: "sub-2", title: "Northlake Bio — Metabolism partners" }]),
    );
    await waitFor(() => expect(slot("matcha-ask")!.textContent).toBe("Metabolism partners"));

    // "Reset title from text" with a changed text sends no title at all.
    fireEvent.click(screen.getByRole("button", { name: "Edit request" }));
    dialog = slot("matcha-request-edit", document.body)!;
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset title from text" }));
    fireEvent.change(within(dialog).getByLabelText(/^Text/), {
      target: { value: `${REQUEST} Also autophagy.` },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and search again" }));
    await waitFor(() => expect(searches(calls)).toHaveLength(3));
    await screen.findByRole("button", { name: /Open details for ?Person 01/ });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => c.body?.submissionId === "sub-3" && c.method === "PATCH")).toEqual([]);
  });

  it("the brief card has one Edit, which saves only the sections that changed", async () => {
    const calls = stub({ saved: [savedBrief("p1")] });
    await open();
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = slot("matcha-detail-panel")!;
    expect(within(panel).queryByRole("button", { name: /^Edit (Why|Partnership|Discussion)/ })).toBeNull();
    within(panel).getByRole("button", { name: "Redraft brief for Person 01" });
    fireEvent.click(within(panel).getByRole("button", { name: "Edit brief for Person 01" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Discussion topics for Person 01" }), {
      target: { value: "Ask about the mouse model" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url.startsWith("/api/edit/matcha/brief") && c.method === "PATCH"),
      ).toHaveLength(1),
    );
    const sent = calls.find(
      (c) => c.url.startsWith("/api/edit/matcha/brief") && c.method === "PATCH",
    )!.body!;
    expect(sent.topics).toEqual(["Ask about the mouse model"]);
    expect("why" in sent || "angle" in sent).toBe(false);
  });

  it("writes the panel rank and the column label", () => {
    expect(detailPosition(1, 78, 2, 156, "full-time faculty")).toEqual({
      nav: "1 of 78 shown",
      rank: "Ranked 2 of 156 full-time faculty",
    });
    expect(detailPosition(4, 89, 4, 89, "full-time faculty").nav).toBe("4 of 89");
    expect(detailPosition(null, 78, null, 156, "people")).toEqual({
      nav: null,
      rank: "Not in the list shown",
    });
    expect(columnLabel("drug resistance, neoplasm")).toBe("drug resistance");
    expect(columnLabel("Immuno-oncology")).toBe("Immuno-oncology");
  });
});

describe("Matcha rail recency", () => {
  it("offers Published since and no Recent work toggle", async () => {
    stub({ years: { p1: 2026, p2: 2012 } });
    await open();
    expect(document.querySelector('[role="group"][aria-label="Recent work"]')).toBeNull();
    const since = slot("matcha-published-since") as HTMLSelectElement;
    fireEvent.change(since, { target: { value: "2020" } });
    expect(screen.queryByRole("button", { name: /Open details for ?Person 02/ })).toBeNull();
    fireEvent.change(since, { target: { value: "" } });
    screen.getByRole("button", { name: /Open details for ?Person 02/ });
  });
});
