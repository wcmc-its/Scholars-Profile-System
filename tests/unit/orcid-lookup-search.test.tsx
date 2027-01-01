/**
 * The look-up's person card (`ORCID_LOOKUP_SEARCH`): ORCID searched by a
 * scholar's name, a first look at each record, "Check a specific iD", and the
 * card's two decisions, "Not this person" and "Send to the queue" (the write
 * behind the second is in `orcid-lookup-queue.test.tsx`).
 *
 *   - Route (real, over a fake Prisma client that applies `where`): the four
 *     flags, the session, who may open the queue, and a CWID outside the
 *     viewer's scope answering exactly like one nobody holds.
 *   - Loader through the route, ORCID stubbed at `fetch`: the queries sent, the
 *     caps, each first-look rating, what is stored for other people (in scope
 *     only), one iD checked, failures, and the cache.
 *   - Page (the real routes behind a stubbed `fetch`): flag off is as before;
 *     flag on, every In Scholars row opens the card; the card's lines, the
 *     failure state with the check box still usable.
 *   - "Not this person" (the `decide` and `undo` routes answered by the test,
 *     which keeps what they would store): the payload is the To review card's
 *     single dismiss, the row is ruled out, unrated and no rival, Undo brings
 *     it back, a refusal changes nothing, and who is offered the button.
 *
 * ORCID is never called: every `fetch` is stubbed. Every person, CWID and iD
 * here is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ID_STRONG = "0000-0000-0000-0042";
const ID_THIN = "0000-0000-0000-0117";
const ID_DIFF = "0000-0000-0000-0256";
const ID_HELD = "0000-0000-0000-0331";
const ID_EMAIL = "0000-0000-0000-0405";
const ID_OUT = "0000-0000-0000-051X";
const ID_FAIL = "0000-0000-0000-0629";
const ID_DEP = "0000-0000-0000-0744";
const ID_PRIMARY = "0000-0000-0000-0868";
const ID_GONE = "0000-0000-0000-0990";
const ID_TWIN = "0000-0000-0000-1038";
const ID_COAUTHOR = "0000-0000-0000-1114";

const h = vi.hoisted(() => ({
  session: vi.fn(),
  units: vi.fn(),
  reachMany: vi.fn(),
  reachOne: vi.fn(),
  viewAs: vi.fn(),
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
  resolveEditableUnitViaUnitAdmin: h.reachOne,
  scholarsEditableViaUnitAdmin: h.reachMany,
}));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  viewAsWriteState: h.viewAs,
}));

import { NextRequest } from "next/server";

import { GET as personRoute } from "@/app/api/edit/orcid-queue/lookup/person/route";
import { GET as lookupRoute } from "@/app/api/edit/orcid-queue/lookup/route";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import { MIN_SHARED } from "@/lib/orcid/evidence-rules";
import {
  canConfirm,
  canQueue,
  firstLookRivals,
  ORCID_FIRST_LOOK_RIVAL_SHARED,
  rivalsOf,
  type OrcidPersonCard,
  type OrcidPersonCheck,
  type OrcidSearchRow,
} from "@/lib/edit/orcid-lookup";
import {
  clearOrcidSearchCaches,
  nameSearchQueries,
} from "@/lib/edit/orcid-lookup-search.server";
import { BoundedCache } from "@/lib/edit/orcid-public-api.server";
import {
  EMPTY_ORCID_QUEUE_FILTER,
  ORCID_UNDO_WINDOW_MS,
  type OrcidQueueSummary,
} from "@/lib/edit/orcid-queue";

const SUPER = { cwid: "lha0001", isSuperuser: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };
const NO_UNITS = { departments: [], divisions: [], centers: [], institutions: [], cores: [] };
const ONE_DEPT = { ...NO_UNITS, departments: [{ code: "MED", name: "Medicine" }] };
/** The scholars the unit administrator's department covers. */
const IN_UNIT = ["ano4012", "eok3001"];

type Row = Record<string, unknown>;

/** A `where` as the loaders write them: equality, `in`, `not`, AND, OR. */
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
  findMany: vi.fn(async (args?: { where?: Row }) => rows.filter((r) => matches(r, args?.where))),
});

const scholar = (cwid: string, name: string, dept: string, extra: Row = {}): Row => ({
  cwid,
  slug: name.toLowerCase().replace(/[^a-z]+/g, "-"),
  preferredName: name,
  fullName: name,
  postnominal: null,
  roleCategory: "full_time_faculty",
  primaryTitle: null,
  primaryDepartment: dept,
  campus: "wcm",
  status: "active",
  deletedAt: null,
  email: null,
  orcid: null,
  orcidConfirmMethod: null,
  orcidConfirmedAt: null,
  ...extra,
});

const MY_PMIDS = ["31000001", "31000002", "31000003", "31000004"];

/** `orcid_dismissal`, as stored: the stubbed `decide` and `undo` write here. */
let dismissals: Row[] = [];
const dismissal = (cwid: string, orcid: string, at = new Date()): Row => ({
  cwid,
  orcid,
  dismissedAt: at,
  dismissedBy: "lha0001",
  reason: "not_this_person",
});

/** `held`: another scholar holds the iD that is an open candidate. */
function fakeClient({ held = true } = {}) {
  return {
    scholar: table([
      // No iD on file, nothing open, one iD ruled out; two spellings of one name.
      scholar("ano4012", "Adaeze N. Okafor", "Medicine", {
        fullName: "Adaeze Nkem Okafor",
        postnominal: "MD",
        primaryTitle: "Assistant Professor of Medicine",
        email: "ano4012@med.cornell.edu",
      }),
      // Outside the unit administrator's units; holds an iD.
      scholar("cho2077", "Chidi Okafor", "Pharmacology", {
        orcid: held ? ID_HELD : "0000-0000-0000-0390",
        orcidConfirmMethod: "self",
      }),
      // In the unit: an open candidate, and a preferred name unlike the full one.
      scholar("eok3001", "Emeka Okafor", "Medicine", { fullName: "Chukwuemeka Okafor" }),
      // Nothing stored at all.
      scholar("nok3006", "Nneka Okafor", "Surgery"),
      scholar("lha0001", "Lena K. Hartmann", "Library"),
      // Held under initials only: no name form can be searched.
      scholar("tbe5005", "T. Bello", "Surgery"),
    ]),
    orcidCandidateEvidence: table([
      {
        cwid: "eok3001",
        orcid: ID_HELD,
        band: "moderate",
        onFile: false,
        shared: 3,
        worksTotal: 9,
        newWorks: 2,
        nameAgrees: true,
        competitor: false,
        instMatch: true,
      },
    ]),
    orcidCandidate: table([
      { cwid: "eok3001", orcid: ID_HELD, source: "orcid_works", sourceDetail: null },
    ]),
    scholarIdentityLink: table([]),
    orcidDismissal: table(dismissals),
    education: table([{ cwid: "ano4012", institution: "University of Ibadan" }]),
    profileAppointment: table([
      { cwid: "ano4012", category: "EXTERNAL", organization: "Lagos University Teaching Hospital" },
    ]),
    publicationAuthor: table(
      MY_PMIDS.map((pmid, i) => ({
        cwid: "ano4012",
        pmid,
        // The last one is ReCiter-pending.
        isConfirmed: i < 3,
        publication: { doi: `10.5555/paper.${pmid}` },
      })),
    ),
    publication: table(
      MY_PMIDS.map((pmid, i) => ({
        pmid,
        doi: `10.5555/paper.${pmid}`,
        title: `A study of sample ${i + 1}`,
        year: 2020 + i,
        journal: "Journal of Examples",
      })),
    ),
  };
}

/* ── ORCID, stubbed ── */

type Org = { name: string; start?: string };
const org = (kind: "employment" | "education", o: Org) => ({
  summaries: [
    {
      [`${kind}-summary`]: {
        organization: { name: o.name, "disambiguated-organization": null },
        "start-date": o.start ? { year: { value: o.start } } : null,
        "end-date": null,
      },
    },
  ],
});
const work = (type: "pmid" | "doi", value: string, title: string) => {
  const ids = {
    "external-id": [
      {
        "external-id-type": type,
        "external-id-value": value,
        "external-id-normalized": null,
        "external-id-relationship": "self",
      },
    ],
  };
  return {
    "external-ids": ids,
    "work-summary": [
      { "external-ids": ids, title: { title: { value: title } }, type: "journal-article" },
    ],
  };
};
function record(r: {
  given: string;
  family: string;
  other?: string[];
  emails?: Array<{ email: string; verified: boolean }>;
  employments?: Org[];
  educations?: Org[];
  works?: Array<ReturnType<typeof work>>;
}) {
  return {
    person: {
      name: {
        "given-names": { value: r.given },
        "family-name": { value: r.family },
        "credit-name": null,
      },
      "other-names": { "other-name": (r.other ?? []).map((content) => ({ content })) },
      emails: { email: r.emails ?? [] },
    },
    "activities-summary": {
      "last-modified-date": null,
      employments: { "affiliation-group": (r.employments ?? []).map((o) => org("employment", o)) },
      educations: { "affiliation-group": (r.educations ?? []).map((o) => org("education", o)) },
      works: { "last-modified-date": null, group: r.works ?? [] },
    },
  };
}

const RECORDS: Record<string, ReturnType<typeof record>> = {
  // WCM, a degree that matches ours, and three of her papers (one by DOI).
  [ID_STRONG]: record({
    given: "Adaeze",
    family: "Okafor",
    other: ["A. N. Okafor"],
    employments: [{ name: "Weill Cornell Medicine", start: "2022" }],
    educations: [{ name: "University of Ibadan", start: "2009" }],
    works: [
      work("pmid", "31000001", "A study of sample 1"),
      work("pmid", "31000002", "A study of sample 2"),
      work("doi", "10.5555/PAPER.31000004", "A study of sample 4"),
      work("pmid", "39999999", "Someone else's paper entirely"),
    ],
  }),
  // The name agrees and nothing else is public.
  [ID_THIN]: record({ given: "Adaeze", family: "Okafor" }),
  // Another given name.
  [ID_DIFF]: record({
    given: "Amara",
    family: "Okafor",
    employments: [{ name: "University of Lagos", start: "2018" }],
  }),
  [ID_HELD]: record({ given: "Adaeze", family: "Okafor" }),
  // Her own address, verified.
  [ID_EMAIL]: record({
    given: "Adaeze",
    family: "Okafor",
    emails: [{ email: "ANO4012@med.cornell.edu", verified: true }],
  }),
  [ID_OUT]: record({ given: "Adaeze", family: "Okafor" }),
  // A second account of hers: WCM, and three of her papers.
  [ID_TWIN]: record({
    given: "Adaeze",
    family: "Okafor",
    employments: [{ name: "Weill Cornell Medicine", start: "2023" }],
    works: [
      work("pmid", "31000001", "A study of sample 1"),
      work("pmid", "31000002", "A study of sample 2"),
      work("pmid", "31000003", "A study of sample 3"),
    ],
  }),
  // A WCM coauthor: three of her papers, and a name that shares nothing with hers.
  [ID_COAUTHOR]: record({
    given: "Bolanle",
    family: "Adeyemi",
    employments: [{ name: "Weill Cornell Medicine", start: "2019" }],
    works: [
      work("pmid", "31000001", "A study of sample 1"),
      work("pmid", "31000002", "A study of sample 2"),
      work("pmid", "31000003", "A study of sample 3"),
    ],
  }),
};

type Hit = {
  "orcid-id": string;
  "given-names": string | null;
  "family-names": string | null;
  "credit-name": null;
  "other-name": null;
  email: null;
  "institution-name": string[] | null;
};
const hit = (orcid: string, given = "Adaeze", family = "Okafor", inst: string[] = []): Hit => ({
  "orcid-id": orcid,
  "given-names": given,
  "family-names": family,
  "credit-name": null,
  "other-name": null,
  email: null,
  "institution-name": inst,
});

/** What the ORCID stub answers: `search(q, affiliated)` → hits and count, or a status to fail with. */
type OrcidStub = {
  search: (q: string, affiliated: boolean) => { n?: number; hits: Hit[] } | number | "timeout";
  records: Record<string, ReturnType<typeof record>>;
};
const DEFAULT_ORCID: OrcidStub = {
  search: (_q, affiliated) =>
    affiliated
      ? { hits: [hit(ID_STRONG, "Adaeze", "Okafor", ["Weill Cornell Medicine"])] }
      : {
          hits: [
            hit(ID_DIFF, "Amara", "Okafor", ["University of Lagos"]),
            hit(ID_THIN),
            hit(ID_STRONG),
            hit(ID_OUT),
            hit(ID_HELD),
          ],
        },
  records: RECORDS,
};
let orcid: OrcidStub = DEFAULT_ORCID;
/** Every URL asked of pub.orcid.org, in order. */
let asked: string[] = [];
const searchesAsked = () =>
  asked
    .filter((u) => u.includes("/expanded-search/"))
    .map((u) => new URL(u).searchParams.get("q")!);
