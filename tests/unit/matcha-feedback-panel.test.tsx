/**
 * Matcha feedback on the revised results page: the toolbar button, the detail panel's question,
 * the list's mark column and the verdict bar. Names, ids and the request are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { MatchaPanel } from "@/components/edit/matcha-panel";
import { TIER_LABEL } from "@/components/edit/matcha/shared";
import { feedbackKey } from "@/components/edit/matcha/feedback";
import type { MatchaCandidate, MatchaConcept } from "@/lib/api/matcha-contract";
import { FEEDBACK_TIERS_SHOWN } from "@/lib/edit/matcha-feedback";

const API = "/api/edit/matcha/feedback";
const USER = "u1";

const concept = (term: string, centrality: number): MatchaConcept => ({
  term,
  kind: "concept",
  members: [term],
  centrality,
  weightFactor: 1.0,
});
const CONCEPTS = [concept("Immuno-oncology", 0.9), concept("Cancer Metabolism", 0.8)];

/** `reversed`: the best fit sorts last by name, so a Fit place and an A to Z place differ. */
function pool(n: number, reversed: boolean): MatchaCandidate[] {
  return Array.from({ length: n }, (_, i) => {
    const rank = i + 1;
    return {
      cwid: `p${rank}`,
      name: `Person ${String(reversed ? n + 1 - rank : rank).padStart(2, "0")}`,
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

const mark = (cwid: string, verdict: "yes" | "maybe" | "no") => ({
  cwid,
  verdict,
  reason: null,
  familiarity: null,
  note: null,
  submissionId: "sub-1",
  fitPosition: 1,
  tierShown: "Strong fit",
  updatedAt: "2026-12-01T12:00:00.000Z",
});

type Call = { url: string; method: string; body: Record<string, unknown> | null };
const PURPOSES = { available: ["general", "industry"], opensOn: "industry" } as const;

function stub(
  opts: {
    /** What the feedback GET answers, over "offered, not enrolled, nothing answered". */
    feedback?: Record<string, unknown>;
    /** How many feedback writes fail before they start to succeed. */
    failWrites?: number;
    reversed?: boolean;
    /** People from this place on rank far down every concept, so they fall under the relevance
     *  floor and into the "Weaker matches" fold. */
    weakFrom?: number;
    /** The directory lookup by CWID fails. */
    directoryDown?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  let failures = opts.failWrites ?? 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ url, method, body });
      const json = (data: unknown) => ({ ok: true, json: async () => data });
      if (url.startsWith(API)) {
        if (method === "GET") {
          return json({
            ok: true,
            available: true,
            participant: false,
            viewAs: false,
            marks: [],
            search: null,
            ...opts.feedback,
          });
        }
        if (failures > 0) {
          failures -= 1;
          return { ok: false, json: async () => ({ ok: false, error: "feedback_unavailable" }) };
        }
        return json({ ok: true });
      }
      if (url.startsWith("/api/directory/people")) {
        if (opts.directoryDown) return { ok: false, json: async () => ({ ok: false }) };
        return json({
          ok: true,
          people: [
            { cwid: "zz9", name: "Charlie Imaginary", title: null, dept: null },
            { cwid: "p3", name: "Person 03", title: null, dept: null },
          ],
        });
      }
      if (url.startsWith("/api/edit/matcha/brief")) {
        return json({ ok: true, canEdit: true, briefs: [], records: {} });
      }
      if (url === "/api/edit/matcha/facts") return json({ ok: true, facts: {} });
      if (method === "GET") return json({ ok: true, submissions: [], scope: "own" });
      return json({
        ok: true,
        concepts: CONCEPTS,
        candidates: pool(12, opts.reversed ?? false).map((c, i) =>
          opts.weakFrom && i + 1 >= opts.weakFrom
            ? { ...c, contributions: c.contributions.map((x) => ({ ...x, rank: 5000 + i })) }
            : c,
        ),
        submissionId: "sub-1",
        titleOverride: null,
        titleSummary: "immune metabolism partners",
        requester: "Northlake Bio",
        culled: [],
      });
    }),
  );
  return calls;
}

