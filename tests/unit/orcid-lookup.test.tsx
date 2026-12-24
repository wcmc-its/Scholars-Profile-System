/**
 * The ORCID iDs page's look-up (`ORCID_LOOKUP`): one person by name or CWID, or
 * one ORCID iD, across the page's tabs. Read-only.
 *
 *   - Parser: an iD bare, dashed or in an orcid.org link; anything else is a name.
 *   - Route (real, over a fake Prisma client that applies `where`): the three
 *     flags, the session, who may open the queue, the query length.
 *   - Loader through the route: the two groups, each status line and where it
 *     sends the person, the 25-per-group cap with the true total, an iD's four
 *     lists, and a unit administrator's scope (only their people, no Not in
 *     Scholars key, totals that match the rows).
 *   - Client: flag off leaves the page and its search boxes alone; the box and
 *     the tabs' own boxes open the panel; each row's action lands on the right
 *     tab and person; Esc, the × and another tab restore the tab underneath.
 *
 * Every person, CWID and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ID_ONFILE = "0000-0000-0000-0042";
const ID_SHARED = "0000-0000-0000-0117";
const ID_WEAK = "0000-0000-0000-0256";
const ID_NAME = "0000-0000-0000-0331";
const ID_LIB = "0000-0000-0000-0405";
const ID_OUT = "0000-0000-0000-051X";
const ID_NIS = "0000-0000-0000-0629";
const ID_HIDDEN = "0000-0000-0000-0744";
const ID_UNKNOWN = "0000-0000-0000-0990";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  units: vi.fn(),
  reachMany: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn() },
  client: { current: null as unknown },
}));

vi.mock("@/lib/db", () => ({
  db: {
    get read() {
      return h.client.current;
    },
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/manageable-units", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.units,
}));
vi.mock("@/lib/edit/unit-scholar-authz", () => ({
  resolveEditableUnitViaUnitAdmin: vi.fn(),
  scholarsEditableViaUnitAdmin: h.reachMany,
}));

import { NextRequest } from "next/server";

import { GET as route } from "@/app/api/edit/orcid-queue/lookup/route";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import {
  parseLookupQuery,
  type OrcidLookupId,
  type OrcidLookupPeople,
} from "@/lib/edit/orcid-lookup";
import { EMPTY_ORCID_QUEUE_FILTER, type OrcidQueueSummary } from "@/lib/edit/orcid-queue";

const SUPER = { cwid: "lha0001", isSuperuser: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };
const NO_UNITS = { departments: [], divisions: [], centers: [], institutions: [], cores: [] };
const ONE_DEPT = { ...NO_UNITS, departments: [{ code: "MED", name: "Medicine" }] };
/** The scholars the unit administrator's department covers. */
const IN_UNIT = ["ano4012", "eok3001"];

type Row = Record<string, unknown>;

