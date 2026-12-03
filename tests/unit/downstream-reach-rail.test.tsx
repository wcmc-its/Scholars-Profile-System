/**
 * Report 27's filter panel (spec E4, `downstream-reach-rail.tsx`): the three
 * sections in order, each header a toggle button with a summary and a
 * "changed" dot; the summaries and the scope line (spec F2) agreeing in every
 * filter state; the type-ahead tags (Person, Research area) adding and
 * removing through the GET form; report 9's facets (Person type, Department /
 * division, Centers, Institution, Author position, Stage) with "none checked
 * = all" and their counts; and the Person type-ahead's route and its gate.
 * Fixture people, units and areas are invented.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The "Everyone" gate (lib/edit/report-audience.ts) has its own test; here it is a stand-in:
// A site-wide role, or any unit the file's own `loadManageableUnits` mock returns.
type GateSession = { cwid: string; isSuperuser?: boolean; isCommsSteward?: boolean; isDeveloper?: boolean };
vi.mock("@/lib/edit/report-audience", () => ({
  canRunEveryoneReports: async (s: GateSession) => {
    if (s.isSuperuser || s.isCommsSteward || s.isDeveloper) return true;
    const { loadManageableUnits } = await import("@/lib/edit/manageable-units");
    const { db } = await import("@/lib/db");
    const mine = (await loadManageableUnits(s.cwid, db?.read as never)) as unknown as Record<string, unknown> | undefined;
    return Object.values(mine ?? {}).some((v) => Array.isArray(v) && v.length > 0);
  },
  EVERYONE_AUDIENCE: "Everyone with a console role",
  EVERYONE_RULE: "everyone rule",
}));

const h = vi.hoisted(() => ({
  session: vi.fn(),
  manageable: vi.fn(),
  lookup: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw }, write: {} }, prisma: {} }));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.manageable }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/translational-portfolio-report", async (actual) => ({
  ...(await actual<typeof import("@/lib/edit/translational-portfolio-report")>()),
  lookupScholars: h.lookup,
}));

import { GET as PEOPLE } from "@/app/api/edit/reports/downstream-reach/people/route";
import {
  DownstreamReachRail,
  reachActiveFilters,
  reachRailSummaries,
  reachScopeItems,
  REACH_PEOPLE_LOOKUP,
  REACH_RAIL_OPEN_KEY,
  type ReachLabels,
} from "@/components/edit/reports/downstream-reach-rail";
import { RailToggleSection } from "@/components/edit/reports/downstream-reach-rail-client";
import { RailSection } from "@/components/edit/reports/report-ui";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import { parseReachParams, reachQueryString, type ReachParams } from "@/lib/edit/downstream-reach-report";

const FACETS: DataQualityFacets = {
  roleCategories: [
    { value: "full_time_faculty", label: "Full-time faculty", count: 1 },
    { value: "postdoc", label: "Postdoc", count: 1 },
  ],
  departments: [
    {
      value: "dept:N1",
      label: "Department of Examples",
      count: 1,
      divisions: [{ value: "div:D1", label: "Sample Division (Department of Examples)", count: 1 }],
    },
    { value: "dept:N2", label: "Department of Samples", count: 1, divisions: [] },
    { value: "dept:N3", label: "Department of Tests", count: 1, divisions: [] },
  ],
  centers: [
    { value: "center:C1", label: "Example Center", count: 4 },
    { value: "center:C0", label: "Empty Center", count: 0 },
  ],
  institutions: [
    { value: "inst:INST1", label: "Example Institution", count: 1 },
    { value: "inst:INST2", label: "Second Institution", count: 1 },
  ],
};
const LABELS: ReachLabels = {
  units: new Map(
    [
      ...FACETS.departments.flatMap((d) => [d, ...d.divisions]),
      ...FACETS.centers,
      ...FACETS.institutions,
    ].map((o) => [o.value, o.label] as const),
  ),
  people: new Map([
    ["abc1001", "Example Person"],
    ["abc1002", "Sample Person"],
    ["abc1003", "Test Person"],
  ]),
  areas: new Map([
    ["area_a", "Example area"],
    ["area_b", "Second area"],
    ["area_c", "Third area"],
  ]),
};
// Most papers first, as `loadReachAreas` returns them.
const AREAS = [...LABELS.areas].map(([id, label], i) => ({ id, label, count: 30 - i * 10 }));
const BASE = "/edit/reports/downstream-reach";
const params = (qs = ""): ReachParams => parseReachParams(new URLSearchParams(qs));

function rail(qs = "") {
  return render(
    <DownstreamReachRail
      basePath={BASE}
      params={params(qs)}
      facets={FACETS}
      labels={LABELS}
      areas={AREAS}
      resetHref={null}
    />,
  );
}
/** What the form would send: its submit is caught, and its fields read. */
function catchSubmit(view: ReturnType<typeof rail>) {
  const form = view.getByTestId("downstream-reach-filters") as HTMLFormElement;
  const sent: URLSearchParams[] = [];
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    sent.push(new URLSearchParams([...new FormData(form)].map(([k, v]) => [k, String(v)])));
  });
  return sent;
}
const scopeLine = (qs: string) =>
  reachScopeItems(params(qs), LABELS, (q) => `${BASE}?${q}`)
    .map((i) => `${i.group}: ${i.value}${i.mono ? ` ${i.mono}` : ""}`)
    .join(" · ");

/** The values of a facet's ticked boxes or radios. */
const checked = (view: ReturnType<typeof rail>, testId: string) =>
  [...view.getByTestId(testId).querySelectorAll<HTMLInputElement>("input:checked")].map((i) => i.value);
