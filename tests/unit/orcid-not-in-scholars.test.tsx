/**
 * The ORCID queue's Not in Scholars view: a read-only table of registry records
 * name-matched to people with no Scholars profile.
 *
 *   - Loader (real, over a fake Prisma client): who each person is by kind, the
 *     mentor they share the most papers with and those papers, the record.
 *   - Route: the two flags, the session, superusers only.
 *   - Client: the mode and its count, the rows, the Who and Given name filters,
 *     CWIDs in monospace, the iD's arrow link, nothing to decide.
 *
 * Every person, CWID and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ID_1 = "0000-0000-0000-0871";
const ID_2 = "0000-0000-0000-0514";
const ID_3 = "0000-0000-0000-0663";
const ID_4 = "0000-0000-0000-0790";
const ID_5 = "0000-0000-0000-0329";

const h = vi.hoisted(() => ({ session: vi.fn(), units: vi.fn(), client: { current: null as unknown } }));

vi.mock("@/lib/db", () => ({
  db: {
    get read() {
      return h.client.current;
    },
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/manageable-units", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.units,
}));

import { GET as route } from "@/app/api/edit/orcid-queue/not-in-scholars/route";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import { OrcidNotInScholarsView } from "@/components/edit/orcid-queue/not-in-scholars";
import type { OrcidNotInScholarsList } from "@/lib/edit/orcid-not-in-scholars";
import { loadOrcidNotInScholars } from "@/lib/edit/orcid-not-in-scholars.server";
import { EMPTY_ORCID_QUEUE_FILTER } from "@/lib/edit/orcid-queue";

const SUPER = { cwid: "lib0001", isSuperuser: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };

const mentor = (cwid: string, first: string | null, last: string | null) => ({
  mentorCwid: cwid,
  mentorFirstName: first,
  mentorLastName: last,
});

/** A Prisma stand-in: each table returns its rows; the loader does the joining. */
function fakeClient(pairs = PAIRS) {
  const many = (rows: unknown[]) => ({ findMany: vi.fn(async () => rows) });
  return {
    personOrcidCandidate: many(pairs),
    orcidRegistryRecord: many([
      {
        orcid: ID_1,
        givenNames: "Mira",
        familyNames: "Solberg",
        creditName: null,
        institutionNames: ["Weill Cornell Medicine", "University of Tromsø"],
      },
      // MariaDB hands a JSON column back as text.
      {
        orcid: ID_2,
        givenNames: "T.",
        familyNames: "Everhart",
        creditName: "T. Everhart",
        institutionNames: '["Weill Cornell Medical College"]',
      },
      { orcid: ID_3, givenNames: "Greta", familyNames: "Whitlow", creditName: null, institutionNames: [] },
      { orcid: ID_5, givenNames: "Bram", familyNames: "Aldana", creditName: null, institutionNames: [] },
    ]),
    phdMentorRelationship: many([
      {
        menteeCwid: "mso2031",
        menteeFirstName: "Mira",
        menteeLastName: "Solberg",
        majorDesc: "Neuroscience",
        conferralYear: 2019,
        ...mentor("lha0001", "Lena", "Hartmann"),
      },
    ]),
    studentPhdProgram: many([
      {
        cwid: "bra2009",
        firstName: "Bram",
        lastName: "Aldana",
        program: "Pharmacology",
        endDate: new Date("2016-06-30T00:00:00Z"),
      },
    ]),
    postdocMentorRelationship: many([
      {
        menteeCwid: "tev2014",
        menteeFirstName: "Tobias",
        menteeLastName: "Everhart",
        mentorDepartment: "Immunology",
        endDate: new Date("2021-08-31T00:00:00Z"),
        ...mentor("sba0002", "Sunil", "Banerjee"),
      },
    ]),
    aocMentee: many([
      {
        menteeCwid: "gwh4055",
        firstName: "Greta",
        lastName: "Whitlow",
        graduationYear: 2018,
        ...mentor("pna0003", "Petra", "Nakagawa"),
      },
    ]),
    menteeCopublication: many([
      { mentorCwid: "lha0001", menteeCwid: "mso2031", count: 7, preview: [] },
      // A second mentor with fewer shared papers: not the one shown.
      { mentorCwid: "zzz0009", menteeCwid: "mso2031", count: 2, preview: [] },
      {
        mentorCwid: "sba0002",
        menteeCwid: "tev2014",
        count: 4,
        preview: [{ pmid: 30000003, title: "T cell memory in the gut", journal: "Immunity", year: 2020 }],
      },
    ]),
    scholar: many([
      // The mentor has a profile: their published name wins over the roster's.
      {
        cwid: "lha0001",
        preferredName: "Lena K. Hartmann",
        fullName: "Lena Hartmann",
        postnominal: "PhD",
        roleCategory: "full_time_faculty",
        primaryDepartment: "Neuroscience",
      },
      // A former scholar: the soft-deleted row still names them.
      {
        cwid: "ytn9017",
        preferredName: "Yuki Tanabe",
        fullName: "Yuki Tanabe",
        postnominal: "MD",
        roleCategory: "full_time_faculty",
        primaryDepartment: "Medicine",
      },
    ]),
    $queryRaw: vi.fn(async () => [
      { mentorCwid: "lha0001", menteeCwid: "mso2031", pmid: "30000001", year: 2019, title: "Cortical maps", journal: "Neuron" },
      { mentorCwid: "lha0001", menteeCwid: "mso2031", pmid: "SCOPUS:85000000001", year: 2018, title: "A book chapter", journal: "null" },
      { mentorCwid: "zzz0009", menteeCwid: "mso2031", pmid: "30000002", year: 2017, title: "With someone else", journal: null },
    ]),
  };
}

