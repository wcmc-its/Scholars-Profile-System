/**
 * Report 27's filter panel (spec E4, `downstream-reach-rail.tsx`): the three
 * sections in order, each header a toggle button with a summary and a
 * "changed" dot; the summaries and the scope line (spec F2) agreeing in every
 * filter state; the type-ahead tags (Person, Org unit, Research area) adding
 * and removing through the GET form; Person type's "All" box; the primary
 * affiliation; and the Person type-ahead's route and its gate. Fixture
 * people, units and areas are invented.
 */
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { AtLeastOneChecklist } from "@/components/edit/reports/downstream-reach-client";
import {
  DownstreamReachRail,
  reachRailSummaries,
  reachScopeItems,
  REACH_PEOPLE_LOOKUP,
  type ReachLabels,
} from "@/components/edit/reports/downstream-reach-rail";
import type { DataQualityFacets } from "@/lib/api/data-quality";
import { parseReachParams, type ReachParams } from "@/lib/edit/downstream-reach-report";
import { Prisma } from "@/lib/generated/prisma/client";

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
const AREAS = [...LABELS.areas].map(([id, label]) => ({ id, label }));
const BASE = "/edit/reports/downstream-reach";
const params = (qs = "", scope: string[] | null = null): ReachParams => ({
  ...parseReachParams(new URLSearchParams(qs)),
  scope,
});