/** A facet's options: value, label, count, ticked, shown. */
const facetRows = (view: ReturnType<typeof rail>, testId: string) =>
  [...view.getByTestId(testId).querySelectorAll("li")].map((li) => {
    const box = li.querySelector("input")!;
    const spans = li.querySelectorAll("label > span");
    return [box.value, spans[0].textContent, spans[1]?.textContent ?? null, box.checked, !li.hidden];
  });

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
  h.session.mockReset();
  h.manageable.mockReset();
  h.lookup.mockReset().mockResolvedValue([]);
  h.queryRaw.mockReset().mockResolvedValue([]);
});

describe("the panel's sections (spec E4)", () => {
  it("People, Papers, Downstream citations, in that order: each header a toggle button, open to start", () => {
    const view = rail();
    const toggles = ["people", "papers", "citations"].map((s) =>
      view.getByTestId(`downstream-reach-section-${s}-toggle`),
    );
    const titles = ["People", "Papers", "Downstream citations"];
    toggles.forEach((t, i) => expect(t.textContent!.startsWith(titles[i]), titles[i]).toBe(true));
    // In the DOM in that order.
    const all = view.getAllByRole("button").filter((b) => toggles.includes(b));
    expect(all).toEqual(toggles);
    for (const t of toggles) {
      expect(t.tagName).toBe("BUTTON");
      expect(t.getAttribute("type")).toBe("button");
      expect(t.getAttribute("aria-expanded")).toBe("true");
    }
    // The sections hold their controls.
    const people = view.getByTestId("downstream-reach-section-people");
    for (const id of ["person", "person-type", "org-unit", "centers", "affiliation"])
      expect(within(people).getByTestId(`downstream-reach-${id}`)).toBeTruthy();
    const papers = view.getByTestId("downstream-reach-section-papers");
    for (const id of ["position", "years", "stage", "area"])
      expect(within(papers).getByTestId(`downstream-reach-${id}`)).toBeTruthy();
    const cites = view.getByTestId("downstream-reach-section-citations");
    for (const id of ["ctype", "own", "window"])
      expect(within(cites).getByTestId(`downstream-reach-${id}`)).toBeTruthy();
  });

  it("closing a section hides its controls but keeps them in the form, and submits nothing", () => {
    const view = rail("stage=T2&basis=cy");
    const sent = catchSubmit(view);
    const toggle = view.getByTestId("downstream-reach-section-papers-toggle");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(body.hidden).toBe(true);
    expect(sent).toHaveLength(0);
    const form = view.getByTestId("downstream-reach-filters") as HTMLFormElement;
    expect(new FormData(form).getAll("stage")).toEqual(["any", "T2"]);
    fireEvent.click(toggle);
    expect([toggle.getAttribute("aria-expanded"), body.hidden]).toEqual(["true", false]);
  });

  it("a dot, named 'changed', only on a section that differs from the report's defaults", () => {
    const plain = rail();
    expect(plain.queryAllByRole("img", { name: "changed" })).toHaveLength(0);
    cleanup();
    const view = rail("stage=T0&stage=T1&from=2020&basis=cy&win=3");
    expect(view.queryByTestId("downstream-reach-section-people-changed")).toBeNull();
    expect(view.queryByTestId("downstream-reach-section-papers-changed")).toBeNull();
    expect(
      view.getByTestId("downstream-reach-section-citations-changed").getAttribute("aria-label"),
    ).toBe("changed");
    // The dot is part of the button's name, so a screen reader hears it.
    expect(
      within(view.getByTestId("downstream-reach-section-citations-toggle")).getByRole("img", {
        name: "changed",
      }),
    ).toBeTruthy();
  });
});

