/**
 * Report 2 (NCI Table 2a) redesign — the body (`nci-table-2a-body.tsx`:
 * progress, banner copy, stat tiles, status segments, selects, search, chips,
 * footer; the CSV button and the definitions it hands the header) and the client table (`nci-2a-table.tsx`:
 * status pills, Accept = PATCH of the same value, Enter / blur saves, Esc
 * undoes, an empty draft never saves, read-only Program, show more, CSV).
 * Assertions are scoped to the rendered container. Fixture people are invented.
 */
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ load: vi.fn(), refresh: vi.fn(), programLeader: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: {}, write: {} } }));
vi.mock("@/lib/edit/nci-2a-report.server", () => ({ loadNci2aReport: h.load }));
vi.mock("@/lib/edit/unit-leader-access", () => ({ isCenterProgramLeader: h.programLeader }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@/components/edit/scholar-hover-card", () => ({
  ScholarHoverCard: ({ cwid, children }: { cwid: string; children: React.ReactNode }) => (
    // Radix asChild: a bare string trigger renders nothing, so mirror that here.
    <span data-testid="hover-card" data-cwid={cwid}>
      {typeof children === "string" ? null : children}
    </span>
  ),
}));

import { renderNciTable2aReport } from "@/components/edit/reports/nci-table-2a-body";
import { Nci2aDownloadButton, Nci2aTable } from "@/components/edit/reports/nci-2a-table";
import type { Nci2aAward } from "@/lib/edit/nci-2a-report";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const BASE = "/edit/reports/nci-table-2a";
const CENTER = "meyer_cancer_center";
/** Every body link starts with the unit, so the page can resolve it. */
const U = `${BASE}?center=${CENTER}`;

function award(over: Partial<Nci2aAward> & { id: string }): Nci2aAward {
  const pct = over.cancerRelevantPercent === undefined ? 50 : over.cancerRelevantPercent;
  return {
    pi: `Testperson, ${over.id}`,
    specificFundingSource: "National Cancer Institute",
    projectNumber: `P-${over.id}`,
    projectTitle: `Project ${over.id}`,
    projectStartDate: "2024-01-01",
    projectEndDate: "2028-12-31",
    annualProjectDirectCosts: 100000,
    cancerRelevantPercentSource: "llm",
    // The AI original defaults to the fixture's percent (so a human row is Confirmed).
    cancerRelevantPercentAi: pct,
    cancerRelevantModel: null,
    cancerRelevantRationale: "because",
    reviewerNote: null,
    traineeSlots: null,
    isNce: false,
    dt2aComment: null,
    dt2aCommentSource: null,
    cancerRelevantAnnualProjectDc: pct == null ? null : pct * 1000,
    isPeerReviewed: true,
    grantCwid: `zzz${over.id}`,
    piDiseases: [],
    grantDisease: null,
    applId: null,
    programFrom: "membership",
    allocations: [
      {
        id: `al-${over.id}`,
        programCode: "CB",
        programLabel: "Cancer Biology",
        programPercent: 100,
        source: "membership",
        annualProgramDirectCosts: null,
      },
    ],
    ...over,
    cancerRelevantPercent: pct,
  };
}

const AI = award({ id: "1", pi: "Alpha, Ann", cancerRelevantPercent: 40 });
const DONE = award({
  id: "2",
  pi: "Beta, Bob",
  cancerRelevantPercentSource: "human",
  cancerRelevantPercent: 100,
  applId: 777,
});
const NONE = award({
  id: "3",
  pi: "Gamma, Cy",
  cancerRelevantPercent: null,
  grantCwid: null,
  allocations: [],
  programFrom: "stored",
});
const DATA = {
  cycle: "osra-2026-07-14",
  programs: [
    { code: "CB", label: "Cancer Biology" },
    { code: "CT", label: "Cancer Therapeutics" },
  ],
  awards: [AI, DONE, NONE],
};

async function renderBody(
  searchParams: Record<string, string> = {},
  kind = "center",
  ctx: { unit: { name: string }; viewOnly?: boolean } = { unit: { name: "Meyer" } },
) {
  const { main, aside, about } = await renderNciTable2aReport({
    code: CENTER,
    kind,
    ctx,
    session: { cwid: "lead001", isSuperuser: false, isCommsSteward: false },
    searchParams,
    basePath: BASE,
  } as unknown as Parameters<typeof renderNciTable2aReport>[0]);
  // The page hands `aside` and `about` to the report header; `main` follows it.
  const r = render(
    <div data-testid="body">
      <div data-testid="header-aside">{aside}</div>
      <div data-testid="header-about">{about}</div>
      <div data-testid="main">{main}</div>
    </div>,
  );
  return within(r.getByTestId("body"));
}

