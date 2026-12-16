/**
 * The ORCID queue's Not in Scholars view: a read-only table of registry records
 * name-matched to people with no Scholars profile.
 *
 *   - Loader (real, over a fake Prisma client): who each person is by kind, the
 *     mentor they share the most papers with and those papers, the record.
 *   - Route: the two flags, the session, superusers only.
 *   - Client: the mode and its count, the rows, the Who and Given name filters
 *     (initial-only matches hidden until asked for), one person's several iDs
 *     grouped under a heading, the Evidence column, CWIDs in monospace, the iD's
 *     arrow link, nothing to decide.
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
const ID_6 = "0000-0000-0000-0704";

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
import { notInScholarsWhoLine, type OrcidNotInScholarsList } from "@/lib/edit/orcid-not-in-scholars";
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
    personOrcid: many([]),
    personOrcidDismissal: many([]),
    wcmAppointment: many([]),
    department: many([{ code: "N1", name: "Medicine" }]),
    division: many([{ code: "N2", name: "Nephrology" }]),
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
      decided: null,
      rpm: null,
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

  it("names someone who left, with no scholar row, from their latest appointment", async () => {
    const client = fakeClient([
      { cwid: "gon7001", orcid: ID_4, personKind: "former_scholar", givenAgrees: "full", mentorCopubs: 0 },
    ]);
    const held = { cwid: "gon7001", givenName: "Odile", surname: "Farrow", deptCode: "N1" };
    client.wcmAppointment.findMany.mockResolvedValueOnce([
      { ...held, divCode: null, endDate: new Date("2021-06-30T00:00:00Z") },
      { ...held, divCode: "N2", endDate: new Date("2024-06-30T00:00:00Z") },
    ]);
    const { rows } = await loadOrcidNotInScholars(client as never);
    expect(rows[0]).toMatchObject({ name: "Odile Farrow", program: "Nephrology", year: 2024 });
  });

  it("an MD alum on the MD-PhD program office's list reads MD-PhD alum", async () => {
    const client = fakeClient();
    client.aocMentee.findMany.mockResolvedValueOnce([
      {
        menteeCwid: "gwh4055",
        firstName: "Greta",
        lastName: "Whitlow",
        graduationYear: 2018,
        // The AOC sheet spells it MDPHD.
        programType: "MDPHD",
        ...mentor("pna0003", "Petra", "Nakagawa"),
      },
    ]);
    const row = (await loadOrcidNotInScholars(client as never)).rows.find((r) => r.cwid === "gwh4055")!;
    expect(row.program).toBe("MD-PhD");
    expect(notInScholarsWhoLine(row)).toBe("MD-PhD alum · Class of 2018");
    expect(notInScholarsWhoLine({ kind: "md_alumnus", program: null, year: 2018 })).toBe(
      "MD alum · Class of 2018",
    );
    // Or known only by an MD-PhD program code.
    const byCode = fakeClient();
    byCode.studentPhdProgram.findMany.mockResolvedValueOnce([
      {
        cwid: "gwh4055",
        firstName: "Greta",
        lastName: "Whitlow",
        program: "MD-PhD WGS Neuroscience",
        programCode: "MPNEU",
        endDate: null,
      },
    ]);
    const viaCode = (await loadOrcidNotInScholars(byCode as never)).rows.find(
      (r) => r.cwid === "gwh4055",
    )!;
    expect(viaCode.program).toBe("MD-PhD");
  });

  describe("sent from Publication Manager (ORCID_RPM_PROPOSAL)", () => {
    const RPM_ID = "0000-0000-0000-087X";
    const proposals = [
      // Someone RPM knows and Scholars does not: named by RPM's snapshot.
      {
        cwid: "rpm7001",
        orcid: RPM_ID,
        pmid: 39000001n,
        subjectName: "Testa Personne",
        subjectTitle: "Research Technician",
        subjectDepartment: "Example Lab",
        proposedBy: "cur0001",
        proposedAt: new Date("2026-12-10T15:00:00Z"),
      },
      // A former scholar RPM also sent: alumni evidence keeps the row, the RPM line joins it.
      {
        cwid: "ytn9017",
        orcid: ID_4,
        pmid: null,
        subjectName: "Someone Else",
        subjectTitle: null,
        subjectDepartment: null,
        proposedBy: "cur0002",
        proposedAt: new Date("2026-12-09T15:00:00Z"),
      },
    ];
    const withRpm = () => {
      const client = fakeClient([
        ...PAIRS,
        { cwid: "rpm7001", orcid: RPM_ID, personKind: "reciter_person", givenAgrees: "full", mentorCopubs: 0 },
      ]);
      return { ...client, personOrcidProposal: { findMany: vi.fn(async () => proposals) } };
    };

    it("a reciter_person row is named from the snapshot; every row carries its RPM line", async () => {
      vi.stubEnv("ORCID_RPM_PROPOSAL", "on");
      const { rows } = await loadOrcidNotInScholars(withRpm() as never);
      const sent = rows.find((r) => r.cwid === "rpm7001")!;
      expect(sent).toMatchObject({
        name: "Testa Personne",
        kind: "reciter_person",
        program: "Research Technician · Example Lab",
        rpm: { by: "cur0001", pmid: "39000001", at: "2026-12-10T15:00:00.000Z" },
      });
      expect(notInScholarsWhoLine(sent)).toBe("From Publication Manager · Research Technician · Example Lab");
      // One row for the former scholar: the alumni kind and name, plus the RPM line.
      const former = rows.filter((r) => r.cwid === "ytn9017");
      expect(former).toHaveLength(1);
      expect(former[0]).toMatchObject({
        kind: "former_scholar",
        name: "Yuki Tanabe, MD",
        rpm: { by: "cur0002", pmid: null },
      });
    });

    it("flag off: those rows are not asked for and no row carries the RPM line", async () => {
      const client = withRpm();
      await loadOrcidNotInScholars(client as never);
      expect(client.personOrcidCandidate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { personKind: { not: "reciter_person" } } }),
      );
      expect(client.personOrcidProposal.findMany).not.toHaveBeenCalled();
    });

    it("a dismissed pair carries its decision; with the dismissal undone it is open again", async () => {
      vi.stubEnv("ORCID_RPM_PROPOSAL", "on");
      const client = withRpm();
      const dismissal = { cwid: "rpm7001", orcid: RPM_ID, dismissedAt: new Date("2026-12-10T16:00:00Z"), dismissedBy: "lib0001" };
      client.personOrcidDismissal.findMany = vi.fn(async () => [dismissal]) as never;
      const row = async () => (await loadOrcidNotInScholars(client as never)).rows.find((r) => r.cwid === "rpm7001")!;
      expect((await row()).decided).toMatchObject({ kind: "dismissed", by: "lib0001" });
      client.personOrcidDismissal.findMany = vi.fn(async () => []) as never;
      expect((await row()).decided).toBeNull();
    });

    it("the list shows the pill and the line", async () => {
      vi.stubEnv("ORCID_RPM_PROPOSAL", "on");
      const list = await loadOrcidNotInScholars(withRpm() as never);
      vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
      render(<OrcidNotInScholarsView />);
      await waitFor(() => expect(screen.getAllByTestId("orcid-nis-row").length).toBeGreaterThan(0));
      expect(screen.getByTestId("orcid-nis-who-reciter_person").textContent).toContain(
        "From Publication Manager1",
      );
      const lines = screen.getAllByTestId("orcid-nis-rpm").map((e) => e.textContent);
      expect(lines).toContain("Sent from RPM by cur0001, PMID 39000001");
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
  /** Mounts the view (initial-only matches hidden), then sets Given name to Any. */
  async function renderAll() {
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.change(screen.getByTestId("orcid-nis-given"), { target: { value: "" } });
  }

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
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(fetchMock).toHaveBeenCalledWith("/api/edit/orcid-queue/not-in-scholars");
  });

  it("no mode without a count (flag off, or a unit administrator)", async () => {
    await stubFetch();
    mountQueue(null, true);
    expect(screen.queryByTestId("orcid-queue-mode-nis")).toBeNull();
  });

  it("lists every row, most papers with a mentor first, CWIDs in monospace", async () => {
    await stubFetch();
    await renderAll();
    expect(rows().map((r) => r.querySelector("td")!.textContent)).toEqual([
      "Mira Solberg mso2031PhD alum · Neuroscience · 2019",
      "Tobias Everhart tev2014Postdoc alum · Immunology · 2021",
      "Greta Whitlow gwh4055MD alum · Class of 2018",
      "Bram Aldana bra2009PhD alum · Pharmacology · 2016",
      "Yuki Tanabe, MD ytn9017Former scholar · Medicine",
    ]);
    for (const cwid of ["mso2031", "tev2014", "gwh4055", "ytn9017", "bra2009"])
      expect(screen.getByText(cwid).className).toContain("font-mono");
    expect(screen.getByTestId("orcid-nis-status").textContent).toContain("5 people of 5 shown");
  });

  it("the count opens the papers; the iD has an arrow link and no Open record text", async () => {
    await stubFetch();
    await renderAll();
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

  it("hides initial-only matches until asked; the footer counts them and Show them lists them", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(2));
    const given = screen.getByTestId("orcid-nis-given") as HTMLSelectElement;
    expect(given.value).toBe("full");
    expect([...given.options].map((o) => o.textContent)).toEqual(["Full name", "Initial only", "Any"]);
    expect(rows().map((r) => within(r).getByText(/^[a-z]{3}\d{4}$/).textContent)).toEqual([
      "mso2031",
      "gwh4055",
    ]);
    // The pills count what the Given name filter shows.
    expect(screen.getByTestId("orcid-nis-who-all").textContent).toContain("Everyone2");
    expect(screen.getByTestId("orcid-nis-who-phd_alumnus").textContent).toContain("PhD alumni1");
    expect(screen.getByTestId("orcid-nis-who-former_scholar").textContent).toContain("Former scholars0");
    expect(screen.getByTestId("orcid-nis-status").textContent).toBe(
      "2 people of 5 shown · 3 initial-only matches are hidden. Show them",
    );

    fireEvent.click(screen.getByRole("button", { name: "Show them" }));
    expect(given.value).toBe("");
    expect(rows()).toHaveLength(5);
    expect(screen.getByTestId("orcid-nis-who-all").textContent).toContain("Everyone5");
    expect(screen.getByTestId("orcid-nis-status").textContent).toBe("5 people of 5 shown");
  });

  it("filters by who and by given name; the pills carry their counts", async () => {
    await stubFetch();
    await renderAll();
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
    expect(screen.getByTestId("orcid-nis-who-phd_alumnus").textContent).toContain("PhD alumni1");
    expect(screen.getByTestId("orcid-nis-status").textContent).toBe("1 person of 5 shown");

    fireEvent.click(screen.getByTestId("orcid-nis-who-all"));
    expect(rows()).toHaveLength(3);

    // With a Who pill on, the footer counts only that pill's hidden matches.
    fireEvent.change(screen.getByTestId("orcid-nis-given"), { target: { value: "full" } });
    fireEvent.click(screen.getByTestId("orcid-nis-who-phd_alumnus"));
    expect(screen.getByTestId("orcid-nis-status").textContent).toBe(
      "1 person of 5 shown · 1 initial-only match is hidden. Show them",
    );
  });

  describe("one person with two iDs", () => {
    /** Greta Whitlow gets a second, initial-only iD. */
    async function stubTwoIds() {
      const list = await load();
      const greta = list.rows.find((r) => r.cwid === "gwh4055")!;
      list.rows.unshift({ ...greta, orcid: ID_6, orcidName: "G. Whitlow", givenAgrees: "initial" });
      vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    }
    const HEADING =
      "Two iDs fit Greta Whitlow. They compete, so neither can be confirmed until one is ruled out.";

    it("groups the rows under one heading; the later row does not repeat the name", async () => {
      await stubTwoIds();
      await renderAll();
      expect(screen.getAllByTestId("orcid-nis-group").map((g) => g.textContent)).toEqual([HEADING]);
      // On its own the second iD would sort below Bram Aldana: it stays with its person.
      const body = [...screen.getByRole("table").querySelectorAll("tbody tr")];
      expect(body.map((r) => r.querySelector("td")!.textContent)).toEqual([
        "Mira Solberg mso2031PhD alum · Neuroscience · 2019",
        "Tobias Everhart tev2014Postdoc alum · Immunology · 2021",
        HEADING,
        "Greta Whitlow gwh4055MD alum · Class of 2018",
        "Same person, second iD",
        "Bram Aldana bra2009PhD alum · Pharmacology · 2016",
        "Yuki Tanabe, MD ytn9017Former scholar · Medicine",
      ]);
      expect(within(body[3] as HTMLElement).getByText(ID_3)).toBeTruthy();
      expect(within(body[4] as HTMLElement).getByText(ID_6)).toBeTruthy();
      // Two iDs, one person.
      expect(screen.getByTestId("orcid-nis-status").textContent).toBe("5 people of 5 shown");
      expect(screen.getByTestId("orcid-nis-who-md_alumnus").textContent).toContain("MD alumni1");
      expect(document.body.textContent).not.toMatch(/conflict/i);
    });

    it("keeps the heading when a filter leaves one of the rows", async () => {
      await stubTwoIds();
      render(<OrcidNotInScholarsView />);
      await waitFor(() => expect(rows()).toHaveLength(2));
      expect(screen.getByTestId("orcid-nis-group").textContent).toBe(HEADING);
      expect(screen.queryByText(/Same person/)).toBeNull();
      expect(screen.getByTestId("orcid-nis-status").textContent).toContain(
        "4 initial-only matches are hidden.",
      );
      // The other way round: the one row left still carries the name and CWID.
      fireEvent.change(screen.getByTestId("orcid-nis-given"), { target: { value: "initial" } });
      expect(screen.getByTestId("orcid-nis-group").textContent).toBe(HEADING);
      const left = rows().find((r) => r.textContent?.includes(ID_6))!;
      expect(within(left).getByText("gwh4055").className).toContain("font-mono");
    });
  });

  it("every row's Evidence reads Name only: no rating and no link to read the record", async () => {
    await stubFetch();
    await renderAll();
    expect(
      [...screen.getByRole("table").querySelectorAll("thead th")].map((th) => th.textContent),
    ).toEqual(["Person", "Papers with a mentor", "ORCID record", "Institutions on the record", "Evidence"]);
    for (const r of rows())
      expect(r.querySelector("td:last-child")!.textContent).toBe(
        "Name onlyNot rated until its works are read.",
      );
    expect(screen.queryByText(/Read the record/i)).toBeNull();
    expect(screen.queryByText(/^(Strong|Moderate|Thin)$/)).toBeNull();
    expect(screen.queryByRole("meter")).toBeNull();
  });

  it("a record with no kept name gets no match tag; more than 3 institutions fold away", async () => {
    const list = await load();
    list.rows[0] = { ...list.rows[0], institutions: ["A Univ", "B Univ", "C Univ", "D Univ", "E Univ"] };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    await renderAll();
    const unnamed = rows().find((r) => r.textContent?.includes("ytn9017"))!;
    expect(unnamed.textContent).toContain("No name on the record");
    expect(unnamed.textContent).not.toMatch(/initial only|full name/);
    const folded = rows().find((r) => r.textContent?.includes("A Univ"))!;
    expect(folded.querySelector("details summary")?.textContent).toBe("2 more");
  });

  it("under View as the queue's own note stands alone: no 'read-only for now'", async () => {
    await stubFetch();
    render(<OrcidNotInScholarsView readOnly />);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(screen.queryByTestId("orcid-nis-read-only")).toBeNull();
    expect(screen.queryByRole("button", { name: /confirm|not them/i })).toBeNull();
  });

  it("is read-only: a note says so and there is nothing to decide or select", async () => {
    await stubFetch();
    await renderAll();
    expect(screen.getByTestId("orcid-nis-read-only").textContent).toMatch(/read-only for now/);
    expect(screen.queryByRole("button", { name: /confirm|not them/i })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("client: Confirm and Not them (ORCID_NOT_IN_SCHOLARS_DECIDE)", () => {
  /** The list, with Greta Whitlow's second iD and Yuki Tanabe already confirmed. */
  async function stub(post: (body: Record<string, string>) => Response) {
    const list = await load();
    const greta = list.rows.find((r) => r.cwid === "gwh4055")!;
    list.rows.unshift({ ...greta, orcid: ID_6, orcidName: "G. Whitlow", givenAgrees: "full" });
    const yuki = list.rows.find((r) => r.cwid === "ytn9017")!;
    yuki.decided = { kind: "confirmed", at: "2026-12-01T15:00:00.000Z", by: "lha0001" };
    const posts: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!init) return Response.json(list);
        const body = JSON.parse(String(init.body)) as Record<string, string>;
        posts.push(body);
        expect(url).toBe("/api/edit/orcid-queue/not-in-scholars/decide");
        return post(body);
      }),
    );
    render(<OrcidNotInScholarsView decide />);
    await waitFor(() => expect(screen.getAllByTestId("orcid-nis-row").length).toBeGreaterThan(0));
    fireEvent.change(screen.getByTestId("orcid-nis-given"), { target: { value: "" } });
    return posts;
  }
  const rowOf = (orcid: string) =>
    screen.getAllByTestId("orcid-nis-row").find((r) => r.textContent!.includes(orcid))!;

  it("a pair decided before this visit is not listed; competing iDs cannot be confirmed", async () => {
    await stub(() => Response.json({ ok: true }));
    expect(document.body.textContent).not.toContain("ytn9017");
    expect(screen.getByTestId("orcid-nis-read-only").textContent).toMatch(/never shown on a public page/);
    const greta = within(rowOf(ID_3)).getByTestId("orcid-nis-confirm") as HTMLButtonElement;
    expect(greta.disabled).toBe(true);
    const mira = within(rowOf(ID_1)).getByTestId("orcid-nis-confirm") as HTMLButtonElement;
    expect(mira.disabled).toBe(false);
  });

  it("Not them on one iD frees the other to confirm; Undo puts it back", async () => {
    const posts = await stub(() => Response.json({ ok: true }));
    fireEvent.click(within(rowOf(ID_6)).getByTestId("orcid-nis-dismiss"));
    await waitFor(() => expect(within(rowOf(ID_6)).getByTestId("orcid-nis-decision").textContent).toBe("Not them · Undo"));
    expect(posts).toEqual([{ cwid: "gwh4055", orcid: ID_6, decision: "dismiss" }]);
    const confirm = within(rowOf(ID_3)).getByTestId("orcid-nis-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    expect(screen.queryAllByTestId("orcid-nis-group")).toHaveLength(0);

    fireEvent.click(within(rowOf(ID_6)).getByTestId("orcid-nis-undo"));
    await waitFor(() => expect(within(rowOf(ID_6)).queryByTestId("orcid-nis-undo")).toBeNull());
    expect(posts[1]).toEqual({ cwid: "gwh4055", orcid: ID_6, decision: "undo_dismiss" });
    expect((within(rowOf(ID_3)).getByTestId("orcid-nis-confirm") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a refusal is said in words on the row, and nothing changes", async () => {
    await stub(() => Response.json({ ok: false, error: "held_by_other" }, { status: 409 }));
    fireEvent.click(within(rowOf(ID_1)).getByTestId("orcid-nis-confirm"));
    await waitFor(() => expect(within(rowOf(ID_1)).getByRole("alert").textContent).toMatch(/on file for someone else/));
    expect(within(rowOf(ID_1)).getByTestId("orcid-nis-confirm")).toBeTruthy();
  });
});