describe("the section summaries and the scope line agree (spec E4, F2)", () => {
  const cases: [string, string, { people: string; papers: string; citations: string }, string][] = [
    [
      "the defaults",
      "",
      {
        people: "Full-time faculty",
        papers: "Any author position · 2020 or later · stage T0, T1",
        citations: "All citing types · own work left out · any time",
      },
      "Person type: Full-time faculty · Published: 2020 or later · Stage: T0 · Basic research; T1 · Early clinical research",
    ],
    [
      "every person type (type=any)",
      "type=any&stage=T0&stage=T1&from=2020&basis=cy",
      {
        people: "Anyone",
        papers: "Any author position · 2020 or later · stage T0, T1",
        citations: "All citing types · own work left out · any time",
      },
      "Published: 2020 or later · Stage: T0 · Basic research; T1 · Early clinical research",
    ],
    [
      "the Fei Wang set",
      "person=abc1001&pos=first&pos=last&type=full_time_faculty&from=2020&stage=any&basis=cy",
      {
        people: "Example Person · Full-time faculty",
        papers: "First or last author · 2020 or later · all stages",
        citations: "All citing types · own work left out · any time",
      },
      "Person: Example Person · Author position: First or last author · Person type: Full-time faculty · Published: 2020 or later",
    ],
    [
      "the Microbiome set",
      "type=full_time_faculty&stage=T0&stage=T1&area=area_a&from=2020&basis=cy",
      {
        people: "Full-time faculty",
        papers: "Any author position · 2020 or later · stage T0, T1 · Example area",
        citations: "All citing types · own work left out · any time",
      },
      "Person type: Full-time faculty · Published: 2020 or later · Stage: T0 · Basic research; T1 · Early clinical research · Research area: Example area",
    ],
    [
      "three people, three org units, two areas, an affiliation and narrowed citations",
      "type=any&person=abc1001&person=abc1002&person=abc1003&unit=dept:N1&unit=div:D1&unit=center:C1&inst=INST2" +
        "&area=area_a&area=area_b&stage=any&basis=cy&from=2018&to=2022&ctype=clinical&ctype=trial&own=in&win=5",
      {
        people: "3 people · 3 org units · Second Institution",
        papers: "Any author position · 2018 to 2022 · all stages · 2 research areas",
        citations: "2 citing types · own work included · within 5 years",
      },
      "People: Example Person; Sample Person; Test Person · Org units: Department of Examples; Sample Division (Department of Examples); Example Center" +
        " · Primary affiliation: Second Institution · Published: 2018 to 2022 · Research areas: Example area; Second area" +
        " · Citing types: Registered trials; Clinical studies · Authors' own work: Included · Cited within: 5 years of publication",
    ],
    [
      "every option of every group ticked: no filter",
      "type=any&type=full_time_faculty&type=postdoc&pos=first&pos=last&pos=middle&stage=T0&stage=T1&stage=T2&stage=T3-4&stage=none" +
        "&ctype=clinical&ctype=trial&ctype=policy&ctype=review&ctype=patent&basis=cy",
      {
        people: "Anyone",
        papers: "Any author position · any year · all stages",
        citations: "All citing types · own work left out · any time",
      },
      "",
    ],
  ];
  it.each(cases)("%s", (_name, qs, want, line) => {
    expect(scopeLine(qs)).toBe(line);
    const sum = reachRailSummaries(params(qs), LABELS);
    expect({
      people: sum.people.summary,
      papers: sum.papers.summary,
      citations: sum.citations.summary,
    }).toEqual(want);
    // The panel shows exactly these lines.
    const view = rail(qs);
    for (const [s, text] of Object.entries(want)) {
      expect(view.getByTestId(`downstream-reach-section-${s}-summary`).textContent).toBe(text);
    }
  });

  it("an old single-area link and an old unit=inst: link still work", () => {
    expect(scopeLine("type=any&area=area_c&stage=any&basis=cy")).toBe("Research area: Third area");
    const p = params("unit=inst:INST1&unit=dept:N2&stage=any&basis=cy");
    expect([p.units, p.insts]).toEqual([["dept:N2"], ["INST1"]]);
    const view = rail("unit=inst:INST1&unit=dept:N2&stage=any&basis=cy");
    expect(checked(view, "downstream-reach-affiliation")).toEqual(["INST1"]);
    expect(checked(view, "downstream-reach-org-unit")).toEqual(["dept:N2"]);
    cleanup();
    // An old link's single `inst=CODE`: that one box ticked.
    expect(checked(rail("inst=INST2&stage=any&basis=cy"), "downstream-reach-affiliation")).toEqual(["INST2"]);
  });

  it("several primary affiliations: named in the scope line and the People summary", () => {
    const qs = "type=any&inst=INST1&inst=INST2&stage=any&basis=cy";
    expect(scopeLine(qs)).toBe("Primary affiliation: Example Institution; Second Institution");
    expect(reachRailSummaries(params(qs), LABELS).people).toEqual({ summary: "2 institutions", changed: true });
    expect(reachRailSummaries(params("type=any&inst=INST2&stage=any&basis=cy"), LABELS).people.summary).toBe("Second Institution");
  });

  it("centers alone: every person type is the default there, so only the center is a change; full-time faculty is one more", () => {
    // The report's defaults spelled out, without a person type.
    const q = new URLSearchParams(reachQueryString(params("")));
    q.delete("type");
    const count = (extra: string) => reachActiveFilters(params(`${q}&${extra}`));
    expect(reachActiveFilters(params(""))).toBe(0);
    expect(count("unit=center:C1")).toBe(1);
    expect(count("unit=center:C1&type=any")).toBe(1);
    expect(count("unit=center:C1&type=full_time_faculty")).toBe(2);
    // A department keeps full-time faculty: every type there is a change.
    expect(count("unit=dept:N1")).toBe(1);
    expect(count("unit=dept:N1&type=any")).toBe(2);
    expect(count("unit=dept:N1&unit=center:C1")).toBe(1);
    // The center's scope line names no person type.
    expect(scopeLine("unit=center:C1")).not.toContain("faculty");
    expect(scopeLine("unit=dept:N1")).toContain("Person type: Full-time faculty");
  });

  it("every chip is removable: its link clears that one filter and keeps the rest; a narrowing default comes off to its explicit 'every' value", () => {
    const qs =
      "type=full_time_faculty&person=abc1001&pos=first&unit=dept:N1&inst=INST2&from=2018&to=2022&stage=T0&stage=T1" +
      "&area=area_a&ctype=trial&own=in&win=5&basis=cy";
    const chips = reachScopeItems(params(qs), LABELS, (q) => `${BASE}?${q}`);
    expect(chips.map((c) => c.group)).toEqual([
      "Person",
      "Author position",
      "Person type",
      "Org unit",
      "Primary affiliation",
      "Published",
      "Stage",
      "Research area",
      "Citing type",
      "Authors' own work",
      "Cited within",
    ]);
    // None is grey: every value here can be absent.
    for (const c of chips) expect(c.removeHref, c.group).not.toBeNull();
    const after = (group: string) => params(new URL(chips.find((c) => c.group === group)!.removeHref!, "http://x").search.slice(1));
    const before = params(qs);
    const cleared: [string, Partial<typeof before>][] = [
      ["Person", { people: [] }],
      ["Author position", { positions: [] }],
      ["Person type", { types: [] }],
      ["Org unit", { units: [] }],
      ["Primary affiliation", { insts: [] }],
      ["Published", { from: null, to: null }],
      ["Stage", { stages: [] }],
      ["Research area", { areas: [] }],
      ["Citing type", { ctypes: [] }],
      ["Authors' own work", { includeOwn: false }],
      ["Cited within", { window: null }],
    ];
    for (const [group, over] of cleared) expect(after(group), group).toEqual({ ...before, ...over });
    // The defaults' chips come off to every type (`type=any`) and every stage (`stage=any`), not back to a bare URL.
    const defaults = reachScopeItems(params(""), LABELS, (q) => q);
    expect(new URLSearchParams(defaults.find((c) => c.group === "Person type")!.removeHref!).get("type")).toBe("any");
    expect(new URLSearchParams(defaults.find((c) => c.group === "Stage")!.removeHref!).get("stage")).toBe("any");
  });

  it("an unresolved person: 'Unknown person', the CWID in the chip's mono field, never as the value", () => {
    const [chip] = reachScopeItems(params("type=any&person=zzz9999&stage=any&basis=cy"), LABELS, (q) => q);
    expect(chip).toMatchObject({ group: "Person", value: "Unknown person", mono: "zzz9999" });
  });
});