function tableEl(rows: Nci2aAward[], resetKey = "", readOnly = false) {
  return (
    <div data-testid="t">
      <Nci2aTable
        centerCode={CENTER}
        readOnly={readOnly}
        rows={rows}
        resetKey={resetKey}
        sort="pi"
        dir="asc"
        sortHrefs={{
          pi: `${BASE}?sort=pi&dir=desc`,
          dc: `${BASE}?sort=dc&dir=desc`,
          pct: "#",
          rel: "#",
        }}
        emptyMessage="No projects match these filters."
      />
    </div>
  );
}

function renderTable(rows: Nci2aAward[], resetKey = "") {
  const r = render(tableEl(rows, resetKey));
  return { ...r, q: within(r.getByTestId("t")) };
}

function stubFetch(ok = true, status = 200) {
  const f = vi.fn(async () => ({ ok, status, json: async () => ({}) }));
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  h.load.mockReset().mockResolvedValue(DATA);
  h.refresh.mockReset();
  h.programLeader.mockReset().mockResolvedValue(false);
});

describe("report 2 body", () => {
  it("progress is cycle-wide, the banner describes MCC's rubric, tiles exclude not-inferred", async () => {
    const q = await renderBody();
    expect(h.load).toHaveBeenCalledWith(CENTER);
    const progress = q.getByTestId("nci-2a-progress");
    // Of the rows with an AI value (NONE has none): 1 of 2.
    expect(progress.textContent).toContain("1 of 2");
    expect(progress.textContent).toContain("AI-suggested percentages reviewed");
    expect(within(progress).getByTestId("nci-2a-banner").textContent).toContain(
      "100, 50, 25 or 0, read from the project title, abstract and Public Health Relevance statement",
    );
    expect(within(progress).getByTestId("nci-2a-review-link").getAttribute("href")).toBe(
      `${U}&status=needs`,
    );
    // The link counts every row to review (the not-inferred NONE too), like the
    // Needs review segment and the download note.
    expect(within(progress).getByTestId("nci-2a-review-link").textContent).toBe("Review 2 rows");
    const labels = [...q.getByTestId("nci-2a-stats").querySelectorAll("dt")].map(
      (d) => d.textContent,
    );
    expect(labels).toEqual([
      "Direct costs, 3 projects",
      "Cancer-relevant (70%; excludes 1 not inferred)",
      "Peer-reviewed funding",
    ]);
    expect(q.getByTestId("nci-2a-download-note").textContent).toBe(
      "Cycle osra-2026-07-14 · annual figures. 2 rows still need review and are flagged in the file.",
    );
    // The whole cycle: no "Filtered" marker.
    expect(q.getByTestId("nci-2a-download-note").textContent).not.toContain("Filtered");
    // The download and its note are the header's, not the stats row's.
    const aside = within(q.getByTestId("header-aside"));
    expect(aside.getByTestId("nci-2a-download").textContent).toBe("Download .csv");
    expect(aside.getByTestId("nci-2a-download-note").className).toContain("text-apollo-amber");
    expect(within(q.getByTestId("main")).queryByTestId("nci-2a-download")).toBeNull();
    expect(within(q.getByTestId("main")).queryByTestId("nci-2a-download-note")).toBeNull();
  });

  it("the review link stays while only not-inferred rows need review", async () => {
    h.load.mockResolvedValue({ ...DATA, awards: [DONE, NONE] });
    const q = await renderBody();
    const progress = q.getByTestId("nci-2a-progress");
    expect(progress.textContent).toContain("1 of 1");
    expect(within(progress).getByTestId("nci-2a-review-link").textContent).toBe("Review 1 row");
  });

  it("status segments count over the other filters and link with them kept", async () => {
    const q = await renderBody({ peer: "yes", status: "needs" });
    const links = within(q.getByTestId("nci-2a-status-filter")).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["All 3", "Needs review 2", "Reviewed 1"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      `${U}&peer=yes`,
      `${U}&status=needs&peer=yes`,
      `${U}&status=done&peer=yes`,
    ]);
    expect(links[1].getAttribute("aria-current")).toBe("page");
    // The table and the numbers follow the status filter too.
    expect(within(q.getByTestId("nci-2a-table")).getAllByTestId("nci-2a-row")).toHaveLength(2);
    expect(q.getByTestId("nci-2a-stats").querySelector("dt")?.textContent).toBe(
      "Direct costs, 2 projects",
    );
  });

  it("the selects and search submit with the other params carried; chips remove one filter", async () => {
    const q = await renderBody({ program: "CB", q: "alpha", sort: "dc", dir: "asc" });
    const fd = new FormData(q.getByTestId("nci-2a-filters") as HTMLFormElement);
    expect(Object.fromEntries(fd)).toEqual({
      center: CENTER,
      q: "alpha",
      sort: "dc",
      dir: "asc",
      program: "CB",
      peer: "",
      // No grant in the fixture is classified, so the filter reads the PI's areas.
      diseaseBy: "pi",
      diseaseScope: "",
      asOf: "",
    });
    const sfd = new FormData(q.getByTestId("nci-2a-search") as HTMLFormElement);
    expect(Object.fromEntries(sfd)).toEqual({
      center: CENTER,
      program: "CB",
      sort: "dc",
      dir: "asc",
      q: "alpha",
    });
    const program = q.getByRole("combobox", { name: "Program" }) as HTMLSelectElement;
    expect([...program.options].map((o) => o.value)).toEqual(["", "CB", "CT", "none"]);
    const chips = within(q.getByTestId("nci-2a-chips")).getAllByRole("link");
    expect(chips.map((c) => c.getAttribute("href"))).toEqual([
      `${U}&q=alpha&sort=dc&dir=asc`,
      `${U}&program=CB&sort=dc&dir=asc`,
    ]);
    // A filtered download says so, in the note (the name is the lib's test).
    expect(q.getByTestId("nci-2a-download-note").textContent).toContain(
      "Filtered: this file holds only the 1 project these filters select",
    );
    expect(within(q.getByTestId("nci-2a-table")).getAllByTestId("nci-2a-row")).toHaveLength(1);
  });

  it("every link and form keeps the unit (center, and kind off a center)", async () => {
    const q = await renderBody({ status: "needs" }, "core");
    const unit = `${BASE}?center=${CENTER}&kind=core`;
    const hrefs = [
      ...within(q.getByTestId("nci-2a-status-filter")).getAllByRole("link"),
      q.getByTestId("nci-2a-review-link"),
      ...within(q.getByTestId("nci-2a-table")).getAllByRole("link", { name: /^Sort by/ }),
    ].map((l) => l.getAttribute("href"));
    expect(hrefs.length).toBeGreaterThan(4);
    for (const h of hrefs) expect(h?.startsWith(unit)).toBe(true);
    for (const id of ["nci-2a-filters", "nci-2a-search"]) {
      const fd = new FormData(q.getByTestId(id) as HTMLFormElement);
      expect([fd.get("center"), fd.get("kind")]).toEqual([CENTER, "core"]);
    }
    cleanup();
    const chipQ = await renderBody({ q: "alpha" });
    expect(within(chipQ.getByTestId("nci-2a-chips")).getByRole("link").getAttribute("href")).toBe(
      U,
    );
  });

  it("the empty Needs review list says nothing is left", async () => {
    h.load.mockResolvedValue({ ...DATA, awards: [DONE] });
    const q = await renderBody({ status: "needs" });
    expect(q.getByTestId("nci-2a-empty").textContent).toBe(
      "Nothing left to review. Every percentage is confirmed or corrected.",
    );
    expect(q.queryByTestId("nci-2a-review-link")).toBeNull();
  });

  it("no cycle yet → the import hint, nothing else", async () => {
    h.load.mockResolvedValue({ cycle: null, programs: [], awards: [] });
    const q = await renderBody();
    expect(q.getByTestId("nci-2a-no-cycle")).toBeTruthy();
    expect(q.queryByTestId("nci-2a-table")).toBeNull();
  });

  it("the footer links the roster and the About definitions state the CSV exemption", async () => {
    const q = await renderBody();
    expect(q.getByRole("link", { name: "edit it in the center roster" }).getAttribute("href")).toBe(
      `/edit/center/${CENTER}`,
    );
    const qa = within(q.getByTestId("header-about")).getByTestId("nci-2a-assumptions");
    expect(within(q.getByTestId("main")).queryByTestId("nci-2a-assumptions")).toBeNull();
    expect([...qa.querySelectorAll("dt")].map((d) => d.textContent)).toEqual([
      "Rows",
      "Cancer-relevant %",
      "Program",
      "Peer-reviewed",
      "The CSV",
    ]);
    expect(qa.textContent).toContain("exempt from the 50-person limit on scholar exports");
    expect(qa.textContent).toContain("no CWID column");
    expect(qa.textContent).toContain("Review Status");
  });
});