/** A `where` as the loaders write them: equality, `in`, `contains`, `not`, AND, OR. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (k === "AND") return (cond as Row[]).every((w) => matches(row, w));
    if (k === "OR") return (cond as Row[]).some((w) => matches(row, w));
    const v = row[k] ?? null;
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return v === cond;
    const c = cond as { in?: unknown[]; contains?: string; not?: unknown };
    if (c.in) return c.in.includes(v);
    if (c.contains !== undefined)
      return typeof v === "string" && v.toLowerCase().includes(c.contains.toLowerCase());
    if ("not" in c) return v !== c.not;
    throw new Error(`fake client: unsupported condition on ${k}`);
  });
}
const table = (rows: Row[]) => ({
  findMany: vi.fn(async (args?: { where?: Row; orderBy?: unknown }) => {
    const out = rows.filter((r) => matches(r, args?.where));
    return args?.orderBy
      ? [...out].sort((a, b) => String(a.preferredName).localeCompare(String(b.preferredName)))
      : out;
  }),
});

const scholar = (cwid: string, name: string, dept: string, extra: Row = {}): Row => ({
  cwid,
  slug: cwid,
  preferredName: name,
  fullName: name,
  postnominal: null,
  roleCategory: "full_time_faculty",
  primaryTitle: null,
  primaryDepartment: dept,
  campus: "wcm",
  status: "active",
  deletedAt: null,
  orcid: null,
  orcidConfirmMethod: null,
  orcidConfirmedAt: null,
  ...extra,
});
const evidence = (cwid: string, orcid: string, band: string, extra: Row = {}): Row => ({
  cwid,
  orcid,
  band,
  onFile: false,
  shared: 3,
  worksTotal: 9,
  newWorks: 2,
  nameAgrees: true,
  competitor: false,
  instMatch: true,
  ...extra,
});

const SCHOLARS: Row[] = [
  // No iD on file, nothing in the queue.
  scholar("ano4012", "Adaeze N. Okafor", "Medicine", { postnominal: "MD" }),
  // An iD the person confirmed.
  scholar("cho2077", "Chidi Okafor", "Pharmacology", {
    orcid: ID_ONFILE,
    orcidConfirmMethod: "self",
    orcidConfirmedAt: new Date("2026-03-04T15:00:00Z"),
  }),
  // Two open candidates.
  scholar("eok3001", "Emeka Okafor", "Medicine"),
  // One candidate, found by the name search alone.
  scholar("uok3002", "Uju Okafor", "Pediatrics"),
  // A librarian's iD on file, and a different one open.
  scholar("iok3003", "Ife Okafor", "Neurology", {
    orcid: ID_LIB,
    orcidConfirmMethod: "librarian",
    orcidConfirmedAt: new Date("2026-05-06T15:00:00Z"),
  }),
  // Only a decision on file.
  scholar("rok3004", "Rita Okafor", "Surgery"),
  // Not in any tab: suppressed, but still holding an iD.
  scholar("sok3005", "Sola Okafor", "Dermatology", { status: "suppressed", orcid: ID_HIDDEN }),
  // The librarian who ruled an iD out.
  scholar("lha0001", "Lena K. Hartmann", "Library"),
];

function fakeClient(scholars = SCHOLARS) {
  return {
    scholar: table(scholars),
    orcidCandidateEvidence: table([
      evidence("eok3001", ID_SHARED, "moderate"),
      evidence("eok3001", ID_WEAK, "weak"),
      evidence("uok3002", ID_NAME, "weak"),
      evidence("iok3003", ID_SHARED, "strong"),
      // Scored for the iD on file: never a candidate.
      evidence("cho2077", ID_ONFILE, "strong", { onFile: true }),
    ]),
    orcidCandidate: table([
      { cwid: "eok3001", orcid: ID_SHARED, source: "orcid_works", sourceDetail: null },
      { cwid: "eok3001", orcid: ID_WEAK, source: "orcid_name", sourceDetail: null },
      { cwid: "uok3002", orcid: ID_NAME, source: "orcid_name", sourceDetail: null },
      { cwid: "iok3003", orcid: ID_SHARED, source: "orcid_works", sourceDetail: null },
    ]),
    scholarIdentityLink: table([]),
    orcidDismissal: table([
      {
        cwid: "rok3004",
        orcid: ID_OUT,
        dismissedAt: new Date("2026-06-02T15:00:00Z"),
        dismissedBy: "lha0001",
        reason: "not_this_person",
      },
    ]),
    personOrcid: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    personOrcidDismissal: table([]),
    wcmAppointment: table([]),
    department: table([]),
    division: table([]),
    personOrcidCandidate: table([
      { cwid: "ngo2031", orcid: ID_NIS, personKind: "phd_alumnus", givenAgrees: "full", mentorCopubs: 0 },
    ]),
    orcidRegistryRecord: table([
      { orcid: ID_NIS, givenNames: "Ngozi", familyNames: "Okafor", creditName: null, otherNames: [], institutionNames: [] },
      { orcid: ID_ONFILE, givenNames: "Chidi", familyNames: "Okafor", creditName: null, otherNames: [], institutionNames: [] },
    ]),
    phdMentorRelationship: table([
      {
        menteeCwid: "ngo2031",
        menteeFirstName: "Ngozi",
        menteeLastName: "Okafor",
        majorDesc: "Neuroscience",
        conferralYear: 2019,
        mentorCwid: "lha0001",
        mentorFirstName: "Lena",
        mentorLastName: "Hartmann",
      },
    ]),
    studentPhdProgram: table([]),
    postdocMentorRelationship: table([]),
    aocMentee: table([]),
    personOrcidEvidence: table([{ cwid: "ngo2031", orcid: ID_NIS, band: "strong", shared: 4 }]),
    $queryRaw: vi.fn(async () => []),
  };
}

const get = (q: string) =>
  route(new NextRequest(`http://test/api/edit/orcid-queue/lookup?q=${encodeURIComponent(q)}`));
const people = async (q: string) => (await (await get(q)).json()) as OrcidLookupPeople;
const byId = async (q: string) => (await (await get(q)).json()) as OrcidLookupId;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
  vi.stubEnv("ORCID_IDS_TABS", "on");
  vi.stubEnv("ORCID_LOOKUP", "on");
  vi.stubEnv("ORCID_CONFIRMED_VIEW", "on");
  vi.stubEnv("ORCID_NOT_IN_SCHOLARS_VIEW", "on");
  vi.stubEnv("ORCID_COMPARE_VIEW", "on");
  h.session.mockResolvedValue(SUPER);
  h.units.mockResolvedValue(NO_UNITS);
  h.reachMany.mockImplementation(
    async (_actor: string, cwids: readonly string[]) =>
      new Set(cwids.filter((c) => IN_UNIT.includes(c))),
  );
  h.client.current = fakeClient();
});

describe("parseLookupQuery", () => {
  it("reads an iD bare, dashed, or inside an orcid.org link", () => {
    for (const raw of [
      "000000000000051x",
      "0000-0000-0000-051X",
      " https://orcid.org/0000-0000-0000-051X ",
      "orcid.org/0000-0000-0000-051x/",
    ])
      expect(parseLookupQuery(raw)).toEqual({ kind: "orcid", orcid: ID_OUT });
  });

  it("anything else is a name or CWID, without LIKE wildcards", () => {
    expect(parseLookupQuery("  Okafor  ")).toEqual({ kind: "people", text: "Okafor" });
    expect(parseLookupQuery("ano4012")).toEqual({ kind: "people", text: "ano4012" });
    expect(parseLookupQuery("%_%")).toEqual({ kind: "people", text: "" });
    // 17 digits is not an iD.
    expect(parseLookupQuery("00000000000000427").kind).toBe("people");
  });
});

describe("GET /api/edit/orcid-queue/lookup: gates", () => {
  it.each(["ORCID_LIBRARIAN_QUEUE", "ORCID_IDS_TABS", "ORCID_LOOKUP"])(
    "404 with %s off, before the session is read",
    async (flag) => {
      vi.stubEnv(flag, "off");
      expect((await get("okafor")).status).toBe(404);
      expect(h.session).not.toHaveBeenCalled();
    },
  );

  it("401 with no session", async () => {
    h.session.mockResolvedValue(null);
    expect((await get("okafor")).status).toBe(401);
  });

  it("403 for a viewer with no unit to administer, and nothing is read", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    expect((await get("okafor")).status).toBe(403);
    expect((h.client.current as ReturnType<typeof fakeClient>).scholar.findMany).not.toHaveBeenCalled();
  });

  it("403 for a View-as overlay that may not open sensitive dashboards", async () => {
    h.session.mockResolvedValue({ ...SUPER, sensitiveDashboardsBlocked: true });
    expect((await get("okafor")).status).toBe(403);
  });

  it("400 for text under 2 or over 100 characters", async () => {
    expect((await get("o")).status).toBe(400);
    expect((await get("x".repeat(101))).status).toBe(400);
  });

  it("400 for text that is under 2 characters once the wildcards are dropped", async () => {
    for (const q of ["%%", "__", "\\\\", "a%", " _ % "]) expect((await get(q)).status).toBe(400);
    // Never a match-everyone read.
    expect((h.client.current as ReturnType<typeof fakeClient>).scholar.findMany).not.toHaveBeenCalled();
    // An iD is its own kind of query, whatever surrounds it.
    expect((await get(`%${ID_UNKNOWN}`)).status).toBe(200);
  });

  it("is never cached", async () => {
    expect((await get("okafor")).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("look-up by name or CWID", () => {
  it("groups people in Scholars and not in Scholars, with one count over both", async () => {
    const r = await people("okafor");
    expect(r.kind).toBe("people");
    // Six in the tabs' population (the suppressed scholar is in none) and one alum.
    expect(r.inScholars.total).toBe(6);
    expect(r.inScholars.rows.map((p) => p.cwid).sort()).toEqual(
      ["ano4012", "cho2077", "eok3001", "iok3003", "rok3004", "uok3002"],
    );
    expect(r.notInScholars).toEqual({
      total: 1,
      rows: [
        {
          cwid: "ngo2031",
          name: "Ngozi Okafor",
          sub: "PhD alum · Neuroscience · 2019",
          status: "1 name-only candidate",
          dest: "nis",
        },
      ],
    });
    expect(r.total).toBe(7);
  });

  it("each person's status line and where it sends them", async () => {
    const rows = new Map((await people("okafor")).inScholars.rows.map((p) => [p.cwid, p]));
    expect(rows.get("ano4012")).toEqual({
      cwid: "ano4012",
      name: "Adaeze N. Okafor, MD",
      sub: "Medicine",
      status: "No iD on file · not in the queue",
      dest: "none",
    });
    expect(rows.get("cho2077")).toMatchObject({
      status: "iD on file, confirmed by the person",
      dest: "onfile",
    });
    expect(rows.get("eok3001")).toMatchObject({ status: "2 candidates to review", dest: "review" });
    expect(rows.get("uok3002")).toMatchObject({ status: "1 name-only candidate", dest: "review" });
    expect(rows.get("iok3003")).toMatchObject({
      status: "iD on file · 1 competing iD to review",
      dest: "review",
    });
    expect(rows.get("rok3004")).toMatchObject({
      status: "No iD on file · 1 iD ruled out",
      dest: "review",
    });
  });

  it("the other ways an iD got on file", async () => {
    const one = async (method: string | null) => {
      h.client.current = fakeClient([
        scholar("abc1001", "Tamsin Yarrow", "Medicine", { orcid: ID_LIB, orcidConfirmMethod: method }),
      ]);
      return (await people("yarrow")).inScholars.rows[0]!.status;
    };
    expect(await one("self")).toBe("iD on file, confirmed by the person");
    expect(await one("authenticated")).toBe("iD on file, confirmed by the person");
    // Entered by someone acting for the scholar: not the person's own word.
    expect(await one("proxy")).toBe("iD on file, confirmed by a proxy for the person");
    expect(await one("librarian")).toBe("iD on file, confirmed by a librarian");
    expect(await one("unit_admin")).toBe("iD on file, confirmed by a unit administrator");
    expect(await one("email_verified")).toBe("iD on file, confirmed from a verified email");
    expect(await one(null)).toBe("iD on file, from WCM Identity, not confirmed");
  });

  it("finds by CWID, and by several words in any order", async () => {
    expect((await people("ano4012")).inScholars.rows.map((p) => p.cwid)).toEqual(["ano4012"]);
    expect((await people("okafor chidi")).inScholars.rows.map((p) => p.cwid)).toEqual(["cho2077"]);
    expect((await people("ngo2031")).notInScholars!.rows.map((p) => p.cwid)).toEqual(["ngo2031"]);
  });

  describe("a person with a CWID and a Cornell NetID", () => {
    beforeEach(() => {
      h.client.current = {
        ...fakeClient(),
        scholar: table([
          scholar("eok3001", "Emeka Linked", "Medicine", { netid: "el12", orcid: ID_ONFILE, orcidConfirmMethod: "librarian" }),
          scholar("el12", "Emeka Linked", "Physics", { campus: "ithaca", status: "external" }),
        ]),
        orcidCandidateEvidence: table([]),
        orcidDismissal: table([]),
      } as never;
    });

    it.each(["el12", "Linked", "eok3001"])("%s: one line, the CWID's, with the NetID", async (q) => {
      const { rows, total } = (await people(q)).inScholars;
      expect(total).toBe(1);
      expect(rows).toEqual([
        expect.objectContaining({
          cwid: "eok3001",
          netid: "el12",
          status: "iD on file, confirmed by a librarian",
          dest: "onfile",
        }),
      ]);
    });

    it("a viewer who does not reach the CWID is told where the Cornell record is reviewed", async () => {
      h.session.mockResolvedValue(UNIT_ADMIN);
      h.units.mockResolvedValue(ONE_DEPT);
      h.reachMany.mockImplementation(async (_a: string, cwids: readonly string[]) =>
        new Set(cwids.filter((c) => c === "el12")),
      );
      const { rows } = (await people("el12")).inScholars;
      expect(rows).toEqual([
        expect.objectContaining({
          cwid: "el12",
          status: "Reviewed under this person's WCM record",
          dest: null,
        }),
      ]);
      expect(rows[0]).not.toHaveProperty("netid");
    });
  });

  it("offers no On file destination when that tab is off", async () => {
    vi.stubEnv("ORCID_CONFIRMED_VIEW", "off");
    const rows = (await people("chidi")).inScholars.rows;
    expect(rows[0]).toMatchObject({ status: "iD on file, confirmed by the person", dest: null });
  });

  it("omits Not in Scholars when that tab is off", async () => {
    vi.stubEnv("ORCID_NOT_IN_SCHOLARS_VIEW", "off");
    const r = await people("okafor");
    expect(r.notInScholars).toBeNull();
    expect(r.total).toBe(6);
  });

  it("sends 25 people at most, with the true total", async () => {
    h.client.current = fakeClient(
      Array.from({ length: 30 }, (_, i) =>
        scholar(`cap${String(i).padStart(4, "0")}`, `Test Capwell ${String(i).padStart(2, "0")}`, "Medicine"),
      ),
    );
    const r = await people("capwell");
    expect(r.inScholars.total).toBe(30);
    expect(r.total).toBe(30);
    expect(r.inScholars.rows).toHaveLength(25);
  });

  it("a unit administrator gets only their own people, their own count, and no Not in Scholars", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const res = await get("okafor");
    const text = await res.clone().text();
    const r = (await res.json()) as OrcidLookupPeople;
    expect(r.inScholars.rows.map((p) => p.cwid).sort()).toEqual(IN_UNIT);
    expect(r.inScholars.total).toBe(2);
    expect(r.total).toBe(2);
    expect(r.notInScholars).toBeNull();
    // Nobody outside their units is anywhere in the response.
    for (const hidden of ["cho2077", "uok3002", "iok3003", "rok3004", "ngo2031", "Chidi", "Ngozi"])
      expect(text).not.toContain(hidden);
    // The alumni tables were never read.
    const c = h.client.current as ReturnType<typeof fakeClient>;
    expect(c.personOrcidCandidate.findMany).not.toHaveBeenCalled();
  });
});

describe("look-up by iD", () => {
  it("who it is on file for, from a link", async () => {
    const r = await byId(`https://orcid.org/${ID_ONFILE}`);
    expect(r).toMatchObject({ kind: "orcid", orcid: ID_ONFILE, recordName: "Chidi Okafor" });
    expect(r.onFileFor).toEqual([
      {
        cwid: "cho2077",
        name: "Chidi Okafor",
        sub: "Pharmacology",
        status: "On file, confirmed by the person · Mar 4, 2026",
        dest: "onfile",
      },
    ]);
    // The row scored for the iD on file is not a candidate.
    expect(r.candidateFor).toEqual([]);
    expect(r.ruledOutFor).toEqual([]);
    expect(r.fitsNotInScholars).toEqual([]);
  });

  it("who it is a candidate for, with the evidence label, from a bare iD", async () => {
    const r = await byId(ID_SHARED.replace(/-/g, ""));
    expect(r.orcid).toBe(ID_SHARED);
    expect(r.candidateFor.map((p) => [p.cwid, p.evidence, p.status, p.dest]).sort()).toEqual([
      ["eok3001", "Moderate", "To review", "review"],
      ["iok3003", "Strong", "To review · a different iD is on file", "review"],
    ]);
  });

  it("a name-only candidate says so, and a weak one reads Thin", async () => {
    const r = await byId(ID_NAME);
    expect(r.candidateFor).toEqual([
      expect.objectContaining({
        cwid: "uok3002",
        evidence: "Thin",
        status: "To review · name-only candidate",
      }),
    ]);
  });

  it("who it was ruled out for, with who and when", async () => {
    const r = await byId(ID_OUT);
    expect(r.ruledOutFor).toEqual([
      {
        cwid: "rok3004",
        name: "Rita Okafor",
        sub: "Surgery",
        status: "Not this person",
        dest: "review",
        by: { cwid: "lha0001", name: "Lena K. Hartmann" },
        on: "Jun 2, 2026",
      },
    ]);
  });

  it("which people not in Scholars it fits", async () => {
    const r = await byId(ID_NIS);
    expect(r.fitsNotInScholars).toEqual([
      {
        cwid: "ngo2031",
        name: "Ngozi Okafor",
        sub: "PhD alum · Neuroscience · 2019",
        status: "Rated Strong",
        dest: "nis",
      },
    ]);
  });

  it("an iD held by someone in no tab is shown to a librarian, with nowhere to open", async () => {
    const r = await byId(ID_HIDDEN);
    expect(r.onFileFor).toEqual([
      expect.objectContaining({ cwid: "sok3005", name: "Sola Okafor", dest: null }),
    ]);
    expect(r.onFileFor[0]!.status).toContain("in no tab");
  });

  it("a unit administrator is not told of a non-active scholar in their units", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    // Their unit reaches everyone here, the suppressed scholar included.
    h.reachMany.mockImplementation(async (_a: string, cwids: readonly string[]) => new Set(cwids));
    const c = fakeClient();
    c.orcidDismissal = table([
      { cwid: "sok3005", orcid: ID_OUT, dismissedAt: new Date("2026-06-02T15:00:00Z"), dismissedBy: "lha0001", reason: "not_this_person" },
    ]);
    h.client.current = c;
    for (const id of [ID_HIDDEN, ID_OUT]) {
      const res = await get(id);
      const text = await res.clone().text();
      const r = (await res.json()) as OrcidLookupId;
      expect(r.onFileFor).toEqual([]);
      expect(r.ruledOutFor).toEqual([]);
      expect(text).not.toContain("sok3005");
      expect(text).not.toContain("Sola");
    }
    // An active holder in their units is still shown.
    expect((await byId(ID_ONFILE)).onFileFor.map((p) => p.cwid)).toEqual(["cho2077"]);
  });

  it("nothing stored: every list is empty", async () => {
    expect(await byId(ID_UNKNOWN)).toEqual({
      kind: "orcid",
      orcid: ID_UNKNOWN,
      recordName: null,
      onFileFor: [],
      candidateFor: [],
      ruledOutFor: [],
      fitsNotInScholars: [],
    });
  });

  it("step 7: an iD confirmed for a person not in Scholars is on file for them; a unit administrator learns only that it is held", async () => {
    const c = fakeClient();
    const held = { cwid: "ngo2031", orcid: ID_NIS, confirmedAt: new Date("2026-12-08T15:00:00Z"), confirmedBy: "lha0001" };
    c.personOrcid = { findMany: vi.fn(async () => [held]), findUnique: vi.fn(async () => held) } as never;
    h.client.current = c;
    const r = await byId(ID_NIS);
    expect(r.onFileFor).toEqual([
      expect.objectContaining({ cwid: "ngo2031", name: "Ngozi Okafor", dest: "nis" }),
    ]);
    expect(r.onFileFor[0]!.status).toBe("On file, not in Scholars · confirmed by a librarian · Dec 8, 2026");
    expect(r.fitsNotInScholars).toEqual([]);
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const u = await byId(ID_NIS);
    expect(u.onFileOutside).toBe(true);
    // The public record's own name stays, as for any held iD; never our CWID or tables.
    expect(u.onFileFor).toEqual([]);
    expect(JSON.stringify(u)).not.toContain("ngo2031");
  });

  it("a unit administrator is told an iD is on file for someone outside their units, never who", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const r = await byId(ID_ONFILE);
    expect(r.onFileOutside).toBe(true);
    expect(r.onFileFor).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("cho2077");
    // A superuser sees the holder by name, and no "outside" line.
    h.session.mockResolvedValue(SUPER);
    expect((await byId(ID_ONFILE)).onFileOutside).toBeUndefined();
  });

  it("a unit administrator sees an iD known only outside their units, and not on file there, as an unknown one", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const empty = (orcid: string) => ({
      kind: "orcid",
      orcid,
      recordName: null,
      onFileFor: [],
      candidateFor: [],
      ruledOutFor: [],
      fitsNotInScholars: null,
    });
    // Ruled out for, and fitting only people outside their units.
    expect(await byId(ID_OUT)).toEqual(empty(ID_OUT));
    expect(await byId(ID_NIS)).toEqual(empty(ID_NIS));
    expect(await byId(ID_UNKNOWN)).toEqual(empty(ID_UNKNOWN));
    // A candidate for two people: only the one in their units is named.
    const r = await byId(ID_SHARED);
    expect(r.candidateFor.map((p) => p.cwid)).toEqual(["eok3001"]);
    expect(JSON.stringify(r)).not.toContain("iok3003");
  });
});

describe("the page", () => {
  const person = (cwid: string, name: string, status: string, dest: OrcidLookupPeople["inScholars"]["rows"][number]["dest"]) => ({
    cwid,
    name,
    sub: "Medicine",
    status,
    dest,
  });
  const PEOPLE: OrcidLookupPeople = {
    kind: "people",
    q: "okafor",
    total: 4,
    inScholars: {
      total: 3,
      rows: [
        person("ano4012", "Adaeze N. Okafor, MD", "No iD on file · not in the queue", "none"),
        person("cho2077", "Chidi Okafor", "iD on file, confirmed by the person", "onfile"),
        person("eok3001", "Emeka Okafor", "2 candidates to review", "review"),
      ],
    },
    notInScholars: {
      total: 1,
      rows: [{ ...person("ngo2031", "Ngozi Okafor", "1 name-only candidate", "nis"), sub: "PhD alum · Neuroscience · 2019" }],
    },
  };
  const SUMMARY: OrcidQueueSummary = {
    cwid: "eok3001",
    name: "Emeka Okafor",
    surname: "Okafor",
    department: "Medicine",
    candidates: [
      { orcid: ID_SHARED, band: "moderate", shared: 3, worksTotal: 9, nameAgrees: true, competitor: false, sources: ["orcid_works"] },
    ],
    conflict: false,
    autoConfirmed: false,
    firstQueuedAt: null,
    lastQueuedAt: null,
    decisions: null,
  };

  /** Answers each of the page's reads; `lookup` is what the look-up route returns. */
  function stubFetch(lookup: unknown = PEOPLE, onFileEmpty: () => boolean = () => false) {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/edit/orcid-queue/lookup")) return Response.json(lookup);
      if (url.startsWith("/api/edit/orcid-queue/confirmed?"))
        return Response.json({
          view: "all",
          counts: {
            total: 1,
            worth: 0,
            how: { person: 1, authenticated: 0, librarian: 0, bulk: 0, unit_admin: 0, email_verified: 0, identity: 0 },
          },
          rows: onFileEmpty() ? [] : [
            {
              cwid: "cho2077",
              name: "Chidi Okafor",
              surname: "Okafor",
              department: "Pharmacology",
              orcid: ID_ONFILE,
              how: "self",
              at: null,
              band: null,
              competitor: false,
              nameAgrees: true,
              reasons: [],
              rechecked: false,
              worth: false,
            },
          ],
        });
      if (url === "/api/edit/orcid-queue/not-in-scholars")
        return Response.json({
          rows: [
            { cwid: "ngo2031", name: "Ngozi Okafor", kind: "phd_alumnus", program: "Neuroscience", year: 2019, orcid: ID_NIS, orcidName: "N. Okafor", givenAgrees: "initial", rating: null, alsoFor: [] },
            { cwid: "bra2009", name: "Bram Aldana", kind: "phd_alumnus", program: "Pharmacology", year: 2016, orcid: ID_UNKNOWN, orcidName: "Bram Aldana", givenAgrees: "full", rating: null, alsoFor: [] },
          ],
        });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  const lookups = (f: ReturnType<typeof stubFetch>) =>
    f.mock.calls.map(([u]) => u).filter((u) => u.startsWith("/api/edit/orcid-queue/lookup"));

  function mount({
    lookup = true,
    summaries = [] as OrcidQueueSummary[],
    scoped = false,
    filter = EMPTY_ORCID_QUEUE_FILTER,
    initialLookup = null as string | null,
    initialOpen = null as string | null,
    initialTab = null as "nis" | "onfile" | null,
  } = {}) {
    render(
      <OrcidQueue
        data={{
          summaries,
          filter,
          ...(scoped ? { scoped: true as const } : {}),
        }}
        basePath="/edit/orcid-queue"
        readOnly={false}
        tabs
        confirmedView
        notInScholars={scoped ? null : 2}
        lookup={lookup}
        initialLookup={initialLookup}
        initialOpen={initialOpen}
        initialTab={initialTab}
      />,
    );
  }
  async function lookUp(text: string) {
    fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: text } });
    fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
    await waitFor(() => expect((screen.getByTestId("orcid-lookup")).textContent).not.toContain("Looking up"));
  }
  const selected = (tab: string) =>
    screen.getByTestId(`orcid-queue-tab-${tab}`).getAttribute("aria-selected");

  it("flag off: no box, and Enter in the tab's search box only filters as before", () => {
    const f = stubFetch();
    mount({ lookup: false });
    expect(screen.queryByTestId("orcid-lookup-box")).toBeNull();
    const box = screen.getByTestId("orcid-queue-search");
    fireEvent.change(box, { target: { value: "okafor" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect((box as HTMLInputElement).value).toBe("okafor");
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-tab-lookup")).toBeNull();
    expect(lookups(f)).toEqual([]);
  });

  it("the box shows the panel in place of the tab body, under its own tab", async () => {
    const f = stubFetch();
    mount();
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    await lookUp("  okafor ");
    expect(lookups(f)).toEqual(["/api/edit/orcid-queue/lookup?q=okafor"]);
    expect((screen.getByTestId("orcid-queue-tab-lookup")).textContent).toContain("Look up: okafor");
    expect(selected("lookup")).toBe("true");
    expect(selected("review")).toBe("false");
    // The tab's own filters and list are out of the way.
    expect(screen.queryByTestId("orcid-queue-filters")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-mode")).toBeNull();

    expect((screen.getByTestId("orcid-lookup-summary")).textContent).toContain("4 people match “okafor” · Everyone, in any tab");
    const inScholars = screen.getByTestId("orcid-lookup-in-scholars");
    expect((inScholars).textContent).toContain("In Scholars · 3");
    expect(within(inScholars).getAllByTestId(/^orcid-lookup-person-/)).toHaveLength(3);
    const nis = screen.getByTestId("orcid-lookup-not-in-scholars");
    expect((nis).textContent).toContain("Not in Scholars · 1");
    expect((nis).textContent).toContain("PhD alum · Neuroscience · 2019");
    // No download anywhere in the panel.
    expect(within(screen.getByTestId("orcid-lookup")).queryByRole("link")).toBeNull();
    expect((screen.getByTestId("orcid-lookup")).textContent).not.toMatch(/download|export/i);
  });

  it("names are resolved and every CWID is monospace", async () => {
    stubFetch();
    mount();
    await lookUp("okafor");
    const row = screen.getByTestId("orcid-lookup-person-ano4012");
    expect((row).textContent).toContain("Adaeze N. Okafor, MD");
    expect((row).textContent).toContain("Medicine · ano4012");
    expect((within(row).getByText("ano4012")).className).toContain("font-mono");
    expect((within(row).getByTestId("orcid-lookup-status")).textContent).toContain("No iD on file · not in the queue");
  });

  it("a person with nothing to review says so, and has no action", async () => {
    stubFetch();
    mount();
    await lookUp("okafor");
    const row = screen.getByTestId("orcid-lookup-person-ano4012");
    expect((within(row).getByTestId("orcid-lookup-nothing")).textContent).toContain("Nothing to review yet. Searching ORCID for this person comes in a later step.");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("a person with no name on file never shows the CWID as their name", async () => {
    stubFetch({
      ...PEOPLE,
      total: 1,
      inScholars: { total: 0, rows: [] },
      notInScholars: { total: 1, rows: [{ cwid: "xqz9001", name: null, sub: "MD alum", status: "1 name-only candidate", dest: "nis" }] },
    });
    mount();
    await lookUp("xqz9001");
    const row = screen.getByTestId("orcid-lookup-person-xqz9001");
    expect((row).textContent).toContain("Name not on file");
    expect((within(row).getByText("xqz9001")).className).toContain("font-mono");
    // An empty group is not drawn.
    expect(screen.queryByTestId("orcid-lookup-in-scholars")).toBeNull();
  });

  it("To review: opens the person's card there", async () => {
    stubFetch();
    mount({ summaries: [SUMMARY] });
    await lookUp("okafor");
    const row = screen.getByTestId("orcid-lookup-person-eok3001");
    expect((within(row).getByRole("button")).textContent).toContain("Open in To review");
    fireEvent.click(within(row).getByRole("button"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("review")).toBe("true");
    expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("eok3001");
    expect(screen.getByTestId("orcid-queue-item-eok3001")).toBeTruthy();
    // In the loaded list already: no re-read.
    expect(h.router.refresh).not.toHaveBeenCalled();
    expect(h.router.replace).not.toHaveBeenCalled();
  });

  it("?open= (ORCID coverage) lands on a listed person's evidence in To review", () => {
    stubFetch();
    mount({ summaries: [SUMMARY], initialLookup: "eok3001", initialOpen: "eok3001" });
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("review")).toBe("true");
    expect(screen.getByTestId("orcid-queue-item-eok3001")).toBeTruthy();
  });

  it("?tab=nis (ORCID coverage's people who left) opens on Former and alumni", () => {
    stubFetch();
    mount({ initialTab: "nis" });
    expect(selected("nis")).toBe("true");
    expect(selected("review")).toBe("false");
  });

  it("?tab=onfile&open= (the profile's See the evidence) opens that person on On file", () => {
    stubFetch();
    mount({ summaries: [SUMMARY], initialTab: "onfile", initialOpen: "cho2077" });
    expect(selected("confirmed")).toBe("true");
    expect(selected("review")).toBe("false");
    expect((screen.getByTestId("orcid-confirmed-search") as HTMLInputElement).value).toBe("cho2077");
  });

  it("?open= for someone To review does not list keeps the look-up open on them", async () => {
    const f = stubFetch();
    mount({ initialLookup: "eok3001", initialOpen: "eok3001" });
    await waitFor(() => expect(lookups(f)).toEqual(["/api/edit/orcid-queue/lookup?q=eok3001"]));
    expect(screen.getByTestId("orcid-lookup")).toBeTruthy();
  });

  it("To review: re-reads the list when the person is not in it", async () => {
    stubFetch();
    mount();
    await lookUp("okafor");
    fireEvent.click(within(screen.getByTestId("orcid-lookup-person-eok3001")).getByRole("button"));
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("eok3001");
  });

  it("To review: drops the URL's filter, and the filter bar drops it too", async () => {
    stubFetch();
    mount({ filter: { ...EMPTY_ORCID_QUEUE_FILTER, sources: ["orcid_works"] } });
    const removable = () =>
      within(screen.getByTestId("orcid-queue-filter-chips"))
        .getAllByRole("button", { name: /^Remove / })
        .map((b) => b.getAttribute("aria-label"));
    const before = removable();
    expect(before).toHaveLength(1);
    await lookUp("okafor");
    fireEvent.click(within(screen.getByTestId("orcid-lookup-person-eok3001")).getByRole("button"));
    expect(h.router.replace).toHaveBeenCalledWith("/edit/orcid-queue");
    expect(h.router.refresh).not.toHaveBeenCalled();
    // Only the search for the person is left: the old filter is not shown as
    // picked, so the next facet choice cannot put it back in the URL.
    const after = removable();
    expect(after).toHaveLength(1);
    expect(after).not.toEqual(before);
    expect(after[0]).toContain("eok3001");
  });

  it("On file: reads the list again when it was loaded before the person was on file", async () => {
    let empty = true;
    const f = stubFetch(PEOPLE, () => empty);
    mount();
    fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
    fireEvent.click(await screen.findByTestId("orcid-confirmed-show-all"));
    const reads = () =>
      f.mock.calls.filter(([u]) => u === "/api/edit/orcid-queue/confirmed?view=all").length;
    await waitFor(() => expect(reads()).toBe(1));
    expect(screen.queryByTestId("orcid-confirmed-item-cho2077")).toBeNull();
    // Confirmed since.
    empty = false;
    await lookUp("okafor");
    fireEvent.click(within(screen.getByTestId("orcid-lookup-person-cho2077")).getByRole("button"));
    expect(await screen.findByTestId("orcid-confirmed-item-cho2077")).toBeTruthy();
    expect(reads()).toBe(2);
  });

  it("On file: does not read the list again when it already holds the person", async () => {
    const f = stubFetch();
    mount();
    fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
    fireEvent.click(await screen.findByTestId("orcid-confirmed-show-all"));
    expect(await screen.findByTestId("orcid-confirmed-item-cho2077")).toBeTruthy();
    await lookUp("okafor");
    fireEvent.click(within(screen.getByTestId("orcid-lookup-person-cho2077")).getByRole("button"));
    expect(await screen.findByTestId("orcid-confirmed-item-cho2077")).toBeTruthy();
    expect(
      f.mock.calls.filter(([u]) => u === "/api/edit/orcid-queue/confirmed?view=all"),
    ).toHaveLength(1);
  });

  it("the answer is announced, and focus never falls off the page", async () => {
    stubFetch();
    mount({ summaries: [SUMMARY] });
    const lookupBox = screen.getByTestId("orcid-lookup-box");
    // Enter in the tab's own box: that box leaves the page with the tab body.
    const box = screen.getByTestId("orcid-queue-search");
    box.focus();
    fireEvent.change(box, { target: { value: "okafor" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const heard = screen.getByTestId("orcid-lookup-heard");
    expect(heard.getAttribute("role")).toBe("status");
    expect(heard.textContent).toBe("Looking up…");
    expect(document.activeElement).toBe(lookupBox);
    // The same element, so the new text is announced.
    await waitFor(() => expect(heard.textContent).toBe("4 people match okafor"));
    expect(screen.getByTestId("orcid-lookup-heard")).toBe(heard);
    // The × leaves the page with the panel.
    screen.getByTestId("orcid-lookup-close").focus();
    fireEvent.click(screen.getByTestId("orcid-lookup-close"));
    expect(document.activeElement).toBe(lookupBox);
    // Opening a person: the tab they are in.
    await lookUp("okafor");
    const open = within(screen.getByTestId("orcid-lookup-person-eok3001")).getByRole("button");
    open.focus();
    fireEvent.click(open);
    expect(document.activeElement).toBe(screen.getByTestId("orcid-queue-tab-review"));
  });

  it("an iD with nothing stored is announced", async () => {
    stubFetch({ kind: "orcid", orcid: ID_UNKNOWN, recordName: null, onFileFor: [], candidateFor: [], ruledOutFor: [], fitsNotInScholars: [] });
    mount();
    await lookUp(ID_UNKNOWN);
    expect(screen.getByTestId("orcid-lookup-heard").textContent).toBe("Nothing is stored about this iD.");
  });

  it("On file: opens the full list on that person", async () => {
    const f = stubFetch();
    mount();
    await lookUp("okafor");
    const row = screen.getByTestId("orcid-lookup-person-cho2077");
    expect((within(row).getByRole("button")).textContent).toContain("Open in On file");
    fireEvent.click(within(row).getByRole("button"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("confirmed")).toBe("true");
    await waitFor(() =>
      expect(f.mock.calls.map(([u]) => u)).toContain("/api/edit/orcid-queue/confirmed?view=all"),
    );
    expect((screen.getByTestId("orcid-confirmed-search") as HTMLInputElement).value).toBe("cho2077");
    expect(await screen.findByTestId("orcid-confirmed-item-cho2077")).toBeTruthy();
  });

  it("Former and alumni: opens the tab on that person", async () => {
    stubFetch();
    mount();
    await lookUp("okafor");
    const row = screen.getByTestId("orcid-lookup-person-ngo2031");
    expect((within(row).getByRole("button")).textContent).toContain("Open in Former and alumni");
    fireEvent.click(within(row).getByRole("button"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("nis")).toBe("true");
    await waitFor(() => expect(screen.getAllByTestId("orcid-nis-row")).toHaveLength(1));
    const bar = screen.getByTestId("orcid-nis-person");
    expect((bar).textContent).toContain("Showing Ngozi Okafor ngo2031");
    expect((within(bar).getByText("ngo2031")).className).toContain("font-mono");
    fireEvent.click(screen.getByTestId("orcid-nis-person-clear"));
    expect(screen.getAllByTestId("orcid-nis-row")).toHaveLength(2);
  });

  it("a capped group says how many of how many it shows", async () => {
    stubFetch({
      ...PEOPLE,
      total: 41,
      inScholars: {
        total: 40,
        rows: Array.from({ length: 25 }, (_, i) =>
          person(`cap${String(i).padStart(4, "0")}`, `Test Capwell ${i}`, "No iD on file · not in the queue", "none"),
        ),
      },
    });
    mount();
    await lookUp("capwell");
    expect((screen.getByTestId("orcid-lookup-in-scholars")).textContent).toContain("In Scholars · 40");
    expect((screen.getByTestId("orcid-lookup-capped")).textContent).toContain("Showing 25 of 40. Narrow the search.");
  });

  it("Esc closes the panel and the tab underneath is as it was", async () => {
    stubFetch();
    mount();
    fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
    await lookUp("okafor");
    expect(selected("confirmed")).toBe("false");
    expect(screen.getByTestId("orcid-confirmed").parentElement!.className).toContain("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(screen.queryByTestId("orcid-queue-tab-lookup")).toBeNull();
    expect(selected("confirmed")).toBe("true");
    expect(screen.getByTestId("orcid-confirmed").parentElement!.className).not.toContain("hidden");
  });

  it("the × closes the panel and restores To review with its search text", async () => {
    stubFetch();
    mount({ summaries: [SUMMARY] });
    fireEvent.change(screen.getByTestId("orcid-queue-search"), { target: { value: "emeka" } });
    await lookUp("okafor");
    fireEvent.click(screen.getByTestId("orcid-lookup-close"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("review")).toBe("true");
    expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("emeka");
  });

  it("choosing another tab closes the panel and opens that tab", async () => {
    stubFetch();
    mount();
    await lookUp("okafor");
    fireEvent.click(screen.getByTestId("orcid-queue-tab-nis"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(selected("nis")).toBe("true");
  });

  it("J and K do not move a hidden list while the panel is open", async () => {
    stubFetch();
    mount({ summaries: [SUMMARY, { ...SUMMARY, cwid: "uok3002", name: "Uju Okafor" }] });
    await lookUp("okafor");
    // The card is not mounted under the look-up, so its shortcuts are gone too.
    expect((screen.getByTestId("orcid-queue-detail")).childElementCount).toBe(0);
    fireEvent.keyDown(window, { key: "j" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect((screen.getByTestId("orcid-queue-item-eok3001")).getAttribute("aria-selected")).toBe("true");
  });

  it("Enter in a tab's own search box looks the text up in every tab", async () => {
    const f = stubFetch();
    mount();
    const box = screen.getByTestId("orcid-queue-search");
    fireEvent.change(box, { target: { value: "okafor" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByTestId("orcid-lookup")).toBeTruthy();
    expect(lookups(f)).toEqual(["/api/edit/orcid-queue/lookup?q=okafor"]);
    expect((screen.getByTestId("orcid-lookup-box") as HTMLInputElement).value).toBe("okafor");
  });

  it("one character is not looked up", () => {
    const f = stubFetch();
    mount();
    fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: " o " } });
    fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(lookups(f)).toEqual([]);
  });

  it("wildcards alone, or one letter and a wildcard, are not looked up", () => {
    const f = stubFetch();
    mount();
    for (const text of ["%%", "__", "a%"]) {
      fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: text } });
      fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
    }
    expect(screen.queryByTestId("orcid-lookup")).toBeNull();
    expect(lookups(f)).toEqual([]);
  });

  it("a unit administrator's panel speaks of their units", async () => {
    stubFetch({ ...PEOPLE, total: 1, inScholars: { total: 1, rows: PEOPLE.inScholars.rows.slice(0, 1) }, notInScholars: null });
    mount({ scoped: true });
    await lookUp("okafor");
    expect((screen.getByTestId("orcid-lookup-summary")).textContent).toContain("1 person matches “okafor” · The people in your units, in any tab");
    expect(screen.queryByTestId("orcid-lookup-not-in-scholars")).toBeNull();
  });

  const ID_RESULT: OrcidLookupId = {
    kind: "orcid",
    orcid: ID_SHARED,
    recordName: "E. Okafor",
    onFileFor: [],
    candidateFor: [
      { ...person("eok3001", "Emeka Okafor", "To review", "review"), evidence: "Moderate" },
      { ...person("iok3003", "Ife Okafor", "To review · a different iD is on file", "review"), evidence: "Strong" },
    ],
    ruledOutFor: [
      {
        ...person("rok3004", "Rita Okafor", "Not this person", "review"),
        by: { cwid: "lha0001", name: "Lena K. Hartmann" },
        on: "Jun 2, 2026",
      },
    ],
    fitsNotInScholars: [person("ngo2031", "Ngozi Okafor", "Rated Moderate", "nis")],
  };

  it("an iD shows who it is a candidate for, ruled out for, and fits", async () => {
    const f = stubFetch(ID_RESULT);
    mount();
    await lookUp(`https://orcid.org/${ID_SHARED}`);
    expect(lookups(f)).toEqual([
      `/api/edit/orcid-queue/lookup?q=${encodeURIComponent(`https://orcid.org/${ID_SHARED}`)}`,
    ]);
    const panel = screen.getByTestId("orcid-lookup");
    expect((within(panel).getByText(ID_SHARED)).className).toContain("font-mono");
    expect((panel).textContent).toContain("Name on the ORCID record: E. Okafor");
    expect((panel).textContent).toContain("ORCID was not searched");
    expect((screen.getByTestId("orcid-lookup-id-onfile")).textContent).toContain("On file for · 0No one.");
    const cand = screen.getByTestId("orcid-lookup-id-candidate");
    expect((cand).textContent).toContain("Candidate for · 2");
    expect((cand).textContent).toContain("These people compete for this iD");
    expect((cand).textContent).not.toMatch(/conflicting/i);
    expect((within(cand).getByTestId("orcid-lookup-person-eok3001")).textContent).toContain("To review Moderate");
    const out = screen.getByTestId("orcid-lookup-id-ruled-out");
    expect((out).textContent).toContain("Not this person · by Lena K. Hartmann lha0001 · Jun 2, 2026");
    expect((within(out).getByText("lha0001")).className).toContain("font-mono");
    expect((screen.getByTestId("orcid-lookup-id-nis")).textContent).toContain("Rated Moderate");
    // Each line goes to where that person is handled.
    fireEvent.click(within(screen.getByTestId("orcid-lookup-id-nis")).getByRole("button"));
    expect(selected("nis")).toBe("true");
  });

  const NOTHING: OrcidLookupId = { kind: "orcid", orcid: ID_UNKNOWN, recordName: null, onFileFor: [], candidateFor: [], ruledOutFor: [], fitsNotInScholars: [] };

  it("an iD with nothing stored says so", async () => {
    stubFetch(NOTHING);
    mount();
    await lookUp(ID_UNKNOWN);
    expect((screen.getByTestId("orcid-lookup-id-empty")).textContent).toContain("Nothing is stored about this iD.");
    expect(screen.queryByTestId("orcid-lookup-id-onfile")).toBeNull();
  });

  it("a unit administrator's empty iD answer is about their units", async () => {
    stubFetch({ ...NOTHING, fitsNotInScholars: null });
    mount({ scoped: true });
    await lookUp(ID_UNKNOWN);
    expect((screen.getByTestId("orcid-lookup-id-empty")).textContent).toContain("Nothing is stored about this iD for the people in your units.");
  });

  it("a failed look-up says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
    mount();
    fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: "okafor" } });
    fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
    expect((await screen.findByRole("alert")).textContent).toContain("We couldn’t look that up");
  });
});