describe("the type-ahead tags", () => {
  it("removing a tag submits the form without it", () => {
    const view = rail("person=abc1001&person=abc1002&stage=any&basis=cy");
    const sent = catchSubmit(view);
    fireEvent.click(view.getByRole("button", { name: "Remove Example Person" }));
    expect(sent).toHaveLength(1);
    expect(sent[0].getAll("person")).toEqual(["abc1002"]);
    expect(view.getByTestId("downstream-reach-person").textContent).toContain(
      "Removed Example Person",
    );
  });

  it("a research area: report 9's checklist, most papers first, several ticked, a paper in any", () => {
    const view = rail("area=area_a&area=area_zz&stage=any&basis=cy");
    const sent = catchSubmit(view);
    const area = view.getByTestId("downstream-reach-area");
    expect(area.textContent).toContain("A paper matches if it is in any of the chosen areas. None checked = all.");
    expect(within(area).getByPlaceholderText("Search research areas…")).toBeTruthy();
    const boxes = [...area.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name="area"]')];
    // Most papers first; a chosen area no longer offered still lists, ticked, so it can be unticked.
    expect(boxes.map((b) => [b.value, b.checked])).toEqual([
      ["area_a", true],
      ["area_b", false],
      ["area_c", false],
      ["area_zz", true],
    ]);
    expect(area.textContent).toMatch(/Papers/);
    expect(area.textContent).toMatch(/Example area\s*30/);
    fireEvent.click(boxes[2]);
    expect(sent[0].getAll("area")).toEqual(["area_a", "area_c", "area_zz"]);
  });

  it("a person: matches from the people route, named with their CWID in monospace", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        matches: [
          {
            cwid: "abc1003",
            name: "Test Person",
            title: "Professor",
            department: "Department of Tests",
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const view = rail("stage=any&basis=cy");
    const sent = catchSubmit(view);
    const box = within(view.getByTestId("downstream-reach-person")).getByRole("combobox", {
      name: "Person",
    });
    fireEvent.change(box, { target: { value: "Te" } });
    const option = await view.findByTestId("downstream-reach-person-option");
    expect(fetch).toHaveBeenCalledWith(`${REACH_PEOPLE_LOOKUP}?q=Te`, expect.anything());
    expect(option.textContent).toBe("Test PersonProfessor · Department of Tests · abc1003");
    expect(option.querySelector(".font-mono")!.textContent).toBe("abc1003");
    fireEvent.click(option);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].getAll("person")).toEqual(["abc1003"]);
  });
});

describe("the Person type-ahead says what the lookup is doing", () => {
  const typeIn = (view: ReturnType<typeof rail>, value: string) => {
    const box = within(view.getByTestId("downstream-reach-person")).getByRole("combobox", { name: "Person" });
    fireEvent.change(box, { target: { value } });
    return box;
  };
  const person = (cwid: string, name: string) => ({ cwid, name, title: null, department: null });

  it("a refused lookup and a failed request both say the search failed, not that nobody matches", async () => {
    for (const fetch of [
      vi.fn(async () => new Response("nope", { status: 500 })),
      vi.fn(async () => Promise.reject(new TypeError("network down"))),
    ]) {
      vi.stubGlobal("fetch", fetch);
      const view = rail("stage=any&basis=cy");
      typeIn(view, "Te");
      const line = await view.findByTestId("downstream-reach-person-failed");
      expect(line.textContent).toBe("Search failed. Try again.");
      expect(view.getByTestId("downstream-reach-person-list").textContent).not.toContain("No active scholar matches.");
      cleanup();
    }
  });

  it("no match is still said as no match", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ matches: [] })));
    const view = rail("stage=any&basis=cy");
    typeIn(view, "Zz");
    await waitFor(() => expect(view.getByTestId("downstream-reach-person-list").textContent).toBe("No active scholar matches."));
  });

  it("a changed query drops the last matches at once and shows Searching, so Enter adds nobody stale", async () => {
    let answerSecond: (r: Response) => void = () => {};
    const fetch = vi
      .fn()
      .mockImplementationOnce(async () => Response.json({ matches: [person("abc1003", "Test Person")] }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (answerSecond = resolve)));
    vi.stubGlobal("fetch", fetch);
    const view = rail("stage=any&basis=cy");
    const sent = catchSubmit(view);
    const box = typeIn(view, "Te");
    // In flight: no stale line, no premature "no matches".
    expect(view.getByTestId("downstream-reach-person-searching").textContent).toBe("Searching…");
    await view.findByTestId("downstream-reach-person-option");
    typeIn(view, "Sam");
    expect(view.queryByTestId("downstream-reach-person-option")).toBeNull();
    expect(view.getByTestId("downstream-reach-person-searching").textContent).toBe("Searching…");
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sent).toHaveLength(0);
    expect(view.queryAllByTestId("downstream-reach-person-tag")).toHaveLength(0);
    // The new query's answer lists, and Enter adds its first match.
    answerSecond(Response.json({ matches: [person("abc1002", "Sample Person")] }));
    expect((await view.findByTestId("downstream-reach-person-option")).textContent).toContain("Sample Person");
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].getAll("person")).toEqual(["abc1002"]);
  });
});