const recordsAsked = () =>
  asked.filter((u) => u.endsWith("/record")).map((u) => u.split("/").at(-2)!);

async function orcidFetch(url: string, init?: RequestInit): Promise<Response> {
  asked.push(url);
  // One attempt, anonymous, and no redirect followed.
  expect(init?.redirect).toBe("manual");
  expect(JSON.stringify(init?.headers ?? {})).not.toMatch(/authorization/i);
  if (url.includes("/expanded-search/")) {
    const u = new URL(url);
    const q = u.searchParams.get("q")!;
    expect(u.searchParams.get("rows")).toBe("25");
    const a = orcid.search(q, q.includes("affiliation-org-name"));
    if (a === "timeout") throw new DOMException("The operation timed out.", "TimeoutError");
    if (typeof a === "number") return new Response("upstream", { status: a });
    return Response.json({ "num-found": a.n ?? a.hits.length, "expanded-result": a.hits });
  }
  const id = url.split("/").at(-2)!;
  if (id === ID_DEP)
    return new Response(`This account is deprecated. Please refer to account: ${ID_PRIMARY}`, {
      status: 301,
      headers: { location: `https://pub.orcid.org/v3.0/${ID_PRIMARY}/record` },
    });
  if (id === ID_FAIL) return new Response("upstream", { status: 503 });
  const r = orcid.records[id];
  return r ? Response.json(r) : new Response("not found", { status: 404 });
}

/** Every POST to the queue's write routes, in order. */
let writes: Array<{ url: string; body: Row }> = [];
type Answer = (body: Row) => Response | Promise<Response>;
/** `decide` as the real route answers a plain dismiss: the dismissal is stored.
 *  A "queue" decision answers as that route does and stores nothing here. */
const DECIDE_OK: Answer = (body) => {
  // "Confirm" from the card, for a pair the confirm itself adds to the queue.
  if (body.decision === "queue_confirm")
    return Response.json({ ok: true, decision: "queue_confirm", queued: true });
  if (body.decision === "queue")
    return Response.json({ ok: true, decision: "queue", already: false, band: "strong" });
  dismissals.push(dismissal(body.cwid as string, body.orcid as string));
  return Response.json({ ok: true, decision: "dismiss", undid: false });
};
/** `undo`: the actor's dismissals are deleted, one result per scholar. */
const UNDO_OK: Answer = (body) => {
  const items = body.items as Array<{ cwid: string; dismissed?: string[] }>;
  for (const i of items)
    for (const o of i.dismissed ?? []) {
      const at = dismissals.findIndex((d) => d.cwid === i.cwid && d.orcid === o);
      if (at >= 0) dismissals.splice(at, 1);
    }
  return Response.json({ ok: true, results: items.map((i) => ({ cwid: i.cwid, ok: true })) });
};
let decideAnswer = DECIDE_OK;
let undoAnswer = UNDO_OK;
const refusal = (status: number, error: string) =>
  Response.json({ ok: false, error }, { status });

/** One `fetch` for everything: the app's two read routes (real), ORCID
 *  (stubbed), and the queue's two write routes (answered by the test). */
function stubFetch() {
  const f = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://pub.orcid.org/")) return orcidFetch(url, init);
    if (url === "/api/edit/orcid-queue/decide" || url === "/api/edit/orcid-queue/undo") {
      expect(init?.method).toBe("POST");
      expect(init?.headers).toEqual({ "content-type": "application/json" });
      const body = JSON.parse(String(init?.body)) as Row;
      writes.push({ url, body });
      return (url.endsWith("/decide") ? decideAnswer : undoAnswer)(body);
    }
    if (url.startsWith("/api/edit/orcid-queue/lookup/person"))
      return personRoute(new NextRequest(`http://test${url}`));
    if (url.startsWith("/api/edit/orcid-queue/lookup?"))
      return lookupRoute(new NextRequest(`http://test${url}`));
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", f);
  return f;
}

const get = (cwid: string, id?: string) =>
  personRoute(
    new NextRequest(
      `http://test/api/edit/orcid-queue/lookup/person?cwid=${cwid}${
        id ? `&orcid=${encodeURIComponent(id)}` : ""
      }`,
    ),
  );
const card = async (cwid: string) => (await (await get(cwid)).json()) as OrcidPersonCard;
const rowsOf = (c: OrcidPersonCard): OrcidSearchRow[] => {
  if (c.search.state !== "ok") throw new Error("search failed");
  return c.search.rows;
};
const check = async (cwid: string, id: string) =>
  ((await (await get(cwid, id)).json()) as OrcidPersonCheck).row;