describe("report 2 table", () => {
  it("status pills, Accept only on AI rows, PI in the hover card, read-only program", () => {
    const { q } = renderTable([AI, DONE, NONE]);
    const rows = q.getAllByTestId("nci-2a-row");
    expect(rows.map((r) => within(r).getByTestId("nci-2a-status").textContent)).toEqual([
      "AI-suggested",
      "Confirmed",
      "Not inferred",
    ]);
    expect(rows.map((r) => within(r).queryByRole("button", { name: /Accept/ }) !== null)).toEqual([
      true,
      false,
      false,
    ]);
    expect(within(rows[0]).getByTestId("hover-card").getAttribute("data-cwid")).toBe("zzz1");
    expect(within(rows[0]).getByTestId("hover-card").textContent).toBe("Alpha, Ann");
    expect(within(rows[2]).queryByTestId("hover-card")).toBeNull();
    expect(within(rows[1]).getByRole("link", { name: "P-2" }).getAttribute("href")).toContain(
      "777",
    );
    expect(q.queryAllByRole("combobox")).toHaveLength(0);
    expect(rows[0].textContent).toContain("Cancer Biology");
    expect(rows[2].textContent).toContain("Unassigned");
  });

  it("Accept PATCHes the same value, then refreshes", async () => {
    const f = stubFetch();
    const { q } = renderTable([AI]);
    fireEvent.click(q.getByRole("button", { name: "Accept 40% for P-1" }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(f).toHaveBeenCalledWith(
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ cancerRelevantPercent: 40 }),
      }),
    );
  });

  it("Enter saves a changed value; an unchanged Confirmed value never saves", async () => {
    const f = stubFetch();
    const { q } = renderTable([AI, DONE]);
    const [ai, done] = q.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(ai, { target: { value: "65" } });
    fireEvent.keyDown(ai, { key: "Enter" });
    fireEvent.blur(ai); // jsdom's blur() doesn't fire the handler on an unfocused input
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(f.mock.calls[0]).toEqual([
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({ body: JSON.stringify({ cancerRelevantPercent: 65 }) }),
    ]);
    fireEvent.change(done, { target: { value: "100" } });
    fireEvent.blur(done);
    await act(async () => {});
    expect(f).toHaveBeenCalledTimes(1);
    expect(done.value).toBe("100");
  });

  it("a lagged refresh can't bring back the AI value or an Accept bound to it", async () => {
    const f = stubFetch();
    const r = renderTable([AI]);
    const input = r.q.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "65" } });
    fireEvent.blur(input);
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    // The read replica hasn't caught up: the server still says llm / 40.
    r.rerender(tableEl([AI]));
    const row = r.q.getByTestId("nci-2a-row");
    expect((within(row).getByRole("spinbutton") as HTMLInputElement).value).toBe("65");
    // A different value from the AI's: Corrected, naming what the AI said.
    expect(within(row).getByTestId("nci-2a-status").textContent).toBe("Corrected · AI said 40%");
    expect(within(row).queryByRole("button", { name: /Accept/ })).toBeNull();
    expect(row.textContent).toContain("$65,000");
    // Once the server has it, its row is shown as is.
    const landed = {
      ...AI,
      cancerRelevantPercent: 65,
      cancerRelevantPercentSource: "human" as const,
    };
    r.rerender(tableEl([landed]));
    expect((within(row).getByRole("spinbutton") as HTMLInputElement).value).toBe("65");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("no Accept beside an unsaved edit", () => {
    const { q } = renderTable([AI]);
    const input = q.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "65" } });
    expect(q.queryByRole("button", { name: /Accept/ })).toBeNull();
    fireEvent.change(input, { target: { value: "40" } });
    expect(q.getByRole("button", { name: "Accept 40% for P-1" })).toBeTruthy();
  });

  it("a fractional percent saves as typed, to two places", async () => {
    const f = stubFetch();
    const { q } = renderTable([{ ...AI, cancerRelevantPercent: 37.5 }]);
    const input = q.getByRole("spinbutton") as HTMLInputElement;
    // Retyped: the draft passes through "3" before landing on "37.5".
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.change(input, { target: { value: "37.5" } });
    fireEvent.blur(input);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect((f.mock.calls[0] as unknown[])[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify({ cancerRelevantPercent: 37.5 }) }),
    );
  });

  it("the note link opens an editor row; blur saves reviewerNote, the link shows it through a lagged refresh", async () => {
    const f = stubFetch();
    const r = renderTable([AI]);
    expect(r.q.queryByTestId("nci-2a-note")).toBeNull();
    const link = r.q.getByTestId("nci-2a-note-link");
    expect(link.textContent).toBe("Add note");
    fireEvent.click(link);
    expect(r.q.getByTestId("nci-2a-note-row")).toBeTruthy();
    const note = r.q.getByTestId("nci-2a-note") as HTMLTextAreaElement;
    expect(note.placeholder).toBe("Why under 100%?");
    fireEvent.change(note, { target: { value: " Aim 2 only " } });
    fireEvent.blur(note);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(f.mock.calls[0]).toEqual([
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ reviewerNote: "Aim 2 only" }) }),
    ]);
    fireEvent.click(r.q.getByRole("button", { name: "Done" }));
    expect(r.q.queryByTestId("nci-2a-note-row")).toBeNull();
    r.rerender(tableEl([AI])); // replica still says no note
    expect(r.q.getByTestId("nci-2a-note-link").textContent).toBe("Aim 2 only");
  });

  it("the DT2A comment shows under 100%: an AI draft is tagged, Enter saves, it holds through a lagged refresh", async () => {
    const f = stubFetch();
    expect(renderTable([{ ...AI, cancerRelevantPercent: 100 }]).q.queryByTestId("nci-2a-comment")).toBeNull();
    cleanup();
    const drafted = { ...AI, dt2aComment: "Colitis and colon cancer", dt2aCommentSource: "llm" as const };
    const r = renderTable([drafted]);
    const box = r.q.getByTestId("nci-2a-comment") as HTMLTextAreaElement;
    expect(box.value).toBe("Colitis and colon cancer");
    expect(r.q.getByTestId("nci-2a-comment-ai")).toBeTruthy();
    fireEvent.blur(box); // untouched: nothing saved
    await act(async () => {});
    expect(f).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: " Aim 2: colon cancer " } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.blur(box);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(f.mock.calls[0]).toEqual([
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ dt2aComment: "Aim 2: colon cancer" }) }),
    ]);
    r.rerender(tableEl([drafted])); // replica still has the AI draft
    expect((r.q.getByTestId("nci-2a-comment") as HTMLTextAreaElement).value).toBe("Aim 2: colon cancer");
    expect(r.q.queryByTestId("nci-2a-comment-ai")).toBeNull();
  });

  it("the grant's disease line: AI tag, the editor saves areas + primary, it holds through a lagged refresh", async () => {
    const f = stubFetch();
    const drafted = {
      ...AI,
      grantDisease: { codes: ["BREAST", "SKIN"], primary: "SKIN", source: "llm" as const, rationale: "Melanoma aims." },
    };
    const r = renderTable([drafted]);
    const line = r.q.getByTestId("nci-2a-disease-line");
    expect(line.textContent).toContain("Melanoma & Skin Cancer");
    expect(line.textContent).toContain("also Breast Cancer");
    expect(r.q.getByTestId("nci-2a-disease-ai").getAttribute("title")).toBe("Melanoma aims.");
    fireEvent.click(r.q.getByTestId("nci-2a-disease-edit"));
    const editor = r.q.getByTestId("nci-2a-disease-editor");
    fireEvent.click(within(editor).getByLabelText("Pancreatic Cancer"));
    fireEvent.change(r.q.getByTestId("nci-2a-disease-primary"), { target: { value: "MULTI" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(f.mock.calls[0]).toEqual([
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ grantDisease: { codes: ["BREAST", "GI_PANCREAS", "SKIN"], primary: "MULTI" } }),
      }),
    ]);
    await waitFor(() => expect(r.q.queryByTestId("nci-2a-disease-editor")).toBeNull());
    r.rerender(tableEl([drafted])); // replica still has the AI draft
    expect(r.q.getByTestId("nci-2a-disease-line").textContent).toContain("Multiple cancers");
    expect(r.q.queryByTestId("nci-2a-disease-ai")).toBeNull();
  });

  it("only a training award gets a trainee-slots field; blur saves, it holds through a lagged refresh", async () => {
    const f = stubFetch();
    const t32 = { ...AI, projectNumber: "5 T32 CA000001-03" };
    expect(renderTable([AI]).q.queryByTestId("nci-2a-trainee-slots")).toBeNull();
    cleanup();
    const r = renderTable([t32]);
    const slots = r.q.getByTestId("nci-2a-trainee-slots") as HTMLInputElement;
    expect(slots.value).toBe("");
    fireEvent.change(slots, { target: { value: "2.5" } });
    fireEvent.blur(slots);
    await act(async () => {});
    expect(f).not.toHaveBeenCalled();
    fireEvent.change(slots, { target: { value: "6" } });
    fireEvent.blur(slots);
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
    expect(f.mock.calls[0]).toEqual([
      `/api/edit/center/${CENTER}/nci-2a/1`,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ traineeSlots: 6 }) }),
    ]);
    r.rerender(tableEl([t32])); // replica still says none
    expect((r.q.getByTestId("nci-2a-trainee-slots") as HTMLInputElement).value).toBe("6");
  });

  it("Esc in the note editor undoes, closes and saves nothing", async () => {
    const f = stubFetch();
    const r = renderTable([{ ...AI, reviewerNote: "kept" }]);
    fireEvent.click(r.q.getByTestId("nci-2a-note-link"));
    const note = r.q.getByTestId("nci-2a-note") as HTMLTextAreaElement;
    expect(note.value).toBe("kept");
    fireEvent.change(note, { target: { value: "scrap" } });
    fireEvent.keyDown(note, { key: "Escape" });
    fireEvent.blur(note);
    await act(async () => {});
    expect(f).not.toHaveBeenCalled();
    expect(r.q.queryByTestId("nci-2a-note-row")).toBeNull();
    expect(r.q.getByTestId("nci-2a-note-link").textContent).toBe("kept");
  });

  it("Esc undoes the draft and saves nothing", async () => {
    const f = stubFetch();
    const { q } = renderTable([AI]);
    const input = q.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "90" } });
    expect(input.value).toBe("90");
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    await act(async () => {});
    expect(input.value).toBe("40");
    expect(f).not.toHaveBeenCalled();
  });

  it("an empty or out-of-range draft reverts; a not-inferred row never saves a 0%", async () => {
    const f = stubFetch();
    const { q } = renderTable([AI, NONE]);
    const [ai, none] = q.getAllByRole("spinbutton") as HTMLInputElement[];
    fireEvent.change(ai, { target: { value: "150" } });
    fireEvent.blur(ai);
    fireEvent.change(none, { target: { value: "" } });
    fireEvent.blur(none);
    await act(async () => {});
    expect(ai.value).toBe("40");
    expect(none.value).toBe("");
    expect(f).not.toHaveBeenCalled();
  });

  it("a failed save shows an error, reverts, and doesn't refresh", async () => {
    stubFetch(false, 403);
    const { q } = renderTable([AI]);
    const input = q.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    await waitFor(() => expect(q.getByRole("alert").textContent).toContain("Save failed (403)"));
    expect(input.value).toBe("40");
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("shows 25, then 25 more; the range label counts projects", () => {
    const many = Array.from({ length: 30 }, (_, i) => award({ id: String(100 + i) }));
    const { q } = renderTable(many);
    expect(q.getAllByTestId("nci-2a-row")).toHaveLength(25);
    expect(q.getByTestId("nci-2a-range").textContent).toBe("Showing 25 of 30 projects");
    fireEvent.click(q.getByRole("button", { name: "Show 25 more" }));
    expect(q.getAllByTestId("nci-2a-row")).toHaveLength(30);
    expect(q.queryByRole("button", { name: "Show 25 more" })).toBeNull();
  });

  it("sort headers link to the server sort and mark the current column", () => {
    const { q } = renderTable([AI]);
    const pi = q.getByRole("link", { name: "Sort by PI" });
    expect(pi.getAttribute("href")).toBe(`${BASE}?sort=pi&dir=desc`);
    expect(pi.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(
      q
        .getByRole("link", { name: "Sort by Direct costs" })
        .closest("th")
        ?.getAttribute("aria-sort"),
    ).toBeNull();
  });

  it("the CSV button downloads exactly the rows it was given, with no CWID", async () => {
    let blob: Blob | null = null;
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: (b: Blob) => ((blob = b), "blob:x"),
      revokeObjectURL: () => {},
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const r = render(<Nci2aDownloadButton filename="f-filtered.csv" rows={[AI, NONE]} />);
    fireEvent.click(within(r.container).getByTestId("nci-2a-download"));
    expect(click).toHaveBeenCalled();
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("f-filtered.csv");
    const text = await new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result as string);
      fr.readAsText(blob as unknown as Blob);
    });
    expect(text.split("\n")).toHaveLength(3);
    expect(text).toContain("Review Status");
    expect(text).not.toContain("zzz1");
    click.mockRestore();
  });

  it("human rows: Corrected names the AI value; Confirmed when equal or no AI value", () => {
    const corrected = award({
      id: "c",
      cancerRelevantPercentSource: "human",
      cancerRelevantPercent: 25,
      cancerRelevantPercentAi: 60,
    });
    const noAi = award({
      id: "d",
      cancerRelevantPercentSource: "human",
      cancerRelevantPercent: 25,
      cancerRelevantPercentAi: null,
    });
    const { q } = renderTable([corrected, DONE, noAi]);
    expect(q.getAllByTestId("nci-2a-status").map((p) => p.textContent)).toEqual([
      "Corrected · AI said 60%",
      "Confirmed",
      "Confirmed",
    ]);
  });

  describe("bulk Accept", () => {
    const AI2 = award({ id: "5", pi: "Delta, Di", cancerRelevantPercent: 75 });

    function stubAccept(body: unknown, ok = true, status = 200) {
      const f = vi.fn(async () => ({ ok, status, json: async () => body }));
      vi.stubGlobal("fetch", f);
      return f;
    }

    it("only offered with two or more AI-suggested rows on screen", () => {
      const one = renderTable([AI, DONE, NONE]);
      expect(one.q.queryByTestId("nci-2a-bulk")).toBeNull();
      cleanup();
      const two = renderTable([AI, DONE, AI2]);
      expect(within(two.q.getByTestId("nci-2a-bulk")).getByRole("button").textContent).toBe(
        "Accept 2 shown suggestions",
      );
    });

    it("asks first; Cancel sends nothing", async () => {
      const f = stubAccept({});
      const { q } = renderTable([AI, AI2]);
      fireEvent.click(q.getByRole("button", { name: "Accept 2 shown suggestions" }));
      const confirm = q.getByTestId("nci-2a-bulk-confirm");
      expect(confirm.textContent).toContain("Accept the AI percentage on 2 projects as is?");
      fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
      await act(async () => {});
      expect(f).not.toHaveBeenCalled();
      expect(q.queryByTestId("nci-2a-bulk-confirm")).toBeNull();
    });

    it("POSTs the shown AI ids, applies the written values through a lagged refresh, reports skips", async () => {
      const f = stubAccept({
        ok: true,
        accepted: [{ awardId: "1", cancerRelevantPercent: 40 }],
        skipped: [{ awardId: "5", reason: "already_reviewed" }],
      });
      const r = renderTable([AI, DONE, AI2]);
      fireEvent.click(r.q.getByRole("button", { name: "Accept 2 shown suggestions" }));
      fireEvent.click(
        within(r.q.getByTestId("nci-2a-bulk-confirm")).getByRole("button", { name: "Accept 2" }),
      );
      await waitFor(() => expect(h.refresh).toHaveBeenCalled());
      expect(f).toHaveBeenCalledWith(
        `/api/edit/center/${CENTER}/nci-2a/accept`,
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ awardIds: ["1", "5"] }),
        }),
      );
      // The replica still says llm for both: the accepted row shows Confirmed anyway.
      r.rerender(tableEl([AI, DONE, AI2]));
      const pills = r.q.getAllByTestId("nci-2a-status").map((p) => p.textContent);
      expect(pills).toEqual(["Confirmed", "Confirmed", "AI-suggested"]);
      expect(within(r.q.getByTestId("nci-2a-bulk")).getByRole("status").textContent).toBe(
        "Accepted 1 suggestion. Skipped 1: already reviewed or no percentage to accept.",
      );
    });

    it("a filter or sort change clears the result note", async () => {
      stubAccept({
        ok: true,
        accepted: [{ awardId: "1", cancerRelevantPercent: 40 }],
        skipped: [],
      });
      const r = renderTable([AI, AI2], "status=needs");
      fireEvent.click(r.q.getByRole("button", { name: "Accept 2 shown suggestions" }));
      fireEvent.click(
        within(r.q.getByTestId("nci-2a-bulk-confirm")).getByRole("button", { name: "Accept 2" }),
      );
      await waitFor(() =>
        expect(r.q.getByRole("status").textContent).toBe("Accepted 1 suggestion."),
      );
      // Same filters (the post-save refresh): the note stays.
      r.rerender(tableEl([AI, AI2], "status=needs"));
      expect(r.q.getByRole("status").textContent).toBe("Accepted 1 suggestion.");
      // A new sort: a different row set, so the note goes.
      r.rerender(tableEl([AI2, AI], "status=needs&sort=dc"));
      expect(r.q.queryByRole("status")).toBeNull();
    });

    it("a lost response says the result is unknown and refreshes", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new TypeError("network");
        }),
      );
      const { q } = renderTable([AI, AI2]);
      fireEvent.click(q.getByRole("button", { name: "Accept 2 shown suggestions" }));
      fireEvent.click(
        within(q.getByTestId("nci-2a-bulk-confirm")).getByRole("button", { name: "Accept 2" }),
      );
      await waitFor(() => expect(h.refresh).toHaveBeenCalled());
      expect(q.getByRole("alert").textContent).toContain("may not have finished");
      expect(q.getByRole("alert").textContent).not.toContain("Nothing was changed");
    });

    it("never sends more than 50 ids; the label says so", async () => {
      const f = stubAccept({ ok: true, accepted: [], skipped: [] });
      const many = Array.from({ length: 60 }, (_, i) => award({ id: String(200 + i) }));
      const { q } = renderTable(many);
      fireEvent.click(q.getByRole("button", { name: "Show 25 more" }));
      fireEvent.click(q.getByRole("button", { name: "Show 25 more" }));
      fireEvent.click(q.getByRole("button", { name: "Accept the first 50 shown suggestions" }));
      fireEvent.click(
        within(q.getByTestId("nci-2a-bulk-confirm")).getByRole("button", { name: "Accept 50" }),
      );
      await waitFor(() => expect(f).toHaveBeenCalled());
      const sent = JSON.parse((f.mock.calls[0] as unknown as [string, { body: string }])[1].body);
      expect(sent.awardIds).toHaveLength(50);
    });

    it("a failed bulk Accept shows an error and doesn't refresh", async () => {
      stubAccept({}, false, 403);
      const { q } = renderTable([AI, AI2]);
      fireEvent.click(q.getByRole("button", { name: "Accept 2 shown suggestions" }));
      fireEvent.click(
        within(q.getByTestId("nci-2a-bulk-confirm")).getByRole("button", { name: "Accept 2" }),
      );
      await waitFor(() =>
        expect(q.getByRole("alert").textContent).toContain("Accept failed (403)"),
      );
      expect(h.refresh).not.toHaveBeenCalled();
      expect(q.getAllByTestId("nci-2a-status").map((p) => p.textContent)).toEqual([
        "AI-suggested",
        "AI-suggested",
      ]);
    });
  });

  it("the CSV button is disabled with no rows", () => {
    const r = render(<Nci2aDownloadButton filename="c.csv" rows={[]} />);
    expect((within(r.container).getByTestId("nci-2a-download") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("report 2 for a leader-only viewer (LEADER_REPORT_ACCESS)", () => {
  const LEADER_CTX = { unit: { name: "Meyer" }, viewOnly: true };

  it("an editor's body never asks about program leadership and keeps the controls", async () => {
    const q = await renderBody();
    expect(h.programLeader).not.toHaveBeenCalled();
    expect(q.getByRole("button", { name: "Accept 40% for P-1" })).toBeTruthy();
    expect(q.getByRole("link", { name: "edit it in the center roster" })).toBeTruthy();
  });

  it("a center leader who leads no program sees values, not inputs, Accept or the roster link", async () => {
    const q = await renderBody({}, "center", LEADER_CTX);
    expect(h.programLeader).toHaveBeenCalledWith(
      expect.objectContaining({ cwid: "lead001" }),
      CENTER,
      expect.anything(),
    );
    const table = q.getByTestId("nci-2a-table");
    expect(within(table).queryAllByRole("spinbutton")).toHaveLength(0);
    expect(within(table).queryByRole("button", { name: /Accept/ })).toBeNull();
    expect(within(table).queryByTestId("nci-2a-note-link")).toBeNull();
    expect(within(table).queryByTestId("nci-2a-bulk")).toBeNull();
    expect(within(table).getAllByTestId("nci-2a-percent-text").map((e) => e.textContent)).toEqual([
      "40%",
      "100%",
      "—",
    ]);
    expect(q.queryByRole("link", { name: "edit it in the center roster" })).toBeNull();
  });

  it("a program leader keeps every 2A edit control, but not the roster link", async () => {
    h.programLeader.mockResolvedValue(true);
    const q = await renderBody({}, "center", LEADER_CTX);
    expect(q.getByRole("button", { name: "Accept 40% for P-1" })).toBeTruthy();
    expect(q.getAllByRole("spinbutton").length).toBeGreaterThan(0);
    expect(q.queryByRole("link", { name: "edit it in the center roster" })).toBeNull();
  });

  it("the read-only table shows an existing note and trainee slots as text", () => {
    const t32 = { ...AI, projectNumber: "5 T32 CA000001-03", reviewerNote: "Aim 2", traineeSlots: 3 };
    const r = render(tableEl([t32], "", true));
    const q = within(r.getByTestId("t"));
    expect(q.getByTestId("nci-2a-note-text").textContent).toBe("Aim 2");
    expect(q.getByTestId("nci-2a-trainee-slots-text").textContent).toBe("Trainee slots 3");
    expect(q.queryByTestId("nci-2a-trainee-slots")).toBeNull();
  });
});