describe("the Published year selects stop at the current year of the basis", () => {
  const years = (view: ReturnType<typeof rail>, name: "From" | "To") =>
    [...(view.getByRole("combobox", { name: `${name} publication year` }) as HTMLSelectElement).options].map((o) => o.value);
  afterEach(() => vi.useRealTimers());

  it("calendar: nothing after this calendar year; fiscal: nothing after this fiscal year", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    for (const name of ["From", "To"] as const) {
      const cy = rail("stage=any&basis=cy");
      expect(years(cy, name).slice(0, 3)).toEqual(["", "2026", "2025"]);
      expect(years(cy, name)).not.toContain("2027");
      cleanup();
      // November 2026 is in fiscal year 2027.
      const fy = rail("stage=any&basis=fy");
      expect(years(fy, name).slice(0, 3)).toEqual(["", "2027", "2026"]);
      expect(years(fy, name)).not.toContain("2028");
      cleanup();
    }
    // Before July the fiscal year is the calendar year.
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
    expect(years(rail("stage=any&basis=fy"), "To").slice(0, 2)).toEqual(["", "2026"]);
  });

  it("a later year already in the URL still lists, selected, so it shows and can be changed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const view = rail("stage=any&basis=cy&to=2027");
    expect(years(view, "To").slice(0, 3)).toEqual(["", "2027", "2026"]);
    expect((view.getByRole("combobox", { name: "To publication year" }) as HTMLSelectElement).value).toBe("2027");
    expect(years(view, "From")).not.toContain("2027");
  });
});

