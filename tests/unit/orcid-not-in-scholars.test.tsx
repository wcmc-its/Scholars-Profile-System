/**
 * The ORCID queue's Former and alumni tab (mode `nis`): registry records
 * name-matched to people with no Scholars profile, each with its rating.
 *
 *   - Loader (real, over a fake Prisma client): who each person is by kind, the
 *     record, the rating and what else fits it.
 *   - Route: the two flags, the session, superusers only.
 *   - Client: the mode and its count, the rows, the Rating and Who filters, one
 *     person's several iDs grouped under a heading, the Evidence column, CWIDs in
 *     monospace, the iD's arrow link, Confirm and Not them.
 *
 * Every person, CWID and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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
import { notInScholarsWhoLine, type OrcidNotInScholarsList, ratingLine } from "@/lib/edit/orcid-not-in-scholars";
import { loadOrcidNotInScholars } from "@/lib/edit/orcid-not-in-scholars.server";
import { EMPTY_ORCID_QUEUE_FILTER } from "@/lib/edit/orcid-queue";

const SUPER = { cwid: "lib0001", isSuperuser: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };

const mentor = (cwid: string, first: string | null, last: string | null) => ({
  mentorCwid: cwid,
  mentorFirstName: first,
  mentorLastName: last,
});

const LINE = {
  org: "Weill Cornell Medicine",
  department: "Neuroscience",
  title: "PhD",
  start: 2013,
  end: 2019,
  unitMatches: true,
  datesMatch: true,
};
const rated = (cwid: string, orcid: string, band: string, shared: number, detail: object = {}) => ({
  cwid,
  orcid,
  band,
  shared,
  detail: { papers: [], line: null, heldBack: null, ...detail } as unknown,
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
    personOrcidEvidence: many([
      rated("mso2031", ID_1, "strong", 12, {
        papers: [
          { pmid: "30000001", title: "Cortical maps", journal: "Neuron", year: 2019 },
          { pmid: "30000002", title: null, journal: null, year: null },
        ],
        line: LINE,
      }),
      // MariaDB hands a JSON column back as text.
      { ...rated("gwh4055", ID_3, "strong", 0, { line: LINE }), detail: JSON.stringify({ papers: [], line: LINE, heldBack: null }) },
      rated("tev2014", ID_2, "moderate", 2, { papers: [], heldBack: "initial_only" }),
      rated("bra2009", ID_5, "weak", 0),
    ]),
    orcidCandidateEvidence: many([]),
    scholar: many([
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
  };
}

const PAIRS = [
  { cwid: "gwh4055", orcid: ID_3, personKind: "md_alumnus", givenAgrees: "full" },
  { cwid: "ytn9017", orcid: ID_4, personKind: "former_scholar", givenAgrees: "initial" },
  { cwid: "tev2014", orcid: ID_2, personKind: "postdoc_alumnus", givenAgrees: "initial" },
  { cwid: "bra2009", orcid: ID_5, personKind: "phd_alumnus", givenAgrees: "initial" },
  { cwid: "mso2031", orcid: ID_1, personKind: "phd_alumnus", givenAgrees: "full" },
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
  it("shapes a PhD alum: name, program, year, the record and the rating", async () => {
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
      rating: {
        band: "strong",
        shared: 12,
        papers: [
          { pmid: "30000001", title: "Cortical maps", journal: "Neuron", year: 2019 },
          { pmid: "30000002", title: null, journal: null, year: null },
        ],
        line: LINE,
        rival: null,
      },
      alsoFor: [],
      decided: null,
      rpm: null,
    });
  });

  it("says what a held-back pair's rival is: another person, or another iD of theirs", async () => {
    const client = fakeClient();
    const rival = { heldBack: "rival" };
    client.personOrcidEvidence.findMany.mockResolvedValueOnce([
      rated("mso2031", ID_1, "moderate", 9, rival),
      // Tied, so on no row: still the reason Mira is held back.
      rated("zzz0009", ID_1, "moderate", 9, rival),
      rated("gwh4055", ID_3, "moderate", 4, rival),
      // Someone else's name on the same iD, with nothing behind it, is no rival.
      rated("zzz0008", ID_3, "weak", 0),
    ]);
    const rows = new Map((await loadOrcidNotInScholars(client as never)).rows.map((r) => [r.cwid, r]));
    expect(rows.get("mso2031")!.rating!.rival).toBe("person");
    expect(rows.get("gwh4055")!.rating!.rival).toBe("id");
    client.personOrcidEvidence.findMany.mockResolvedValueOnce([
      rated("gwh4055", ID_3, "moderate", 0, { heldBack: "namesake" }),
    ]);
    const again = (await loadOrcidNotInScholars(client as never)).rows;
    expect(again.find((r) => r.cwid === "gwh4055")!.rating!.rival).toBe("namesake");
    // Nothing rated since the sweep.
    expect(rows.get("tev2014")!.rating).toBeNull();
  });

  it("names the active profile the queue rates Strong for the same iD, never the person's own", async () => {
    const client = fakeClient();
    const scholar = { preferredName: "Mira Solberg", fullName: null, postnominal: null, roleCategory: null };
    client.orcidCandidateEvidence.findMany.mockResolvedValueOnce([
      { cwid: "ms9999", orcid: ID_1, scholar },
      { cwid: "MSO2031", orcid: ID_1, scholar },
    ]);
    const row = (await loadOrcidNotInScholars(client as never)).rows.find((r) => r.cwid === "mso2031")!;
    expect(row.alsoFor).toEqual([{ cwid: "ms9999", name: "Mira Solberg" }]);
  });

  it("a postdoc alum: the mentor's department and the end year", async () => {
    const row = (await load()).rows.find((r) => r.cwid === "tev2014")!;
    expect(row).toMatchObject({
      name: "Tobias Everhart",
      program: "Immunology",
      year: 2021,
      orcidName: "T. Everhart",
      givenAgrees: "initial",
    });
  });

  it("an MD alum, a PhD student known only to the program table, and a former scholar", async () => {
    const rows = new Map((await load()).rows.map((r) => [r.cwid, r]));
    expect(rows.get("gwh4055")).toMatchObject({
      name: "Greta Whitlow",
      program: null,
      year: 2018,
    });
    expect(rows.get("bra2009")).toMatchObject({ name: "Bram Aldana", program: "Pharmacology", year: 2016 });
    // No kept record for the iD: the row is still listed.
    expect(rows.get("ytn9017")).toMatchObject({
      name: "Yuki Tanabe, MD",
      kind: "former_scholar",
      program: "Medicine",
      year: null,
      orcidName: null,
    });
  });

  it("names someone who left, with no scholar row, from their latest appointment", async () => {
    const client = fakeClient([
      { cwid: "gon7001", orcid: ID_4, personKind: "former_scholar", givenAgrees: "full" },
    ]);
    const held = { cwid: "gon7001", givenName: "Odile", surname: "Farrow", deptCode: "N1" };
    client.wcmAppointment.findMany.mockResolvedValueOnce([
      { ...held, divCode: null, endDate: new Date("2021-06-30T00:00:00Z") },
      { ...held, divCode: "N2", endDate: new Date("2024-06-30T00:00:00Z") },
    ]);
    const { rows } = await loadOrcidNotInScholars(client as never);
    expect(rows[0]).toMatchObject({ name: "Odile Farrow", program: "Nephrology", year: 2024 });
    expect(notInScholarsWhoLine(rows[0]!)).toBe("Left 2024 · Nephrology");
    // Still appointed, with no profile: not someone who left.
    client.wcmAppointment.findMany.mockResolvedValueOnce([
      { ...held, divCode: "N2", endDate: new Date("2027-06-30T00:00:00Z"), isCurrent: true },
    ]);
    const [still] = (await loadOrcidNotInScholars(client as never)).rows;
    expect(notInScholarsWhoLine(still!)).toBe("No longer in Scholars · Nephrology");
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
        { cwid: "rpm7001", orcid: RPM_ID, personKind: "reciter_person", givenAgrees: "full" },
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

describe("ratingLine", () => {
  it.each([
    [{}, "Same department and dates: Neuroscience, 2013 to 2019"],
    [{ end: null }, "Same department and dates: Neuroscience, from 2013"],
    [{ start: 2019 }, "Same department and dates: Neuroscience, 2019"],
    [{ datesMatch: false }, "Same department, different dates: Neuroscience, 2013 to 2019"],
    [{ datesMatch: false, start: null, end: null }, "Same department, no dates listed: Neuroscience"],
    [{ unitMatches: false }, "Same dates, different department: Neuroscience, 2013 to 2019"],
    [{ unitMatches: false, department: null, title: null }, "Same dates, no department listed: Weill Cornell Medicine, 2013 to 2019"],
    [{ unitMatches: false, datesMatch: false }, null],
  ])("%j", (change, text) => expect(ratingLine({ ...LINE, ...change })).toBe(text));
});

describe("client: the Former and alumni tab", () => {
  async function stubFetch() {
    const list = await load();
    const fetchMock = vi.fn(async () => Response.json(list));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const rows = () => screen.getAllByTestId("orcid-nis-row");
  const cwids = () => rows().map((r) => within(r).getByText(/^[a-z]{3}\d{4}$/).textContent);
  async function renderAll(n = 5) {
    render(<OrcidNotInScholarsView />);
    await waitFor(() => expect(rows()).toHaveLength(n));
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

  it("the mode shows its name and count, and loads the list only when opened", async () => {
    const fetchMock = await stubFetch();
    mountQueue(713);
    expect(screen.getByTestId("orcid-queue-mode-nis").textContent).toContain("Former and alumni");
    expect(screen.getByTestId("orcid-queue-nis-count").textContent).toContain("713");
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

  it("lists Strong first, then most shared papers, unrated last; CWIDs in monospace", async () => {
    await stubFetch();
    await renderAll();
    expect(rows().map((r) => r.querySelector("td")!.textContent)).toEqual([
      "Mira Solberg mso2031PhD alum · Neuroscience · 2019",
      "Greta Whitlow gwh4055MD alum · Class of 2018",
      "Tobias Everhart tev2014Postdoc alum · Immunology · 2021",
      "Bram Aldana bra2009PhD alum · Pharmacology · 2016",
      "Yuki Tanabe, MD ytn9017No longer in Scholars · Medicine",
    ]);
    for (const cwid of cwids()) expect(screen.getByText(cwid!).className).toContain("font-mono");
    expect(screen.getByTestId("orcid-nis-status").textContent).toBe(
      "5 matches, Strong first, then most shared papers",
    );
  });

  it("each rating comes with its reasons, and the shared count opens the papers", async () => {
    await stubFetch();
    await renderAll();
    expect(
      [...screen.getByRole("table").querySelectorAll("thead th")].map((th) => th.textContent),
    ).toEqual(["Person", "Evidence", "ORCID record"]);
    const [mira, greta, tobias, bram, yuki] = rows();
    expect(within(mira!).getByTestId("orcid-nis-band").textContent).toBe("Strong");
    expect(within(mira!).getByText("Same department and dates: Neuroscience, 2013 to 2019")).toBeTruthy();
    const papers = within(within(mira!).getByTestId("orcid-nis-papers"));
    expect(papers.getByText("12 shared papers")).toBeTruthy();
    expect(papers.getByRole("link", { name: "Cortical maps" }).getAttribute("href")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/30000001/",
    );
    expect(papers.getByRole("link", { name: "PMID 30000002" })).toBeTruthy();
    expect(papers.getByText("The first 2 of 12 are kept here.")).toBeTruthy();
    expect(within(greta!).queryByTestId("orcid-nis-papers")).toBeNull();
    expect(tobias!.textContent).toContain("Moderate2 shared papers");
    expect(tobias!.textContent).toContain("Only an initial agrees with our name.");
    expect(bram!.textContent).toContain("WeakName only. No shared papers");
    expect(yuki!.textContent).toContain("Not rated yetMatched by name. The next weekly run rates it.");
    expect(yuki!.textContent).toContain("No name on the record");

    const link = within(mira!).getByRole("link", { name: `ORCID record ${ID_1} (opens in a new tab)` });
    expect(link.getAttribute("href")).toBe(`https://orcid.org/${ID_1}`);
    expect(within(mira!).getByText(ID_1).className).toContain("font-mono");
  });

  it("filters by rating and by who; each pill counts under the other filter", async () => {
    await stubFetch();
    await renderAll();
    const text = (id: string) => screen.getByTestId(id).textContent;
    expect(text("orcid-nis-band-all")).toBe("All5");
    expect(text("orcid-nis-band-strong")).toBe("Strong2");
    expect(text("orcid-nis-who-former_scholar")).toBe("Faculty and staff who left1");

    fireEvent.click(screen.getByTestId("orcid-nis-who-phd_alumnus"));
    expect(cwids()).toEqual(["mso2031", "bra2009"]);
    expect(text("orcid-nis-band-strong")).toBe("Strong1");
    fireEvent.click(screen.getByTestId("orcid-nis-band-strong"));
    expect(cwids()).toEqual(["mso2031"]);
    expect(screen.getByTestId("orcid-nis-band-strong").getAttribute("aria-pressed")).toBe("true");
    expect(text("orcid-nis-status")).toBe("1 match of 5, Strong first, then most shared papers");
    expect(text("orcid-nis-who-all")).toBe("Everyone2");
  });

  it("one person's two iDs sit under one heading, and it stays when a filter leaves one row", async () => {
    const list = await load();
    const greta = list.rows.find((r) => r.cwid === "gwh4055")!;
    const rating = { ...greta.rating!, band: "weak" as const, rival: "id" as const };
    list.rows.unshift({ ...greta, orcid: ID_6, orcidName: "G. Whitlow", rating });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    await renderAll(6);
    const HEADING =
      "Two iDs fit Greta Whitlow. They compete, so neither can be confirmed until one is ruled out.";
    const body = [...screen.getByRole("table").querySelectorAll("tbody tr")];
    expect(body.slice(0, 4).map((r) => r.querySelector("td")!.textContent)).toEqual([
      "Mira Solberg mso2031PhD alum · Neuroscience · 2019",
      HEADING,
      "Greta Whitlow gwh4055MD alum · Class of 2018",
      "Same person, second iD",
    ]);
    // The heading says it already.
    expect(screen.queryByText(/Another iD fits/)).toBeNull();
    fireEvent.click(screen.getByTestId("orcid-nis-band-weak"));
    expect(screen.getByTestId("orcid-nis-group").textContent).toBe(HEADING);
    expect(cwids()).toEqual(["bra2009", "gwh4055"]);
  });

  it("says who else the iD fits; a blank CWID (a unit administrator's list) shows the name alone", async () => {
    const list = await load();
    list.rows[0]!.alsoFor = [{ cwid: "ms9999", name: "Mira Solberg" }, { cwid: "", name: "M. Solberg" }];
    list.rows[0]!.rating = { band: "moderate", shared: 3, papers: [], line: null, rival: "person" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    await renderAll();
    expect(screen.getAllByTestId("orcid-nis-also").map((e) => e.textContent)).toEqual([
      "Also rated Strong for Mira Solberg ms9999, who has an active profile.",
      "Also rated Strong for M. Solberg, who has an active profile.",
    ]);
    expect(screen.getByText("ms9999").className).toContain("font-mono");
    expect(screen.getByText("This iD fits another former person just as well.")).toBeTruthy();
  });

  it("without decide it is read-only and says so; under View as the queue's own note stands alone", async () => {
    await stubFetch();
    await renderAll();
    expect(screen.getByTestId("orcid-nis-read-only").textContent).toMatch(/read-only for now/);
    expect(screen.queryByRole("button", { name: /^(confirm|not them)/i })).toBeNull();
    cleanup();
    render(<OrcidNotInScholarsView readOnly />);
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.queryByTestId("orcid-nis-read-only")).toBeNull();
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

describe("client: bulk confirm", () => {
  const PATH = "/api/edit/orcid-queue/not-in-scholars/bulk-confirm";
  type Body = { pairs: { cwid: string; orcid: string }[]; undo?: boolean };
  async function mount(results: (b: Body) => object[], change?: (l: OrcidNotInScholarsList) => void) {
    const list = await load();
    change?.(list);
    const posts: Body[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!init) return Response.json(list);
        expect(url).toBe(PATH);
        const body = JSON.parse(String(init.body)) as Body;
        posts.push(body);
        return Response.json({ ok: true, results: results(body) });
      }),
    );
    render(<OrcidNotInScholarsView decide bulk />);
    await waitFor(() => expect(screen.getAllByTestId("orcid-nis-row")).toHaveLength(list.rows.length));
    return posts;
  }
  const allOk = (b: Body) => b.pairs.map((p) => ({ ...p, ok: true }));
  const bar = () => screen.getByTestId("orcid-nis-bulk").textContent;

  it("no boxes without bulk", async () => {
    const list = await load();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(list)));
    render(<OrcidNotInScholarsView decide />);
    await waitFor(() => expect(screen.getAllByTestId("orcid-nis-row")).toHaveLength(5));
    expect(screen.queryByTestId("orcid-nis-bulk")).toBeNull();
    expect(screen.queryAllByTestId("orcid-nis-tick")).toHaveLength(0);
  });

  it("only Strong rows have a box; the top box confirms them all, and Undo takes them back", async () => {
    const posts = await mount(allOk);
    expect(screen.getAllByTestId("orcid-nis-tick")).toHaveLength(2);
    expect(bar()).toMatch(/^2 Strong matches can be confirmed in bulk/);
    fireEvent.click(screen.getByTestId("orcid-nis-tick-all"));
    expect(bar()).toContain("2 Strong matches selected");
    fireEvent.click(screen.getByTestId("orcid-nis-bulk-confirm"));
    await waitFor(() => expect(bar()).toContain("2 confirmed."));
    const pairs = [
      { cwid: "mso2031", orcid: ID_1 },
      { cwid: "gwh4055", orcid: ID_3 },
    ];
    expect(posts).toEqual([{ pairs }]);
    expect(screen.queryAllByTestId("orcid-nis-tick")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("orcid-nis-bulk-undo"));
    await waitFor(() => expect(bar()).toContain("2 undone."));
    expect(posts[1]).toEqual({ pairs, undo: true });
    expect(screen.getAllByTestId("orcid-nis-tick")).toHaveLength(2);
  });

  it("no box when an active profile is Strong for the iD, or the person has another open iD", async () => {
    await mount(allOk, (l) => {
      l.rows.find((r) => r.cwid === "mso2031")!.alsoFor = [{ cwid: "act5005", name: "Mira Solberg" }];
      const greta = l.rows.find((r) => r.cwid === "gwh4055")!;
      l.rows.push({ ...greta, orcid: ID_6, rating: null });
    });
    expect(screen.queryAllByTestId("orcid-nis-tick")).toHaveLength(0);
    expect(bar()).toBe("Only Strong matches can be confirmed in bulk.");
  });

  it("a refused pair says why on its row and stays open; a filter change clears the ticks", async () => {
    await mount((b) =>
      b.pairs.map((p) => (p.orcid === ID_1 ? { ...p, ok: false, code: "held_by_other" } : { ...p, ok: true })),
    );
    fireEvent.click(screen.getByTestId("orcid-nis-tick-all"));
    fireEvent.click(screen.getByTestId("orcid-nis-who-phd_alumnus"));
    expect(bar()).toMatch(/^1 Strong match can be confirmed/);
    fireEvent.click(screen.getByTestId("orcid-nis-who-all"));
    fireEvent.click(screen.getByTestId("orcid-nis-tick-all"));
    fireEvent.click(screen.getByTestId("orcid-nis-bulk-confirm"));
    await waitFor(() => expect(bar()).toContain("1 confirmed. 1 not saved: each row says why."));
    expect(screen.getByRole("alert").textContent).toMatch(/on file for someone else/);
    expect(screen.getAllByTestId("orcid-nis-tick")).toHaveLength(1);
  });
});