const PAIRS = [
  { cwid: "gwh4055", orcid: ID_3, personKind: "md_alumnus", givenAgrees: "full", mentorCopubs: 0 },
  { cwid: "ytn9017", orcid: ID_4, personKind: "former_scholar", givenAgrees: "initial", mentorCopubs: 0 },
  { cwid: "tev2014", orcid: ID_2, personKind: "postdoc_alumnus", givenAgrees: "initial", mentorCopubs: 4 },
  { cwid: "bra2009", orcid: ID_5, personKind: "phd_alumnus", givenAgrees: "initial", mentorCopubs: 0 },
  { cwid: "mso2031", orcid: ID_1, personKind: "phd_alumnus", givenAgrees: "full", mentorCopubs: 7 },
];

const load = () => loadOrcidNotInScholars(fakeClient() as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
  vi.stubEnv("ORCID_NOT_IN_SCHOLARS_VIEW", "on");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.client.current = fakeClient();
  h.session.mockResolvedValue(SUPER);
});

describe("loadOrcidNotInScholars", () => {
  it("shapes a PhD alum: name, program, year, the record, the mentor and every paper on file", async () => {
    const row = (await load()).rows.find((r) => r.cwid === "mso2031")!;
    expect(row).toEqual({
      cwid: "mso2031",
      name: "Mira Solberg",
      kind: "phd_alumnus",
      program: "Neuroscience",
      year: 2019,
      orcid: ID_1,
      orcidName: "Mira Solberg",
      givenAgrees: "full",
      institutions: ["Weill Cornell Medicine", "University of Tromsø"],
      copubs: 7,
      mentor: { cwid: "lha0001", name: "Lena K. Hartmann, PhD" },
      papers: [
        { pmid: "30000001", title: "Cortical maps", journal: "Neuron", year: 2019 },
        { pmid: "SCOPUS:85000000001", title: "A book chapter", journal: null, year: 2018 },
      ],
    });
  });

  it("asks for papers by (mentor, mentee) pair, the only way the table is indexed", async () => {
    const client = fakeClient();
    await loadOrcidNotInScholars(client as never);
    const [, pairs] = client.$queryRaw.mock.calls[0] as unknown as [unknown, { sql: string; values: unknown[] }];
    expect(pairs.sql).toMatch(/^\(\?,\s*\?\)(,\(\?,\s*\?\))*$/);
    expect(pairs.values).toEqual(expect.arrayContaining(["lha0001", "mso2031", "sba0002", "tev2014"]));
    expect(pairs.values).not.toContain("zzz0009");
  });

  it("a postdoc alum: the mentor's department, the end year, the roster's mentor name, the preview", async () => {
    const row = (await load()).rows.find((r) => r.cwid === "tev2014")!;
    expect(row).toMatchObject({
      name: "Tobias Everhart",
      program: "Immunology",
      year: 2021,
      orcidName: "T. Everhart",
      givenAgrees: "initial",
      institutions: ["Weill Cornell Medical College"],
      copubs: 4,
      mentor: { cwid: "sba0002", name: "Sunil Banerjee" },
      papers: [{ pmid: "30000003", title: "T cell memory in the gut", journal: "Immunity", year: 2020 }],
    });
  });

  it("an MD alum, a PhD student known only to the program table, and a former scholar", async () => {
    const rows = new Map((await load()).rows.map((r) => [r.cwid, r]));
    expect(rows.get("gwh4055")).toMatchObject({
      name: "Greta Whitlow",
      program: null,
      year: 2018,
      copubs: 0,
      mentor: null,
      papers: [],
    });
    expect(rows.get("bra2009")).toMatchObject({ name: "Bram Aldana", program: "Pharmacology", year: 2016 });
    // No kept record for the iD: the row is still listed.
    expect(rows.get("ytn9017")).toMatchObject({
      name: "Yuki Tanabe, MD",
      kind: "former_scholar",
      program: "Medicine",
      year: null,
      orcidName: null,
      institutions: [],
    });
  });

  it("no pairs: nothing else is read", async () => {
    const client = fakeClient([]);
    expect(await loadOrcidNotInScholars(client as never)).toEqual({ rows: [] });
    expect(client.scholar.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/edit/orcid-queue/not-in-scholars", () => {
  it.each([["ORCID_LIBRARIAN_QUEUE"], ["ORCID_NOT_IN_SCHOLARS_VIEW"]])(
    "404 with %s off, before the session is read",
    async (flag) => {
      vi.stubEnv(flag, "off");
      expect((await route()).status).toBe(404);
      expect(h.session).not.toHaveBeenCalled();
    },
  );

  it("401 without a session", async () => {
    h.session.mockResolvedValue(null);
    expect((await route()).status).toBe(401);
  });

  it("403 for a unit administrator and under an observer's View as; nothing is read", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.units.mockResolvedValue({ departments: [{ code: "N1000" }], total: 1 });
    h.session.mockResolvedValue(UNIT_ADMIN);
    expect((await route()).status).toBe(403);
    h.session.mockResolvedValue({ ...SUPER, sensitiveDashboardsBlocked: true });
    expect((await route()).status).toBe(403);
    expect(
      (h.client.current as ReturnType<typeof fakeClient>).personOrcidCandidate.findMany,
    ).not.toHaveBeenCalled();
  });

  it("a superuser gets every row, uncached", async () => {
    const res = await route();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(((await res.json()) as OrcidNotInScholarsList).rows).toHaveLength(5);
  });
});

describe("client: the Not in Scholars mode", () => {
  async function stubFetch() {
    const list = await load();
    const fetchMock = vi.fn(async () => Response.json(list));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const rows = () => screen.getAllByTestId("orcid-nis-row");

  function mountQueue(notInScholars: number | null, scoped = false) {
    render(
      <OrcidQueue
        data={{
          summaries: [],
          filter: EMPTY_ORCID_QUEUE_FILTER,
          ...(scoped ? { scoped: true as const } : {}),
        }}
        basePath="/edit/orcid-queue"
        readOnly={false}
        notInScholars={notInScholars}
      />,
    );
  }

  it("the mode shows its count and loads the list only when opened", async () => {
    const fetchMock = await stubFetch();
    mountQueue(713);
    expect(screen.getByTestId("orcid-queue-nis-count").textContent).toContain("713");
    expect(screen.getByTestId("orcid-queue-mode-bulk")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("orcid-queue-mode-nis"));
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(fetchMock).toHaveBeenCalledWith("/api/edit/orcid-queue/not-in-scholars");
  });

  it("no mode without a count (flag off, or a unit administrator)", async () => {
    await stubFetch();
    mountQueue(null, true);
    expect(screen.queryByTestId("orcid-queue-mode-nis")).toBeNull();
  });

  it("lists every row, most papers with a mentor first, CWIDs in monospace", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(rows().map((r) => r.querySelector("td")!.textContent)).toEqual([
      "Mira Solberg mso2031PhD alum · Neuroscience · 2019",
      "Tobias Everhart tev2014Postdoc alum · Immunology · 2021",
      "Greta Whitlow gwh4055MD alum · Class of 2018",
      "Bram Aldana bra2009PhD alum · Pharmacology · 2016",
      "Yuki Tanabe, MD ytn9017Former scholar · Medicine",
    ]);
    for (const cwid of ["mso2031", "tev2014", "gwh4055", "ytn9017", "bra2009"])
      expect(screen.getByText(cwid).className).toContain("font-mono");
    expect(screen.getByTestId("orcid-nis-status").textContent).toContain("5 of 5 shown");
  });

  it("the count opens the papers; the iD has an arrow link and no Open record text", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    const first = within(rows()[0]);
    const papers = within(first.getByTestId("orcid-nis-papers"));
    expect(papers.getByText("7")).toBeTruthy();
    expect(papers.getByText(/with Lena K\. Hartmann, PhD/)).toBeTruthy();
    expect(papers.getByRole("link", { name: "Cortical maps" }).getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/30000001/",
    );
    // A Scopus-only paper has no PubMed page to link.
    expect(papers.queryByRole("link", { name: "A book chapter" })).toBeNull();
    expect(papers.getByText(/Only the 2 most recent are on file here/)).toBeTruthy();
    expect(within(rows()[2]).getByText("None")).toBeTruthy();

    const link = first.getByRole("link", { name: `ORCID record ${ID_1} (opens in a new tab)` });
    expect(link.getAttribute("href")).toBe(`https://orcid.org/${ID_1}`);
    expect(first.getByText(ID_1).className).toContain("font-mono");
    expect(first.getByText("full name")).toBeTruthy();
    expect(within(rows()[1]).getByText("initial only")).toBeTruthy();
    expect(screen.queryByText(/Open record/i)).toBeNull();
  });

  it("filters by who and by given name; the pills carry their counts", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.getByTestId("orcid-nis-who-all").textContent).toContain("Everyone5");
    expect(screen.getByTestId("orcid-nis-who-phd_alumnus").textContent).toContain("PhD alumni2");
    expect(screen.getByTestId("orcid-nis-who-former_scholar").textContent).toContain("Former scholars1");

    fireEvent.click(screen.getByTestId("orcid-nis-who-phd_alumnus"));
    expect(rows().map((r) => within(r).getByText(/^[a-z]{3}\d{4}$/).textContent)).toEqual([
      "mso2031",
      "bra2009",
    ]);
    expect(screen.getByTestId("orcid-nis-who-phd_alumnus").getAttribute("aria-pressed")).toBe("true");

    fireEvent.change(screen.getByTestId("orcid-nis-given"), { target: { value: "initial" } });
    expect(rows()).toHaveLength(1);
    expect(screen.getByTestId("orcid-nis-status").textContent).toContain("1 of 5 shown");

    fireEvent.click(screen.getByTestId("orcid-nis-who-all"));
    expect(rows()).toHaveLength(3);
  });

  it("a record with no kept name gets no match tag; more than 3 institutions fold away", async () => {
    const list = await load();
    list.rows[0] = { ...list.rows[0], institutions: ["A Univ", "B Univ", "C Univ", "D Univ", "E Univ"] };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    const unnamed = rows().find((r) => r.textContent?.includes("ytn9017"))!;
    expect(unnamed.textContent).toContain("No name on the record");
    expect(unnamed.textContent).not.toMatch(/initial only|full name/);
    const folded = rows().find((r) => r.textContent?.includes("A Univ"))!;
    expect(folded.querySelector("details summary")?.textContent).toBe("2 more");
  });

  it("is read-only: a note says so and there is nothing to decide or select", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.getByTestId("orcid-nis-read-only").textContent).toMatch(/read-only for now/);
    expect(screen.queryByRole("button", { name: /confirm|not them/i })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
