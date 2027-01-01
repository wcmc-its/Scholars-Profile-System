/**
 * Matcha Phase 3 — the brief UI in the panel (MATCHA_BRIEF).
 *
 * Pinned here:
 *  - "Draft briefs (top 10)" posts ONE request per PI, only for the current view's top 10 that
 *    lack a brief, at most 4 in flight;
 *  - "Draft briefs (N shortlisted)" drafts the ticked rows, capped at 20;
 *  - a streamed result fills the row (compact one-liner);
 *  - an observer (GET canEdit:false) sees the brief with no draft/edit/revert/retry/note controls;
 *  - flag off ⇒ no brief request and no brief chrome at all.
 * fetch is stubbed and routed by URL + method — no route/engine involvement.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { MatchaPanel, peopleSummary } from "@/components/edit/matcha-panel";
import { conceptMarks, gridColumnCount } from "@/components/edit/matcha/shared";
import type { MatchaCandidate, MatchaConcept } from "@/lib/api/matcha-contract";
import { NO_LAB_ANGLE, type BriefRecords, type BriefWire } from "@/lib/edit/matcha-brief-types";
import type { MatchaPersonFacts } from "@/lib/edit/matcha-person-facts";

const CONCEPTS: MatchaConcept[] = [
  {
    term: "Immuno-oncology",
    kind: "concept",
    members: ["Immuno-oncology"],
    centrality: 0.9,
    weightFactor: 1.0,
  },
  {
    term: "Cancer Metabolism",
    kind: "concept",
    members: ["Cancer Metabolism"],
    centrality: 0.9,
    weightFactor: 1.0,
  },
];

/** `n` candidates in fused order, all strong/good (two concepts each so no row falls to "weak"). */
function pool(n: number): MatchaCandidate[] {
  return Array.from({ length: n }, (_, i) => {
    const rank = i + 1;
    return {
      cwid: `p${rank}`,
      name: `Person ${String(rank).padStart(2, "0")}`,
      profileSlug: `slug-p${rank}`,
      title: "Professor",
      department: rank === 3 ? "Surgery" : "Medicine",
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

const EMPTY_RECORDS: BriefRecords = {
  funding: [],
  translation: [],
  secondaryAppointments: [],
  centers: [],
  methods: [],
  trialCount: 0,
};

function brief(cwid: string, over: Partial<BriefWire> = {}): BriefWire {
  return {
    cwid,
    generated: {
      why: `Generated why for ${cwid}. Second sentence.`,
      angle: `Angle for ${cwid}.`,
      topics: [
        {
          concept: "Immuno-oncology",
          text: `Topic for ${cwid}`,
          sources: [{ kind: "pub", pmid: "123", year: 2024, title: "A paper about things" }],
        },
      ],
      removedCount: 1,
    },
    edited: null,
    note: null,
    model: "m",
    draftedAt: "2026-10-03T12:00:00.000Z",
    updatedAt: "2026-10-03T12:00:00.000Z",
    ...over,
  };
}

/** A brief drafted before partnership angles (and roles, and data sources) existed. */
function preAngle(cwid: string): BriefWire {
  const b = brief(cwid);
  delete b.generated.angle;
  return b;
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(opts: {
  candidates: MatchaCandidate[];
  saved?: BriefWire[];
  canEdit?: boolean;
  /** Hold every brief POST until released (to observe concurrency). */
  hold?: boolean;
  /** cwids whose brief POST fails. */
  fail?: string[];
  /** Extra fields on the search POST's response (titleSummary, requester, …). */
  post?: Record<string, unknown>;
  /** The PATCH response body. */
  patch?: Record<string, unknown>;
  /** Records the GET returns for every saved brief (default: empty). */
  records?: BriefRecords;
  /** The saved briefs by the search's purpose as last PATCHed (default: `saved`). */
  savedFor?: (purpose: string | null) => BriefWire[];
  /** The per-person facts route's answer. */
  facts?: Record<string, MatchaPersonFacts>;
  /** The style the brief GET names, by the search's purpose as last PATCHed (default: none). */
  styleFor?: (purpose: string | null) => string;
  /** The retained searches the Recent list GET returns (default: none). */
  history?: Record<string, unknown>[];
}) {
  const calls: Call[] = [];
  let purposeNow: string | null = null;
  const held: (() => void)[] = [];
  const fetchMock = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : null });
    if (url === "/api/edit/matcha/facts") {
      // Like the route: the cited-paper lists only when `papers` is asked.
      const listed = calls.at(-1)!.body?.papers === true;
      const facts = JSON.parse(
        JSON.stringify(opts.facts ?? {}, (k, v) =>
          k === "papers" && Array.isArray(v) && !listed ? undefined : v,
        ),
      );
      return { ok: true, json: async () => ({ ok: true, facts }) };
    }
    if (url.startsWith("/api/edit/matcha/brief")) {
      if (method === "GET") {
        const saved = opts.savedFor?.(purposeNow) ?? opts.saved ?? [];
        return {
          ok: true,
          json: async () => ({
            ok: true,
            briefs: saved,
            records: Object.fromEntries(saved.map((b) => [b.cwid, opts.records ?? EMPTY_RECORDS])),
            canEdit: opts.canEdit ?? true,
            ...(opts.styleFor ? { style: opts.styleFor(purposeNow) } : {}),
          }),
        };
      }
      if (method === "POST") {
        const cwid = (JSON.parse(init!.body!) as { cwids: string[] }).cwids[0];
        if (opts.hold) await new Promise<void>((resolve) => held.push(resolve));
        if (opts.fail?.includes(cwid)) return { ok: false, json: async () => ({ ok: false }) };
        // NDJSON as `editOkStream` writes it: a progress line, a whitespace heartbeat, the result.
        const text =
          JSON.stringify({ type: "progress", cwid, ok: true }) +
          "\n   \n" +
          JSON.stringify({
            type: "result",
            ok: true,
            briefs: [
              brief(cwid, {
                generated: { why: `Fresh why ${cwid}. More.`, topics: [], removedCount: 0 },
              }),
            ],
            records: { [cwid]: EMPTY_RECORDS },
            failed: [],
          }) +
          "\n";
        return { ok: true, body: null, text: async () => text };
      }
    }
    if (method === "GET") {
      return {
        ok: true,
        json: async () => ({ ok: true, submissions: opts.history ?? [], scope: "own" }),
      };
    }
    if (method === "PATCH") {
      const purpose = (JSON.parse(init!.body!) as { purpose?: string }).purpose;
      if (purpose) purposeNow = purpose;
      return { ok: true, json: async () => ({ ok: true, ...(opts.patch ?? {}) }) };
    }
    return {
      ok: true,
      json: async () => ({
        ok: true,
        concepts: CONCEPTS,
        candidates: opts.candidates,
        submissionId: "sub-1",
        titleOverride: null,
        ...(opts.post ?? {}),
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, held, fetchMock };
}

const briefPosts = (calls: Call[]) =>
  calls.filter((c) => c.url === "/api/edit/matcha/brief" && c.method === "POST");

async function search(matchaBrief = true) {
  render(<MatchaPanel matchaBrief={matchaBrief} />);
  fireEvent.change(screen.getByLabelText(/the ask/i), { target: { value: "CAR T collaborators" } });
  fireEvent.click(screen.getByRole("button", { name: "Rank researchers" }));
  await screen.findByText("Person 01");
}

beforeEach(() => {
  window.localStorage.clear(); // compact, the app default
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Matcha brief UI", () => {
  it("drafts only the current view's top 10 that lack a brief, one POST per PI", async () => {
    const { calls } = stub({ candidates: pool(14), saved: [brief("p2")] });
    await search();
    // The saved brief loads with no click (replay) and shows its one-liner.
    expect(await screen.findByText("Generated why for p2.")).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Draft briefs (top 10)" });
    fireEvent.click(button);
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(9));
    const posted = briefPosts(calls).map(
      (c) => c.body as { submissionId: string; cwids: string[] },
    );
    expect(posted.every((b) => b.submissionId === "sub-1" && b.cwids.length === 1)).toBe(true);
    expect(posted.map((b) => b.cwids[0]).sort()).toEqual(
      ["p1", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"].sort(),
    );
    // Rows fill in as each stream's result lands.
    expect(await screen.findByText("Fresh why p1.")).toBeTruthy();
  });

  it("redrafts briefs drafted before partnership angles, not current ones", async () => {
    const { calls } = stub({ candidates: pool(3), saved: [preAngle("p1"), brief("p2")] });
    await search();
    expect(await screen.findByText("Generated why for p1.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Draft briefs (top 10)" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(2));
    const drafted = briefPosts(calls).map((c) => (c.body as { cwids: string[] }).cwids[0]);
    expect(drafted.sort()).toEqual(["p1", "p3"]);
  });

  it("drafts the current FILTERED view, not the whole pool", async () => {
    const { calls } = stub({ candidates: pool(14) });
    await search();
    // Narrow to Surgery (only p3).
    fireEvent.click(screen.getByRole("checkbox", { name: /Surgery/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Draft briefs (top 10)" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(1));
    expect((briefPosts(calls)[0].body as { cwids: string[] }).cwids).toEqual(["p3"]);
  });

  it("keeps at most 4 drafts in flight", async () => {
    const { calls, held } = stub({ candidates: pool(10), hold: true });
    await search();
    fireEvent.click(await screen.findByRole("button", { name: "Draft briefs (top 10)" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(4));
    held.splice(0, 1).forEach((r) => r());
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(5));
    expect(screen.getByText(/1 drafted · 9 drafting/)).toBeTruthy();
  });

  it("drops a draft that lands after a new search, and never sends the queued ones", async () => {
    const post: Record<string, unknown> = {};
    const { calls, held } = stub({ candidates: pool(10), hold: true, post });
    await search();
    fireEvent.click(await screen.findByRole("button", { name: "Draft briefs (top 10)" }));
    await waitFor(() => expect(held).toHaveLength(4));

    post.submissionId = "sub-2";
    fireEvent.click(screen.getByRole("button", { name: "Re-run match" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("submissionId=sub-2"))).toBe(true));
    await screen.findByText(/^0 drafted/);
    held.splice(0).forEach((r) => r());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText(/^0 drafted/).textContent).not.toMatch(/drafting|failed/);
    expect(briefPosts(calls)).toHaveLength(4);

    // The late replies freed their slots: the new search drafts as usual.
    fireEvent.click(screen.getByRole("button", { name: "Draft briefs (top 10)" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(8));
    expect(briefPosts(calls).at(-1)!.body).toMatchObject({ submissionId: "sub-2" });
  });

  it("drafts the shortlisted rows, capped at 20", async () => {
    const { calls } = stub({ candidates: pool(25) });
    await search();
    for (let i = 1; i <= 22; i++) {
      fireEvent.click(
        screen.getByRole("checkbox", { name: `Shortlist Person ${String(i).padStart(2, "0")}` }),
      );
    }
    fireEvent.click(await screen.findByRole("button", { name: "Draft briefs (20 shortlisted)" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(20));
    const posted = new Set(briefPosts(calls).map((c) => (c.body as { cwids: string[] }).cwids[0]));
    expect(posted.has("p21")).toBe(false);
    expect(posted.has("p23")).toBe(false);
  });

  it("an observer sees the brief read-only: no draft, redraft, edit, revert, retry or note", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    stub({
      candidates: pool(3),
      canEdit: false,
      saved: [brief("p1", { edited: { why: "Officer text." }, note: "Shared note." })],
    });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(within(section).getByText("Officer text.")).toBeTruthy();
    expect(within(section).getByText("Edited by you")).toBeTruthy();
    for (const name of [
      /^Draft brief/,
      /^Draft briefs/,
      /^Redraft/,
      /^Edit (Why|Discussion|note)/,
      /^Revert/,
      /^Retry/,
    ]) {
      expect(screen.queryAllByRole("button", { name })).toHaveLength(0);
    }
    expect(screen.queryByText("Add a note (never exported)")).toBeNull();
    // The shared note itself is readable, never editable.
    expect(screen.getByText("Shared note.")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /Note for/ })).toBeNull();
  });

  it("an editor gets the labelled controls, and the note label says who can see it", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    stub({ candidates: pool(2), saved: [brief("p1")] });
    await search();
    expect(
      await screen.findByRole("button", { name: "Edit Why this PI for Person 01" }),
    ).toBeTruthy();
    // One topic: the singular heading, and a line rather than a one-bullet list.
    expect(
      screen.getByRole("button", { name: "Edit Discussion topic for Person 01" }),
    ).toBeTruthy();
    expect(screen.getByText("Topic for p1").closest("ul")!.className).toContain("list-none");
    expect(screen.getByText(/1 unsupported statement removed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft brief for Person 02" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add a note \(never exported\)/ }));
    expect(
      screen.getByText("Never exported · visible to anyone who opens this search"),
    ).toBeTruthy();
  });

  it("shows Methods and tools from records, and omits the section when there are none", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    stub({
      candidates: pool(2),
      saved: [brief("p1")],
      records: {
        ...EMPTY_RECORDS,
        methods: [
          { name: "Mouse models", category: "animal model", papers: 14 },
          { name: "Flow cytometry", category: null, papers: 1 },
        ],
        trialCount: 2,
      },
    });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    // One collapsed line with the counts; the full list sits inside and opens on click.
    const summary = within(section).getByText("Methods and tools · 2 · 2 clinical trials on record");
    const details = summary.closest("details")!;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    expect(within(details).getByText("Mouse models · 14 papers")).toBeTruthy();
    expect(within(details).getByText("Flow cytometry · 1 paper")).toBeTruthy();
    cleanup();
    stub({ candidates: pool(2), saved: [brief("p1")] });
    await search();
    const bare = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(within(bare).queryByText(/Methods and tools/)).toBeNull();
  });

  it("shows the partnership angle under Why and saves an edit of it", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    const saved = brief("p1");
    saved.generated.angle = "Could validate leads in mouse models.";
    const { calls } = stub({
      candidates: pool(2),
      saved: [saved],
      patch: { brief: { ...saved, edited: { angle: "Trial lead." } } },
    });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(within(section).getByText("Partnership angle")).toBeTruthy();
    expect(within(section).getByText("Could validate leads in mouse models.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit Partnership angle for Person 01" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Partnership angle for Person 01" }), {
      target: { value: "Trial lead." },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH" && c.body?.angle === "Trial lead.")).toBe(true),
    );
    expect(await within(section).findByText("Trial lead.")).toBeTruthy();
  });

  it("shows the no-laboratory-angle sentence as an empty state, and edits from a blank", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    const saved = brief("p1");
    saved.generated.angle = NO_LAB_ANGLE;
    stub({ candidates: pool(2), saved: [saved] });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    const empty = section.querySelector('[data-slot="matcha-brief-no-angle"]')!;
    expect(empty.textContent).toBe(NO_LAB_ANGLE);
    expect(section.querySelector('[data-slot="matcha-brief-angle-role"]')).toBeNull();
    expect(within(section).queryByText(/Drafted before partnership angles/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Partnership angle for Person 01" }));
    const box = screen.getByRole("textbox", { name: "Partnership angle for Person 01" });
    expect((box as HTMLTextAreaElement).value).toBe("");
  });

  it("a brief drafted before angles shows no crash and points to Redraft", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    stub({ candidates: pool(2), saved: [preAngle("p1")] });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(
      within(section).getByText("Drafted before partnership angles. Redraft to add one."),
    ).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Redraft brief for Person 01" })).toBeTruthy();
  });

  it("shows the role in bold before the angle, and saves a role edit with the angle", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    const saved = brief("p1");
    saved.generated.angle = "Could run trials on the cohort.";
    saved.generated.angleRole = "Clinical-trial lead";
    const { calls } = stub({
      candidates: pool(2),
      saved: [saved],
      patch: { brief: { ...saved, edited: { angleRole: "Cohort steward" } } },
    });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    const role = section.querySelector('[data-slot="matcha-brief-angle-role"]')!;
    expect(role.tagName).toBe("STRONG");
    expect(role.textContent).toBe("Clinical-trial lead.");
    expect(role.parentElement!.textContent).toBe(
      "Clinical-trial lead. Could run trials on the cohort.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit Partnership angle for Person 01" }));
    const input = screen.getByRole("textbox", { name: "Partnership role for Person 01" });
    expect((input as HTMLInputElement).value).toBe("Clinical-trial lead");
    fireEvent.change(input, { target: { value: "Cohort steward" } });
    fireEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "PATCH" &&
            c.body?.angleRole === "Cohort steward" &&
            c.body?.angle === "Could run trials on the cohort.",
        ),
      ).toBe(true),
    );
    expect(await within(section).findByText("Cohort steward.")).toBeTruthy();
  });

  it("an older brief with an angle but no role prints the angle unbolded", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    stub({ candidates: pool(2), saved: [brief("p1")] });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(within(section).getByText("Angle for p1.")).toBeTruthy();
    expect(section.querySelector('[data-slot="matcha-brief-angle-role"]')).toBeNull();
  });

  it("splits Methods and tools into Data sources and Methods when the brief labels data sources", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    const saved = brief("p1");
    saved.generated.dataSources = ["Regional stroke registry"];
    const methods = [
      { name: "Regional stroke registry", category: null, papers: 9 },
      { name: "Mouse models", category: "animal model", papers: 7 },
      { name: "mouse  models.", category: null, papers: 2 },
    ];
    stub({ candidates: pool(2), saved: [saved], records: { ...EMPTY_RECORDS, methods } });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    // The near-duplicate merges: two rows, not three.
    const summary = within(section).getByText("Methods and tools · 2");
    fireEvent.click(summary);
    const sources = section.querySelector('[data-slot="matcha-brief-data-sources"]') as HTMLElement;
    const rest = section.querySelector('[data-slot="matcha-brief-method-list"]') as HTMLElement;
    expect(within(sources).getByText("Data sources")).toBeTruthy();
    expect(within(sources).getByText("Regional stroke registry · 9 papers")).toBeTruthy();
    expect(within(rest).getByText("Methods")).toBeTruthy();
    expect(within(rest).getByText("Mouse models · 7 papers")).toBeTruthy();
    expect(within(rest).queryByText(/registry/)).toBeNull();
    cleanup();

    // An older brief (no dataSources): one flat list, unchanged.
    stub({ candidates: pool(2), saved: [brief("p1")], records: { ...EMPTY_RECORDS, methods } });
    await search();
    const flat = await screen.findByRole("region", { name: "Brief for Person 01" });
    expect(flat.querySelector('[data-slot="matcha-brief-data-sources"]')).toBeNull();
    expect(within(flat).queryByText("Data sources")).toBeNull();
    expect(within(flat).getByText("Regional stroke registry · 9 papers")).toBeTruthy();
  });

  it("shows the brief's curated method pills in two groups, counting pills", async () => {
    window.localStorage.setItem("sponsor-match-density", "detailed");
    const saved = brief("p1");
    saved.generated.angle = "Five trials on record and a cohort of scans.";
    saved.generated.angleRole = "Imaging trial site lead";
    saved.generated.dataSources = ["Regional stroke registry", "Stroke registry (regional)"];
    saved.generated.methodPills = [
      { label: "MRI", kind: "method", from: ["Magnetic resonance imaging (MRI) scanner"] },
      {
        label: "Stroke registry",
        kind: "data",
        from: ["Regional stroke registry", "Stroke registry (regional)"],
      },
      { label: "Mouse models", kind: "method", from: ["Mouse models"] },
    ];
    const methods = [
      { name: "Regional stroke registry", category: null, papers: 9 },
      { name: "Stroke registry (regional)", category: null, papers: 2 },
      { name: "Magnetic resonance imaging (MRI) scanner", category: "imaging", papers: 8 },
      { name: "Mouse models", category: "animal model", papers: 7 },
      { name: "Chi-square test", category: "statistics", papers: 6 },
    ];
    stub({ candidates: pool(2), saved: [saved], records: { ...EMPTY_RECORDS, methods } });
    await search();
    const section = await screen.findByRole("region", { name: "Brief for Person 01" });
    const role = section.querySelector('[data-slot="matcha-brief-angle-role"]')!;
    expect(role.textContent).toBe("Imaging trial site lead.");
    expect(role.parentElement!.textContent).toBe(
      "Imaging trial site lead. Five trials on record and a cohort of scans.",
    );

    fireEvent.click(within(section).getByText("Methods and tools · 3"));
    const sources = section.querySelector('[data-slot="matcha-brief-data-sources"]') as HTMLElement;
    const rest = section.querySelector('[data-slot="matcha-brief-method-list"]') as HTMLElement;
    expect(within(sources).getByText("Stroke registry")).toBeTruthy();
    expect(within(sources).queryByText(/Regional stroke registry/)).toBeNull();
    expect(
      [...rest.querySelectorAll("div")].slice(1).map((d) => d.textContent),
    ).toEqual(["MRI", "Mouse models"]);
    // A raw row the model left out (a generic statistic) is not shown.
    expect(within(section).queryByText(/Chi-square/)).toBeNull();
  });

  it("closes the rename box when another search runs", async () => {
    stub({ candidates: pool(3), post: { titleSummary: "cell therapy" } });
    await search();
    fireEvent.click(await screen.findByRole("button", { name: "Rename this search" }));
    screen.getByLabelText("Search title");
    fireEvent.click(screen.getByRole("button", { name: "Re-run match" }));
    await waitFor(() => expect(screen.queryByLabelText("Search title")).toBeNull());
    await screen.findByRole("button", { name: "Rename this search" });
  });

  it("flag off: no brief request, no brief chrome", async () => {
    const { calls } = stub({ candidates: pool(3), saved: [brief("p1")] });
    await search(false);
    expect(calls.some((c) => c.url.startsWith("/api/edit/matcha/brief"))).toBe(false);
    expect(screen.queryByRole("button", { name: /Draft briefs/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename this search" })).toBeNull();
  });
});

describe("Matcha report (PDF)", () => {
  const tick = (i: number) =>
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Shortlist Person ${String(i).padStart(2, "0")}` }),
    );
  const openSpy = () => {
    const open = vi.fn(() => ({ opener: {} }) as unknown as Window);
    vi.stubGlobal("open", open);
    return open;
  };
  const reportUrl = (cwids: string[]) =>
    `/edit/matcha/report?submissionId=sub-1&cwids=${cwids.join(",")}`;

  it("opens the report straight away when every shortlisted PI has a brief", async () => {
    const open = openSpy();
    stub({ candidates: pool(5), saved: [brief("p1"), brief("p2")] });
    await search();
    await screen.findByText("Generated why for p1.");
    tick(1);
    tick(2);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    expect(open).toHaveBeenCalledWith(reportUrl(["p1", "p2"]), "_blank", "noopener");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with nothing ticked, covers the view's PIs that have a brief; disabled when none do", async () => {
    const open = openSpy();
    stub({ candidates: pool(5), saved: [brief("p3")] });
    await search();
    await screen.findByText("Generated why for p3.");
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    expect(open).toHaveBeenCalledWith(reportUrl(["p3"]), "_blank", "noopener");
    cleanup();

    stub({ candidates: pool(3) });
    await search();
    const button = await screen.findByRole("button", { name: "Report (PDF)" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("prompts only when some selected PIs lack a brief, and drafts only those", async () => {
    const open = openSpy();
    const { calls } = stub({ candidates: pool(5), saved: [brief("p1")] });
    await search();
    await screen.findByText("Generated why for p1.");
    tick(1);
    tick(2);
    tick(3);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("2 of 3 shortlisted researchers have no brief yet."),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Open report without them" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(open).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Draft 2 briefs, then open report" }),
    );
    await waitFor(() => expect(open).toHaveBeenCalledWith(reportUrl(["p1", "p2", "p3"]), "_blank"));
    expect(
      briefPosts(calls)
        .map((c) => (c.body as { cwids: string[] }).cwids[0])
        .sort(),
    ).toEqual(["p2", "p3"]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lists a failed draft and offers a link when the tab is blocked", async () => {
    vi.stubGlobal(
      "open",
      vi.fn(() => null),
    );
    stub({ candidates: pool(3), fail: ["p2"] });
    await search();
    tick(1);
    tick(2);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Draft 2 briefs, then open report" }),
    );
    expect(await within(dialog).findByText(/Could not draft: Person 02/)).toBeTruthy();
    // The link appears once EVERY draft has settled (p1 may still be in flight here).
    const link = await within(dialog).findByRole("link", { name: "Open report" });
    expect(link.getAttribute("href")).toBe(reportUrl(["p1", "p2"]));
  });

  it("an observer gets no Draft option, only open-anyway and cancel", async () => {
    const open = openSpy();
    const { calls } = stub({ candidates: pool(3), canEdit: false, saved: [brief("p1")] });
    await search();
    await screen.findByText("Generated why for p1.");
    tick(1);
    tick(2);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Ask a Scholars admin to draft them.")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /^Draft/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open report without them" }));
    expect(open).toHaveBeenCalledWith(reportUrl(["p1", "p2"]), "_blank", "noopener");
    expect(briefPosts(calls)).toHaveLength(0);
  });

  it("counts a brief drafted before partnership angles as missing, and redrafts it", async () => {
    const open = openSpy();
    const { calls } = stub({ candidates: pool(5), saved: [brief("p1"), preAngle("p2")] });
    await search();
    await screen.findByText("Generated why for p2.");
    tick(1);
    tick(2);
    tick(3);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "2 of 3 shortlisted researchers have no brief or one drafted before partnership angles.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Open report as is" })).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Draft 2 briefs, then open report" }),
    );
    await waitFor(() => expect(open).toHaveBeenCalledWith(reportUrl(["p1", "p2", "p3"]), "_blank"));
    expect(
      briefPosts(calls)
        .map((c) => (c.body as { cwids: string[] }).cwids[0])
        .sort(),
    ).toEqual(["p2", "p3"]);
  });

  it("titles a prompt of only angle-less briefs as such", async () => {
    openSpy();
    stub({ candidates: pool(3), saved: [preAngle("p1")] });
    await search();
    await screen.findByText("Generated why for p1.");
    tick(1);
    fireEvent.click(screen.getByRole("button", { name: "Report (PDF)" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "1 of 1 shortlisted researcher has a brief drafted before partnership angles.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Redraft 1 brief, then open report" }),
    ).toBeTruthy();
  });

  it("flag off: no Report button", async () => {
    stub({ candidates: pool(3), saved: [brief("p1")] });
    await search(false);
    expect(screen.queryByRole("button", { name: "Report (PDF)" })).toBeNull();
  });
});

describe("Matcha requester (who is asking)", () => {
  it('titles the search "{requester} — {focus}", and Edit saves the correction into the title', async () => {
    const want = "Quillfin Bio — CAR-T persistence in solid tumors";
    const { calls } = stub({
      candidates: pool(2),
      post: {
        titleSummary: "CAR-T persistence in solid tumors",
        requester: "Northlake Therapeutics",
      },
      patch: {
        title: want,
        titleOverride: want,
        requester: "Northlake Therapeutics",
        requesterOverride: "Quillfin Bio",
      },
    });
    await search();
    const card = () => screen.getByText((_, el) => el?.getAttribute("data-slot") === "matcha-ask");
    expect(card().textContent).toBe("Northlake Therapeutics — CAR-T persistence in solid tumors");
    const line = screen.getByText((_, el) => el?.getAttribute("data-slot") === "matcha-requester");
    expect(line.textContent).toContain("Requester: Northlake Therapeutics");

    fireEvent.click(screen.getByRole("button", { name: "Edit requester" }));
    const input = screen.getByRole("textbox", { name: "Requester (who is asking)" });
    expect((input as HTMLInputElement).value).toBe("Northlake Therapeutics");
    fireEvent.change(input, { target: { value: " Quillfin Bio " } });
    fireEvent.click(within(line).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(card().textContent).toBe(want));
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ submissionId: "sub-1", requester: "Quillfin Bio" });
    // A title composed from the officer's requester is still the generated one, not a Rename.
    expect(screen.getByText("Generated title")).toBeTruthy();
    expect(
      screen.getByText((_, el) => el?.getAttribute("data-slot") === "matcha-requester").textContent,
    ).toContain("Requester: Quillfin Bio");
  });

  it("offers Add requester when the model found none; the fallback title is sentence-cased", async () => {
    stub({ candidates: pool(2), post: { titleSummary: undefined } });
    await search();
    expect(
      screen.getByText((_, el) => el?.getAttribute("data-slot") === "matcha-ask").textContent,
    ).toBe("Immuno-oncology, Cancer Metabolism");
    expect(screen.getByRole("button", { name: "Add requester" })).toBeTruthy();
  });

  it("follows Rename's gate: no requester control with the brief flag off", async () => {
    stub({ candidates: pool(2), post: { requester: "Northlake Therapeutics" } });
    await search(false);
    expect(screen.queryByRole("button", { name: "Edit requester" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add requester" })).toBeNull();
  });
});

describe("purpose picker", () => {
  const BOTH = {
    available: ["general", "industry"] as ("general" | "industry")[],
    opensOn: "industry" as const,
    canDownload: true,
    canEmail: true,
    canReport: true,
    canDraft: true,
  };
  const tiers = () => screen.queryAllByText(/^(strong|good|weak)$/i);

  async function searchWith(purposes?: typeof BOTH) {
    render(<MatchaPanel matchaBrief purposes={purposes} />);
    // With purposes the home page is the revised one: "Request" and "Find researchers".
    fireEvent.change(screen.getByLabelText(purposes ? "Request" : /the ask/i), {
      target: { value: "CAR T collaborators" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: purposes ? "Find researchers" : "Rank researchers" }),
    );
    await screen.findByText("Person 01");
  }
  const searchPost = (calls: Call[]) =>
    calls.find((c) => c.url === "/api/edit/matcha" && c.method === "POST")!;

  it("opens on the last purpose used in this browser, when the sign-in may use it", async () => {
    stub({ candidates: pool(3), saved: [brief("p1")] });
    window.localStorage.setItem("matcha-purpose", "general");
    await searchWith(BOTH);
    const picker = () => screen.getByLabelText("Purpose") as HTMLSelectElement;
    expect(picker().value).toBe("general");
    fireEvent.change(picker(), { target: { value: "industry" } });
    await waitFor(() => expect(window.localStorage.getItem("matcha-purpose")).toBe("industry"));
  });

  it("ignores a remembered purpose the sign-in may not use", async () => {
    stub({ candidates: pool(3), saved: [brief("p1")] });
    window.localStorage.setItem("matcha-purpose", "press");
    await searchWith(BOTH);
    expect((screen.getByLabelText("Purpose") as HTMLSelectElement).value).toBe("industry");
    expect(window.localStorage.getItem("matcha-purpose")).toBe("industry");
  });

  it("is absent without purposes, and the search request is unchanged", async () => {
    const { calls } = stub({ candidates: pool(3), saved: [brief("p1")] });
    await searchWith();
    expect(document.querySelector('[data-slot="matcha-concept-grid"]')).toBeNull();
    expect(document.querySelector('[data-slot="matcha-coverage"]')).not.toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(searchPost(calls).body).not.toHaveProperty("purpose");
    expect(tiers().length).toBeGreaterThan(0);
  });

  it("sends the purpose, and General drops the fit label and saves the switch", async () => {
    const { calls } = stub({ candidates: pool(3), saved: [brief("p1")] });
    await searchWith(BOTH);
    expect(searchPost(calls).body).toMatchObject({ purpose: "industry" });
    const picker = screen.getByLabelText("Purpose") as HTMLSelectElement;
    expect(picker.value).toBe("industry");
    expect(tiers().length).toBeGreaterThan(0);

    // The picker sits in the request strip, and Industry offers the outputs that leave the page.
    expect(picker.closest('[data-slot="matcha-request-strip"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Export/ })).not.toBeNull();

    // Revised wording: one count (no "N → M" in the rail), and the request card's own verbs.
    screen.getByRole("button", { name: "Refresh" });
    screen.getByRole("button", { name: "Edit request" });
    screen.getByRole("heading", { name: "Filter" });
    screen.getByRole("heading", { name: "Rank by" });
    expect(document.querySelector('[data-slot="matcha-facets"]')!.textContent).not.toMatch(/→/);
    // The key sits at the foot of the list in its short form; the longer wording opens on
    // click, not on hover alone.
    const legend = document.querySelector('[data-slot="matcha-list-legend"]') as HTMLElement;
    expect(legend.textContent).toContain("Keyword only");
    expect(legend.textContent).not.toContain("Keyword mention only");
    fireEvent.click(within(legend).getByRole("button", { name: "Keyword only" }));
    screen.getByText("Keyword mention only");
    expect(document.querySelector('[data-slot="matcha-brief-toolbar"]')!.textContent).toBe(
      "Briefs: 1 of 10",
    );

    // The request strip: no concept chips, the original text closed, and no draft button.
    const strip = document.querySelector('[data-slot="matcha-request-strip"]')!;
    expect(document.querySelector('[data-slot="matcha-ask-card"]')).toBeNull();
    expect(strip.querySelector('[data-slot="matcha-ask-concepts"]')).toBeNull();
    expect(strip.textContent).not.toContain("Generated title");
    expect(strip.querySelector('[data-slot="matcha-ask-quote"]')).toBeNull();
    expect(within(strip as HTMLElement).queryByRole("button", { name: /^Draft briefs/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Draft briefs/ })).toHaveLength(1);

    // A row's person cell: the name on its own line, the title beneath (with the department
    // the title does not already name), each with the whole text on hover.
    const row = document.querySelector('[data-slot="matcha-compact-row"]')!;
    expect(within(row as HTMLElement).getByText("Person 01").getAttribute("title")).toBe("Person 01");
    expect(
      within(row as HTMLElement).getByText("Professor · Medicine").getAttribute("title"),
    ).toBe("Professor · Medicine");

    // The revised list rides with the picker: a concept grid, and no weight-proportional meter.
    expect(document.querySelector('[data-slot="matcha-concept-grid"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="matcha-coverage"]')).toBeNull();

    fireEvent.change(picker, { target: { value: "general" } });
    expect(tiers()).toHaveLength(0);
    // General keeps the outputs; its report is the briefing pages, never the scouting report.
    expect(screen.queryByRole("button", { name: /^Export/ })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Report \(PDF\)/ })).toBeNull();
    screen.getByText("Person 03"); // still listed: a purpose never removes anyone by rank
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        submissionId: "sub-1",
        purpose: "general",
      }),
    );
  });

  it("puts the records after the write-up in the detail panel, closed, in one layout per section", async () => {
    const methods = [
      ...Array.from({ length: 10 }, (_, i) => ({
        name: `Method ${String(i + 1).padStart(2, "0")}`,
        category: null,
        papers: 20 - i,
      })),
      // One paper: behind the collapsed line, not a chip.
      { name: `${CONCEPTS[0].term} assay`, category: null, papers: 1 },
      { name: "Other single", category: null, papers: 1 },
    ];
    stub({
      candidates: pool(2),
      saved: [brief("p1")],
      records: { ...EMPTY_RECORDS, methods, trialCount: 2 },
    });
    await searchWith(BOTH);
    // Nothing expands in the list; the records are in the person's detail panel.
    expect(document.querySelector('[data-slot="matcha-records"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const panel = document.querySelector('[data-slot="matcha-detail-panel"]')!;
    const rec = panel.querySelector<HTMLElement>('[data-slot="matcha-records"]')!;
    const toggle = within(rec).getByRole("button", { name: "Other activity" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Counts show while closed only, each one a way in.
    expect(rec.textContent).toContain("Methods and tools 12 · Clinical trials 2");
    within(rec).getByRole("button", { name: "Clinical trials 2" });
    // Outside the tinted write-up, which no longer carries its own records block.
    expect(rec.closest('[data-slot="matcha-brief"]')).toBeNull();
    expect(document.querySelector('[data-slot="matcha-brief"] [data-slot="matcha-brief-records"]')).toBeNull();

    fireEvent.click(toggle);
    expect(within(rec).queryByRole("button", { name: "Methods and tools 12" })).toBeNull();
    expect(rec.textContent).toContain("Sourced from WCM. Not AI-drafted.");
    const chips = rec.querySelectorAll("li");
    expect(chips).toHaveLength(10);
    expect(chips[0].textContent).toBe("Method 0120 papers");
    expect(rec.textContent).toContain("10 with 2 or more papers");
    // The whole phrase is the link.
    expect(within(rec).getByRole("link", { name: "2 clinical trials" })).toBeTruthy();
    const more = within(rec).getByRole("button", { name: "2 more with 1 paper" });
    fireEvent.click(more);
    // Request-matching first, then the rest; names only, mid-dot separated.
    expect(rec.textContent).toContain(`${CONCEPTS[0].term} assay · Other single`);
    expect(rec.textContent).toContain("No funding, appointments or technologies on record.");
  });

  it("has a revised home page: Request, a disabled Find researchers, and Clear", () => {
    stub({ candidates: pool(1) });
    render(<MatchaPanel matchaBrief purposes={BOTH} />);
    screen.getByRole("heading", { level: 1, name: "Matcha" });
    const find = screen.getByRole("button", { name: "Find researchers" }) as HTMLButtonElement;
    expect(find.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    // The purpose is chosen before the search, in the same card as the request.
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    const box = screen.getByLabelText("Request") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "CAR T collaborators" } });
    expect(find.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(box.value).toBe("");
  });
});

describe("Donor interest", () => {
  const ALL = {
    available: ["general", "industry", "donor"] as ("general" | "industry" | "donor")[],
    opensOn: "industry" as const,
    canDownload: true,
    canEmail: true,
    canReport: true,
    canDraft: true,
  };
  const FACTS: Record<string, MatchaPersonFacts> = {
    p1: {
      leadershipTitles: ["Chief, Example Division"],
      namedProfessorship: null,
      honors: [{ name: "Fellow", organization: "Example Society", year: 2025 }],
      seesPatients: false,
    },
    p2: { leadershipTitles: [], namedProfessorship: null, honors: [], seesPatients: true },
    p3: {
      leadershipTitles: [],
      namedProfessorship: "Jane Roe Professor of Example",
      honors: [],
      seesPatients: true,
    },
  };
  const donorBrief = (cwid: string) =>
    brief(cwid, {
      generated: { why: `Plain summary for ${cwid}.`, topics: [], removedCount: 0 },
    });
  const rowNames = () =>
    [...document.querySelectorAll('[data-slot="matcha-compact-row"]')].map((r) =>
      r.querySelector("[title]")!.getAttribute("title"),
    );

  async function searchAndSwitch(over: Partial<Parameters<typeof stub>[0]> = {}) {
    const stubbed = stub({
      candidates: pool(3),
      facts: FACTS,
      savedFor: (p) => (p === "donor" ? [donorBrief("p2")] : [brief("p1")]),
      ...over,
    });
    render(<MatchaPanel matchaBrief purposes={ALL} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "donor" } });
    return stubbed;
  }

  it("reloads the briefs in the donor style once the switch is saved", async () => {
    const { calls } = await searchAndSwitch();
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url.startsWith("/api/edit/matcha/brief?") && c.method === "GET"),
      ).toHaveLength(2),
    );
    const patchAt = calls.findIndex((c) => c.method === "PATCH");
    const getAt = calls.findLastIndex((c) => c.url.startsWith("/api/edit/matcha/brief?"));
    expect(getAt).toBeGreaterThan(patchAt);
    // The industry write-up is gone from the list; the donor one shows, under its own heading.
    await waitFor(() =>
      expect(document.querySelector('[data-slot="matcha-brief-toolbar"]')!.textContent).toBe(
        "Briefs: 1 of 10",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    await screen.findByText("Plain summary for p2.");
    screen.getAllByText("What they do, in plain language");
  });

  it("closes the report prompt, which lists the last style's missing briefs", async () => {
    stub({ candidates: pool(3), facts: FACTS, saved: [brief("p1")] });
    render(<MatchaPanel matchaBrief purposes={ALL} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    fireEvent.click(screen.getByLabelText("Select Person 02"));
    fireEvent.click(await screen.findByRole("button", { name: "Report (PDF)" }));
    await screen.findByText("1 of 1 shortlisted researcher has no brief yet.");
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "donor" } });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("drops a draft that lands after a switch to another style", async () => {
    const { calls, held } = stub({
      candidates: pool(3),
      facts: FACTS,
      hold: true,
      savedFor: (p) => (p === "donor" ? [donorBrief("p2")] : []),
    });
    render(<MatchaPanel matchaBrief purposes={ALL} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    fireEvent.click(await screen.findByRole("button", { name: /Draft briefs/ }));
    await waitFor(() => expect(held).toHaveLength(3));
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "donor" } });
    const toolbar = () =>
      document.querySelector('[data-slot="matcha-brief-toolbar"]')!.textContent;
    await waitFor(() => expect(toolbar()).toBe("Briefs: 1 of 10"));
    held.splice(0).forEach((r) => r());
    await new Promise((r) => setTimeout(r, 50));
    // Only the saved donor write-up: no industry draft, and none counted as failed.
    expect(toolbar()).toBe("Briefs: 1 of 10");
    expect(briefPosts(calls)).toHaveLength(3);
  });

  it("shows nothing when the brief GET still answers in the old style", async () => {
    // A lagging server: the switch is saved, but the GET still reads the industry purpose.
    const { calls } = await searchAndSwitch({
      savedFor: () => [brief("p1")],
      styleFor: () => "industry",
    });
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url.startsWith("/api/edit/matcha/brief?") && c.method === "GET"),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-slot="matcha-brief-toolbar"]')!.textContent).toBe(
        "Briefs: none drafted",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    expect(screen.queryByText("Generated why for p1. Second sentence.")).toBeNull();
    expect(screen.queryByRole("button", { name: /Draft briefs/ })).toBeNull();
  });

  it("loads the facts live, flags rows with them, and filters without re-ranking", async () => {
    const { calls } = await searchAndSwitch();
    await waitFor(() =>
      expect(
        calls.find((c) => c.url === "/api/edit/matcha/facts" && c.body?.purpose === "donor")?.body,
      ).toEqual({
        cwids: ["p1", "p2", "p3"],
        purpose: "donor",
        onTopic: { sets: [["D_x"]], byCwid: { p1: [0], p2: [0], p3: [0] } },
      }),
    );
    await screen.findByText("Chief, Example Division");
    screen.getByText("Fellow, Example Society, 2025");
    screen.getByText("Named professorship");
    expect(rowNames()).toEqual(["Person 01", "Person 02", "Person 03"]);

    const group = document.querySelector<HTMLElement>('[data-slot="matcha-purpose-filters"]')!;
    const leader = within(group).getByRole("checkbox", { name: /Has a leadership role/ });
    const patients = within(group).getByRole("checkbox", { name: /Sees patients/ });
    expect((leader as HTMLInputElement).checked).toBe(false);
    expect((patients as HTMLInputElement).checked).toBe(false);
    expect(group.textContent).toContain("Has a leadership role2");

    fireEvent.click(leader);
    expect(rowNames()).toEqual(["Person 01", "Person 03"]);
    fireEvent.click(patients);
    expect(rowNames()).toEqual(["Person 03"]);
    // A chip names each filter, and Clear drops them.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(rowNames()).toEqual(["Person 01", "Person 02", "Person 03"]);

    // The detail panel shows the facts as facts.
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const leadership = document.querySelector<HTMLElement>('[data-slot="matcha-detail-leadership"]')!;
    expect(leadership.textContent).toContain("Chief, Example Division");
    expect(document.querySelector('[data-slot="matcha-detail-honors"]')!.textContent).toMatch(
      /^Honors1/,
    );
  });

  it("lists the open person's notable papers on the topic, with the profile's cited-in line", async () => {
    await searchAndSwitch({
      facts: {
        ...FACTS,
        p1: {
          ...FACTS.p1,
          notablePapers: [
            {
              pmid: "777",
              title: "An invented notable paper",
              journal: "Example Journal",
              year: 2023,
              role: "senior author",
              citedIn: "Cited in 2 clinical guidelines · 40 citations",
            },
          ],
        },
      },
    });
    await screen.findByText("Chief, Example Division");
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const notable = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="matcha-detail-notable"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(notable.textContent).toContain("An invented notable paper");
    expect(notable.textContent).toContain("Example Journal · 2023 · senior author");
    expect(notable.textContent).toContain("Cited in 2 clinical guidelines · 40 citations");
    expect(within(notable).getByRole("link").getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/777/",
    );
  });

  it("shows leadership under Press and General too, honors under Press only", async () => {
    stub({ candidates: pool(3), facts: FACTS, saved: [brief("p1")] });
    render(
      <MatchaPanel
        matchaBrief
        purposes={{ ...ALL, available: ["general", "industry", "donor", "press"] }}
      />,
    );
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    for (const [purpose, honors] of [
      ["press", true],
      ["general", false],
    ] as const) {
      const picker = screen.getByLabelText("Purpose") as HTMLSelectElement;
      fireEvent.change(picker, { target: { value: purpose } });
      expect(picker.value).toBe(purpose);
      fireEvent.click(await screen.findByRole("button", { name: /Open details for ?Person 01/ }));
      await waitFor(() =>
        expect(
          document.querySelector('[data-slot="matcha-detail-leadership"]')?.textContent,
        ).toContain("Chief, Example Division"),
      );
      expect(document.querySelector('[data-slot="matcha-detail-honors"]') != null).toBe(honors);
    }
  });

  it("offers briefing pages, the copy list and email, never the sheet", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await searchAndSwitch();
    await screen.findByText("Chief, Example Division");
    fireEvent.click(screen.getByRole("button", { name: /^Export/ }));
    const menu = document.querySelector<HTMLElement>('[data-slot="matcha-export-menu"]')!;
    expect(menu.textContent).not.toMatch(/xlsx|Compact sheet/);
    fireEvent.click(within(menu).getByRole("button", { name: "Copy list: all 3 shown" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0][0]).toBe(
      [
        "Person 01\nProfessor · Medicine",
        "Person 02\nProfessor · Medicine\nPlain summary for p2.",
        "Person 03\nProfessor · Surgery",
      ].join("\n\n"),
    );
    screen.getByText("Copied 3 people to the clipboard.");

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Person 01" }));
    const bar = document.querySelector<HTMLElement>('[data-slot="matcha-shortlist"]')!;
    within(bar).getByRole("button", { name: "Briefing pages" });
    within(bar).getByRole("button", { name: "Copy list" });
    // Email is offered under every purpose to a sign-in that may email.
    within(bar).getByRole("button", { name: "Email (BCC)" });
    expect(within(bar).queryByRole("button", { name: /Export/ })).toBeNull();
  });
});

describe("Industry translational record", () => {
  const ALL = {
    available: ["general", "industry", "donor"] as ("general" | "industry" | "donor")[],
    opensOn: "industry" as const,
    canDownload: true,
    canEmail: true,
    canReport: true,
    canDraft: true,
  };
  const base = { leadershipTitles: [], namedProfessorship: null, honors: [], seesPatients: false };
  const empty = { technologies: [], industryTrials: [], industryAgreements: [] };
  const NEXT_YEAR = new Date().getFullYear() + 1;
  const FACTS: Record<string, MatchaPersonFacts> = {
    p1: {
      ...base,
      disclosures: [{ group: "Ownership", entities: ["Sample Devices"] }],
      translational: {
        onTopic: {
          patents: {
            count: 1,
            fromYear: 2015,
            toYear: 2015,
            papers: [{ pmid: "4242", title: "An example paper", year: 2015 }],
          },
        },
        career: {
          patents: {
            count: 2,
            fromYear: 2011,
            toYear: 2015,
            papers: [
              { pmid: "4242", title: "An example paper", year: 2015 },
              { pmid: "4141", title: "An earlier paper", year: 2011 },
            ],
          },
        },
        technologies: [
          { title: "An example assay", url: "https://example.org/t/1", patentStatus: "Issued" },
        ],
        industryTrials: [
          {
            title: "An example device trial",
            nctNumber: "NCT00000001",
            shortTitle: "Example Stent in Example Disease",
            phase: "Phase 2",
            status: "Recruiting",
            startYear: 2023,
            sponsor: "Example Devices Inc",
          },
        ],
        // Newest first, as loaded; the panel puts the active one first.
        industryAgreements: [
          {
            title: "An ended research agreement",
            funder: "Other Devices",
            role: "PI",
            startYear: 2015,
            endYear: 2018,
          },
          {
            title: "An example research agreement",
            funder: "Sample Devices",
            role: "PI",
            startYear: 2023,
            endYear: NEXT_YEAR,
          },
        ],
      },
    },
    // Known, and nothing: no flag, no section, no "none".
    p2: { ...base, disclosures: [], translational: { ...empty, career: {}, onTopic: {} } },
  };
  const flags = () =>
    [...document.querySelectorAll('[data-slot="matcha-row-flag"]')].map((f) => f.textContent);

  // One set, sent once, which every person in the pool matched on.
  const ON_TOPIC = { sets: [["D_x"]], byCwid: { p1: [0], p2: [0], p3: [0] } };
  // The file's own `search()` renders the panel with purposes off.
  const legacySearch = search;
  async function searchIndustry() {
    const stubbed = stub({ candidates: pool(3), facts: FACTS, saved: [brief("p1")] });
    render(<MatchaPanel matchaBrief purposes={ALL} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    return stubbed;
  }

  it("posts each person's own descriptors, flags the row, and opens each count's papers", async () => {
    const { calls } = await searchIndustry();
    await waitFor(() =>
      expect(calls.find((c) => c.url === "/api/edit/matcha/facts")?.body).toEqual({
        cwids: ["p1", "p2", "p3"],
        purpose: "industry",
        onTopic: ON_TOPIC,
      }),
    );
    // Count and years first: the flag pill cuts long text off at the end.
    await screen.findByText("1 paper (2015) cited by patents, on this topic", {
      selector: '[data-slot="matcha-row-flag"]',
    });
    // One flag in all: the people with nothing carry no line, and the order is the ranking's.
    expect(flags()).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const section = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
    const cited = section.querySelector<HTMLElement>('[data-slot="matcha-detail-cited-papers"]')!;
    // One section, two views of it: on topic by default; no trials section (there are none).
    expect(section.querySelectorAll('[data-slot="matcha-detail-cited-papers"]')).toHaveLength(1);
    const tabs = within(cited).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["On this topic · 1", "All · 2"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(section.textContent).not.toContain("Cited by trials");
    // The run's facts carry no lists: the open person is asked for again, with them.
    expect(section.textContent).toContain("Loading the papers");
    await waitFor(() => expect(section.textContent).not.toContain("Loading the papers"));
    expect(calls.filter((c) => c.url === "/api/edit/matcha/facts").map((c) => c.body)).toEqual([
      // The rows read the patents; the methods section's tools only for the open person.
      { cwids: ["p1", "p2", "p3"], purpose: "industry", onTopic: ON_TOPIC },
      {
        cwids: ["p1"],
        purpose: "industry",
        onTopic: ON_TOPIC,
        methods: expect.any(Array),
        papers: true,
      },
    ]);
    const hrefs = (el: HTMLElement) =>
      [...el.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs(cited)).toEqual(["https://pubmed.ncbi.nlm.nih.gov/4242/"]);
    fireEvent.click(tabs[1]);
    expect(hrefs(cited)).toEqual([
      "https://pubmed.ncbi.nlm.nih.gov/4242/",
      "https://pubmed.ncbi.nlm.nih.gov/4141/",
    ]);
    const part = (slot: string) => section.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
    expect(hrefs(part("matcha-detail-technologies"))).toEqual(["https://example.org/t/1"]);
    expect(hrefs(part("matcha-detail-industry-trials"))).toEqual([
      "https://clinicaltrials.gov/study/NCT00000001",
    ]);
    expect(part("matcha-detail-technologies").textContent).toMatch(/^Technologies on file1/);
    expect(part("matcha-detail-industry-trials").textContent).toMatch(
      /^Industry-sponsored trials led1/,
    );
    expect(part("matcha-detail-agreements").textContent).toMatch(/^Industry agreements2/);
    // Company first, then role, years and status; active first.
    expect(
      [...part("matcha-detail-agreements").querySelectorAll("div.font-medium")].map(
        (d) => d.textContent,
      ),
    ).toEqual([
      `Sample Devices · PI · 2023 to ${NEXT_YEAR} · active`,
      "Other Devices · PI · 2015 to 2018 · ended",
    ]);
    // The short title is the link; the registered title is its hover. Sponsor leads the meta.
    const trialLink = within(part("matcha-detail-industry-trials")).getByRole("link");
    expect(trialLink.textContent).toBe("Example Stent in Example Disease");
    expect(trialLink.getAttribute("title")).toBe("An example device trial");
    expect(part("matcha-detail-industry-trials").textContent).toContain(
      "Example Devices Inc · Phase 2 · NCT00000001",
    );
    // The ties line under the actions leads to the sections behind its counts.
    expect(part("matcha-detail-ties").textContent).toBe(
      "Industry ties: 1 active agreement · 1 company on file",
    );
    // The spec's order: agreements, technologies, trials, cited, relationships, then the rest of
    // the evidence, closed. No methods: they come from a write-up, and this person has none.
    expect(
      [...section.querySelectorAll("section[data-slot]")].map((el) => el.getAttribute("data-slot")),
    ).toEqual([
      "matcha-brief",
      "matcha-detail-agreements",
      "matcha-detail-technologies",
      "matcha-detail-industry-trials",
      "matcha-detail-cited-papers",
      "matcha-detail-relationships",
      "matcha-records",
    ]);
    expect(part("matcha-detail-evidence").hasAttribute("open")).toBe(true);
    expect(part("matcha-detail-evidence").textContent).toMatch(/^Evidence by concept/);
    expect(section.textContent).toContain("Company relationships on file");
    expect(section.textContent).toContain("Ownership: Sample Devices");
    // Never Press's disclosures block under Industry.
    expect(document.querySelector('[data-slot="matcha-detail-disclosures"]')).toBeNull();
  });

  it("shows no section, zero or 'none' for a person with nothing", async () => {
    await searchIndustry();
    await screen.findByText("1 paper (2015) cited by patents, on this topic");
    for (const who of ["Person 02", "Person 03"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`Open details for ?${who}`) }));
      const detail = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
      expect(detail.querySelector('[data-slot="matcha-detail-cited-papers"]')).toBeNull();
      expect(detail.textContent).not.toMatch(/None on file|cited by|0 papers/i);
    }
  });

  it("Donor: flags the open trials led and shows the reach, with each person's descriptors", async () => {
    const DONOR: Record<string, MatchaPersonFacts> = {
      p1: {
        ...base,
        reach: {
          onTopic: {
            guidelines: {
              count: 2,
              fromYear: 2012,
              toYear: 2020,
              papers: [{ pmid: "5151", title: "A guideline-cited paper", year: 2020 }],
            },
          },
          openTrials: [
            {
              title: "An example trial",
              nctNumber: "NCT00000002",
              shortTitle: null,
              phase: "Phase 2",
              status: "Recruiting",
              startYear: 2023,
              sponsor: null,
            },
          ],
          recentClip: {
            title: "An example clip",
            url: "https://example.org/n/1",
            outlet: "Example News",
            year: 2026,
          },
        },
      },
      // Known, and nothing: no flag, no section, no "none".
      p2: { ...base, reach: { onTopic: {}, career: {}, openTrials: [], recentClip: null } },
    };
    const { calls } = stub({ candidates: pool(3), facts: DONOR, saved: [brief("p1")] });
    render(<MatchaPanel matchaBrief purposes={{ ...ALL, opensOn: "donor" }} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heart failure" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    await screen.findByText("Leads 1 open trial", { selector: '[data-slot="matcha-row-flag"]' });
    expect(flags()).toEqual(["Leads 1 open trial"]);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const section = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
    expect(
      section.querySelector('[data-slot="matcha-detail-reach"]')!.textContent,
    ).toMatch(/^Open trials led1An example trialPhase 2 · Recruiting · started 2023 · NCT00000002$/);
    expect(
      section.querySelector('[data-slot="matcha-detail-evidence"]')!.hasAttribute("open"),
    ).toBe(true);
    // On-topic papers only: one list, no control.
    const cited = section.querySelector<HTMLElement>('[data-slot="matcha-detail-cited-papers"]')!;
    expect(cited.textContent).toMatch(/^Cited by guidelines2/);
    expect(within(cited).queryByRole("tab")).toBeNull();
    expect(section.textContent).toContain("Example News · 2026");
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url === "/api/edit/matcha/facts").map((c) => c.body),
      ).toContainEqual({ cwids: ["p1"], purpose: "donor", onTopic: ON_TOPIC, papers: true }),
    );
    // Never Industry's record under Donor.
    expect(document.querySelector('[data-slot="matcha-detail-technologies"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    expect(document.querySelector('[data-slot="matcha-detail-reach"]')).toBeNull();
  });

  it("asks for no facts while purposes are off", async () => {
    const { calls } = stub({ candidates: pool(3), facts: FACTS, saved: [brief("p1")] });
    await legacySearch();
    await screen.findByText("Generated why for p1.");
    expect(calls.some((c) => c.url === "/api/edit/matcha/facts")).toBe(false);
    expect(flags()).toHaveLength(0);
  });
});

describe("Press comment", () => {
  const PRESS = {
    available: ["general", "industry", "donor", "press"] as (
      | "general"
      | "industry"
      | "donor"
      | "press"
    )[],
    opensOn: "press" as const,
    canDownload: false,
    canEmail: false,
    canReport: true,
    canDraft: true,
  };
  const since = new Date().getFullYear() - 4;
  const base = { leadershipTitles: [], namedProfessorship: null, honors: [], seesPatients: false };
  const FACTS: Record<string, MatchaPersonFacts> = {
    p1: {
      ...base,
      leadershipTitles: ["Chief, Example Division"],
      publishedName: "Person 01, MD",
      timesQuoted: 2,
      disclosures: [{ group: "Ownership", entities: ["Sample Devices"] }],
      inferredConflicts: [
        {
          pmid: "4242",
          title: "An example paper",
          year: 2024,
          sourceSentence: "P.O. consults for <i>Example Bio</i>.",
        },
      ],
    },
    p2: { ...base, timesQuoted: 0, disclosures: [], inferredConflicts: [] },
  };
  // p1 published on the topic this year, p2 has no year (unknown), p3 last did long ago.
  const candidates = () =>
    pool(14).map((c) =>
      c.cwid === "p2"
        ? c
        : { ...c, latestOnTopicYear: c.cwid === "p3" ? since - 1 : since + 1 },
    );
  const pressBrief = (cwid: string) =>
    brief(cwid, {
      generated: { why: `Can speak to ${cwid}.`, angle: "", topics: [], removedCount: 0 },
    });
  const rowNames = () =>
    [...document.querySelectorAll('[data-slot="matcha-compact-row"]')].map((r) =>
      r.querySelector("[title]")!.getAttribute("title"),
    );

  async function pressSearch() {
    const stubbed = stub({ candidates: candidates(), facts: FACTS, saved: [pressBrief("p2")] });
    render(<MatchaPanel matchaBrief purposes={PRESS} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heat waves" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    return stubbed;
  }

  it("opens on Press, loads the Press facts, flags rows and starts on the five-year filter", async () => {
    const { calls } = await pressSearch();
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/edit/matcha")?.body).toMatchObject(
      { purpose: "press" },
    );
    await waitFor(() =>
      expect(calls.find((c) => c.url === "/api/edit/matcha/facts")?.body).toMatchObject({
        purpose: "press",
      }),
    );
    await screen.findAllByText(`Published on this in ${since + 1}`, {
      selector: '[data-slot="matcha-row-flag"]',
    });
    screen.getByText("Quoted 2 times since Sep 2026", { selector: '[data-slot="matcha-row-flag"]' });
    // Donor's flags are not Press's.
    expect(screen.queryByText("Chief, Example Division")).toBeNull();

    // The five-year filter is on: the old one goes, the unknown year stays, the order holds.
    expect(rowNames().slice(0, 3)).toEqual(["Person 01", "Person 02", "Person 04"]);
    const group = document.querySelector<HTMLElement>('[data-slot="matcha-purpose-filters"]')!;
    const recent = within(group).getByRole("checkbox", {
      name: new RegExp(`Published on this since ${since}`),
    });
    const quoted = within(group).getByRole("checkbox", { name: /Quoted in the press before/ });
    expect((recent as HTMLInputElement).checked).toBe(true);
    expect((quoted as HTMLInputElement).checked).toBe(false);
    fireEvent.click(recent);
    expect(rowNames().slice(0, 3)).toEqual(["Person 01", "Person 02", "Person 03"]);
    fireEvent.click(quoted);
    expect(rowNames()).toEqual(["Person 01"]);
  });

  it("drafts the top 10 shown with no click, then offers Draft more for the rest", async () => {
    const { calls } = await pressSearch();
    // p2 already has a write-up; p3 is filtered out. Nine drafts, no click.
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(9));
    expect(briefPosts(calls).map((c) => (c.body as { cwids: string[] }).cwids[0])).toEqual([
      "p1",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
      "p11",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Draft more" }));
    await waitFor(() => expect(briefPosts(calls)).toHaveLength(12));
    expect(
      briefPosts(calls)
        .slice(9)
        .map((c) => (c.body as { cwids: string[] }).cwids[0]),
    ).toEqual(["p12", "p13", "p14"]);
  });

  it("drafts nothing on a switch to Press from an open search, only Draft more", async () => {
    const { calls } = stub({ candidates: candidates(), facts: FACTS, saved: [pressBrief("p2")] });
    render(<MatchaPanel matchaBrief purposes={{ ...PRESS, opensOn: "industry" }} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "heat waves" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "press" } });
    await waitFor(() =>
      expect(
        calls.filter((c) => c.url.startsWith("/api/edit/matcha/brief?") && c.method === "GET"),
      ).toHaveLength(2),
    );
    await screen.findByRole("button", { name: "Draft more" });
    await new Promise((r) => setTimeout(r, 50));
    expect(briefPosts(calls)).toHaveLength(0);
  });

  it("drafts nothing when a saved Press search is opened from Recent", async () => {
    const { calls } = stub({
      candidates: candidates(),
      facts: FACTS,
      saved: [pressBrief("p2")],
      history: [
        {
          id: "sub-1",
          description: "heat waves",
          title: "Heat waves",
          engine: "spine",
          candidateCount: 14,
          submittedByName: "Officer One",
          createdAt: "2026-11-01T00:00:00.000Z",
          purpose: "press",
        },
      ],
    });
    render(<MatchaPanel matchaBrief purposes={PRESS} />);
    fireEvent.click(await screen.findByRole("button", { name: "Heat waves" }));
    await screen.findByText("Person 01");
    await screen.findByRole("button", { name: "Draft more" });
    await new Promise((r) => setTimeout(r, 50));
    expect(briefPosts(calls)).toHaveLength(0);
  });

  it("offers the copy list only, with the name as published", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await pressSearch();
    const toolbar = () => document.querySelector('[data-slot="matcha-brief-toolbar"]')?.textContent;
    await waitFor(() => expect(toolbar()).toBe("Briefs: 10 of 10"));
    fireEvent.click(screen.getByRole("button", { name: /^Export/ }));
    const menu = document.querySelector<HTMLElement>('[data-slot="matcha-export-menu"]')!;
    expect(menu.textContent).not.toMatch(/xlsx|Compact sheet|Report|Briefing/);
    fireEvent.click(within(menu).getByRole("button", { name: "Copy list: all 13 shown" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const text = writeText.mock.calls[0][0];
    expect(text.startsWith("Person 01, MD\nProfessor · Medicine\nFresh why p1. More.")).toBe(true);
    expect(text).not.toMatch(/Sample Devices|Example Bio|conflict/);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Person 01" }));
    const bar = document.querySelector<HTMLElement>('[data-slot="matcha-shortlist"]')!;
    within(bar).getByRole("button", { name: "Copy list" });
    expect(within(bar).queryByRole("button", { name: /Email|Export|Report|Briefing/ })).toBeNull();
  });

  it("shows disclosures, and inferred conflicts as sentences, never as a verdict", async () => {
    await pressSearch();
    await screen.findByText("Quoted 2 times since Sep 2026", {
      selector: '[data-slot="matcha-row-flag"]',
    });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const detail = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
    // The header says who this is; years ride the evidence.
    expect(detail.textContent).not.toContain("Published on this in");
    expect(detail.textContent).not.toMatch(/latest \d{4}/);
    const section = document.querySelector<HTMLElement>(
      '[data-slot="matcha-detail-disclosures"]',
    )!;
    expect(section.textContent).toContain("Ownership: Sample Devices");
    // The gate line under the actions leads to both sections.
    const ties = detail.querySelector<HTMLElement>('[data-slot="matcha-detail-ties"]')!;
    expect(ties.textContent).toBe(
      "Disclosures: 1 company on file · possible conflicts in 1 paper, not confirmed",
    );
    // Possible conflicts are their own section, right after, the caveat first.
    expect(section.nextElementSibling?.getAttribute("data-slot")).toBe("matcha-detail-inferred");
    const inferred = document.querySelector<HTMLElement>('[data-slot="matcha-detail-inferred"]')!;
    expect(inferred.querySelector("p")!.textContent).toMatch(
      /^Not confirmed\. Read automatically from disclosure statements in 1 paper \(2024\)\./,
    );
    within(inferred).getByText(/Show the 1 source statement$/);
    // PubMed inline markup renders as markup, never as literal tags.
    const quote = inferred.querySelector("blockquote")!;
    expect(quote.textContent).toBe("P.O. consults for Example Bio.");
    expect(quote.querySelector("i")?.textContent).toBe("Example Bio");
    expect(within(inferred).getByRole("link", { name: "An example paper" }).getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/4242/",
    );
    expect(inferred.textContent).toContain("2024 · PMID 4242");
    expect(inferred.textContent).not.toMatch(/undisclosed|gap|High|tier|status/i);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 02/ }));
    const none = document.querySelector<HTMLElement>('[data-slot="matcha-detail-disclosures"]')!;
    expect(none.textContent).toContain("None on file");
    expect(document.querySelector('[data-slot="matcha-detail-inferred"]')).toBeNull();
  });
});

describe("revised list helpers", () => {
  const concept = (term: string, centrality: number): MatchaConcept =>
    ({ term, kind: "concept", members: [term], centrality, weightFactor: 1 }) as MatchaConcept;
  const ev = (term: string, strength: "tagged" | "mention") => ({
    term,
    evidence: { kind: "publications", strength, text: "", count: 1 },
    pubCount: 1,
    keyPaper: { descriptorUis: [], contentQuery: term },
  });

  it("marks a concept by how the person matched it, heaviest concept first", () => {
    const person = {
      ...pool(1)[0],
      contributions: [
        { term: "A", rank: 1 },
        { term: "B", rank: 2 },
        { term: "C", rank: 3 },
        // No evidence block shipped (they are capped), but the contribution says how it matched.
        { term: "E", rank: 4, match: "tagged" },
      ],
      searchEvidence: [ev("A", "tagged"), ev("B", "mention")],
    } as MatchaCandidate;
    const marks = conceptMarks(person, [
      concept("D", 0.4),
      concept("A", 0.9),
      concept("B", 0.8),
      concept("C", 0.7),
      concept("E", 0.6),
      concept("Muted", 0),
    ]);
    expect(marks.map((m) => [m.concept.term, m.mark])).toEqual([
      ["A", "records"],
      ["B", "keyword"], // free-text hit only
      ["C", "keyword"], // ranked under it, no evidence shipped
      ["E", "records"],
      ["D", "none"],
    ]);
  });

  it("writes one count line", () => {
    expect(peopleSummary(87, 87, true)).toBe("87 full-time faculty");
    expect(peopleSummary(24, 87, true)).toBe("24 of 87 full-time faculty");
    expect(peopleSummary(1, 1, false)).toBe("1 person");
    expect(peopleSummary(90, 167, false)).toBe("90 of 167 people");
  });
});

describe("gridColumnCount", () => {
  it("gives the fifth concept its own column, and folds into Others only from six", () => {
    expect([1, 4, 5, 6, 9].map(gridColumnCount)).toEqual([1, 4, 5, 4, 4]);
  });
});

describe("Clinical expertise", () => {
  const CLINICAL = {
    available: ["general", "clinical"] as ("general" | "clinical")[],
    opensOn: "clinical" as const,
    canDownload: true,
    canEmail: true,
    canReport: true,
    canDraft: true,
  };
  const base = { leadershipTitles: [], namedProfessorship: null, honors: [], seesPatients: true };
  const noReach = { onTopic: {}, career: {}, openTrials: [], recentClip: null };
  const FACTS: Record<string, MatchaPersonFacts> = {
    p1: {
      ...base,
      reach: noReach,
      clinicalProfile: {
        specialties: ["Cardiology", "Example Electrophysiology"],
        boardCertifications: [{ board: "Example Board of Medicine", specialty: "Cardiology" }],
        url: "https://example.org/doctors/1",
      },
      topicTrials: [
        {
          title: "An example ablation trial",
          nctNumber: "NCT00000009",
          phase: "Phase 3",
          status: "Completed",
          startYear: 2019,
          sponsor: null,
        },
      ],
    },
    p2: {
      ...base,
      reach: {
        ...noReach,
        onTopic: { guidelines: { count: 2, fromYear: 2012, toYear: 2020 } },
      },
      topicTrials: [],
    },
    // Known, and nothing: no flag, no section.
    p3: { ...base, reach: noReach, topicTrials: [] },
  };
  const flags = () =>
    [...document.querySelectorAll('[data-slot="matcha-row-flag"]')].map((f) => f.textContent);

  it("flags trials led on the topic, guideline-cited papers and the matched board, and shows the clinical sections", async () => {
    const candidates = pool(3);
    candidates[2].searchEvidence = [
      ...(candidates[2].searchEvidence ?? []),
      {
        term: "__match__",
        evidence: { kind: "clinical", specialty: "Cardiology", boardCertified: true },
        pubCount: 10,
        keyPaper: { descriptorUis: ["D_x"], contentQuery: "__match__" },
      } as NonNullable<MatchaCandidate["searchEvidence"]>[number],
    ];
    const { calls } = stub({ candidates, facts: FACTS, saved: [brief("p1")] });
    render(<MatchaPanel matchaBrief purposes={CLINICAL} />);
    fireEvent.change(screen.getByLabelText("Request"), { target: { value: "atrial fibrillation" } });
    fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
    await screen.findByText("Person 01");
    await screen.findByText("Led 1 trial on this topic", {
      selector: '[data-slot="matcha-row-flag"]',
    });
    expect(flags()).toContain("Board certified in Cardiology");
    expect(flags()).toContain("2 papers (2012 to 2020) cited in guidelines, on this topic");
    // The rows' facts ask for each person's on-topic descriptors (trials on the topic).
    expect(
      calls.some(
        (c) =>
          c.url === "/api/edit/matcha/facts" &&
          c.body?.purpose === "clinical" &&
          c.body?.onTopic != null,
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    const detail = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
    const clinical = detail.querySelector<HTMLElement>('[data-slot="matcha-detail-clinical"]')!;
    expect(clinical.textContent).toContain("Board certified in Cardiology");
    // The specialty only, as public search cards show it: never the certifying board.
    expect(clinical.textContent).not.toContain("Example Board of Medicine");
    // A specialty the board certification already names is not repeated.
    expect(clinical.textContent).toContain("Specialties: Example Electrophysiology");
    expect(
      within(clinical).getByRole("link", { name: "Clinical profile on weillcornell.org" }),
    ).toHaveProperty("href", "https://example.org/doctors/1");
    expect(
      detail.querySelector('[data-slot="matcha-detail-topic-trials"]')!.textContent,
    ).toMatch(/Trials led on this topic1.*An example ablation trialPhase 3 · Completed · started 2019 · NCT00000009/);

    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 03/ }));
    const empty = document.querySelector<HTMLElement>('[data-slot="matcha-detail"]')!;
    expect(empty.querySelector('[data-slot="matcha-detail-clinical"]')).toBeNull();
    expect(empty.querySelector('[data-slot="matcha-detail-topic-trials"]')).toBeNull();
  });
});