function rail(qs = "", scope: string[] | null = null) {
  return render(
    <DownstreamReachRail
      basePath={BASE}
      params={params(qs, scope)}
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
    .map((i) => i.text)
    .join(" · ");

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
    for (const id of ["person", "person-type", "org-unit", "affiliation"])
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
        people: "Anyone",
        papers: "Any author position · 2020 or later · stage T0, T1",
        citations: "All citing types · own work left out · any time",
      },
      "published 2020 or later · stage T0, T1",
    ],
    [
      "the Fei Wang set",
      "person=abc1001&pos=first&pos=last&type=full_time_faculty&from=2020&stage=any&basis=cy",
      {
        people: "Example Person · Full-time faculty",
        papers: "First or last author · 2020 or later · all stages",
        citations: "All citing types · own work left out · any time",
      },
      "Example Person · first or last author · full-time faculty · published 2020 or later",
    ],
    [
      "the Microbiome set",
      "type=full_time_faculty&stage=T0&stage=T1&area=area_a&from=2020&basis=cy",
      {
        people: "Full-time faculty",
        papers: "Any author position · 2020 or later · stage T0, T1 · Example area",
        citations: "All citing types · own work left out · any time",
      },
      "full-time faculty · published 2020 or later · stage T0, T1 · Example area",
    ],
    [
      "three people, three org units, two areas, an affiliation and narrowed citations",
      "person=abc1001&person=abc1002&person=abc1003&unit=dept:N1&unit=div:D1&unit=center:C1&inst=INST2" +
        "&area=area_a&area=area_b&stage=any&basis=cy&from=2018&to=2022&ctype=clinical&ctype=trial&own=in&win=5",
      {
        people: "3 people · 3 org units · Second Institution",
        papers: "Any author position · 2018 to 2022 · all stages · 2 research areas",
        citations: "2 citing types · own work included · within 5 years",
      },
      "3 people · Department of Examples and 2 more org units · primary affiliation Second Institution · published 2018 to 2022" +
        " · Example area and 1 more research area · citing types: clinical studies, registered trials · including the authors' own work · citations within 5 years",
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
    expect(scopeLine("area=area_c&stage=any&basis=cy")).toBe("Third area");
    const p = params("unit=inst:INST1&unit=dept:N2&stage=any&basis=cy");
    expect([p.units, p.inst]).toEqual([["dept:N2"], "INST1"]);
    const view = rail("unit=inst:INST1&unit=dept:N2&stage=any&basis=cy");
    expect(
      within(view.getByTestId("downstream-reach-affiliation")).getByRole<HTMLSelectElement>(
        "combobox",
      ).value,
    ).toBe("INST1");
    expect(view.getAllByTestId("downstream-reach-org-unit-tag").map((t) => t.textContent)).toEqual([
      "Department of Samples",
    ]);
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

  it("an org unit: matches by name (departments, divisions, centers with members), arrow keys and Enter add it", () => {
    const view = rail("unit=dept:N2&stage=any&basis=cy");
    const sent = catchSubmit(view);
    const box = within(view.getByTestId("downstream-reach-org-unit")).getByRole("combobox", {
      name: "Org unit",
    });
    fireEvent.change(box, { target: { value: "example" } });
    // Typing is not a filter change.
    expect(sent).toHaveLength(0);
    const options = view
      .getAllByTestId("downstream-reach-org-unit-option")
      .map((o) => o.textContent);
    expect(options).toEqual([
      "Department of ExamplesDepartment",
      "Sample Division (Department of Examples)Division",
      "Example CenterCenter",
    ]);
    fireEvent.change(box, { target: { value: "center" } });
    // A memberless center can only return nothing, so it is not offered.
    expect(
      view.getAllByTestId("downstream-reach-org-unit-option").map((o) => o.textContent),
    ).toEqual(["Example CenterCenter"]);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box.getAttribute("aria-activedescendant")).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sent).toHaveLength(1);
    expect(sent[0].getAll("unit")).toEqual(["dept:N2", "center:C1"]);
  });

  it("a research area: several, a paper in any; a chosen one is not offered again", () => {
    const view = rail("area=area_a&stage=any&basis=cy");
    const sent = catchSubmit(view);
    const area = view.getByTestId("downstream-reach-area");
    expect(area.textContent).toContain("A paper matches if it is in any of the chosen areas.");
    const box = within(area).getByRole("combobox", { name: "Research area" });
    fireEvent.change(box, { target: { value: "area" } });
    expect(view.getAllByTestId("downstream-reach-area-option").map((o) => o.textContent)).toEqual([
      "Second area",
      "Third area",
    ]);
    fireEvent.click(view.getAllByTestId("downstream-reach-area-option")[1]);
    expect(sent[0].getAll("area")).toEqual(["area_a", "area_c"]);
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

describe("Person type, author position and primary affiliation", () => {
  it("Person type's 'All' box is sent while ticked; unticking one option sends the rest alone", () => {
    const view = rail("stage=any&basis=cy");
    const sent = catchSubmit(view);
    const group = view.getByTestId("downstream-reach-person-type");
    const [all, ftf] = within(group).getAllByRole("checkbox") as HTMLInputElement[];
    expect(all.checked).toBe(true);
    fireEvent.click(ftf);
    expect(sent).toHaveLength(1);
    expect(sent[0].getAll("type")).toEqual(["postdoc"]);
    expect(params(sent[0].toString()).types).toEqual(["postdoc"]);
    fireEvent.click(all);
    expect(sent[1].getAll("type")).toEqual(["any", "full_time_faculty", "postdoc"]);
    expect(params(sent[1].toString()).types).toEqual([]);
  });

  it("without JS the 'All' box is not sent, so unticking one type still narrows", () => {
    const html = renderToStaticMarkup(
      <AtLeastOneChecklist
        name="type"
        allValue="any"
        options={[
          { value: "full_time_faculty", label: "Full-time faculty" },
          { value: "postdoc", label: "Postdoc" },
        ]}
        selected={["full_time_faculty", "postdoc"]}
      />,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const [all, ...rest] = [...doc.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(all.hasAttribute("data-all")).toBe(true);
    expect(all.getAttribute("name")).toBeNull();
    expect(rest.map((b) => b.getAttribute("name"))).toEqual(["type", "type"]);
  });

  it("the affiliation is one select of the institutions, 'Any' first; a unit administrator gets only theirs", () => {
    const view = rail("inst=INST2&stage=any&basis=cy");
    const select = within(
      view.getByTestId("downstream-reach-affiliation"),
    ).getByRole<HTMLSelectElement>("combobox");
    expect(select.name).toBe("inst");
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ["", "Any"],
      ["INST1", "Example Institution"],
      ["INST2", "Second Institution"],
    ]);
    expect(select.value).toBe("INST2");
    cleanup();
    // A department administrator: their department and its divisions, no institution to pick.
    const admin = rail("stage=any&basis=cy", ["dept:N1"]);
    expect(admin.queryByTestId("downstream-reach-affiliation")).toBeNull();
    const box = within(admin.getByTestId("downstream-reach-org-unit")).getByRole("combobox");
    fireEvent.change(box, { target: { value: "e" } });
    expect(
      admin.getAllByTestId("downstream-reach-org-unit-option").map((o) => o.textContent),
    ).toEqual([
      "Department of ExamplesDepartment",
      "Sample Division (Department of Examples)Division",
    ]);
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

  it("the report's gate: flag off 404 before the session, no session 401, no unit 403", async () => {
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

  it("a unit administrator: the same match cut to their units, so no one outside them is read", async () => {
    h.session.mockResolvedValue(ADMIN);
    h.manageable.mockResolvedValue({ ...none, departments: [{ code: "N1" }] });
    h.queryRaw.mockResolvedValue([
      {
        cwid: "abc1001",
        preferred_name: "Example Person",
        primary_title: "Professor",
        primary_department: "Department of Examples",
      },
    ]);
    const res = await PEOPLE(new Request(url("Ex%25_ample")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = h.queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.sql.replace(/\s+/g, " ")).toContain(
      "WHERE s.deleted_at IS NULL AND s.status = 'active' AND (s.cwid = ? OR s.preferred_name LIKE ?) AND (s.dept_code IN (?))",
    );
    // The LIKE pattern's own wildcards are escaped.
    expect(sql.values).toEqual(["ex%_ample", "%Ex\\%\\_ample%", "N1"]);
    expect(await res.json()).toEqual({
      matches: [{ cwid: "abc1001", name: "Example Person", title: "Professor", department: "Department of Examples" }],
    });
    // Too short: no query at all.
    h.queryRaw.mockClear();
    expect(await (await PEOPLE(new Request(url("E")))).json()).toEqual({ matches: [] });
    expect(h.queryRaw).not.toHaveBeenCalled();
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