const row = (c: OrcidPersonCard, id: string) => rowsOf(c).find((r) => r.orcid === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
  vi.stubEnv("ORCID_IDS_TABS", "on");
  vi.stubEnv("ORCID_LOOKUP", "on");
  vi.stubEnv("ORCID_LOOKUP_SEARCH", "on");
  vi.stubEnv("ORCID_CONFIRMED_VIEW", "on");
  vi.stubEnv("ORCID_COMPARE_VIEW", "on");
  h.session.mockResolvedValue(SUPER);
  h.units.mockResolvedValue(NO_UNITS);
  h.reachMany.mockImplementation(
    async (_actor: string, cwids: readonly string[]) =>
      new Set(cwids.filter((c) => IN_UNIT.includes(c))),
  );
  h.reachOne.mockImplementation(async (_actor: string, cwid: string) =>
    IN_UNIT.includes(cwid) ? { kind: "department", code: "MED", role: "owner" } : null,
  );
  h.viewAs.mockResolvedValue({ viewingAs: false, writesRefused: false });
  dismissals = [dismissal("ano4012", ID_OUT, new Date("2026-06-02T15:00:00Z"))];
  writes = [];
  decideAnswer = DECIDE_OK;
  undoAnswer = UNDO_OK;
  h.client.current = fakeClient();
  orcid = DEFAULT_ORCID;
  asked = [];
  clearOrcidSearchCaches();
  stubFetch();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GET /api/edit/orcid-queue/lookup/person: gates", () => {
  it.each(["ORCID_LIBRARIAN_QUEUE", "ORCID_IDS_TABS", "ORCID_LOOKUP", "ORCID_LOOKUP_SEARCH"])(
    "404 with %s off, before the session is read",
    async (flag) => {
      vi.stubEnv(flag, "off");
      expect((await get("ano4012")).status).toBe(404);
      expect(h.session).not.toHaveBeenCalled();
      expect(asked).toEqual([]);
    },
  );

  it("401 with no session", async () => {
    h.session.mockResolvedValue(null);
    expect((await get("ano4012")).status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("403 for a viewer with no unit to administer, and nothing is read or asked of ORCID", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    expect((await get("ano4012")).status).toBe(403);
    expect((h.client.current as ReturnType<typeof fakeClient>).scholar.findMany).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
  });

  it("400 for a CWID or an iD that is not one", async () => {
    expect((await get("")).status).toBe(400);
    expect((await get("ano 4012%")).status).toBe(400);
    expect((await get("ano4012", "not an id")).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("a unit administrator: a person outside their units answers exactly like an unknown CWID", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const outside = await get("cho2077");
    const unknown = await get("zzz9999");
    expect(outside.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await outside.text()).toBe(await unknown.text());
    const outsideId = await get("cho2077", ID_THIN);
    const unknownId = await get("zzz9999", ID_THIN);
    expect([outsideId.status, await outsideId.text()]).toEqual([unknownId.status, await unknownId.text()]);
    // ORCID is not searched for someone the viewer may not see.
    expect(asked).toEqual([]);
    // Their own person is served.
    expect((await get("ano4012")).status).toBe(200);
  });

  it("is never cached by the browser", async () => {
    expect((await get("ano4012")).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("canDecide: whether the viewer may mark an iD Not this person", () => {
  const both = async (cwid: string) => [
    (await card(cwid)).canDecide,
    ((await (await get(cwid, ID_THIN)).json()) as OrcidPersonCheck).canDecide,
  ];

  it("a superuser may, on the card and on a checked iD", async () => {
    expect(await both("ano4012")).toEqual([true, true]);
    expect(h.reachOne).not.toHaveBeenCalled();
  });

  it("a unit administrator may for a person in their units: the decide route's own check", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    expect(await both("ano4012")).toEqual([true, true]);
    expect(h.reachOne.mock.calls[0]!.slice(0, 2)).toEqual(["ua00001", "ano4012"]);
  });

  it("a viewer the write check refuses may not, though they can read the card", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    h.reachOne.mockResolvedValue(null);
    expect(await both("ano4012")).toEqual([false, false]);
  });

  it("a View-as session may not, whoever is viewed as", async () => {
    h.viewAs.mockResolvedValue({ viewingAs: true, writesRefused: false });
    expect(await both("ano4012")).toEqual([false, false]);
    // Reading is unchanged.
    expect(rowsOf(await card("ano4012")).length).toBeGreaterThan(0);
  });
});

describe("the name search", () => {
  it("asks once with a Cornell or WCM affiliation and once without; one name form asked once", async () => {
    await card("ano4012");
    // "Adaeze Nkem Okafor" and "Adaeze N. Okafor" are the same family + given name.
    expect(searchesAsked()).toEqual([
      'family-name:"okafor" AND given-names:"adaeze" AND (affiliation-org-name:"Cornell" OR ror-org-id:"https://ror.org/02r109517" OR grid-org-id:grid.5386.8)',
      'family-name:"okafor" AND given-names:"adaeze"',
    ]);
  });

  it("asks for every name form held, affiliated first", async () => {
    await card("eok3001");
    expect(searchesAsked().map((q) => q.split(" AND (")[0])).toEqual([
      'family-name:"okafor" AND given-names:"chukwuemeka"',
      'family-name:"okafor" AND given-names:"emeka"',
      'family-name:"okafor" AND given-names:"chukwuemeka"',
      'family-name:"okafor" AND given-names:"emeka"',
    ]);
    expect(searchesAsked().map((q) => q.includes("affiliation-org-name"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("an initial is not searched as a given name, and folded accents are", () => {
    expect(
      nameSearchQueries({ fullName: "J. Renée Muñoz", preferredName: "J Muñoz" }).map((x) => x.q),
    ).toEqual([
      expect.stringContaining('family-name:"munoz" AND given-names:"renee" AND ('),
      'family-name:"munoz" AND given-names:"renee"',
    ]);
  });

  it("lists each iD once, affiliated first, and reads each record once", async () => {
    const c = await card("ano4012");
    expect(rowsOf(c).map((r) => r.orcid).sort()).toEqual(
      [ID_STRONG, ID_THIN, ID_DIFF, ID_OUT, ID_HELD].sort(),
    );
    expect(row(c, ID_STRONG).affiliated).toBe(true);
    expect(row(c, ID_THIN).affiliated).toBe(false);
    expect(recordsAsked().sort()).toEqual([ID_STRONG, ID_THIN, ID_DIFF, ID_OUT, ID_HELD].sort());
    expect(c.search).toMatchObject({ state: "ok", total: 5, incomplete: false });
    expect(c).toMatchObject({ cwid: "ano4012", title: "Assistant Professor of Medicine" });
  });

  it("caps: 25 listed, the best 10 read, the rest left to open", async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      // The last five agree by name; the rest carry an initial only.
      hit(`0000-0000-0001-${String(i).padStart(4, "0")}`, i >= 25 ? "Adaeze" : "A.", "Okafor", [
        "Example University",
      ]),
    );
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) =>
        affiliated
          ? { hits: [hit(ID_STRONG), hit(ID_THIN), hit(ID_HELD)] }
          : { n: 137, hits: many },
    };
    const c = await card("ano4012");
    const rows = rowsOf(c);
    expect(rows).toHaveLength(25);
    expect(c.search).toMatchObject({ total: 137 });
    // Affiliated first, then the ones whose name agrees.
    const read = recordsAsked();
    expect(read).toHaveLength(10);
    expect(read.slice(0, 3)).toEqual([ID_STRONG, ID_THIN, ID_HELD]);
    expect(read.slice(3, 8)).toEqual(many.slice(25).map((m) => m["orcid-id"]));
    const unread = rows.filter((r) => r.status === "unread");
    expect(unread).toHaveLength(15);
    // An unread row carries the search result's name and institution, and no rating.
    expect(unread[0]).toMatchObject({
      name: "A. Okafor",
      institutions: ["Example University"],
      look: null,
      facts: null,
    });
  });
});

describe("first look", () => {
  it("Strong: WCM, a matching degree, and three shared works by PMID and DOI", async () => {
    const r = row(await card("ano4012"), ID_STRONG);
    expect(r).toMatchObject({
      status: "read",
      name: "Adaeze Okafor",
      here: null,
      look: { band: "strong", contested: "moderate", nameAgrees: true, shared: 3 },
    });
    expect(r.institutions).toEqual(["Weill Cornell Medicine, 2022–", "University of Ibadan, 2009–"]);
    expect(r.facts).toMatchObject({
      names: { given: "Adaeze", family: "Okafor", other: ["A. N. Okafor"], givenAgrees: true, surnameRule: "same" },
      email: null,
      worksTotal: 4,
    });
    expect(r.facts!.institutions.map((p) => [p.orcid.name, p.ours.source])).toEqual([
      ["Weill Cornell Medicine", "wcm"],
      ["University of Ibadan", "education"],
    ]);
    // Newest first, with our title and whether ReCiter accepted it.
    expect(r.facts!.shared.map((p) => [p.pmid, p.title, p.confirmed])).toEqual([
      ["31000004", "A study of sample 4", false],
      ["31000002", "A study of sample 2", true],
      ["31000001", "A study of sample 1", true],
    ]);
    // Listed first: the strongest rating leads.
    expect(rowsOf(await card("ano4012"))[0]!.orcid).toBe(ID_STRONG);
  });

  it("Strong by a verified email equal to ours, whatever its case", async () => {
    const r = await check("ano4012", ID_EMAIL);
    expect(r.look).toMatchObject({ band: "email_verified", nameAgrees: true });
    expect(r.facts!.email).toBe("ano4012@med.cornell.edu");
  });

  it("Thin: the name agrees and nothing else does", async () => {
    const r = row(await card("ano4012"), ID_THIN);
    expect(r.look).toEqual({ band: "weak", contested: "weak", nameAgrees: true, shared: 0 });
    expect(r.facts).toMatchObject({ institutions: [], shared: [], worksTotal: 0 });
  });

  it("a differing given name is weak with the name not agreeing (Conflicting)", async () => {
    const r = row(await card("ano4012"), ID_DIFF);
    expect(r.look).toEqual({ band: "weak", contested: "weak", nameAgrees: false, shared: 0 });
    expect(r.nameDiffers).toBeUndefined();
    expect(r.facts!.names).toMatchObject({ givenAgrees: false, surnameRule: "same" });
  });

  it("a record ruled out for this person says so and is not rated", async () => {
    const r = row(await card("ano4012"), ID_OUT);
    expect(r).toMatchObject({ status: "read", here: "ruled_out", look: null });
    // The facts are still there to read.
    expect(r.facts!.names.givenAgrees).toBe(true);
  });

  it("a name that shares neither a given name nor the surname is not rated, whatever else agrees", async () => {
    // WCM and three shared papers: a coauthor. The weekly run gives the pair no row.
    const r = await check("ano4012", ID_COAUTHOR);
    expect(r).toMatchObject({ status: "read", name: "Bolanle Adeyemi", look: null, nameDiffers: true });
    expect(r.facts).toMatchObject({ names: { givenAgrees: false, surnameRule: null } });
    expect(r.facts!.shared).toHaveLength(3);
    // In a list it is not a rival to her own record either.
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) => ({ hits: affiliated ? [hit(ID_STRONG), hit(ID_COAUTHOR, "Bolanle", "Adeyemi")] : [] }),
    };
    const c = await card("ano4012");
    expect(row(c, ID_COAUTHOR)).toMatchObject({ look: null, nameDiffers: true });
    expect([...firstLookRivals(rowsOf(c))]).toEqual([]);
  });

  it("a stored pair is rated even when the name differs", async () => {
    const client = fakeClient();
    client.scholar = table([
      scholar("ano4012", "Adaeze N. Okafor", "Medicine", { orcid: ID_COAUTHOR, orcidConfirmMethod: "self" }),
    ]);
    h.client.current = client;
    const r = await check("ano4012", ID_COAUTHOR);
    expect(r).toMatchObject({ here: "on_file", look: { nameAgrees: false } });
    expect(r.nameDiffers).toBeUndefined();
  });

  it("two records that each share three of her papers compete: neither is above Moderate", async () => {
    expect(ORCID_FIRST_LOOK_RIVAL_SHARED).toBe(MIN_SHARED);
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) => ({ hits: affiliated ? [hit(ID_THIN), hit(ID_STRONG), hit(ID_TWIN)] : [] }),
    };
    const rows = rowsOf(await card("ano4012"));
    expect(row({ search: { state: "ok", rows } } as OrcidPersonCard, ID_TWIN).look).toMatchObject({
      band: "strong",
      contested: "moderate",
    });
    // Every other rated record has a rival; a lone strong record has none.
    expect([...firstLookRivals(rows)].sort()).toEqual([ID_STRONG, ID_THIN, ID_TWIN].sort());
    expect([...firstLookRivals(rows.filter((r) => r.orcid !== ID_TWIN))]).toEqual([ID_THIN]);
    // Listed by the contested rating: the two Moderate ones lead the weak one.
    expect(rows.map((r) => r.orcid)).toEqual([ID_STRONG, ID_TWIN, ID_THIN]);
  });

  it("an outside appointment counts as history", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      records: {
        [ID_THIN]: record({
          given: "Adaeze",
          family: "Okafor",
          employments: [{ name: "Lagos University Teaching Hospital" }],
        }),
      },
    };
    const r = await check("ano4012", ID_THIN);
    expect(r.facts!.institutions.map((p) => p.ours.source)).toEqual(["appointment"]);
    // Institution and no competitor: two of three.
    expect(r.look!.band).toBe("moderate");
  });
});

describe("who else an iD is stored for", () => {
  it("a librarian sees the holder and the other candidate", async () => {
    const r = row(await card("ano4012"), ID_HELD);
    expect(r.others).toEqual([
      { cwid: "eok3001", name: "Emeka Okafor", sub: "Medicine", how: "candidate", dest: "review" },
      { cwid: "cho2077", name: "Chidi Okafor", sub: "Pharmacology", how: "on_file", dest: "onfile" },
    ]);
  });

  it("a unit administrator sees only the people in their units, and the same rating", async () => {
    const full = row(await card("ano4012"), ID_HELD);
    clearOrcidSearchCaches();
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    const res = await get("ano4012");
    const text = await res.clone().text();
    const r = row((await res.json()) as OrcidPersonCard, ID_HELD);
    expect(r.others).toEqual([
      { cwid: "eok3001", name: "Emeka Okafor", sub: "Medicine", how: "candidate", dest: "review" },
    ]);
    expect(text).not.toContain("cho2077");
    expect(text).not.toContain("Chidi");
    expect(text).not.toContain("Pharmacology");
    expect(r.look).toEqual(full.look);
    // The same for one iD checked.
    const one = await get("ano4012", ID_HELD);
    expect(await one.text()).not.toContain("cho2077");
  });

  it("the person's own iD on file and open candidate are marked as theirs", async () => {
    expect((await check("cho2077", ID_HELD)).here).toBe("on_file");
    const mine = await check("eok3001", ID_HELD);
    expect(mine.here).toBe("candidate");
    expect(mine.others.map((o) => [o.cwid, o.how])).toEqual([["cho2077", "on_file"]]);
  });
});

describe("check a specific iD", () => {
  it("reads one record, from a bare iD or an orcid.org link", async () => {
    for (const raw of ["0000000000000042", ` https://orcid.org/${ID_STRONG}/ `]) {
      const r = await check("ano4012", raw);
      expect(r).toMatchObject({ orcid: ID_STRONG, status: "read", look: { band: "strong" } });
    }
    // One call to ORCID, and no name search.
    expect(asked).toEqual([`https://pub.orcid.org/v3.0/${ID_STRONG}/record`]);
  });

  it("a deprecated iD is reported with the iD it was merged into, and is not rated", async () => {
    expect(await check("ano4012", ID_DEP)).toMatchObject({
      orcid: ID_DEP,
      status: "deprecated",
      primary: ID_PRIMARY,
      look: null,
      facts: null,
    });
    // The redirect was not followed.
    expect(recordsAsked()).toEqual([ID_DEP]);
  });

  it("an iD with no public record says so", async () => {
    expect(await check("ano4012", ID_GONE)).toMatchObject({ status: "not_found", look: null });
  });

  it("a record ORCID fails on is `failed`, and is asked again next time", async () => {
    expect((await check("ano4012", ID_FAIL)).status).toBe("failed");
    expect((await check("ano4012", ID_FAIL)).status).toBe("failed");
    expect(recordsAsked()).toEqual([ID_FAIL, ID_FAIL]);
  });
});

describe("a person with no searchable name", () => {
  it("is not searched, and the card says so instead of an empty result", async () => {
    expect(nameSearchQueries({ fullName: "T. Bello", preferredName: "T. Bello" })).toEqual([]);
    const c = await card("tbe5005");
    expect(c).toMatchObject({ cwid: "tbe5005", search: { state: "no_name" } });
    expect(asked).toEqual([]);
    // One iD can still be checked against them.
    expect((await check("tbe5005", ID_THIN)).status).toBe("read");
  });
});

describe("when ORCID fails", () => {
  it.each([
    ["times out", "timeout" as const],
    ["answers 503", 503],
  ])("the search %s: the card says so, with no retry", async (_label, failure) => {
    orcid = { ...DEFAULT_ORCID, search: () => failure };
    const res = await get("ano4012");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ cwid: "ano4012", search: { state: "failed" } });
    // One attempt per query.
    expect(asked).toHaveLength(2);
    // A failure is not kept: the next request searches again.
    orcid = DEFAULT_ORCID;
    expect((await card("ano4012")).search.state).toBe("ok");
  });

  it("one search of two failing lists what the other found, marked incomplete", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (q, affiliated) => (affiliated ? 500 : DEFAULT_ORCID.search(q, false)),
    };
    const c = await card("ano4012");
    expect(c.search).toMatchObject({ state: "ok", incomplete: true });
    expect(rowsOf(c)).toHaveLength(5);
  });

  it("a record that fails marks its own row and leaves the others", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) => ({ hits: affiliated ? [hit(ID_STRONG)] : [hit(ID_FAIL), hit(ID_THIN)] }),
    };
    const c = await card("ano4012");
    expect(row(c, ID_FAIL)).toMatchObject({ status: "failed", look: null, name: "Adaeze Okafor" });
    expect(row(c, ID_STRONG).status).toBe("read");
    expect(row(c, ID_THIN).status).toBe("read");
  });
});

describe("the cache", () => {
  it("a second card for the same person asks ORCID nothing", async () => {
    const first = await card("ano4012");
    const n = asked.length;
    expect(n).toBe(7);
    expect(await card("ano4012")).toEqual(first);
    // A record read for the card is not read again for a check.
    await check("ano4012", ID_THIN);
    expect(asked).toHaveLength(n);
  });

  it("what is stored is read fresh each time, so a decision shows at once", async () => {
    expect(row(await card("ano4012"), ID_THIN).here).toBeNull();
    const c = h.client.current as ReturnType<typeof fakeClient>;
    h.client.current = {
      ...c,
      orcidDismissal: table([
        { cwid: "ano4012", orcid: ID_THIN, dismissedAt: new Date(), dismissedBy: "lha0001", reason: "not_this_person" },
      ]),
    };
    expect(row(await card("ano4012"), ID_THIN)).toMatchObject({ here: "ruled_out", look: null });
  });

  it("expires after 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await card("ano4012");
    vi.setSystemTime(Date.now() + 9 * 60 * 1000);
    await card("ano4012");
    expect(asked).toHaveLength(7);
    vi.setSystemTime(Date.now() + 61 * 1000);
    await card("ano4012");
    expect(asked).toHaveLength(14);
  });

  it("is bounded: the oldest entry goes when it is full", () => {
    const c = new BoundedCache<number>(3, 1000);
    for (const [k, v] of [["a", 1], ["b", 2], ["c", 3], ["d", 4]] as const) c.set(k, v);
    expect(c.size).toBe(3);
    expect(c.get("a")).toBeUndefined();
    expect([c.get("b"), c.get("c"), c.get("d")]).toEqual([2, 3, 4]);
    for (let i = 0; i < 500; i++) c.set(`k${i}`, i);
    expect(c.size).toBe(3);
  });
});