describe("report 9's facets: Person type, units, institution, author position and stage", () => {
  it("Person type defaults to full-time faculty: that box ticked, the rest listed unticked with counts, and the dot off", () => {
    const view = rail();
    expect(facetRows(view, "downstream-reach-person-type")).toEqual([
      ["full_time_faculty", "Full-time faculty", "1", true, true],
      ["postdoc", "Postdoc", "1", false, true],
    ]);
    expect(within(view.getByTestId("downstream-reach-person-type")).getByText("People")).toBeTruthy();
    // Report 9's collapsed section, its value the summary.
    const section = view.getByTestId("downstream-reach-person-type");
    expect(section.tagName).toBe("DETAILS");
    expect(section.querySelector("summary")!.textContent).toBe("Person typeFull-time faculty");
    expect(view.queryByTestId("downstream-reach-section-people-changed")).toBeNull();
    // Ticking one sends both, after the group's marker.
    const sent = catchSubmit(view);
    fireEvent.click(section.querySelector<HTMLInputElement>('input[value="postdoc"]')!);
    expect(sent[0].getAll("type")).toEqual(["", "full_time_faculty", "postdoc"]);
    expect(params(sent[0].toString()).types).toEqual(["full_time_faculty", "postdoc"]);
  });

  it("unticking every person type is every type (none checked = all), and the URL says type=any", () => {
    const view = rail();
    const sent = catchSubmit(view);
    fireEvent.click(view.getByTestId("downstream-reach-person-type").querySelector<HTMLInputElement>('input[value="full_time_faculty"]')!);
    expect(sent[0].getAll("type")).toEqual([""]);
    const p = params(sent[0].toString());
    expect(p.types).toEqual([]);
    expect(new URLSearchParams(reachQueryString(p)).getAll("type")).toEqual(["any"]);
    cleanup();
    // type=any: nothing ticked, the summary "Any", and the People dot on (the default is full-time faculty).
    const any = rail("type=any&stage=T0&stage=T1&from=2020&basis=cy");
    expect(checked(any, "downstream-reach-person-type")).toEqual([]);
    expect(any.getByTestId("downstream-reach-person-type").querySelector("summary")!.textContent).toBe("Person typeAny");
    expect(any.getByTestId("downstream-reach-section-people-changed")).toBeTruthy();
    cleanup();
    // A type no active scholar holds still lists, ticked, so it can be unticked.
    const gone = rail("type=retired_type&stage=any&basis=cy");
    expect(facetRows(gone, "downstream-reach-person-type").at(-1)).toEqual(["retired_type", "retired_type", "0", true, true]);
  });

  it("without JS an emptied Person type group means every type, not the default (the hidden marker)", () => {
    const view = rail();
    const form = view.getByTestId("downstream-reach-filters") as HTMLFormElement;
    const marker = form.querySelector<HTMLInputElement>('input[type=hidden][name="type"]')!;
    expect(marker.value).toBe("");
    // Every box unticked: the marker alone is sent.
    for (const b of form.querySelectorAll<HTMLInputElement>('input[type=checkbox][name="type"]')) b.checked = false;
    const sent = new URLSearchParams([...new FormData(form)].map(([k, v]) => [k, String(v)]));
    expect(sent.getAll("type")).toEqual([""]);
    expect(params(sent.toString()).types).toEqual([]);
    // A URL with no `type` at all is still the default.
    expect(params("stage=any&basis=cy").types).toEqual(["full_time_faculty"]);
  });

  it("a chosen person outside the ticked person type: named, with a link to every type", () => {
    const qs = "person=abc1001&type=full_time_faculty&stage=any&basis=cy";
    const view = render(
      <DownstreamReachRail
        basePath={BASE}
        params={params(qs)}
        facets={FACETS}
        labels={LABELS}
        areas={AREAS}
        resetHref={null}
        outsideTypes={["abc1001"]}
      />,
    );
    const note = view.getByTestId("downstream-reach-person-outside");
    expect(note.textContent).toContain("is not full-time faculty, so their papers are left out.");
    const any = view.getByTestId("downstream-reach-person-outside-any");
    const q = new URLSearchParams(any.getAttribute("href")!.split("?")[1]);
    expect(q.getAll("type")).toEqual(["any"]);
    expect(q.getAll("person")).toEqual(["abc1001"]);
    expect(params(q.toString()).types).toEqual([]);
    cleanup();
    // No one outside: no note.
    expect(rail(qs).queryByTestId("downstream-reach-person-outside")).toBeNull();
  });

  it("Department / division: departments, then divisions by count, searchable, counts; ticking one submits it", () => {
    const view = rail("unit=dept:N2&stage=any&basis=cy");
    expect(facetRows(view, "downstream-reach-org-unit")).toEqual([
      ["dept:N1", "Department of Examples", "1", false, true],
      ["dept:N2", "Department of Samples", "1", true, true],
      ["dept:N3", "Department of Tests", "1", false, true],
      ["div:D1", "Sample Division (Department of Examples)", "1", false, true],
    ]);
    const section = view.getByTestId("downstream-reach-org-unit");
    expect(within(section).getByRole("searchbox", { name: "Search departments…" })).toBeTruthy();
    expect(section.textContent).toContain("A department includes its divisions.");
    expect(section.querySelector("summary")!.textContent).toBe("Department / divisionDepartment of Samples");
    const sent = catchSubmit(view);
    fireEvent.click(section.querySelector<HTMLInputElement>('input[value="div:D1"]')!);
    expect(sent[0].getAll("unit")).toEqual(["dept:N2", "div:D1"]);
  });

  it("Centers: a memberless center is hidden unless selected; an unknown selected unit still lists, ticked", () => {
    const view = rail("stage=any&basis=cy");
    expect(facetRows(view, "downstream-reach-centers")).toEqual([["center:C1", "Example Center", "4", false, true]]);
    cleanup();
    const picked = rail("unit=center:C0&unit=center:GONE&unit=dept:GONE&stage=any&basis=cy");
    expect(facetRows(picked, "downstream-reach-centers")).toEqual([
      ["center:C1", "Example Center", "4", false, true],
      ["center:C0", "Empty Center", "0", true, true],
      ["center:GONE", "center:GONE", "0", true, true],
    ]);
    expect(facetRows(picked, "downstream-reach-org-unit").at(-1)).toEqual(["dept:GONE", "dept:GONE", "0", true, true]);
    // Both checklists submit under `unit`, one value each.
    const form = picked.getByTestId("downstream-reach-filters") as HTMLFormElement;
    expect(new FormData(form).getAll("unit")).toEqual(["dept:GONE", "center:C0", "center:GONE"]);
  });

  it("every summary wraps to two lines, not one cut short (Paul, 2026-11-30); report 9's RailSection keeps one line", () => {
    const view = rail("inst=INST2&unit=dept:N1&stage=any&basis=cy");
    for (const s of ["people", "papers", "citations"]) {
      const line = view.getByTestId(`downstream-reach-section-${s}-summary`);
      expect(line.className, s).toContain("line-clamp-2");
      // `block` is emitted after `line-clamp-2` and its display:block beats -webkit-box, so the clamp would do nothing.
      expect(line.className.split(" "), s).not.toContain("block");
      expect(line.className, s).not.toContain("truncate");
      // Open, the group's sections say its values: the line is hidden until the group is closed.
      const toggle = view.getByTestId(`downstream-reach-section-${s}-toggle`);
      expect(toggle.getAttribute("aria-expanded"), s).toBe("true");
      expect(line.className, s).toBe("mt-0.5 line-clamp-2 text-sm hidden");
      fireEvent.click(toggle);
      expect(line.className, s).toBe("mt-0.5 line-clamp-2 text-sm");
      fireEvent.click(toggle);
      expect(line.className, s).toBe("mt-0.5 line-clamp-2 text-sm hidden");
    }
    for (const id of ["person-type", "org-unit", "affiliation", "area", "position", "stage"]) {
      const line = view.getByTestId(`downstream-reach-${id}-summary`);
      expect(line.className, id).toContain("line-clamp-2");
      expect(line.className.split(" "), id).not.toContain("block");
      expect(line.className, id).not.toContain("truncate");
    }
    cleanup();
    // Off by default: one line, and no test id added (report 9's markup unchanged).
    const plain = render(
      <RailSection label="Person type" summary="Full-time faculty" testId="r9">
        <span />
      </RailSection>,
    );
    const summary = plain.getByTestId("r9").querySelector("summary span span:last-child")!;
    expect(summary.className).toBe("mt-0.5 block truncate text-sm");
    expect(plain.queryByTestId("r9-summary")).toBeNull();
    cleanup();
    const toggle = render(
      <RailToggleSection title="People" summary="Anyone" changed={false} testId="r26">
        <span />
      </RailToggleSection>,
    );
    // One line when shown, which is only while the group is closed.
    expect(toggle.getByTestId("r26-summary").className).toBe("mt-0.5 truncate text-sm hidden");
    fireEvent.click(toggle.getByTestId("r26-toggle"));
    expect(toggle.getByTestId("r26-summary").className).toBe("mt-0.5 truncate text-sm block");
    expect(toggle.getByTestId("r26-summary").textContent).toBe("Anyone");
  });

  it("a group's title is a heading, not an uppercase eyebrow, with an optional note under it; its sections are set in from the title", () => {
    const bare = render(
      <RailToggleSection title="People" summary="Anyone" changed={false} testId="g">
        <span />
      </RailToggleSection>,
    );
    const title = bare.getByTestId("g-toggle").querySelector("span > span")!;
    expect(title.textContent).toBe("People");
    expect(title.className).toBe("text-foreground flex items-center gap-1.5 text-[15px] font-medium");
    // No note unless one is given: the title, then the summary.
    expect(title.nextElementSibling).toBe(bare.getByTestId("g-summary"));
    cleanup();
    const noted = render(
      <RailToggleSection title="People" note="Counts beside options are active people." summary="Anyone" changed={false} testId="g">
        <span />
      </RailToggleSection>,
    );
    const note = noted.getByTestId("g-toggle").querySelector("span > span")!.nextElementSibling!;
    expect(note.textContent).toBe("Counts beside options are active people.");
    expect(note.nextElementSibling).toBe(noted.getByTestId("g-summary"));
    // The note stays when the group is closed; only the summary comes and goes.
    fireEvent.click(noted.getByTestId("g-toggle"));
    expect(noted.getByTestId("g-toggle").textContent).toBe("PeopleCounts beside options are active people.Anyone");
    cleanup();
    // Report 27's groups have no note, and their sections sit in the same inset wrapper.
    const view = rail("inst=INST2&unit=dept:N1&stage=any&basis=cy");
    expect(view.getByTestId("downstream-reach-section-people-toggle").textContent).not.toContain("Counts beside options");
    expect(view.getByTestId("downstream-reach-person-type").parentElement!.className).toBe("-mr-[18px] -mb-4 -ml-1.5");
    expect(view.getByTestId("downstream-reach-area").parentElement!.className).toBe("-mr-[18px] -mb-4 -ml-1.5");
  });

  it("a section the reader opened stays open after a tick reloads the page, and one they closed stays closed (sessionStorage)", () => {
    sessionStorage.removeItem(REACH_RAIL_OPEN_KEY);
    try {
      const view = rail("stage=any&basis=cy");
      const facet = (v: ReturnType<typeof rail>, id: string) => v.getByTestId(`downstream-reach-${id}`) as HTMLDetailsElement;
      // As rendered: the facets closed, the three sections open. Nothing stored, nothing changed.
      expect(facet(view, "person-type").open).toBe(false);
      expect(facet(view, "stage").open).toBe(false);
      expect(sessionStorage.getItem(REACH_RAIL_OPEN_KEY)).toBeNull();
      // The reader opens Person type (a native <details>: jsdom fires no `toggle`, so it is sent by hand)
      // and closes the Downstream citations section.
      facet(view, "person-type").open = true;
      facet(view, "person-type").dispatchEvent(new Event("toggle"));
      fireEvent.click(view.getByTestId("downstream-reach-section-citations-toggle"));
      expect(view.getByTestId("downstream-reach-section-citations-toggle").getAttribute("aria-expanded")).toBe("false");
      expect(JSON.parse(sessionStorage.getItem(REACH_RAIL_OPEN_KEY)!)).toEqual({
        "downstream-reach-person-type": true,
        "downstream-reach-section-citations": false,
      });
      // A tick is a full-page GET: the page, and the rail, are built anew.
      cleanup();
      const again = rail("type=postdoc&stage=any&basis=cy");
      expect(facet(again, "person-type").open).toBe(true);
      expect(facet(again, "stage").open).toBe(false);
      expect(again.getByTestId("downstream-reach-section-citations-toggle").getAttribute("aria-expanded")).toBe("false");
      expect(again.getByTestId("downstream-reach-section-people-toggle").getAttribute("aria-expanded")).toBe("true");
      // A closed section still sends its inputs.
      const form = again.getByTestId("downstream-reach-filters") as HTMLFormElement;
      expect(new FormData(form).getAll("ctype")).toHaveLength(5);
      // Closing it again is remembered too.
      facet(again, "person-type").open = false;
      facet(again, "person-type").dispatchEvent(new Event("toggle"));
      cleanup();
      expect(facet(rail("stage=any&basis=cy"), "person-type").open).toBe(false);
    } finally {
      sessionStorage.removeItem(REACH_RAIL_OPEN_KEY);
    }
  });

  it("report 26's sections keep no memory: RailToggleSection without a key reads and writes nothing", () => {
    sessionStorage.setItem(REACH_RAIL_OPEN_KEY, JSON.stringify({ r26: false }));
    try {
      const view = render(
        <RailToggleSection title="People" summary="Anyone" changed={false} testId="r26">
          <span />
        </RailToggleSection>,
      );
      expect(view.getByTestId("r26-toggle").getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(view.getByTestId("r26-toggle"));
      expect(JSON.parse(sessionStorage.getItem(REACH_RAIL_OPEN_KEY)!)).toEqual({ r26: false });
      expect(sessionStorage.length).toBe(1);
    } finally {
      sessionStorage.removeItem(REACH_RAIL_OPEN_KEY);
    }
  });

  it("Institution: several primary affiliations (`inst`, repeated), report 26's checklist, none ticked = any; every unit is offered, with no pinned block", () => {
    const view = rail("inst=INST2&stage=any&basis=cy");
    const section = view.getByTestId("downstream-reach-affiliation");
    const boxes = [...section.querySelectorAll<HTMLInputElement>("input[name=inst]")];
    expect(boxes.map((b) => b.type)).toEqual(["checkbox", "checkbox"]);
    expect(facetRows(view, "downstream-reach-affiliation")).toEqual([
      ["INST1", "Example Institution", "1", false, true],
      ["INST2", "Second Institution", "1", true, true],
    ]);
    expect(section.querySelector("summary")!.textContent).toBe("InstitutionSecond Institution");
    // Ticking a second keeps the first: both are sent, and both parse.
    const sent = catchSubmit(view);
    fireEvent.click(boxes[0]);
    expect(sent[0].getAll("inst")).toEqual(["INST1", "INST2"]);
    expect(params(sent[0].toString()).insts).toEqual(["INST1", "INST2"]);
    // Unticking both sends none: any institution.
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    expect(sent.at(-1)!.getAll("inst")).toEqual([]);
    expect(params(sent.at(-1)!.toString()).insts).toEqual([]);
    cleanup();
    // Both in the URL: both ticked, and the summary names them; a code no option carries still lists.
    const two = rail("inst=INST1&inst=INST2&inst=GONE&stage=any&basis=cy");
    expect(checked(two, "downstream-reach-affiliation")).toEqual(["INST1", "INST2", "GONE"]);
    expect(two.getByTestId("downstream-reach-affiliation").querySelector("summary")!.textContent).toBe("Institution3 selected");
    // The rail does not know the viewer: no pinned "Unit" block, every unit to pick.
    expect(two.queryByTestId("downstream-reach-scope")).toBeNull();
    expect(facetRows(two, "downstream-reach-org-unit").map((r) => r[0])).toEqual(
      expect.arrayContaining(["dept:N1", "dept:N2"]),
    );
  });

  it("Author position: report 9's radio, any by default; an old first-and-last link is 'First or last author'", () => {
    const view = rail();
    const section = view.getByTestId("downstream-reach-position");
    expect(
      [...section.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => [r.name, r.value, r.checked]),
    ).toEqual([
      ["pos", "any", true],
      ["pos", "first", false],
      ["pos", "last", false],
      ["pos", "either", false],
    ]);
    expect(section.textContent).toContain("First or last author");
    const sent = catchSubmit(view);
    fireEvent.click(section.querySelector<HTMLInputElement>('input[value="either"]')!);
    expect(sent[0].getAll("pos")).toEqual(["either"]);
    expect(params(sent[0].toString()).positions).toEqual(["first", "last"]);
    expect(view.queryByTestId("downstream-reach-section-papers-changed")).toBeNull();
    cleanup();
    const old = rail("pos=first&pos=last&stage=T0&stage=T1&from=2020&basis=cy");
    expect(checked(old, "downstream-reach-position")).toEqual(["either"]);
    expect(old.getByTestId("downstream-reach-position").querySelector("summary")!.textContent).toBe("Author positionFirst or last author");
    expect(old.getByTestId("downstream-reach-section-papers-changed")).toBeTruthy();
  });

  it("Stage: T0 and T1 by default, 'No stage' offered; none checked = every stage", () => {
    const view = rail();
    expect(facetRows(view, "downstream-reach-stage").map((r) => [r[0], r[3]])).toEqual([
      ["T0", true],
      ["T1", true],
      ["T2", false],
      ["T3-4", false],
      ["none", false],
    ]);
    expect(view.getByTestId("downstream-reach-stage").textContent).toContain("No stage");
    const sent = catchSubmit(view);
    const box = (v: string) => view.getByTestId("downstream-reach-stage").querySelector<HTMLInputElement>(`input[value="${v}"]`)!;
    fireEvent.click(box("T0"));
    fireEvent.click(box("T1"));
    expect(sent[1].getAll("stage")).toEqual(["any"]);
    expect(params(sent[1].toString()).stages).toEqual([]);
    cleanup();
    expect(checked(rail("stage=any&basis=cy"), "downstream-reach-stage")).toEqual([]);
  });
});

describe("GET /api/edit/reports/downstream-reach/people", () => {
  const url = (q: string) =>
    `https://scholars.example/api/edit/reports/downstream-reach/people?q=${q}`;
  const SUPER = { cwid: "sup0001", isSuperuser: true, isCommsSteward: false };
  const ADMIN = { cwid: "adm0001", isSuperuser: false, isCommsSteward: false };
  const none = {
    departments: [],
    divisions: [],
    centers: [],
    cores: [],
    institutions: [],
    total: 0,
  };

  it("the report's gate: flag off 404 before the session, no session 401, cannot open the report 403", async () => {
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "off");
    expect((await PEOPLE(new Request(url("Ex")))).status).toBe(404);
    expect(h.session).not.toHaveBeenCalled();
    vi.stubEnv("DOWNSTREAM_REACH_REPORT", "on");
    h.session.mockResolvedValue(null);
    expect((await PEOPLE(new Request(url("Ex")))).status).toBe(401);
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue(none);
    expect((await PEOPLE(new Request(url("Ex")))).status).toBe(403);
    expect(h.lookup).not.toHaveBeenCalled();
  });

  it("a unit administrator gets report 26's lookup like anyone: no cut to their units", async () => {
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue({ ...none, departments: [{ code: "N1" }] });
    h.lookup.mockResolvedValue([
      { cwid: "abc1001", name: "Example Person", title: "Professor", department: "Department of Examples", slug: "x" },
    ]);
    const res = await PEOPLE(new Request(url("Ex%25_ample")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.lookup).toHaveBeenCalledWith("Ex%_ample");
    // No query of the route's own: nothing here is narrowed to the viewer's department.
    expect(h.queryRaw).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({
      matches: [{ cwid: "abc1001", name: "Example Person", title: "Professor", department: "Department of Examples" }],
    });
  });

  it("report 26's lookup, by name or CWID; no-store", async () => {
    h.session.mockResolvedValue(SUPER);
    h.lookup.mockResolvedValue([
      {
        cwid: "abc1001",
        name: "Example Person",
        title: "Professor",
        department: "Department of Examples",
        slug: "x",
      },
    ]);
    const res = await PEOPLE(new Request(url("%20Example%20")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.lookup).toHaveBeenCalledWith("Example");
    expect(await res.json()).toEqual({
      matches: [
        {
          cwid: "abc1001",
          name: "Example Person",
          title: "Professor",
          department: "Department of Examples",
        },
      ],
    });
  });
});