/** Runs a search. `on`: this user had already switched feedback on in this browser. */
async function open({ user = USER as string | null, on = true } = {}) {
  if (user && on) window.localStorage.setItem(feedbackKey(user), "1");
  render(
    <MatchaPanel matchaBrief purposes={PURPOSES as never} {...(user ? { feedbackUser: user } : {})} />,
  );
  fireEvent.change(screen.getByLabelText("Request"), {
    target: { value: "Northlake Bio wants immuno-oncology and cancer metabolism partners." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find researchers" }));
  await screen.findByRole("button", { name: /Open details for ?Person 01/ });
}
const slot = (name: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[data-slot="${name}"]`);
const toggle = () => screen.findByRole("button", { name: "Give feedback" });
const writes = (calls: Call[], method = "PUT") =>
  calls.filter((c) => c.url === API && c.method === method);
/** Opens a person and returns the detail panel once its feedback line is there. */
async function openPerson(name: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`Open details for ?${name}`) }));
  await waitFor(() => expect(slot("matcha-feedback-line")).not.toBeNull());
  return within(slot("matcha-detail-panel")!);
}
const pressed = (el: HTMLElement) => el.getAttribute("aria-pressed");

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Matcha feedback: when it is offered", () => {
  it("renders nothing new, and asks nothing, while the flag is off", async () => {
    const calls = stub();
    await open({ user: null });
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    expect(screen.queryByRole("button", { name: "Give feedback" })).toBeNull();
    expect(slot("matcha-verdict-bar")).toBeNull();
    expect(slot("matcha-feedback-line")).toBeNull();
    expect(slot("matcha-row-mark")).toBeNull();
    expect(slot("matcha-top10-line")).toBeNull();
    expect(calls.some((c) => c.url.startsWith(API))).toBe(false);
  });

  it("renders nothing new for someone the route does not offer it to", async () => {
    const calls = stub({ feedback: { available: false } });
    await open();
    await waitFor(() => expect(calls.some((c) => c.url.startsWith(API))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /Open details for ?Person 01/ }));
    expect(screen.queryByRole("button", { name: "Give feedback" })).toBeNull();
    expect(slot("matcha-verdict-bar")).toBeNull();
    expect(slot("matcha-feedback-line")).toBeNull();
  });

  it("the toolbar button shows and hides feedback, and the choice is remembered", async () => {
    stub();
    await open({ on: false });
    const button = await toggle();
    // Off: only the button is new.
    expect(pressed(button)).toBe("false");
    expect(button.textContent).toBe("Give feedback");
    expect(slot("matcha-verdict-bar")).toBeNull();
    expect(slot("matcha-row-mark")).toBeNull();

    fireEvent.click(button);
    // One accessible name either way; the visible label and aria-pressed say which.
    expect(button.getAttribute("aria-label")).toBe("Give feedback");
    expect(pressed(button)).toBe("true");
    expect(button.textContent).toBe("Giving feedback");
    expect(slot("matcha-verdict-bar")).not.toBeNull();
    expect(slot("matcha-row-mark")).not.toBeNull();
    expect(window.localStorage.getItem(feedbackKey(USER))).toBe("1");
    await openPerson("Person 01");

    fireEvent.click(button);
    expect(pressed(button)).toBe("false");
    expect(slot("matcha-verdict-bar")).toBeNull();
    expect(slot("matcha-feedback-line")).toBeNull();
    expect(window.localStorage.getItem(feedbackKey(USER))).toBe("0");
  });

  it("starts on for an enrolled participant, who can still turn it off", async () => {
    stub({ feedback: { participant: true } });
    await open({ on: false });
    const button = await toggle();
    expect(pressed(button)).toBe("true");
    expect(slot("matcha-verdict-bar")).not.toBeNull();
    fireEvent.click(button);
    expect(slot("matcha-verdict-bar")).toBeNull();
    expect(window.localStorage.getItem(feedbackKey(USER))).toBe("0");
  });
});

describe("Matcha feedback: the panel line", () => {
  it("saves an answer on click, ignores a second click, and Clear removes it", async () => {
    const calls = stub();
    await open();
    await toggle();
    const panel = await openPerson("Person 01");
    // Directly under the fit line, above Contact.
    const line = slot("matcha-feedback-line")!;
    expect(slot("matcha-detail-fit")!.nextElementSibling).toBe(line);
    panel.getByText("Would you contact this person for this request?");
    expect(panel.queryByRole("button", { name: "Clear" })).toBeNull();

    const yes = panel.getByRole("button", { name: "Yes" });
    fireEvent.click(yes);
    expect(pressed(yes)).toBe("true");
    expect(writes(calls)).toHaveLength(1);
    expect(writes(calls)[0].body).toMatchObject({
      submissionId: "sub-1",
      purpose: "industry",
      cwid: "p1",
      verdict: "yes",
      fitPosition: 1,
      tierShown: "Strong fit",
      weights: { centrality: { "Immuno-oncology": 0.9, "Cancer Metabolism": 0.8 } },
      top10Shown: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"],
    });
    expect((await panel.findByRole("status")).textContent).toBe("Saved");
    // The row shows the answer.
    within(slot("matcha-list")!).getByRole("img", { name: "You answered: Yes, would contact" });

    // A double-click cannot undo it.
    fireEvent.click(yes);
    expect(pressed(yes)).toBe("true");
    expect(writes(calls)).toHaveLength(1);

    fireEvent.click(panel.getByRole("button", { name: "Clear" }));
    expect(pressed(yes)).toBe("false");
    expect(writes(calls, "DELETE").map((c) => c.body)).toEqual([
      { submissionId: "sub-1", purpose: "industry", cwid: "p1" },
    ]);
    expect(within(slot("matcha-list")!).queryByRole("img", { name: /You answered/ })).toBeNull();
    // Cleared is not "Saved": nothing is said beside a person with no answer.
    await waitFor(() => expect(writes(calls, "DELETE")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(panel.getByRole("status").textContent).toBe("");
  });

  it("offers the reasons only after No, each with its hint", async () => {
    const calls = stub();
    await open();
    await toggle();
    const panel = await openPerson("Person 02");
    expect(panel.queryByText("Why? (optional)")).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Maybe" }));
    expect(panel.queryByText("Why? (optional)")).toBeNull();

    fireEvent.click(panel.getByRole("button", { name: "No" }));
    panel.getByText("Why? (optional)");
    for (const label of [
      "Wrong topic",
      "Only fits part of the request",
      "Right area, not a fit",
      "Profile data wrong",
      "Other",
    ]) {
      expect(panel.getByRole("button", { name: label }).getAttribute("title")).toBeTruthy();
    }
    expect(slot("matcha-feedback-reason-hint")).toBeNull();
    const reason = panel.getByRole("button", { name: "Right area, not a fit" });
    fireEvent.click(reason);
    expect(pressed(reason)).toBe("true");
    expect(slot("matcha-feedback-reason-hint")!.textContent).toBe(
      "e.g. too junior, mainly clinical, not active in this now.",
    );
    expect(writes(calls).at(-1)!.body).toMatchObject({
      cwid: "p2",
      verdict: "no",
      reason: "person",
      familiarity: null,
      fitPosition: 2,
    });
  });

  it("asks Before this search after Yes and Maybe, and drops the answer on No", async () => {
    const calls = stub();
    await open();
    await toggle();
    const panel = await openPerson("Person 01");
    expect(panel.queryByText("Before this search: (optional)")).toBeNull();

    fireEvent.click(panel.getByRole("button", { name: "Yes" }));
    panel.getByText("Before this search: (optional)");
    panel.getByRole("button", { name: "Knew they'd fit" });
    panel.getByRole("button", { name: "New to me" });
    fireEvent.click(panel.getByRole("button", { name: "Knew of them, but not for this" }));
    expect(writes(calls).at(-1)!.body).toMatchObject({ verdict: "yes", familiarity: "knew_person" });

    // Kept from Yes to Maybe.
    fireEvent.click(panel.getByRole("button", { name: "Maybe" }));
    expect(pressed(panel.getByRole("button", { name: "Knew of them, but not for this" }))).toBe(
      "true",
    );
    expect(writes(calls).at(-1)!.body).toMatchObject({ verdict: "maybe", familiarity: "knew_person" });

    fireEvent.click(panel.getByRole("button", { name: "No" }));
    expect(panel.queryByText("Before this search: (optional)")).toBeNull();
    expect(writes(calls).at(-1)!.body).toMatchObject({ verdict: "no", familiarity: null });
    // Back to Yes: the earlier answer is gone, not remembered.
    fireEvent.click(panel.getByRole("button", { name: "Yes" }));
    expect(pressed(panel.getByRole("button", { name: "Knew of them, but not for this" }))).toBe(
      "false",
    );
  });

  it("saves a note when the box is left", async () => {
    const calls = stub();
    await open();
    await toggle();
    const panel = await openPerson("Person 01");
    expect(panel.queryByRole("button", { name: "Add a note (optional)" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "No" }));
    fireEvent.click(panel.getByRole("button", { name: "Add a note (optional)" }));
    const box = panel.getByLabelText("Note on this person for this request") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(300);
    panel.getByText(/Seen only by the Scholars team\. Please don't include anything confidential\./);
    fireEvent.change(box, { target: { value: "  Works mostly in children.  " } });
    fireEvent.blur(box);
    expect(writes(calls).at(-1)!.body).toMatchObject({
      cwid: "p1",
      verdict: "no",
      note: "Works mostly in children.",
    });
  });

  it("keeps a failed answer on screen as not saved, with Retry", async () => {
    const calls = stub({ failWrites: 1 });
    await open();
    await toggle();
    const panel = await openPerson("Person 01");
    const yes = panel.getByRole("button", { name: "Yes" });
    fireEvent.click(yes);
    expect((await panel.findByRole("alert")).textContent).toBe("Not saved.");
    // Still the choice, but dashed, and no "Saved" or Clear beside it.
    expect(pressed(yes)).toBe("true");
    expect(yes.dataset.pending).toBe("true");
    expect(yes.className).toContain("border-dashed");
    expect(panel.getByRole("status").textContent).toBe("");
    expect(panel.queryByRole("button", { name: "Clear" })).toBeNull();

    fireEvent.click(panel.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(panel.queryByRole("alert")).toBeNull());
    expect(writes(calls)).toHaveLength(2);
    expect(writes(calls)[1].body).toEqual(writes(calls)[0].body);
    expect(yes.dataset.pending).toBeUndefined();
    expect(panel.getByRole("status").textContent).toBe("Saved");
    panel.getByRole("button", { name: "Clear" });
  });

  it("Next unmarked opens the next person without an answer", async () => {
    stub({ feedback: { marks: [mark("p2", "yes"), mark("p3", "no")] } });
    await open();
    await toggle();
    const panel = await openPerson("Person 01");
    // Offered once this person is answered.
    expect(panel.queryByRole("button", { name: "Next unmarked →" })).toBeNull();
    fireEvent.click(panel.getByRole("button", { name: "Maybe" }));
    panel.getByText("Keys: Y, M, N to answer · J, K to move");
    fireEvent.click(panel.getByRole("button", { name: "Next unmarked →" }));
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 04" });
  });
});

describe("Matcha feedback: keys", () => {
  it("Y, M and N answer for the open person; J and K move", async () => {
    const calls = stub();
    await open();
    await toggle();
    // Nobody open: J opens the first person.
    fireEvent.keyDown(document.body, { key: "j" });
    await waitFor(() => expect(slot("matcha-feedback-line")).not.toBeNull());
    const panel = () => within(slot("matcha-detail-panel")!);
    panel().getByRole("heading", { name: "Person 01" });
    fireEvent.keyDown(document.body, { key: "j" });
    panel().getByRole("heading", { name: "Person 02" });

    fireEvent.keyDown(document.body, { key: "m" });
    expect(pressed(panel().getByRole("button", { name: "Maybe" }))).toBe("true");
    expect(writes(calls).at(-1)!.body).toMatchObject({ cwid: "p2", verdict: "maybe" });
    fireEvent.keyDown(document.body, { key: "n" });
    expect(writes(calls).at(-1)!.body).toMatchObject({ cwid: "p2", verdict: "no" });

    fireEvent.keyDown(document.body, { key: "k" });
    panel().getByRole("heading", { name: "Person 01" });
    fireEvent.keyDown(document.body, { key: "y" });
    expect(writes(calls).at(-1)!.body).toMatchObject({ cwid: "p1", verdict: "yes" });
  });

  it("are ignored while typing, with a modifier held, and while feedback is off", async () => {
    const calls = stub();
    await open();
    const button = await toggle();
    const panel = await openPerson("Person 01");
    fireEvent.click(panel.getByRole("button", { name: "Yes" }));
    fireEvent.click(panel.getByRole("button", { name: "Add a note (optional)" }));
    const box = panel.getByLabelText("Note on this person for this request");
    const before = writes(calls).length;

    for (const key of ["n", "m", "j"]) fireEvent.keyDown(box, { key });
    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "n", altKey: true });
    fireEvent.keyDown(document.body, { key: "N", shiftKey: true });
    expect(writes(calls)).toHaveLength(before);
    expect(pressed(panel.getByRole("button", { name: "Yes" }))).toBe("true");
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 01" });
    // A row's checkbox is not a text box: J moves on from there.
    fireEvent.keyDown(within(slot("matcha-list")!).getAllByRole("checkbox")[0], { key: "j" });
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 02" });

    fireEvent.click(button);
    fireEvent.keyDown(document.body, { key: "j" });
    fireEvent.keyDown(document.body, { key: "n" });
    within(slot("matcha-detail-panel")!).getByRole("heading", { name: "Person 02" });
    expect(writes(calls)).toHaveLength(before);
  });
});

describe("Matcha feedback: what a mark records", () => {
  it("sends the place under Fit order, never the A to Z place, under Sort by name", async () => {
    // p12 is the last fit and the first name.
    const calls = stub({ reversed: true });
    await open();
    await toggle();

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    const names = [...document.querySelectorAll("[data-detail-row]")].map(
      (el) => (el as HTMLElement).dataset.detailRow,
    );
    expect(names[0]).toBe("p12");
    const panel = await openPerson("Person 01");
    fireEvent.click(panel.getByRole("button", { name: "Yes" }));
    expect(writes(calls).at(-1)!.body).toMatchObject({
      cwid: "p12",
      fitPosition: 12,
      top10Shown: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"],
    });
  });

  it("every fit label the panel can send is one the route accepts", () => {
    for (const label of Object.values(TIER_LABEL)) expect(FEEDBACK_TIERS_SHOWN).toContain(label);
  });

  it("the top ten is the head as shown: people in the closed Weaker matches fold are not in it", async () => {
    // Six people clear the floor; the other six sit in the fold, which starts closed.
    const calls = stub({ weakFrom: 7, feedback: { marks: [mark("p1", "yes"), mark("p8", "no")] } });
    await open();
    await toggle();
    expect(document.querySelectorAll("[data-detail-row]")).toHaveLength(6);
    expect(slot("matcha-feedback-counter")!.textContent).toBe("Top 10: 1 of 6 marked · 1 below");

    const panel = await openPerson("Person 02");
    fireEvent.click(panel.getByRole("button", { name: "Yes" }));
    expect(writes(calls).at(-1)!.body).toMatchObject({
      cwid: "p2",
      fitPosition: 2,
      top10Shown: ["p1", "p2", "p3", "p4", "p5", "p6"],
    });

    // Opened, the fold carries on the numbering and its people can be marked, as below the top.
    fireEvent.click(within(slot("matcha-floor")!).getAllByRole("button")[0]);
    expect(document.querySelectorAll("[data-detail-row]")).toHaveLength(12);
    expect(slot("matcha-top10-line")).toBeNull();
    const weak = await openPerson("Person 10");
    fireEvent.click(weak.getByRole("button", { name: "No" }));
    expect(writes(calls).at(-1)!.body).toMatchObject({
      cwid: "p10",
      fitPosition: 10,
      tierShown: "Weak fit",
      top10Shown: ["p1", "p2", "p3", "p4", "p5", "p6"],
    });
    expect(slot("matcha-feedback-counter")!.textContent).toBe("Top 10: 2 of 6 marked · 2 below");
  });

  it("with a short head, the verdict question is emphasized once all of it is marked", async () => {
    stub({
      weakFrom: 7,
      feedback: { marks: ["p1", "p2", "p3", "p4", "p5"].map((c) => mark(c, "yes")) },
    });
    await open();
    await toggle();
    expect(slot("matcha-verdict-bar")!.dataset.ready).toBeUndefined();
    const panel = await openPerson("Person 06");
    fireEvent.click(panel.getByRole("button", { name: "Maybe" }));
    expect(slot("matcha-verdict-bar")!.dataset.ready).toBe("true");
  });
});

describe("Matcha feedback: View as", () => {
  it("shows the controls disabled and records nothing", async () => {
    const calls = stub({ feedback: { viewAs: true } });
    await open();
    await toggle();
    const bar = within(slot("matcha-verdict-bar")!);
    for (const name of ["Yes", "Partly", "No"]) {
      expect((bar.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    bar.getByText("Feedback is not recorded in View as.");
    expect(bar.queryByText("Is this a real request from your work?")).toBeNull();
    expect(slot("matcha-feedback-private")).toBeNull();

    const panel = await openPerson("Person 01");
    panel.getByText("Feedback is not recorded in View as.");
    for (const name of ["Yes", "Maybe", "No"]) {
      const answer = panel.getByRole("button", { name }) as HTMLButtonElement;
      expect(answer.disabled).toBe(true);
      fireEvent.click(answer);
    }
    fireEvent.keyDown(document.body, { key: "y" });
    expect(writes(calls)).toHaveLength(0);
    expect(panel.queryByRole("button", { name: "Add a note (optional)" })).toBeNull();
  });
});

describe("Matcha feedback: the list", () => {
  it("counts the top 10 and those below, and draws the line under Fit order only", async () => {
    stub({ feedback: { marks: [mark("p1", "yes"), mark("p2", "maybe"), mark("p11", "no")] } });
    await open();
    await toggle();
    expect(slot("matcha-feedback-counter")!.textContent).toBe("Top 10: 2 of 10 marked · 1 below");

    const list = slot("matcha-list")!;
    within(list).getByRole("img", { name: "You answered: Yes, would contact" });
    within(list).getByRole("img", { name: "You answered: Maybe" });
    within(list).getByRole("img", { name: "You answered: No, would not contact" });
    // The column sits beside the rank, and is there for unmarked rows too.
    const first = list.querySelector<HTMLElement>('[data-detail-row="p1"]')!;
    expect(first.children[1]).toBe(slot("matcha-row-mark", first));
    expect(list.querySelectorAll('[data-slot="matcha-row-mark"]')).toHaveLength(12);

    const line = slot("matcha-top10-line")!;
    expect(line.textContent).toBe("Top 10 above this line");
    expect(line.previousElementSibling!.querySelector('[data-detail-row="p10"]')).not.toBeNull();
    expect(line.nextElementSibling!.querySelector('[data-detail-row="p11"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    expect(slot("matcha-top10-line")).toBeNull();
    // Still counted by Fit order.
    expect(slot("matcha-feedback-counter")!.textContent).toBe("Top 10: 2 of 10 marked · 1 below");
  });

  it("leaves out the count below when there is none", async () => {
    stub();
    await open();
    await toggle();
    expect(slot("matcha-feedback-counter")!.textContent).toBe("Top 10: 0 of 10 marked");
  });
});

describe("Matcha feedback: the verdict bar", () => {
  it("asks both questions from the start, and the privacy line goes at the first answer", async () => {
    const calls = stub();
    await open();
    await toggle();
    const bar = within(slot("matcha-verdict-bar")!);
    bar.getByText("Did this search find the people you needed?");
    bar.getByText("Is this a real request from your work?");
    expect(slot("matcha-feedback-private")!.textContent).toBe(
      "Your answers are private. Only the Scholars team sees them. The people you rate and other users never do.",
    );
    expect(bar.queryByText(/Anyone missing\?/)).toBeNull();
    expect(bar.queryByText("Anything else? (optional)")).toBeNull();

    const trying = bar.getByRole("button", { name: "Trying it out" });
    fireEvent.click(trying);
    expect(pressed(trying)).toBe("true");
    expect(slot("matcha-feedback-private")).toBeNull();
    const sent = writes(calls).at(-1)!.body!;
    expect(sent).toMatchObject({
      submissionId: "sub-1",
      purpose: "industry",
      realRequest: false,
      verdict: null,
      top10Shown: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"],
    });
    expect("cwid" in sent).toBe(false);
    // Still no follow-ups: those wait for the verdict.
    expect(bar.queryByText(/Anyone missing\?/)).toBeNull();
  });

  it("after a verdict, names missing people from the directory and takes a comment", async () => {
    const calls = stub();
    await open();
    await toggle();
    const bar = within(slot("matcha-verdict-bar")!);
    const partly = bar.getByRole("button", { name: "Partly" });
    fireEvent.click(partly);
    expect(pressed(partly)).toBe("true");
    expect(writes(calls).at(-1)!.body).toMatchObject({ verdict: "partly" });
    bar.getByText("Anyone missing? Add as many as you like. (optional)");

    const input = () => bar.getByTestId("matcha-missing-input") as HTMLInputElement;
    expect(input().placeholder).toBe("Find a person by name");
    fireEvent.change(input(), { target: { value: "cha" } });
    fireEvent.mouseDown(await bar.findByTestId("matcha-missing-option-zz9"));
    expect(input().placeholder).toBe("Add another person");
    fireEvent.change(input(), { target: { value: "per" } });
    fireEvent.mouseDown(await bar.findByTestId("matcha-missing-option-p3"));
    // The whole directory, not only people with a profile.
    expect(
      calls.filter((c) => c.url.startsWith("/api/directory/people")).map((c) => c.url),
    ).toEqual(["/api/directory/people?q=cha", "/api/directory/people?q=per"]);

    const chips = [...document.querySelectorAll('[data-slot="matcha-feedback-missing"]')];
    expect(chips.map((c) => c.textContent)).toEqual([
      "Charlie Imaginary· not in results×",
      "Person 03· in results at rank 3×",
    ]);
    expect(writes(calls).at(-1)!.body).toMatchObject({ verdict: "partly", missing: ["zz9", "p3"] });

    fireEvent.click(bar.getByRole("button", { name: "Remove Charlie Imaginary" }));
    expect(writes(calls).at(-1)!.body).toMatchObject({ missing: ["p3"] });

    const box = bar.getByLabelText("Anything else?") as HTMLTextAreaElement;
    expect(box.maxLength).toBe(500);
    fireEvent.change(box, { target: { value: "Nobody from device engineering." } });
    fireEvent.blur(box);
    expect(writes(calls).at(-1)!.body).toMatchObject({
      verdict: "partly",
      missing: ["p3"],
      comment: "Nobody from device engineering.",
    });
  });

  it("collapses to one line once the user moves on, and keeps a way back", async () => {
    stub();
    await open();
    await toggle();
    fireEvent.click(
      within(slot("matcha-verdict-bar")!).getByRole("button", { name: "Partly" }),
    );
    // Answered, but still open until the user opens someone.
    within(slot("matcha-verdict-bar")!).getByText("Anything else? (optional)");
    await openPerson("Person 01");

    const bar = within(slot("matcha-verdict-bar")!);
    expect(slot("matcha-verdict-bar")!.textContent).toContain("You rated this search: Partly");
    expect(bar.queryByText("Anything else? (optional)")).toBeNull();
    bar.getByRole("button", { name: "Change" });
    // Neither follow-up was filled in, so collapsing does not hide them for good.
    fireEvent.click(bar.getByRole("button", { name: "Anyone missing? Anything to add?" }));
    within(slot("matcha-verdict-bar")!).getByText("Anything else? (optional)");
    within(slot("matcha-verdict-bar")!).getByText(
      "Anyone missing? Add as many as you like. (optional)",
    );
  });

  it("opens collapsed on a search already rated, naming the missing people it stored", async () => {
    const calls = stub({
      feedback: {
        search: {
          verdict: "no",
          verdictAt: "2026-12-01T12:00:00.000Z",
          realRequest: true,
          missing: ["zz9", "p3"],
          comment: null,
          submissionId: "sub-1",
          top10Shown: [],
        },
      },
    });
    await open();
    await toggle();
    const bar = within(slot("matcha-verdict-bar")!);
    expect(slot("matcha-verdict-bar")!.textContent).toContain(
      "You rated this search: No · 2 missing",
    );
    expect(bar.queryByRole("button", { name: "Anyone missing? Anything to add?" })).toBeNull();
    fireEvent.click(bar.getByRole("button", { name: "Change" }));
    // A person outside the results is looked up by CWID; one in them is not.
    await within(slot("matcha-verdict-bar")!).findByText("Charlie Imaginary");
    expect(
      calls.filter((c) => c.url.startsWith("/api/directory/people")).map((c) => c.url),
    ).toEqual(["/api/directory/people?cwids=zz9"]);
    within(slot("matcha-verdict-bar")!).getByText("Person 03");
  });

  it("emphasizes the verdict question once the top 10 are marked", async () => {
    const top = Array.from({ length: 10 }, (_, i) => mark(`p${i + 1}`, "yes"));
    stub({ feedback: { marks: top.slice(1) } });
    await open();
    await toggle();
    expect(slot("matcha-verdict-bar")!.dataset.ready).toBeUndefined();
    expect(slot("matcha-verdict-bar")!.textContent).not.toContain("Top 10 marked.");
    const panel = await openPerson("Person 01");
    fireEvent.click(panel.getByRole("button", { name: "Maybe" }));
    expect(slot("matcha-verdict-bar")!.dataset.ready).toBe("true");
    expect(slot("matcha-verdict-bar")!.textContent).toContain("Top 10 marked.");

    const verdict = within(slot("matcha-verdict-bar")!).getByRole("group", {
      name: "Did this search find the people you needed?",
    });
    fireEvent.click(within(verdict).getByRole("button", { name: "Yes" }));
    expect(slot("matcha-verdict-bar")!.dataset.ready).toBeUndefined();
  });
});

describe("Matcha feedback: saves and lookups that fail", () => {
  it("a verdict that did not save is never shown collapsed as if it had", async () => {
    const calls = stub({ failWrites: 1 });
    await open();
    await toggle();
    fireEvent.click(within(slot("matcha-verdict-bar")!).getByRole("button", { name: "Partly" }));
    await within(slot("matcha-verdict-bar")!).findByRole("alert");
    // Opening a person collapses a saved verdict; this one stays open with its Retry.
    await openPerson("Person 01");
    const bar = within(slot("matcha-verdict-bar")!);
    expect(slot("matcha-verdict-bar")!.textContent).not.toContain("You rated this search");
    expect(bar.getByRole("alert").textContent).toBe("Not saved.");

    fireEvent.click(bar.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(slot("matcha-verdict-bar")!.textContent).toContain("You rated this search: Partly"),
    );
    expect(writes(calls)).toHaveLength(2);
  });

  it("a missing person whose name could not be looked up is not called absent from the directory", async () => {
    const search = {
      verdict: "no",
      verdictAt: "2026-12-01T12:00:00.000Z",
      realRequest: null,
      missing: ["zz9"],
      comment: null,
      submissionId: "sub-1",
      top10Shown: [],
    };
    stub({ directoryDown: true, feedback: { search } });
    await open();
    await toggle();
    fireEvent.click(within(slot("matcha-verdict-bar")!).getByRole("button", { name: "Change" }));
    await waitFor(() => expect(slot("matcha-feedback-missing")).not.toBeNull());
    expect(slot("matcha-feedback-missing")!.textContent).toBe("Name unavailable zz9· not in results×");
    expect(slot("matcha-feedback-missing")!.querySelector(".font-mono")!.textContent).toBe("zz9");
    cleanup();

    // The directory answered and does not have them: that is what the other label is for.
    stub({ feedback: { search: { ...search, missing: ["qq7"] } } });
    await open();
    await toggle();
    fireEvent.click(within(slot("matcha-verdict-bar")!).getByRole("button", { name: "Change" }));
    await waitFor(() => expect(slot("matcha-feedback-missing")).not.toBeNull());
    expect(slot("matcha-feedback-missing")!.textContent).toBe("Not in the directory qq7· not in results×");
  });
});