describe("the page", () => {
  function mount({
    search = true,
    scoped = false,
    summaries = [] as OrcidQueueSummary[],
  } = {}) {
    render(
      <OrcidQueue
        data={{
          summaries,
          filter: EMPTY_ORCID_QUEUE_FILTER,
          ...(scoped ? { scoped: true as const } : {}),
        }}
        basePath="/edit/orcid-queue"
        readOnly={false}
        tabs
        confirmedView
        notInScholars={null}
        lookup
        lookupSearch={search}
      />,
    );
  }
  async function lookUp(text: string) {
    fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: text } });
    fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
    await waitFor(() => expect(screen.getByTestId("orcid-lookup").textContent).not.toContain("Looking up"));
  }
  async function openCard(cwid: string) {
    fireEvent.click(within(screen.getByTestId(`orcid-lookup-person-${cwid}`)).getByTestId("orcid-lookup-search"));
    await waitFor(() =>
      expect(screen.getByTestId("orcid-person-card").textContent).not.toContain("Searching ORCID…"),
    );
    return screen.getByTestId("orcid-person-card");
  }
  const tableRow = (id: string) => screen.getByTestId(`orcid-person-row-${id}`);

  it("flag off: the rows are as before, with the old sentence and no card", async () => {
    mount({ search: false });
    await lookUp("okafor");
    const line = screen.getByTestId("orcid-lookup-person-nok3006");
    expect(within(line).getByTestId("orcid-lookup-nothing").textContent).toBe(
      "Nothing to review yet. Searching ORCID for this person comes in a later step.",
    );
    expect(within(line).queryByRole("button")).toBeNull();
    expect(screen.queryByTestId("orcid-lookup-search")).toBeNull();
    expect(screen.queryByTestId("orcid-person-card")).toBeNull();
    expect(screen.queryByTestId("orcid-person-reject")).toBeNull();
    expect(asked).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("flag on: every In Scholars row can search ORCID, and keeps its own action", async () => {
    mount();
    await lookUp("okafor");
    for (const cwid of ["ano4012", "cho2077", "eok3001", "nok3006"])
      expect(
        within(screen.getByTestId(`orcid-lookup-person-${cwid}`)).getByTestId("orcid-lookup-search").textContent,
      ).toBe("Search ORCID");
    // Nothing stored: Search ORCID is the one action, and the old sentence is gone.
    const none = screen.getByTestId("orcid-lookup-person-nok3006");
    expect(within(none).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByTestId("orcid-lookup-nothing")).toBeNull();
    expect(screen.getByTestId("orcid-lookup").textContent).not.toContain("comes in a later step");
    // Something stored: "Open in …" stays beside it.
    expect(
      within(screen.getByTestId("orcid-lookup-person-cho2077")).getByTestId("orcid-lookup-open").textContent,
    ).toBe("Open in On file");
    expect(
      within(screen.getByTestId("orcid-lookup-person-eok3001")).getByTestId("orcid-lookup-open").textContent,
    ).toBe("Open in To review");
    // ORCID is asked nothing until a card is opened.
    expect(asked).toEqual([]);
    expect(screen.queryByTestId("orcid-person-card")).toBeNull();
  });

  it("the card: resolved name, title, department, monospace CWID, profile link, status", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(screen.getByTestId("orcid-lookup-person-ano4012").getAttribute("aria-current")).toBe("true");
    expect(within(el).getByRole("heading", { level: 2 }).textContent).toBe("Adaeze N. Okafor, MD");
    expect(el.textContent).toContain("Medicine");
    expect(el.textContent).toContain("Assistant Professor of Medicine");
    expect(within(el).getAllByText("ano4012")[0]!.className).toContain("font-mono");
    expect(within(el).getByRole("link", { name: /View profile/ }).getAttribute("href")).toContain(
      "adaeze-n-okafor",
    );
    expect(within(el).getByTestId("orcid-person-status").textContent).toBe("No iD on file · 1 iD ruled out");
    expect(within(el).getByTestId("orcid-person-heard").textContent).toBe(
      "5 ORCID records listed for Adaeze N. Okafor, MD",
    );
  });

  it("the table: the count is the rows, each iD is monospace with a labelled link, and what was not checked is said", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).getByTestId("orcid-person-count").textContent).toBe(
      "ORCID records that could be them · 5",
    );
    expect(within(el).getAllByTestId(/^orcid-person-row-/)).toHaveLength(5);
    expect(el.textContent).toContain(
      "Searched ORCID just now by name, with and without a Cornell affiliation.",
    );
    expect(within(el).getByTestId("orcid-person-not-checked").textContent).toMatch(
      /does not check ReCiter Identity institutions, the iD on paper bylines, other scholars with the same surname or with this iD among their candidates, records listed here but not read, or works matched only by title, by PubMed or in ReCiter's own data/,
    );
    expect(within(el).queryByTestId("orcid-person-capped")).toBeNull();

    const strong = tableRow(ID_STRONG);
    expect(within(strong).getByText(ID_STRONG).className).toContain("font-mono");
    const link = within(strong).getByRole("link", { name: `Open ORCID record ${ID_STRONG} in a new tab` });
    expect(link.getAttribute("href")).toBe(`https://orcid.org/${ID_STRONG}`);
    expect(within(strong).getByTestId("orcid-person-tier").textContent).toBe("Strong");
    expect(strong.textContent).toContain("First look");
    expect(strong.textContent).toContain("Adaeze Okafor");
    expect(strong.textContent).toContain("Agrees");
    expect(strong.textContent).toContain("Weill Cornell Medicine, 2022–");
    expect(within(strong).getByTestId("orcid-person-shared").textContent).toBe("3 of 4");

    // Another record shares three of her papers, so this one competes with it.
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rival").textContent).toBe(
      "Another record here shares 3 or more of this person’s papers: the two compete.",
    );
    expect(within(strong).queryByTestId("orcid-person-rival")).toBeNull();
    expect(tableRow(ID_THIN).textContent).toContain("None public");
    expect(within(tableRow(ID_DIFF)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(tableRow(ID_DIFF).textContent).toContain("Given name differs");
    // Ruled out for her: said, and not rated.
    expect(tableRow(ID_OUT).textContent).toContain("Ruled out for this person");
    expect(within(tableRow(ID_OUT)).queryByTestId("orcid-person-tier")).toBeNull();
  });

  it("a row opens to the facts behind it, and the shared-works count opens its list", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(screen.queryByTestId(`orcid-person-facts-${ID_STRONG}`)).toBeNull();
    fireEvent.click(within(tableRow(ID_STRONG)).getByTestId("orcid-person-shared"));
    const facts = screen.getByTestId(`orcid-person-facts-${ID_STRONG}`);
    expect(facts.textContent).toContain("Shared works · 3");
    expect(within(facts).getAllByRole("link").map((a) => a.textContent)).toEqual([
      "A study of sample 4",
      "A study of sample 2",
      "A study of sample 1",
    ]);
    expect(facts.textContent).toContain("ReCiter: accepted");
    expect(facts.textContent).toContain("ReCiter: not accepted");
    expect(facts.textContent).toContain("Also known as A. N. Okafor");
    expect(facts.textContent).toContain("Surname: same surname");
    expect(facts.textContent).toContain("University of Ibadan (education, 2009–) matches a degree: University of Ibadan");
    const toggle = within(tableRow(ID_STRONG)).getByTestId("orcid-person-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(screen.queryByTestId(`orcid-person-facts-${ID_STRONG}`)).toBeNull();

    // Who else holds it: resolved names, monospace CWIDs, and "compete".
    fireEvent.click(within(tableRow(ID_HELD)).getByTestId("orcid-person-toggle"));
    const held = screen.getByTestId(`orcid-person-facts-${ID_HELD}`);
    expect(held.textContent).toContain("On file for Chidi Okafor cho2077");
    expect(held.textContent).toContain("A candidate for Emeka Okafor eok3001");
    expect(within(held).getByText("cho2077").className).toContain("font-mono");
    expect(held.textContent).toContain("compete");
    expect(held.textContent).not.toMatch(/conflict/i);
  });

  it("a person with something stored keeps Open in … on the card", async () => {
    mount();
    await lookUp("okafor");
    // Nothing stored: no "Open in …" on the card either.
    const none = await openCard("nok3006");
    expect(within(none).getByTestId("orcid-person-status").textContent).toBe("No iD on file · not in the queue");
    expect(within(none).queryByTestId("orcid-person-open")).toBeNull();
    const el = await openCard("eok3001");
    expect(within(el).getByTestId("orcid-person-open").textContent).toBe("Open in To review");
    expect(within(el).getByTestId("orcid-person-status").textContent).toBe("1 candidate to review");
    expect(within(tableRow(ID_HELD)).getByText("In To review for this person")).toBeTruthy();
  });

  it("a capped list says how many of how many, and the rest open on demand", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) =>
        affiliated
          ? { hits: [] }
          : {
              n: 137,
              hits: [
                ...Array.from({ length: 23 }, (_, i) => hit(`0000-0000-0001-${String(i).padStart(4, "0")}`)),
                hit(ID_STRONG, "A.", "Okafor"),
                hit(ID_THIN),
              ],
            },
    };
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).getByTestId("orcid-person-count").textContent).toBe(
      "ORCID records that could be them · 25",
    );
    expect(within(el).getByTestId("orcid-person-capped").textContent).toBe(
      "Showing 25 of 137 records ORCID returned, those with a Cornell affiliation first.",
    );
    expect(within(el).getAllByTestId(/^orcid-person-row-/)).toHaveLength(25);
    // An initial-only hit is past the ten read: it shows the search result and opens on demand.
    const unread = tableRow(ID_STRONG);
    expect(unread.textContent).toContain("Not read yet");
    expect(unread.textContent).toContain("A. Okafor");
    fireEvent.click(within(unread).getByTestId("orcid-person-read"));
    await waitFor(() =>
      expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong"),
    );
    expect(screen.getByTestId(`orcid-person-facts-${ID_STRONG}`)).toBeTruthy();
    expect(within(el).getAllByTestId(/^orcid-person-row-/)).toHaveLength(25);
  });

  it("a record that could not be read says so on its row, and can be tried again", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) => ({ hits: affiliated ? [hit(ID_STRONG)] : [hit(ID_FAIL)] }),
    };
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(tableRow(ID_FAIL).textContent).toContain("Could not read this record just now");
    expect(within(tableRow(ID_FAIL)).getByTestId("orcid-person-read").textContent).toBe("Try again");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong");
  });

  it.each([
    ["times out", "timeout" as const],
    ["answers 503", 503],
  ])("ORCID %s: the card says so, the list stays, and one iD can still be checked", async (_l, failure) => {
    orcid = { ...DEFAULT_ORCID, search: () => failure };
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).getByTestId("orcid-person-failed").textContent).toContain(
      "ORCID did not answer just now, so the search by name could not run. You can still check a specific iD below.",
    );
    expect(within(el).queryByTestId("orcid-person-count")).toBeNull();
    // The rest of the page is as it was.
    expect(screen.getAllByTestId(/^orcid-lookup-person-/)).toHaveLength(4);
    expect(within(el).getByRole("heading", { level: 2 }).textContent).toBe("Adaeze N. Okafor, MD");

    fireEvent.change(within(el).getByTestId("orcid-person-check-input"), {
      target: { value: `https://orcid.org/${ID_STRONG}` },
    });
    fireEvent.click(within(el).getByTestId("orcid-person-check"));
    const checked = await screen.findByTestId("orcid-person-checked");
    expect(within(checked).getByTestId("orcid-person-tier").textContent).toBe("Strong");
    expect(within(checked).queryByTestId("orcid-person-rival")).toBeNull();
    expect(within(checked).getByTestId(`orcid-person-facts-${ID_STRONG}`)).toBeTruthy();

    // Search again: ORCID answers now.
    orcid = DEFAULT_ORCID;
    fireEvent.click(within(el).getByTestId("orcid-person-retry"));
    await waitFor(() => expect(within(el).getByTestId("orcid-person-count")).toBeTruthy());
  });

  it("a record that fails on demand keeps the name and institution the search gave", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) => ({
        hits: affiliated
          ? []
          : [
              ...Array.from({ length: 10 }, (_, i) => hit(`0000-0000-0001-${String(i).padStart(4, "0")}`)),
              hit(ID_FAIL, "A.", "Okafor", ["Example University"]),
            ],
      }),
    };
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(within(tableRow(ID_FAIL)).getByTestId("orcid-person-read"));
    await waitFor(() =>
      expect(tableRow(ID_FAIL).textContent).toContain("Could not read this record just now"),
    );
    expect(tableRow(ID_FAIL).textContent).toContain("A. Okafor");
    expect(tableRow(ID_FAIL).textContent).toContain("Example University");
    expect(tableRow(ID_FAIL).textContent).not.toContain("No public name");
    expect(within(tableRow(ID_FAIL)).getByTestId("orcid-person-read").textContent).toBe("Try again");
  });

  it("a failed check of an iD not in the list claims nothing about its name", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    fireEvent.change(within(el).getByTestId("orcid-person-check-input"), { target: { value: ID_FAIL } });
    fireEvent.click(within(el).getByTestId("orcid-person-check"));
    const checked = await screen.findByTestId("orcid-person-checked");
    expect(checked.textContent).toContain("Could not read this record just now");
    expect(checked.textContent).not.toContain("No public name");
  });

  it("two records of one person compete: neither reads above Moderate, wherever it is shown", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong");
    // A second account of hers, checked by iD.
    fireEvent.change(within(el).getByTestId("orcid-person-check-input"), { target: { value: ID_TWIN } });
    fireEvent.click(within(el).getByTestId("orcid-person-check"));
    const checked = await screen.findByTestId("orcid-person-checked");
    expect(within(checked).getByTestId("orcid-person-tier").textContent).toBe("Moderate");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Moderate");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-rival")).toBeTruthy();
    expect(el.textContent).not.toMatch(/conflict with/i);
  });

  it("a coauthor's iD checked against the person is not rated", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    fireEvent.change(within(el).getByTestId("orcid-person-check-input"), { target: { value: ID_COAUTHOR } });
    fireEvent.click(within(el).getByTestId("orcid-person-check"));
    const checked = await screen.findByTestId("orcid-person-checked");
    expect(within(checked).getByTestId("orcid-person-unrated").textContent).toContain(
      "Not rated: the name differs",
    );
    expect(within(checked).queryByTestId("orcid-person-tier")).toBeNull();
    expect(checked.textContent).toContain("Surname differs");
    // It is no rival to her own record.
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong");
  });

  it("a person held under initials: the card says ORCID was not searched, and the check box stays", async () => {
    mount();
    await lookUp("bello");
    const el = await openCard("tbe5005");
    expect(within(el).getByTestId("orcid-person-no-name").textContent).toBe(
      "ORCID was not searched by name: the names we hold for this person have no full given name with a family name. You can still check a specific iD below.",
    );
    expect(el.textContent).not.toContain("Searched ORCID just now");
    expect(el.textContent).not.toContain("ORCID returned no record");
    expect(within(el).queryByTestId("orcid-person-count")).toBeNull();
    expect(within(el).getByTestId("orcid-person-check-input")).toBeTruthy();
    expect(asked).toEqual([]);
  });

  it("check a specific iD: bare, deprecated, not found, and text that is no iD", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    const input = within(el).getByTestId("orcid-person-check-input") as HTMLInputElement;
    expect(within(el).getByLabelText("Not listed? Check a specific iD against them:")).toBe(input);
    const run = (v: string) => {
      fireEvent.change(input, { target: { value: v } });
      fireEvent.click(within(el).getByTestId("orcid-person-check"));
    };

    run("okafor");
    expect(within(el).getByTestId("orcid-person-check-error").textContent).toBe(
      "Enter an ORCID iD or an orcid.org link.",
    );
    expect(screen.queryByTestId("orcid-person-checked")).toBeNull();

    run("0000000000000405");
    const checked = await screen.findByTestId("orcid-person-checked");
    // Her verified email, but a listed record shares three of her papers: the
    // two compete, and the weekly run rates a contested email no higher.
    const emailRow = within(checked).getByTestId(`orcid-person-row-${ID_EMAIL}`);
    expect(within(emailRow).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(within(emailRow).getByTestId("orcid-person-rival")).toBeTruthy();
    expect(within(checked).getByTestId(`orcid-person-facts-${ID_EMAIL}`).textContent).toContain(
      "The record lists ano4012@med.cornell.edu, the address we hold, as verified.",
    );
    expect(input.value).toBe("");

    run(ID_DEP);
    await waitFor(() => expect(within(checked).getByTestId(`orcid-person-row-${ID_DEP}`)).toBeTruthy());
    const dep = within(checked).getByTestId(`orcid-person-row-${ID_DEP}`);
    expect(dep.textContent).toContain("Deprecated iD");
    expect(dep.textContent).toContain(`ORCID merged it into ${ID_PRIMARY}`);
    expect(within(dep).queryByTestId("orcid-person-tier")).toBeNull();

    run(ID_GONE);
    await waitFor(() => expect(within(checked).getByTestId(`orcid-person-row-${ID_GONE}`)).toBeTruthy());
    expect(within(checked).getByTestId(`orcid-person-row-${ID_GONE}`).textContent).toContain(
      "No public record under this iD",
    );

    // An iD already in the list opens there, not twice.
    run(ID_THIN);
    await waitFor(() => expect(screen.getByTestId(`orcid-person-facts-${ID_THIN}`)).toBeTruthy());
    expect(screen.getAllByTestId(`orcid-person-row-${ID_THIN}`)).toHaveLength(1);
  });

  it("the card's decisions are Confirm, Not this person and Send to the queue: no shortcut or download", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    fireEvent.click(within(tableRow(ID_STRONG)).getByTestId("orcid-person-toggle"));
    const labels = within(el).getAllByRole("button").map((b) => b.textContent ?? "");
    expect(labels).toEqual(expect.arrayContaining(["Confirm", "Send to the queue", "Not this person"]));
    expect(labels.join("|")).not.toMatch(/undo|replace|download|export/i);
    expect(el.textContent).not.toMatch(/Best match|download|export/i);
    expect(el.querySelector("kbd")).toBeNull();
    expect(writes).toEqual([]);
  });

  it("a record's decisions sit on one line under its row, each with its own label", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    const row = tableRow(ID_STRONG);
    const line = within(row).getByTestId("orcid-person-actions");
    // One wrapping line, not a stack in the last column.
    expect(line.className).toContain("flex-wrap");
    expect(line.className).not.toContain("flex-col");
    expect(line.closest("td")!.getAttribute("colspan")).toBe("6");
    expect(within(line).getAllByRole("button").map((b) => [b.textContent, b.getAttribute("aria-label")])).toEqual([
      ["Confirm", `Confirm for Adaeze N. Okafor, MD: ORCID iD ${ID_STRONG}`],
      ["Send to the queue", `Send to the queue: ORCID iD ${ID_STRONG}`],
      ["Not this person", `Not this person: ORCID iD ${ID_STRONG}`],
    ]);
    for (const id of ["orcid-person-confirm", "orcid-person-queue", "orcid-person-reject"])
      expect(within(line).getByTestId(id)).toBeTruthy();
    // The row itself keeps only its Open control in the last column.
    const first = row.querySelector("tr")!;
    expect(within(first).queryByTestId("orcid-person-confirm")).toBeNull();
    expect(within(first).getByTestId("orcid-person-toggle")).toBeTruthy();
  });

  it("another scholar a record is stored for is a link to the tab that lists them", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(within(tableRow(ID_HELD)).getByTestId("orcid-person-toggle"));
    const facts = screen.getByTestId(`orcid-person-facts-${ID_HELD}`);
    const holder = within(facts).getByTestId("orcid-person-other-cho2077");
    expect(holder.textContent).toBe("Chidi Okafor");
    expect(holder.getAttribute("aria-label")).toBe("Open Chidi Okafor in On file");
    expect(within(facts).getByText("cho2077").className).toContain("font-mono");
    const candidate = within(facts).getByTestId("orcid-person-other-eok3001");
    expect(candidate.getAttribute("aria-label")).toBe("Open Emeka Okafor in To review");
    fireEvent.click(candidate);
    expect(screen.getByTestId("orcid-queue-tab-review").getAttribute("aria-selected")).toBe("true");
    expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("eok3001");
  });

  const reject = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-reject");
  const checkId = (el: HTMLElement, id: string) => {
    fireEvent.change(within(el).getByTestId("orcid-person-check-input"), { target: { value: id } });
    fireEvent.click(within(el).getByTestId("orcid-person-check"));
    return waitFor(() => expect(tableRow(id)).toBeTruthy());
  };

  it("Not this person sends the To review card's single dismiss, and the row is ruled out and unrated", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    const button = reject(ID_THIN)!;
    expect(button.textContent).toBe("Not this person");
    expect(button.getAttribute("aria-label")).toBe(`Not this person: ORCID iD ${ID_THIN}`);
    expect(button.className).toContain("text-destructive");
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");

    fireEvent.click(button);
    await waitFor(() => expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected")).toBeTruthy());
    // Exactly what `decide` in components/edit/orcid-queue.tsx posts for one
    // "Not this person": no replace, dismissOthers, noneOfThese or shared.
    expect(writes).toEqual([
      {
        url: "/api/edit/orcid-queue/decide",
        body: { cwid: "ano4012", orcid: ID_THIN, decision: "dismiss" },
      },
    ]);
    const line = tableRow(ID_THIN);
    // The words a stored ruled-out record has (the ID_OUT row).
    expect(line.textContent).toContain("Ruled out for this person");
    expect(tableRow(ID_OUT).textContent).toContain("Ruled out for this person");
    expect(within(line).queryByTestId("orcid-person-tier")).toBeNull();
    expect(reject(ID_THIN)).toBeNull();
    expect(within(line).getByTestId("orcid-person-rejected").textContent).toBe(
      "Marked not this person. It won\u2019t be suggested again. Undo",
    );
    // The other rows are as they were, and can still be decided.
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong");
    expect((reject(ID_STRONG) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a record ruled out is no longer a rival, and Undo brings the row and the rivalry back", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    await checkId(el, ID_TWIN);
    const tier = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-tier")?.textContent;
    await waitFor(() => expect(tier(ID_STRONG)).toBe("Moderate"));
    expect(tier(ID_TWIN)).toBe("Moderate");

    // A row added by "Check a specific iD" has the button too.
    fireEvent.click(reject(ID_TWIN)!);
    await waitFor(() => expect(tier(ID_TWIN)).toBeUndefined());
    expect(tableRow(ID_TWIN).textContent).toContain("Ruled out for this person");
    expect(tier(ID_STRONG)).toBe("Strong");
    expect(within(tableRow(ID_STRONG)).queryByTestId("orcid-person-rival")).toBeNull();
    expect(dismissals.some((d) => d.orcid === ID_TWIN)).toBe(true);

    fireEvent.click(within(tableRow(ID_TWIN)).getByTestId("orcid-person-undo"));
    await waitFor(() => expect(tier(ID_TWIN)).toBe("Moderate"));
    // Exactly what the To review tab's undo posts for one dismissal.
    expect(writes[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "ano4012", dismissed: [ID_TWIN] }] },
    });
    expect(tier(ID_STRONG)).toBe("Moderate");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-rival")).toBeTruthy();
    expect(within(tableRow(ID_TWIN)).queryByTestId("orcid-person-rejected")).toBeNull();
    expect(tableRow(ID_TWIN).textContent).not.toContain("Ruled out for this person");
    expect(reject(ID_TWIN)).toBeTruthy();
    expect(dismissals.some((d) => d.orcid === ID_TWIN)).toBe(false);
  });

  /* ── Send to the queue ── */

  const send = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-queue");
  const queuedLine = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-queued");

  it("canQueue: a read, rated record with nothing stored for the pair, and nothing else", () => {
    const look = { band: "strong" as const, contested: "moderate" as const, nameAgrees: true, shared: 3 };
    expect(canQueue({ status: "read", look, here: null })).toBe(true);
    // On file, already an open candidate, or ruled out (which is never rated).
    expect(canQueue({ status: "read", look, here: "on_file" })).toBe(false);
    expect(canQueue({ status: "read", look, here: "candidate" })).toBe(false);
    expect(canQueue({ status: "read", look: null, here: "ruled_out" })).toBe(false);
    // Read and not rated: the name differs.
    expect(canQueue({ status: "read", look: null, here: null })).toBe(false);
    for (const status of ["unread", "failed", "deprecated", "not_found"] as const)
      expect(canQueue({ status, look: null, here: null })).toBe(false);
  });

  it("Send to the queue is offered only on records that were read and rated and are not stored for the person", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) =>
        affiliated
          ? { hits: [hit(ID_STRONG)] }
          : { hits: [hit(ID_THIN), hit(ID_OUT), hit(ID_COAUTHOR, "Bolanle", "Adeyemi"), hit(ID_FAIL)] },
    };
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(send(ID_STRONG)!.textContent).toBe("Send to the queue");
    expect(send(ID_STRONG)!.getAttribute("aria-label")).toBe(`Send to the queue: ORCID iD ${ID_STRONG}`);
    expect(send(ID_THIN)).toBeTruthy();
    // Ruled out for her, not rated because the name differs, and not read.
    expect(send(ID_OUT)).toBeNull();
    expect(send(ID_COAUTHOR)).toBeNull();
    expect(send(ID_FAIL)).toBeNull();

    // Already an open candidate for this person.
    orcid = DEFAULT_ORCID;
    const el = await openCard("eok3001");
    expect(tableRow(ID_HELD).textContent).toContain("In To review for this person");
    expect(send(ID_HELD)).toBeNull();
    expect(within(el).queryAllByTestId("orcid-person-queue").length).toBeGreaterThan(0);
  });

  it("Send to the queue is not offered to a viewer who may not decide", async () => {
    h.viewAs.mockResolvedValue({ viewingAs: true, writesRefused: true });
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).queryAllByTestId("orcid-person-queue")).toEqual([]);
  });

  it("Send to the queue posts the pair and no evidence; the row says it is in the queue and opens To review", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
    // The pair, and which other record on the card to test as a rival: no
    // rating and no facts. The server reads the records and rates the pair itself.
    expect(writes).toEqual([
      {
        url: "/api/edit/orcid-queue/decide",
        body: { cwid: "ano4012", orcid: ID_THIN, decision: "queue", alongside: [ID_STRONG] },
      },
    ]);
    const line = queuedLine(ID_THIN)!;
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).toBe("In the queue · added just now. Open in To review · Undo");
    expect(tableRow(ID_THIN).textContent).toContain("In To review for this person");
    // Still rated, and no longer offered.
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(send(ID_THIN)).toBeNull();
    expect(send(ID_STRONG)).toBeTruthy();
    // One line under the row, across the table, not squeezed into the last column.
    expect(line.closest("td")!.getAttribute("colspan")).toBe("6");

    // The look-up's own way into To review: the look-up closes and the list is re-read.
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-queued-open"));
    expect(screen.queryByTestId("orcid-person-card")).toBeNull();
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });

  describe("a person To review already lists, whose card it has fetched", () => {
    const listed: OrcidQueueSummary = {
      cwid: "ano4012",
      name: "Adaeze Okafor",
      surname: "okafor",
      department: "Medicine",
      candidates: [
        {
          orcid: ID_HELD,
          band: "moderate",
          shared: 0,
          worksTotal: 0,
          nameAgrees: true,
          competitor: false,
          sources: ["orcid_works"],
        },
      ],
      conflict: false,
      autoConfirmed: false,
      firstQueuedAt: null,
      lastQueuedAt: null,
      decisions: null,
    };
    const cardReads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([u]) => String(u) === "/api/edit/orcid-queue/scholar?cwid=ano4012").length;

    it("Open in To review after Send to the queue reads the list and that person's card again", async () => {
      mount({ summaries: [listed] });
      // To review opened on the person and fetched their card, once.
      await waitFor(() => expect(cardReads()).toBe(1));
      await lookUp("okafor");
      await openCard("ano4012");
      fireEvent.click(send(ID_THIN)!);
      await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
      expect(h.router.refresh).not.toHaveBeenCalled();
      fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-queued-open"));
      // In the list already, and still re-read: the pair just sent is not in it.
      expect(h.router.refresh).toHaveBeenCalledTimes(1);
      expect(h.router.replace).not.toHaveBeenCalled();
      await waitFor(() => expect(cardReads()).toBe(2));
    });

    it("closing the look-up after a write does the same; with no write, nothing is re-read", async () => {
      mount({ summaries: [listed] });
      await waitFor(() => expect(cardReads()).toBe(1));
      await lookUp("okafor");
      await openCard("ano4012");
      fireEvent.click(screen.getByTestId("orcid-lookup-close"));
      expect(h.router.refresh).not.toHaveBeenCalled();
      expect(cardReads()).toBe(1);

      await lookUp("okafor");
      await openCard("ano4012");
      fireEvent.click(send(ID_THIN)!);
      await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
      fireEvent.click(screen.getByTestId("orcid-lookup-close"));
      expect(h.router.refresh).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cardReads()).toBe(2));
    });
  });

  it("names the other records on the card that compete, for the server to check", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    await checkId(el, ID_TWIN);
    await waitFor(() =>
      expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Moderate"),
    );
    fireEvent.click(send(ID_STRONG)!);
    await waitFor(() => expect(queuedLine(ID_STRONG)).toBeTruthy());
    expect(writes[0]!.body).toEqual({
      cwid: "ano4012",
      orcid: ID_STRONG,
      decision: "queue",
      alongside: [ID_TWIN],
    });
    const c = await card("ano4012");
    expect(rivalsOf(rowsOf(c), ID_THIN)).toEqual([ID_STRONG]);
    expect(rivalsOf(rowsOf(c), ID_STRONG)).toEqual([]);
  });

  it("Undo takes the record back out of the queue, and the button returns", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-queue-undo"));
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeNull());
    expect(writes[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "ano4012", queued: [ID_THIN] }] },
    });
    expect(tableRow(ID_THIN).textContent).not.toContain("In To review for this person");
    expect(send(ID_THIN)).toBeTruthy();
    // Nothing was ruled out along the way.
    expect(dismissals).toHaveLength(1);
  });

  it("a record that was already added shows as in the queue, with no Undo of someone else's add", async () => {
    decideAnswer = () => Response.json({ ok: true, decision: "queue", already: true, band: "weak" });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
    expect(queuedLine(ID_THIN)!.textContent).toBe("In the queue · added just now. Open in To review");
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-queue-undo")).toBeNull();
  });

  it.each([
    [409, "dismissed", "This iD was ruled out for this person. Undo that first."],
    [409, "already_candidate", "This iD is already in To review for this person."],
    [409, "already_on_file", "This iD is already on file for this scholar."],
    [500, "orcid_unavailable", "ORCID did not answer just now, so nothing was added. Try again."],
    [409, "no_orcid_record", "ORCID has no current record under this iD, so nothing was added."],
  ])("a Send to the queue the server refuses (%i %s) says why on the row and marks nothing", async (status, code, text) => {
    decideAnswer = () => refusal(status, code);
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    const err = await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(text);
    expect(queuedLine(ID_THIN)).toBeNull();
    expect((send(ID_THIN) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the Undo of a Send to the queue ends with the undo window; the row stays in the queue", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await within(tableRow(ID_THIN)).findByTestId("orcid-person-queue-undo");
    act(() => void vi.advanceTimersByTime(ORCID_UNDO_WINDOW_MS));
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-queue-undo")).toBeNull();
    expect(queuedLine(ID_THIN)).toBeTruthy();
  });

  it("an Undo the server refuses leaves the record in the queue and is not offered again", async () => {
    undoAnswer = (body) =>
      Response.json({
        ok: true,
        results: [{ cwid: (body.items as Row[])[0]!.cwid, ok: false, code: "state_changed" }],
      });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-queue-undo"));
    await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error");
    expect(queuedLine(ID_THIN)).toBeTruthy();
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-queue-undo")).toBeNull();
  });

  it("a record sent to the queue and then ruled out reads as ruled out; undoing that shows the queue line again", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(send(ID_THIN)!);
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
    fireEvent.click(reject(ID_THIN)!);
    await waitFor(() => expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected")).toBeTruthy());
    expect(queuedLine(ID_THIN)).toBeNull();
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-undo"));
    await waitFor(() => expect(queuedLine(ID_THIN)).toBeTruthy());
  });

  it("the table's columns are fixed, so a row's cells changing does not move them", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    const table = within(el).getByRole("table", { name: "ORCID records that could be this person" });
    expect(table.className).toContain("table-fixed");
    const widths = () => [...table.querySelectorAll("col")].map((c) => c.className);
    const before = widths();
    expect(before).toHaveLength(6);
    // Every column but Institution has a set width: it alone takes what is left.
    expect(before.filter((w) => /^w-\[/.test(w))).toHaveLength(5);
    const heads = [...table.querySelectorAll("th")].map((t) => t.textContent);
    expect(heads[before.findIndex((w) => !w)]).toBe("Institution");
    // The set widths leave Institution more than any other column but the iD's
    // at the table's least width, and an iD stays on one line.
    const rem = before.map((w) => Number(/^w-\[([\d.]+)rem\]$/.exec(w)?.[1] ?? 0));
    const least = Number(/min-w-\[([\d.]+)rem\]/.exec(table.className)![1]);
    const institution = least - rem.reduce((a, b) => a + b, 0);
    expect(institution).toBeGreaterThanOrEqual(8);
    expect(institution).toBeGreaterThan(rem[2]!);
    expect(least).toBeLessThanOrEqual(50);
    expect(within(tableRow(ID_THIN)).getByText(ID_THIN).parentElement!.className).toContain(
      "whitespace-nowrap",
    );
    fireEvent.click(reject(ID_THIN)!);
    await waitFor(() => expect(tableRow(ID_THIN).textContent).toContain("Ruled out for this person"));
    expect(widths()).toEqual(before);
    // What the decision said is one line under the row, not in the last column.
    const said = within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected");
    expect(said.closest("td")!.getAttribute("colspan")).toBe("6");
    expect(said.className).not.toContain("max-w");
  });

  it("a refusal shows on the row, marks nothing, and the button works again", async () => {
    decideAnswer = () => refusal(409, "on_file");
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    const err = await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(
      "This iD was confirmed by the scholar or a librarian. Remove it from the scholar's own editor.",
    );
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(tableRow(ID_THIN).textContent).not.toContain("Ruled out for this person");
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-rejected")).toBeNull();
    // No other row carries the error.
    expect(screen.getAllByTestId("orcid-person-row-error")).toHaveLength(1);

    // Usable again: the next try goes through and clears the error.
    decideAnswer = DECIDE_OK;
    expect((reject(ID_THIN) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(reject(ID_THIN)!);
    await waitFor(() => expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected")).toBeTruthy());
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-row-error")).toBeNull();
    expect(writes).toHaveLength(2);
  });

  it("a network error shows on the row and changes nothing", async () => {
    decideAnswer = () => {
      throw new TypeError("Failed to fetch");
    };
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    expect((await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error")).textContent).toBe(
      "We couldn't record that. Please try again.",
    );
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-rejected")).toBeNull();
    expect((reject(ID_THIN) as HTMLButtonElement).disabled).toBe(false);
    expect(dismissals).toHaveLength(1);
  });

  it("an Undo the server refuses leaves the row ruled out, says why, and is not offered again", async () => {
    undoAnswer = (body) =>
      Response.json({
        ok: true,
        results: [{ cwid: (body.items as Row[])[0]!.cwid, ok: false, code: "undo_expired" }],
      });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    fireEvent.click(await within(tableRow(ID_THIN)).findByTestId("orcid-person-undo"));
    expect((await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error")).textContent).toBe(
      "That decision is more than 15 minutes old. Change it from the scholar's own editor.",
    );
    expect(tableRow(ID_THIN).textContent).toContain("Ruled out for this person");
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-undo")).toBeNull();
  });

  it("an Undo that failed to write keeps the offer, and the next try goes through", async () => {
    undoAnswer = (body) =>
      Response.json({
        ok: true,
        results: [{ cwid: (body.items as Row[])[0]!.cwid, ok: false, code: "write_failed" }],
      });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    fireEvent.click(await within(tableRow(ID_THIN)).findByTestId("orcid-person-undo"));
    expect((await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error")).textContent).toBe(
      "We couldn't record that. Please try again.",
    );
    expect(tableRow(ID_THIN).textContent).toContain("Ruled out for this person");

    undoAnswer = UNDO_OK;
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-undo"));
    await waitFor(() =>
      expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting"),
    );
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-row-error")).toBeNull();
    expect(reject(ID_THIN)).toBeTruthy();
  });

  it("Undo puts the row back as it was, over a read made while it was ruled out or just after", async () => {
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    await checkId(el, ID_TWIN);
    const tier = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-tier")?.textContent;
    await waitFor(() => expect(tier(ID_TWIN)).toBe("Moderate"));
    const reads = () =>
      vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes(`&orcid=${ID_TWIN}`)).length;

    fireEvent.click(reject(ID_TWIN)!);
    await waitFor(() => expect(tier(ID_TWIN)).toBeUndefined());
    // Read again while ruled out: the route answers ruled out, unrated.
    const before = reads();
    await checkId(el, ID_TWIN);
    await waitFor(() => expect(reads()).toBe(before + 1));
    await waitFor(() =>
      expect(
        (within(el).getByTestId("orcid-person-check") as HTMLButtonElement).disabled,
      ).toBe(false),
    );

    fireEvent.click(within(tableRow(ID_TWIN)).getByTestId("orcid-person-undo"));
    await waitFor(() => expect(tier(ID_TWIN)).toBe("Moderate"));
    expect(tableRow(ID_TWIN).textContent).not.toContain("Ruled out for this person");
    expect(tier(ID_STRONG)).toBe("Moderate");
    expect(reject(ID_TWIN)).toBeTruthy();

    // The replica still has the dismissal: a read right after Undo is not kept.
    dismissals.push(dismissal("ano4012", ID_TWIN));
    await checkId(el, ID_TWIN);
    await waitFor(() => expect(reads()).toBe(before + 2));
    await waitFor(() =>
      expect(
        (within(el).getByTestId("orcid-person-check") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(tier(ID_TWIN)).toBe("Moderate");
    expect(tableRow(ID_TWIN).textContent).not.toContain("Ruled out for this person");
  });

  it("the Undo offer ends with the undo window; the row stays ruled out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    await within(tableRow(ID_THIN)).findByTestId("orcid-person-undo");
    act(() => void vi.advanceTimersByTime(ORCID_UNDO_WINDOW_MS - 1000));
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-undo")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1000));
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-undo")).toBeNull();
    expect(tableRow(ID_THIN).textContent).toContain("Ruled out for this person");
  });

  it("no double submission: one write while one is in flight, on any row", async () => {
    let release!: (r: Response) => void;
    decideAnswer = () => new Promise<Response>((resolve) => (release = resolve));
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    const button = reject(ID_THIN)!;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect((reject(ID_THIN) as HTMLButtonElement).disabled).toBe(true));
    expect((reject(ID_STRONG) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(reject(ID_STRONG)!);
    expect(writes).toHaveLength(1);

    release(Response.json({ ok: true, decision: "dismiss", undid: false }));
    await waitFor(() => expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected")).toBeTruthy());
    expect(writes).toHaveLength(1);
    expect((reject(ID_STRONG) as HTMLButtonElement).disabled).toBe(false);
  });

  it("not offered for an iD on file, a record already ruled out, or an iD ORCID does not have", async () => {
    mount();
    await lookUp("okafor");
    // Already ruled out for her, from stored data.
    const el = await openCard("ano4012");
    expect(reject(ID_OUT)).toBeNull();
    expect(reject(ID_HELD)).toBeTruthy();
    await checkId(el, ID_GONE);
    expect(reject(ID_GONE)).toBeNull();
    await checkId(el, ID_DEP);
    expect(reject(ID_DEP)).toBeNull();
    // On file for him: the write would refuse, so the button is not there.
    await openCard("cho2077");
    expect(tableRow(ID_HELD).textContent).toContain("On file for this person");
    expect(reject(ID_HELD)).toBeNull();
    expect(reject(ID_THIN)).toBeTruthy();
  });

  it("not offered in a View-as session, or to a viewer who cannot write for the person", async () => {
    h.viewAs.mockResolvedValue({ viewingAs: true, writesRefused: false });
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).queryAllByTestId("orcid-person-reject")).toEqual([]);
    await checkId(el, ID_TWIN);
    expect(within(el).queryAllByTestId("orcid-person-reject")).toEqual([]);
  });

  it("a unit administrator: offered for a person they can write for, not when the write check refuses", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    mount({ scoped: true });
    await lookUp("okafor");
    await openCard("ano4012");
    expect(reject(ID_THIN)).toBeTruthy();

    h.reachOne.mockResolvedValue(null);
    const el = await openCard("eok3001");
    expect(within(el).getByTestId("orcid-person-count")).toBeTruthy();
    expect(within(el).queryAllByTestId("orcid-person-reject")).toEqual([]);
  });

  it("a card opened again shows the record ruled out from what is stored, with ORCID asked nothing more", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(reject(ID_THIN)!);
    await waitFor(() => expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-rejected")).toBeTruthy());
    const n = asked.length;

    // Another look-up drops the card and everything it held.
    await lookUp("hartmann");
    expect(screen.queryByTestId("orcid-person-card")).toBeNull();
    await lookUp("okafor");
    await openCard("ano4012");
    // The cache held ORCID's answers; the dismissal came from the database.
    expect(asked).toHaveLength(n);
    expect(tableRow(ID_THIN).textContent).toContain("Ruled out for this person");
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-tier")).toBeNull();
    expect(reject(ID_THIN)).toBeNull();
    // The Undo was this card's own: a stored ruled-out record has none.
    expect(within(tableRow(ID_THIN)).queryByTestId("orcid-person-undo")).toBeNull();
    expect(row(await card("ano4012"), ID_THIN)).toMatchObject({ here: "ruled_out", look: null });
  });

  it("a unit administrator's card never names a person outside their units", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue(ONE_DEPT);
    mount({ scoped: true });
    await lookUp("okafor");
    // Their own people only.
    expect(screen.getAllByTestId(/^orcid-lookup-person-/)).toHaveLength(2);
    const el = await openCard("ano4012");
    fireEvent.click(within(tableRow(ID_HELD)).getByTestId("orcid-person-toggle"));
    const held = screen.getByTestId(`orcid-person-facts-${ID_HELD}`);
    expect(held.textContent).toContain("A candidate for Emeka Okafor eok3001");
    expect(el.textContent).not.toContain("cho2077");
    expect(el.textContent).not.toContain("Chidi");
  });

  /* ── Confirm from the card ── */

  const confirmButton = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-confirm");
  const confirmedLine = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-confirmed");
  const ask = (id: string) => within(tableRow(id)).queryByTestId("orcid-person-confirm-ask");
  const status = () => screen.getByTestId("orcid-person-status").textContent;

  it("canConfirm: a read, rated record of a person with no iD on file, not stored or an open candidate, whose name does not differ", () => {
    const look = { band: "weak" as const, contested: "weak" as const, nameAgrees: true, shared: 0 };
    const names = (givenAgrees: boolean, surnameRule: "same" | null, given: string | null = "Adaeze") => ({
      names: { credit: null, given, family: given ? "Okafor" : null, other: [], givenAgrees, surnameRule },
      email: null,
      institutionEmail: null,
      institutions: [],
      shared: [],
      worksTotal: 0,
    });
    const agrees = names(true, "same");
    expect(canConfirm({ others: [], status: "read", look, here: null, facts: agrees }, false)).toBe(true);
    expect(canConfirm({ others: [], status: "read", look, here: "candidate", facts: agrees }, false)).toBe(true);
    // The person has an iD on file, whichever: replacing it is the compare card's.
    expect(canConfirm({ others: [], status: "read", look, here: null, facts: agrees }, true)).toBe(false);
    expect(canConfirm({ others: [], status: "read", look, here: "candidate", facts: agrees }, true)).toBe(false);
    expect(canConfirm({ others: [], status: "read", look, here: "on_file", facts: agrees }, false)).toBe(false);
    // Ruled out, or the name differs: neither is rated.
    expect(canConfirm({ others: [], status: "read", look: null, here: "ruled_out", facts: agrees }, false)).toBe(false);
    expect(canConfirm({ others: [], status: "read", look: null, here: null, facts: names(false, null) }, false)).toBe(false);
    // A stored candidate is rated even when its name differs: still not offered.
    expect(canConfirm({ others: [], status: "read", look, here: "candidate", facts: names(false, null) }, false)).toBe(false);
    // One of the two agrees, or the record has no public name: offered.
    expect(canConfirm({ others: [], status: "read", look, here: null, facts: names(false, "same") }, false)).toBe(true);
    expect(canConfirm({ others: [], status: "read", look, here: null, facts: names(false, null, null) }, false)).toBe(true);
    // On file for someone else: the server would refuse it. Their open
    // candidate, or ruled out for them, does not stand in the way.
    const other = (how: "on_file" | "candidate" | "ruled_out") => [
      { how, cwid: "cho2077", name: "Chidi Okafor", sub: null },
    ];
    expect(canConfirm({ others: other("on_file"), status: "read", look, here: null, facts: agrees }, false)).toBe(false);
    expect(canConfirm({ others: other("on_file"), status: "read", look, here: "candidate", facts: agrees }, false)).toBe(false);
    expect(canConfirm({ others: other("candidate"), status: "read", look, here: null, facts: agrees }, false)).toBe(true);
    expect(canConfirm({ others: other("ruled_out"), status: "read", look, here: null, facts: agrees }, false)).toBe(true);
    for (const status of ["unread", "failed", "deprecated", "not_found"] as const)
      expect(canConfirm({ others: [], status, look: null, here: null, facts: null }, false)).toBe(false);
  });

  it("another first name on the record: the question before Confirm says so", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(confirmButton(ID_DIFF)!);
    expect(within(ask(ID_DIFF)!).getByTestId("orcid-person-name-clash").textContent).toContain(
      "The first name differs: Amara on ORCID, Adaeze here.",
    );
    expect(writes).toEqual([]);
  });

  it("Confirm is offered on read, rated records of a person with no iD on file, and not for an iD on file for someone else", async () => {
    orcid = {
      ...DEFAULT_ORCID,
      search: (_q, affiliated) =>
        affiliated
          ? { hits: [hit(ID_STRONG)] }
          : { hits: [hit(ID_THIN), hit(ID_OUT), hit(ID_COAUTHOR, "Bolanle", "Adeyemi"), hit(ID_FAIL)] },
    };
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(confirmButton(ID_STRONG)!.textContent).toBe("Confirm");
    expect(confirmButton(ID_STRONG)!.getAttribute("aria-label")).toBe(
      `Confirm for Adaeze N. Okafor, MD: ORCID iD ${ID_STRONG}`,
    );
    expect(confirmButton(ID_THIN)).toBeTruthy();
    // Ruled out for her, not rated because the name differs, and not read.
    expect(confirmButton(ID_OUT)).toBeNull();
    expect(confirmButton(ID_COAUTHOR)).toBeNull();
    expect(confirmButton(ID_FAIL)).toBeNull();

    // An open candidate for this person, who has no iD on file, but on file
    // for another scholar: the server would refuse it, so it is not offered.
    orcid = DEFAULT_ORCID;
    await openCard("eok3001");
    expect(tableRow(ID_HELD).textContent).toContain("In To review for this person");
    expect(tableRow(ID_HELD).textContent).toContain("Also stored for someone else");
    expect(confirmButton(ID_HELD)).toBeNull();
    expect(send(ID_HELD)).toBeNull();
    expect(reject(ID_HELD)).toBeTruthy();
  });

  it("Confirm is offered on an open candidate of a person with no iD on file, when no one else holds the iD", async () => {
    h.client.current = fakeClient({ held: false });
    mount();
    await lookUp("okafor");
    await openCard("eok3001");
    expect(tableRow(ID_HELD).textContent).toContain("In To review for this person");
    expect(confirmButton(ID_HELD)).toBeTruthy();
    expect(send(ID_HELD)).toBeNull();
  });

  it("Confirm is not offered for a person with an iD on file: the reviewer sends the record to the queue", async () => {
    expect((await card("cho2077")).onFile).toBe(true);
    expect((await card("ano4012")).onFile).toBe(false);
    expect(((await (await get("cho2077", ID_THIN)).json()) as OrcidPersonCheck).onFile).toBe(true);
    mount();
    await lookUp("okafor");
    const el = await openCard("cho2077");
    expect(within(el).queryAllByTestId("orcid-person-confirm")).toEqual([]);
    // Rated records are there, and can still be sent to the queue or ruled out.
    expect(within(el).getAllByTestId("orcid-person-tier").length).toBeGreaterThan(0);
    expect(within(el).getAllByTestId("orcid-person-queue").length).toBeGreaterThan(0);
    expect(within(el).getAllByTestId("orcid-person-reject").length).toBeGreaterThan(0);
  });

  it("Confirm is not offered to a viewer who may not decide", async () => {
    h.viewAs.mockResolvedValue({ viewingAs: true, writesRefused: true });
    mount();
    await lookUp("okafor");
    const el = await openCard("ano4012");
    expect(within(el).queryAllByTestId("orcid-person-confirm")).toEqual([]);
  });

  it("a Strong first look confirms at once: the row and the header say on file, and no other row offers Confirm", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-tier").textContent).toBe("Strong");
    fireEvent.click(confirmButton(ID_STRONG)!);
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeTruthy());
    // No question was asked, and one write went: the pair and no evidence.
    expect(writes).toEqual([
      {
        url: "/api/edit/orcid-queue/decide",
        body: { cwid: "ano4012", orcid: ID_STRONG, decision: "queue_confirm" },
      },
    ]);
    const line = confirmedLine(ID_STRONG)!;
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).toBe("On file · confirmed just now. Undo");
    expect(line.closest("td")!.getAttribute("colspan")).toBe("6");
    expect(tableRow(ID_STRONG).textContent).toContain("On file for this person");
    expect(status()).toBe("iD on file · confirmed just now");
    // The person has an iD on file now: no Confirm anywhere, and no decision on that row.
    expect(screen.queryAllByTestId("orcid-person-confirm")).toEqual([]);
    expect(reject(ID_STRONG)).toBeNull();
    expect(send(ID_STRONG)).toBeNull();
    // Not this person stays where it was offered.
    expect(reject(ID_THIN)).toBeTruthy();
    expect(reject(ID_DIFF)).toBeTruthy();
    for (const el of within(tableRow(ID_STRONG)).getAllByText(ID_STRONG))
      expect(el.className).toContain("font-mono");
  });

  it("a first look that is not Strong asks once on the row, naming the person and the rating; Cancel writes nothing", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    expect(within(tableRow(ID_THIN)).getByTestId("orcid-person-tier").textContent).toBe("Conflicting");
    const dialog = vi.spyOn(window, "confirm");
    fireEvent.click(confirmButton(ID_THIN)!);
    expect(ask(ID_THIN)!.textContent).toBe(
      "Confirm this iD for Adaeze N. Okafor, MD? The first look rates it Conflicting. Confirm Cancel",
    );
    // On the row, across the table: not a browser dialog, and nothing sent yet.
    expect(ask(ID_THIN)!.closest("td")!.getAttribute("colspan")).toBe("6");
    expect(dialog).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(ask(ID_STRONG)).toBeNull();

    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-cancel"));
    expect(ask(ID_THIN)).toBeNull();
    expect(writes).toEqual([]);
    expect(confirmedLine(ID_THIN)).toBeNull();
    expect((confirmButton(ID_THIN) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(confirmButton(ID_THIN)!);
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-yes"));
    await waitFor(() => expect(confirmedLine(ID_THIN)).toBeTruthy());
    // The other record that competes is named for the server to check, as for a send.
    expect(writes).toEqual([
      {
        url: "/api/edit/orcid-queue/decide",
        body: { cwid: "ano4012", orcid: ID_THIN, decision: "queue_confirm", alongside: [ID_STRONG] },
      },
    ]);
    expect(ask(ID_THIN)).toBeNull();
  });

  it("the question takes the focus and is named by its own words; Escape or Cancel gives the focus back to the row's Confirm", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    confirmButton(ID_THIN)!.focus();
    fireEvent.click(confirmButton(ID_THIN)!);
    const q = ask(ID_THIN)!;
    await waitFor(() => expect(document.activeElement).toBe(q));
    expect(q.getAttribute("role")).toBe("group");
    expect(document.getElementById(q.getAttribute("aria-labelledby")!)!.textContent).toBe(
      "Confirm this iD for Adaeze N. Okafor, MD? The first look rates it Conflicting.",
    );
    fireEvent.keyDown(q, { key: "Escape" });
    expect(ask(ID_THIN)).toBeNull();
    expect(writes).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(confirmButton(ID_THIN)));

    // Escape from a button inside the question, and Cancel, do the same.
    fireEvent.click(confirmButton(ID_THIN)!);
    fireEvent.keyDown(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-yes"), { key: "Escape" });
    expect(ask(ID_THIN)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(confirmButton(ID_THIN)));
    fireEvent.click(confirmButton(ID_THIN)!);
    await waitFor(() => expect(document.activeElement).toBe(ask(ID_THIN)));
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-cancel"));
    await waitFor(() => expect(document.activeElement).toBe(confirmButton(ID_THIN)));
    expect(writes).toEqual([]);
  });

  it("after the question's Confirm the focus lands on the row's Undo, or back on Confirm when the write is refused", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    decideAnswer = () => Response.json({ error: "held_by_other" }, { status: 409 });
    fireEvent.click(confirmButton(ID_THIN)!);
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-yes"));
    await within(tableRow(ID_THIN)).findByTestId("orcid-person-row-error");
    await waitFor(() => expect(document.activeElement).toBe(confirmButton(ID_THIN)));
    expect(ask(ID_THIN)).toBeNull();

    decideAnswer = DECIDE_OK;
    fireEvent.click(confirmButton(ID_THIN)!);
    fireEvent.click(within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-yes"));
    await waitFor(() => expect(confirmedLine(ID_THIN)).toBeTruthy());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(tableRow(ID_THIN)).getByTestId("orcid-person-confirm-undo"),
      ),
    );
  });

  it("after a confirm the header drops the stale action, and the look-up list is read again", async () => {
    h.client.current = fakeClient({ held: false });
    mount();
    await lookUp("okafor");
    const el = await openCard("eok3001");
    expect(within(el).getByTestId("orcid-person-open").textContent).toBe("Open in To review");
    const lists = () =>
      vi.mocked(fetch).mock.calls.filter(([u]) => String(u).startsWith("/api/edit/orcid-queue/lookup?q=")).length;
    const before = lists();
    fireEvent.click(confirmButton(ID_HELD)!);
    fireEvent.click(await within(tableRow(ID_HELD)).findByTestId("orcid-person-confirm-yes"));
    await waitFor(() => expect(confirmedLine(ID_HELD)).toBeTruthy());
    expect(status()).toBe("iD on file · confirmed just now");
    // Not in the queue any more: no way into To review from the header.
    expect(within(el).queryByTestId("orcid-person-open")).toBeNull();
    await waitFor(() => expect(lists()).toBe(before + 1));
    // The card stays up while the list is read again.
    expect(screen.getByTestId("orcid-person-card")).toBe(el);
  });

  it("the ruled-out chip may wrap inside the Evidence column", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    const chip = within(tableRow(ID_OUT)).getByTestId("orcid-person-ruled-out");
    expect(chip.textContent).toBe("Ruled out for this person");
    expect(chip.className).toContain("whitespace-normal");
    expect(chip.className).not.toContain("whitespace-nowrap");
  });

  it("Undo of a confirm that added the pair takes the iD off file and the pair out of the queue, in one call", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(confirmButton(ID_STRONG)!);
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeTruthy());
    fireEvent.click(within(tableRow(ID_STRONG)).getByTestId("orcid-person-confirm-undo"));
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeNull());
    expect(writes[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "ano4012", confirmed: ID_STRONG, queued: [ID_STRONG] }] },
    });
    expect(writes).toHaveLength(2);
    // The card is as it was before the click.
    expect(status()).toBe("No iD on file · 1 iD ruled out");
    expect(tableRow(ID_STRONG).textContent).not.toContain("On file for this person");
    expect(tableRow(ID_STRONG).textContent).not.toContain("In To review for this person");
    expect(confirmButton(ID_STRONG)).toBeTruthy();
    expect(confirmButton(ID_THIN)).toBeTruthy();
    expect(send(ID_STRONG)).toBeTruthy();
    expect(reject(ID_STRONG)).toBeTruthy();
    expect(dismissals).toHaveLength(1);
  });

  it("Undo of a confirm of a pair that was already a candidate reverses only the confirm", async () => {
    decideAnswer = () => Response.json({ ok: true, decision: "queue_confirm", queued: false });
    h.client.current = fakeClient({ held: false });
    mount();
    await lookUp("okafor");
    await openCard("eok3001");
    fireEvent.click(confirmButton(ID_HELD)!);
    fireEvent.click(await within(tableRow(ID_HELD)).findByTestId("orcid-person-confirm-yes"));
    await waitFor(() => expect(confirmedLine(ID_HELD)).toBeTruthy());
    expect(tableRow(ID_HELD).textContent).toContain("On file for this person");
    fireEvent.click(within(tableRow(ID_HELD)).getByTestId("orcid-person-confirm-undo"));
    await waitFor(() => expect(confirmedLine(ID_HELD)).toBeNull());
    expect(writes[1]).toEqual({
      url: "/api/edit/orcid-queue/undo",
      body: { items: [{ cwid: "eok3001", confirmed: ID_HELD }] },
    });
    // Still the open candidate it was.
    expect(tableRow(ID_HELD).textContent).toContain("In To review for this person");
    expect(confirmButton(ID_HELD)).toBeTruthy();
  });

  it("the Undo of a confirm ends with the undo window; the iD stays on file", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(confirmButton(ID_STRONG)!);
    await within(tableRow(ID_STRONG)).findByTestId("orcid-person-confirm-undo");
    act(() => void vi.advanceTimersByTime(ORCID_UNDO_WINDOW_MS - 1000));
    expect(within(tableRow(ID_STRONG)).getByTestId("orcid-person-confirm-undo")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1000));
    expect(within(tableRow(ID_STRONG)).queryByTestId("orcid-person-confirm-undo")).toBeNull();
    expect(confirmedLine(ID_STRONG)!.textContent).toBe("On file · confirmed just now.");
    expect(writes).toHaveLength(1);
  });

  it("an Undo of a confirm that the server refuses leaves the iD on file and is not offered again", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(confirmButton(ID_STRONG)!);
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeTruthy());
    undoAnswer = (body) =>
      Response.json({
        ok: true,
        results: (body.items as Row[]).map((i) => ({ cwid: i.cwid, ok: false, code: "state_changed" })),
      });
    fireEvent.click(within(tableRow(ID_STRONG)).getByTestId("orcid-person-confirm-undo"));
    await within(tableRow(ID_STRONG)).findByTestId("orcid-person-row-error");
    expect(confirmedLine(ID_STRONG)!.textContent).toBe("On file · confirmed just now.");
    expect(status()).toBe("iD on file · confirmed just now");
    expect(screen.queryAllByTestId("orcid-person-confirm")).toEqual([]);
  });

  it("a confirm the server refuses shows on the row, confirms nothing, and can be tried again", async () => {
    decideAnswer = () => refusal(409, "on_file_differs");
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    fireEvent.click(confirmButton(ID_STRONG)!);
    const err = await within(tableRow(ID_STRONG)).findByTestId("orcid-person-row-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toBe(
      "This person now has a different iD on file. Send this one to the queue and decide it in To review.",
    );
    expect(confirmedLine(ID_STRONG)).toBeNull();
    expect(status()).toBe("No iD on file · 1 iD ruled out");
    expect(tableRow(ID_STRONG).textContent).not.toContain("On file for this person");
    decideAnswer = DECIDE_OK;
    fireEvent.click(confirmButton(ID_STRONG)!);
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeTruthy());
    expect(within(tableRow(ID_STRONG)).queryByTestId("orcid-person-row-error")).toBeNull();
  });

  it("no double confirm: one write while one is in flight, on any row", async () => {
    let release!: (r: Response) => void;
    decideAnswer = () => new Promise<Response>((resolve) => (release = resolve));
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    const button = confirmButton(ID_STRONG)!;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect((confirmButton(ID_STRONG) as HTMLButtonElement).disabled).toBe(true));
    // Every other decision on the card waits too, and a second step cannot be reached.
    expect((confirmButton(ID_THIN) as HTMLButtonElement).disabled).toBe(true);
    expect((reject(ID_THIN) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirmButton(ID_THIN)!);
    expect(ask(ID_THIN)).toBeNull();
    expect(writes).toHaveLength(1);

    release(Response.json({ ok: true, decision: "queue_confirm", queued: true }));
    await waitFor(() => expect(confirmedLine(ID_STRONG)).toBeTruthy());
    expect(writes).toHaveLength(1);
  });

  it("another look-up closes the card", async () => {
    mount();
    await lookUp("okafor");
    await openCard("ano4012");
    await lookUp("hartmann");
    expect(screen.queryByTestId("orcid-person-card")).toBeNull();
  });
});
