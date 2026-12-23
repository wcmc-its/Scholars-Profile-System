/**
 * @vitest-environment jsdom
 *
 * "Send to the queue" from the look-up's person card: `POST
 * /api/edit/orcid-queue/decide` with decision `queue`, and its Undo (`POST
 * /api/edit/orcid-queue/undo` with `queued`). The real routes, the real
 * first-look loader and the real writers, over an in-memory database whose
 * transaction rolls back on a throw. ORCID is a stubbed `fetch`.
 *
 * Load-bearing: the evidence stored is the server's own first look, whatever the
 * browser sends; every refusal writes nothing; a repeat writes nothing; the
 * pair is on To review at once, with its source and the first-look line; Undo
 * removes what the add wrote and nothing a weekly run or another source wrote.
 *
 * "Confirm" from the card (decision `queue_confirm`): the send and the To
 * review confirm in one transaction, all or nothing, and its Undo.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ID = "0000-0000-0000-0044";
const ID_TWIN = "0000-0000-0000-0116";
const ID_THIN = "0000-0000-0000-0255";
const ID_FAIL = "0000-0000-0000-0335";
const ID_DEP = "0000-0000-0000-0474";
const ID_PRIMARY = "0000-0000-0000-0589";
const ID_GONE = "0000-0000-0000-0626";
const ID_COAUTHOR = "0000-0000-0000-079X";
const ID_EMAIL = "0000-0000-0000-0861";

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  readEditRequest: vi.fn(),
  appendAuditRow: vi.fn(),
  reachOne: vi.fn(),
  reachMany: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn() },
  store: { current: null as unknown },
  transaction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    get read() {
      return h.store.current;
    },
    // Writes exist only inside a transaction: one made outside it would throw.
    write: { $transaction: h.transaction },
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: h.appendAuditRow }));
vi.mock("@/lib/edit/unit-scholar-authz", () => ({
  resolveEditableUnitViaUnitAdmin: h.reachOne,
  scholarsEditableViaUnitAdmin: h.reachMany,
}));
vi.mock("@/lib/edit/revalidation", () => ({ reflectOverviewEdit: vi.fn() }));

import { POST as decide } from "@/app/api/edit/orcid-queue/decide/route";
import { POST as undo } from "@/app/api/edit/orcid-queue/undo/route";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import { clearOrcidSearchCaches } from "@/lib/edit/orcid-lookup-search.server";
import {
  EMPTY_ORCID_QUEUE_FILTER,
  ORCID_FIRST_LOOK_QUEUE_NOTE,
  ORCID_SOURCE_LABEL,
  ORCID_UNDO_WINDOW_MS,
} from "@/lib/edit/orcid-queue";
import {
  loadOrcidQueue,
  loadOrcidQueueCard,
  loadQueueState,
  ORCID_QUEUE_ALL,
} from "@/lib/edit/orcid-queue.server";

/* ── An in-memory database ── */

const same = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (k === "AND") return (cond as Row[]).every((w) => matches(row, w));
    if (k === "OR") return (cond as Row[]).some((w) => matches(row, w));
    const v = row[k] ?? null;
    if (cond === null || typeof cond !== "object" || cond instanceof Date) return same(v, cond);
    const c = cond as { in?: unknown[]; not?: unknown; startsWith?: string };
    if (c.in) return c.in.some((x) => same(v, x));
    if (c.startsWith !== undefined) return typeof v === "string" && v.startsWith(c.startsWith);
    if ("not" in c) return !same(v, c.not);
    throw new Error(`fake database: unsupported condition on ${k}`);
  });
}
/** `{ cwid_orcid: { cwid, orcid } }` → `{ cwid, orcid }`. */
const unique = (where: Row): Row => {
  const [only] = Object.values(where);
  return Object.keys(where).length === 1 && only && typeof only === "object" && !(only instanceof Date)
    ? (only as Row)
    : where;
};
function table(rows: Row[], key: string[]) {
  const t = {
    rows,
    // Copies, as a database hands back: a later write does not change a row already read.
    findMany: async (a?: { where?: Row }) =>
      t.rows.filter((r) => matches(r, a?.where)).map((r) => ({ ...r })),
    findUnique: async (a: { where: Row }) => {
      const hit = t.rows.find((r) => matches(r, unique(a.where)));
      return hit ? { ...hit } : null;
    },
    count: async (a?: { where?: Row }) => t.rows.filter((r) => matches(r, a?.where)).length,
    upsert: async (a: { where: Row; create: Row; update: Row }) => {
      const hit = t.rows.find((r) => matches(r, unique(a.where)));
      if (hit) Object.assign(hit, a.update);
      else t.rows.push({ ...a.create });
    },
    createMany: async (a: { data: Row[]; skipDuplicates?: boolean }) => {
      let count = 0;
      for (const d of a.data) {
        const dup = t.rows.some((r) => key.every((k) => same(r[k], d[k])));
        if (dup && !a.skipDuplicates) throw new Error("duplicate key");
        if (!dup) {
          t.rows.push({ ...d });
          count++;
        }
      }
      return { count };
    },
    deleteMany: async (a?: { where?: Row }) => {
      const before = t.rows.length;
      t.rows = t.rows.filter((r) => !matches(r, a?.where));
      return { count: before - t.rows.length };
    },
    updateMany: async (a: { where?: Row; data: Row }) => {
      const hits = t.rows.filter((r) => matches(r, a.where));
      for (const r of hits) Object.assign(r, a.data);
      return { count: hits.length };
    },
  };
  return t;
}

const scholar = (cwid: string, name: string, extra: Row = {}): Row => ({
  cwid,
  slug: name.toLowerCase().replace(/[^a-z]+/g, "-"),
  preferredName: name,
  fullName: name,
  postnominal: null,
  roleCategory: "full_time_faculty",
  primaryTitle: null,
  primaryDepartment: "Medicine",
  campus: "wcm",
  status: "active",
  deletedAt: null,
  email: null,
  orcid: null,
  orcidConfirmMethod: null,
  orcidConfirmedAt: null,
  orcidConfirmedBy: null,
  ...extra,
});

const MY_PMIDS = ["31000001", "31000002", "31000003", "31000004"];

function database() {
  return {
    scholar: table(
      [
        scholar("ano4012", "Adaeze Okafor", { email: "ano4012@med.cornell.edu" }),
        scholar("lha0001", "Lena K. Hartmann", { primaryDepartment: "Library" }),
        scholar("ua00001", "Tomas Reyes"),
        // Left WCM: not in the queue's population.
        scholar("old9009", "Adaeze Okafor", { status: "inactive" }),
      ],
      ["cwid"],
    ),
    orcidCandidate: table([], ["cwid", "orcid", "source"]),
    orcidCandidateEvidence: table([], ["cwid", "orcid"]),
    orcidPairSeen: table([], ["cwid", "orcid"]),
    division: table([], ["code"]),
    divisionMembership: table([], ["cwid", "divisionCode"]),
    centerMembership: table([], ["cwid", "centerCode"]),
    orcidDismissal: table([], ["cwid", "orcid"]),
    scholarIdentityLink: table([], ["cwid", "netid"]),
    personOrcid: table([], ["cwid"]),
    education: table([{ cwid: "ano4012", institution: "University of Ibadan" }], ["cwid"]),
    profileAppointment: table([], ["cwid"]),
    publicationAuthor: table(
      MY_PMIDS.map((pmid) => ({
        cwid: "ano4012",
        pmid,
        isConfirmed: true,
        publication: { doi: `10.5555/paper.${pmid}` },
      })),
      ["cwid", "pmid"],
    ),
    publication: table(
      MY_PMIDS.map((pmid, i) => ({
        pmid,
        doi: `10.5555/paper.${pmid}`,
        title: `A study of sample ${i + 1}`,
        year: 2020 + i,
        journal: "Journal of Examples",
      })),
      ["pmid"],
    ),
  };
}
type Db = ReturnType<typeof database>;
const store = () => h.store.current as Db;
const WRITTEN = ["orcidCandidate", "orcidCandidateEvidence", "orcidPairSeen", "orcidDismissal"] as const;
/** Every row of the tables a queue write can touch, and each scholar's iD on
 *  file with how, when and by whom it was confirmed. */
const snapshot = () =>
  JSON.stringify([
    ...WRITTEN.map((t) => store()[t].rows),
    store().scholar.rows.map((s) => [
      s.cwid,
      s.orcid,
      s.orcidConfirmMethod,
      s.orcidConfirmedAt,
      s.orcidConfirmedBy,
    ]),
  ]);

/* ── ORCID, stubbed ── */

const work = (pmid: string, title: string, year = "2021") => {
  const ids = {
    "external-id": [
      {
        "external-id-type": "pmid",
        "external-id-value": pmid,
        "external-id-normalized": null,
        "external-id-relationship": "self",
      },
    ],
  };
  return {
    "external-ids": ids,
    "work-summary": [
      {
        "external-ids": ids,
        title: { title: { value: title } },
        type: "journal-article",
        "publication-date": { year: { value: year } },
      },
    ],
  };
};
function record(r: {
  given: string;
  family: string;
  emails?: Array<{ email: string; verified: boolean }>;
  employer?: string;
  school?: string;
  works?: Array<ReturnType<typeof work>>;
}) {
  const group = (kind: string, name: string | undefined) =>
    name
      ? [
          {
            summaries: [
              {
                [`${kind}-summary`]: {
                  organization: { name, "disambiguated-organization": null },
                  "start-date": { year: { value: "2019" } },
                  "end-date": null,
                },
              },
            ],
          },
        ]
      : [];
  return {
    person: {
      name: {
        "given-names": { value: r.given },
        "family-name": { value: r.family },
        "credit-name": null,
      },
      "other-names": { "other-name": [] },
      emails: { email: r.emails ?? [] },
    },
    "activities-summary": {
      "last-modified-date": null,
      employments: { "affiliation-group": group("employment", r.employer) },
      educations: { "affiliation-group": group("education", r.school) },
      works: { "last-modified-date": null, group: r.works ?? [] },
    },
  };
}
const THREE = MY_PMIDS.slice(0, 3).map((p, i) => work(p, `A study of sample ${i + 1}`));
const RECORDS: Record<string, ReturnType<typeof record>> = {
  // WCM, a degree that matches ours, three of her papers and two that are not hers.
  [ID]: record({
    given: "Adaeze",
    family: "Okafor",
    employer: "Weill Cornell Medicine",
    school: "University of Ibadan",
    works: [
      ...THREE,
      work("39999998", "Someone else's paper, newer", "2024"),
      work("39999999", "Someone else's paper, older", "2018"),
    ],
  }),
  // A second account of hers: WCM, and three of her papers.
  [ID_TWIN]: record({
    given: "Adaeze",
    family: "Okafor",
    employer: "Weill Cornell Medicine",
    works: THREE,
  }),
  // The name agrees and nothing else is public.
  [ID_THIN]: record({ given: "Adaeze", family: "Okafor" }),
  // A coauthor: three of her papers, and a name that shares nothing with hers.
  [ID_COAUTHOR]: record({ given: "Bolanle", family: "Adeyemi", works: THREE }),
  [ID_EMAIL]: record({
    given: "Adaeze",
    family: "Okafor",
    emails: [{ email: "ano4012@med.cornell.edu", verified: true }],
  }),
};
let asked: string[] = [];
let cards: Record<string, unknown> = {};
function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://pub.orcid.org/")) {
        asked.push(url);
        const id = url.split("/").at(-2)!;
        if (id === ID_DEP)
          return new Response(`This account is deprecated. Please refer to account: ${ID_PRIMARY}`, {
            status: 301,
            headers: { location: `https://pub.orcid.org/v3.0/${ID_PRIMARY}/record` },
          });
        if (id === ID_FAIL) return new Response("upstream", { status: 503 });
        const r = RECORDS[id];
        return r ? Response.json(r) : new Response("not found", { status: 404 });
      }
      // The queue page reading one scholar's card.
      const cwid = new URL(url, "http://x").searchParams.get("cwid") ?? "";
      return cards[cwid] ? Response.json(cards[cwid]) : new Response(null, { status: 404 });
    }),
  );
}

/* ── Requests ── */

const LIBRARIAN = { cwid: "lha0001", isSuperuser: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };
const NOW = new Date("2026-12-06T15:00:00.000Z");

function req(body: Row, session = LIBRARIAN, impersonatedCwid: string | null = null) {
  h.readEditRequest.mockResolvedValue({
    ok: true,
    ctx: { session, realCwid: session.cwid, impersonatedCwid, body, requestId: "req-1" },
  });
  return new Request("http://x/api/edit/orcid-queue", { method: "POST" }) as never;
}
const queue = (orcid = ID, extra: Row = {}, session = LIBRARIAN) =>
  decide(req({ cwid: "ano4012", orcid, decision: "queue", ...extra }, session));
const unqueue = (orcid = ID, session = LIBRARIAN) =>
  undo(req({ items: [{ cwid: "ano4012", queued: [orcid] }] }, session));
const audits = () =>
  h.appendAuditRow.mock.calls.map((c) => c[1] as { action: string; afterValues: Row; actorCwid: string });
const evidence = (orcid = ID) =>
  store().orcidCandidateEvidence.rows.find((r) => r.cwid === "ano4012" && r.orcid === orcid) as
    | (Row & { evidenceDetail: Row })
    | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const f of ["ORCID_LIBRARIAN_QUEUE", "ORCID_IDS_TABS", "ORCID_LOOKUP", "ORCID_LOOKUP_SEARCH"])
    vi.stubEnv(f, "on");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.store.current = database();
  // One transaction: every table it touched is put back when it throws.
  h.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => {
    const tables = [...WRITTEN, "scholar"] as const;
    const before = tables.map((t) => store()[t].rows.map((r) => ({ ...r })));
    try {
      return await fn(store());
    } catch (err) {
      tables.forEach((t, i) => (store()[t].rows = before[i]!));
      throw err;
    }
  });
  h.reachOne.mockImplementation(async (_actor: string, cwid: string) =>
    cwid === "ano4012" ? { kind: "department", code: "MED", role: "owner" } : null,
  );
  h.reachMany.mockImplementation(
    async (_actor: string, cwids: readonly string[]) => new Set(cwids.filter((c) => c === "ano4012")),
  );
  asked = [];
  cards = {};
  clearOrcidSearchCaches();
  stubFetch();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Send to the queue: gates", () => {
  it("404 with the queue flag off, before the request is read", async () => {
    vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "off");
    expect((await queue()).status).toBe(404);
    expect(h.readEditRequest).not.toHaveBeenCalled();
  });

  it.each(["ORCID_IDS_TABS", "ORCID_LOOKUP", "ORCID_LOOKUP_SEARCH"])(
    "404 with %s off: nothing read from ORCID, nothing written",
    async (flag) => {
      vi.stubEnv(flag, "off");
      const before = snapshot();
      expect((await queue()).status).toBe(404);
      expect(asked).toEqual([]);
      expect(h.transaction).not.toHaveBeenCalled();
      expect(snapshot()).toBe(before);
    },
  );

  it("the look-up's flags gate only this decision: a dismiss still goes through with them off", async () => {
    vi.stubEnv("ORCID_LOOKUP_SEARCH", "off");
    const res = await decide(req({ cwid: "ano4012", orcid: ID, decision: "dismiss" }));
    expect(res.status).toBe(200);
  });

  it("401 from the shared preamble is passed on, with nothing written", async () => {
    h.readEditRequest.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    const res = await decide(new Request("http://x", { method: "POST" }) as never);
    expect(res.status).toBe(401);
    expect(asked).toEqual([]);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("403 under View as, whoever is viewed as", async () => {
    const before = snapshot();
    const res = await decide(
      req({ cwid: "ano4012", orcid: ID, decision: "queue" }, LIBRARIAN, "ano4012"),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("impersonation_refused");
    expect(asked).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it("403 for a unit administrator whose units do not cover the person", async () => {
    h.reachOne.mockResolvedValue(null);
    const before = snapshot();
    const res = await queue(ID, {}, UNIT_ADMIN);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("not_in_scope");
    expect(asked).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it("400 for an iD that is not one, a decision option that is not this decision's, or a bad rival list", async () => {
    for (const body of [
      { orcid: "0000-0000-0000-0045" },
      { replace: true },
      { dismissOthers: [ID_THIN] },
      { noneOfThese: true },
      { retireOthers: true },
      { shared: { cwid: "lha0001", belongs: true } },
      { alongside: "all" },
      { alongside: ["not an iD"] },
      { alongside: Array.from({ length: 26 }, () => ID_THIN) },
    ]) {
      const res = await queue(ID, body);
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
    }
    expect(asked).toEqual([]);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("404 for a person outside the queue's population, with ORCID not asked", async () => {
    const res = await decide(req({ cwid: "old9009", orcid: ID, decision: "queue" }));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("scholar_not_found");
    expect(asked).toEqual([]);
  });
});

describe("Send to the queue: refusals write nothing", () => {
  const refused = async (orcid: string, status: number, code: string) => {
    const before = snapshot();
    const res = await queue(orcid);
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(snapshot()).toBe(before);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  };

  it("409 already_on_file when the iD is on file for the person", async () => {
    store().scholar.rows.find((s) => s.cwid === "ano4012")!.orcid = ID;
    await refused(ID, 409, "already_on_file");
  });

  it("409 dismissed when the iD was ruled out for the person: that is undone first", async () => {
    store().orcidDismissal.rows.push({
      cwid: "ano4012",
      orcid: ID,
      dismissedBy: "lha0001",
      dismissedAt: NOW,
      reason: "not_this_person",
    });
    await refused(ID, 409, "dismissed");
  });

  it("409 already_candidate when the weekly run already lists the pair", async () => {
    store().orcidCandidate.rows.push({ cwid: "ano4012", orcid: ID, source: "orcid_works" });
    store().orcidCandidateEvidence.rows.push({
      cwid: "ano4012",
      orcid: ID,
      band: "moderate",
      onFile: false,
      evidenceDetail: { names: {}, institutions: [], shared: [] },
    });
    await refused(ID, 409, "already_candidate");
  });

  it("500 orcid_unavailable when ORCID does not answer for the record (never 503)", async () => {
    await refused(ID_FAIL, 500, "orcid_unavailable");
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("409 no_orcid_record for a deprecated iD and for one with no public record", async () => {
    await refused(ID_DEP, 409, "no_orcid_record");
    await refused(ID_GONE, 409, "no_orcid_record");
  });

  it("409 name_differs for a record the weekly run would give no row", async () => {
    await refused(ID_COAUTHOR, 409, "name_differs");
  });

  it("a failed audit write rolls the whole add back", async () => {
    h.appendAuditRow.mockRejectedValueOnce(new Error("audit insert failed"));
    const before = snapshot();
    const res = await queue();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("write_failed");
    expect(snapshot()).toBe(before);
  });
});

describe("Send to the queue: the write", () => {
  it("one transaction: the candidate row, the first-look evidence row, the first-seen row, one audit row", async () => {
    const res = await queue();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, decision: "queue", already: false, band: "strong" });
    expect(h.transaction).toHaveBeenCalledTimes(1);

    expect(store().orcidCandidate.rows).toEqual([
      // Who and when: what the Undo checks.
      { cwid: "ano4012", orcid: ID, source: "librarian_lookup", sourceDetail: "lha0001", syncedAt: NOW },
    ]);
    expect(store().orcidPairSeen.rows).toEqual([{ cwid: "ano4012", orcid: ID, firstQueuedAt: NOW }]);
    expect(store().orcidCandidateEvidence.rows).toHaveLength(1);
    expect(evidence()).toMatchObject({
      cwid: "ano4012",
      orcid: ID,
      band: "strong",
      instMatch: true,
      historyMatch: true,
      emailVerified: false,
      nameAgrees: true,
      shared: 3,
      competitor: false,
      competitorCwids: [],
      competitorOrcids: [],
      worksTotal: 5,
      newWorks: 2,
      recordModifiedAt: null,
      computedAt: NOW,
      onFile: false,
    });
    // The newest works that are not hers; ReCiter was not read for them.
    expect(evidence()!.newWorksSample).toEqual([
      expect.objectContaining({ pmid: "39999998", year: 2024, status: null }),
      expect.objectContaining({ pmid: "39999999", year: 2018, status: null }),
    ]);
    // The shape the queue card reads, with its sources and the first-look marker.
    expect(evidence()!.evidenceDetail).toEqual({
      names: {
        orcid: { credit: null, given: "Adaeze", family: "Okafor", other: [] },
        givenAgrees: true,
        surnameRule: "same",
      },
      institutions: [
        expect.objectContaining({ ours: { name: "Weill Cornell Medicine", source: "wcm" } }),
        expect.objectContaining({ ours: { name: "University of Ibadan", source: "education" } }),
      ],
      affiliations: {
        total: 2,
        entries: [
          expect.objectContaining({ name: "University of Ibadan", kind: "education" }),
          expect.objectContaining({ name: "Weill Cornell Medicine", kind: "employment" }),
        ],
      },
      institutionEmail: null,
      email: null,
      shared: ["31000003", "31000002", "31000001"].map((pmid) => ({
        pmid,
        doi: `10.5555/paper.${pmid}`,
        title: expect.stringContaining("A study of sample"),
        year: expect.any(Number),
        journal: "Journal of Examples",
      })),
      worksDropped: 0,
      competitors: { cwids: [], orcids: [] },
      sources: ["librarian_lookup"],
      nameOnly: false,
      firstLook: true,
    });
    // scholar.orcid is not touched.
    expect(store().scholar.rows.find((s) => s.cwid === "ano4012")!.orcid).toBeNull();

    expect(audits()).toEqual([
      expect.objectContaining({
        actorCwid: "lha0001",
        impersonatedCwid: null,
        targetEntityType: "scholar",
        targetEntityId: "ano4012",
        action: "orcid_librarian_queue_add",
        fieldsChanged: null,
        beforeValues: { orcid: null, method: null },
        afterValues: {
          orcid: null,
          queued: ID,
          source: "librarian_lookup",
          band: "strong",
          first_look: true,
          evidence: {
            instMatch: true,
            historyMatch: true,
            emailVerified: false,
            nameAgrees: true,
            shared: 3,
            competitor: false,
            worksTotal: 5,
            newWorks: 2,
            sources: ["librarian_lookup"],
          },
        },
        ts: NOW,
        requestId: "req-1",
      }),
    ]);
  });

  it("the server rates the record itself: a band and facts sent by the browser are ignored", async () => {
    const res = await queue(ID_THIN, {
      band: "email_verified",
      look: { band: "email_verified", shared: 40 },
      evidence: { emailVerified: true, shared: 40, nameAgrees: true },
      evidenceDetail: { email: "ano4012@med.cornell.edu" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).band).toBe("weak");
    expect(evidence(ID_THIN)).toMatchObject({
      band: "weak",
      emailVerified: false,
      instMatch: false,
      shared: 0,
      worksTotal: 0,
    });
    expect(evidence(ID_THIN)!.evidenceDetail.email).toBeNull();
    expect(audits()[0]!.afterValues).toMatchObject({ band: "weak" });
    // The record was read from ORCID by the route.
    expect(asked).toEqual([`https://pub.orcid.org/v3.0/${ID_THIN}/record`]);
  });

  it("a verified email equal to ours is rated as that, from the record", async () => {
    expect((await (await queue(ID_EMAIL)).json()).band).toBe("email_verified");
    expect(evidence(ID_EMAIL)).toMatchObject({ band: "email_verified", emailVerified: true });
    expect(evidence(ID_EMAIL)!.evidenceDetail.email).toBe("ano4012@med.cornell.edu");
  });

  it("a rival named by the card counts only once the server has read it and found the shared papers", async () => {
    // The twin shares three of her papers: the two compete, neither above Moderate.
    const res = await queue(ID, { alongside: [ID_TWIN, ID_THIN, ID_FAIL, ID_COAUTHOR, ID] });
    expect((await res.json()).band).toBe("moderate");
    expect(evidence()).toMatchObject({
      band: "moderate",
      competitor: true,
      competitorCwids: [],
      competitorOrcids: [ID_TWIN],
    });
    expect(evidence()!.evidenceDetail.competitors).toEqual({
      cwids: [],
      orcids: [{ orcid: ID_TWIN, shared: 3 }],
    });
    expect(audits()[0]!.afterValues).toMatchObject({ band: "moderate" });
  });

  it("a record ruled out for the person is no rival", async () => {
    store().orcidDismissal.rows.push({
      cwid: "ano4012",
      orcid: ID_TWIN,
      dismissedBy: "lha0001",
      dismissedAt: NOW,
      reason: "not_this_person",
    });
    await queue(ID, { alongside: [ID_TWIN] });
    expect(evidence()).toMatchObject({ band: "strong", competitor: false, competitorOrcids: [] });
  });

  it("a repeat writes nothing more: the same rows, one audit row, and `already`", async () => {
    await queue();
    const before = snapshot();
    vi.setSystemTime(NOW.getTime() + 60_000);
    const again = await queue();
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, decision: "queue", already: true, band: "strong" });
    expect(snapshot()).toBe(before);
    expect(audits()).toHaveLength(1);
    // A third, by someone else: the same answer, and the first add stays theirs.
    expect(await (await queue(ID, {}, UNIT_ADMIN)).json()).toMatchObject({ already: true });
    expect(snapshot()).toBe(before);
    expect(audits()).toHaveLength(1);
    // The record was read once: the repeats came from the 10-minute cache.
    expect(asked).toHaveLength(1);
  });

  it("a pair another source already names, not yet scored, keeps that source beside the look-up's", async () => {
    store().orcidCandidate.rows.push({ cwid: "ano4012", orcid: ID, source: "orcid_name" });
    const seenBefore = new Date("2026-11-01T00:00:00Z");
    store().orcidPairSeen.rows.push({ cwid: "ano4012", orcid: ID, firstQueuedAt: seenBefore });
    expect((await queue()).status).toBe(200);
    expect(store().orcidCandidate.rows.map((r) => r.source).sort()).toEqual([
      "librarian_lookup",
      "orcid_name",
    ]);
    expect(evidence()!.evidenceDetail.sources).toEqual(["librarian_lookup", "orcid_name"]);
    // Not "found by name search only": a librarian added it.
    expect(evidence()!.evidenceDetail.nameOnly).toBe(false);
    // The first sighting stays the first.
    expect(store().orcidPairSeen.rows).toEqual([
      { cwid: "ano4012", orcid: ID, firstQueuedAt: seenBefore },
    ]);
  });

  it("a unit administrator's add carries the unit that gives them the person", async () => {
    expect((await queue(ID, {}, UNIT_ADMIN)).status).toBe(200);
    expect(store().orcidCandidate.rows[0]).toMatchObject({ sourceDetail: "ua00001" });
    expect(audits()[0]).toMatchObject({
      actorCwid: "ua00001",
      afterValues: { edited_via: "unit_admin", via_unit_type: "department", via_unit_code: "MED" },
    });
  });
});

describe("Send to the queue: the pair is on To review at once", () => {
  it("loadQueueState lists the pair as open, with its source", async () => {
    await queue();
    const st = await loadQueueState(store() as never, ORCID_QUEUE_ALL);
    expect(st.open).toEqual([
      expect.objectContaining({
        cwid: "ano4012",
        orcid: ID,
        band: "strong",
        shared: 3,
        worksTotal: 5,
        newWorks: 2,
        nameAgrees: true,
        competitor: false,
        state: "queue",
      }),
    ]);
    expect(st.sources.get(`ano4012|${ID}`)).toEqual(["librarian_lookup"]);
  });

  it("the queue lists the person, and their card shows the source and the first-look line", async () => {
    await queue();
    const data = await loadOrcidQueue(store() as never);
    expect(data.summaries).toHaveLength(1);
    expect(data.summaries[0]).toMatchObject({
      cwid: "ano4012",
      candidates: [expect.objectContaining({ orcid: ID, band: "strong", sources: ["librarian_lookup"] })],
      firstQueuedAt: NOW.toISOString(),
    });
    const card = await loadOrcidQueueCard(store() as never, "ano4012");
    expect(card!.candidates).toHaveLength(1);
    expect(card!.candidates[0]).toMatchObject({
      orcid: ID,
      state: "queue",
      sources: ["librarian_lookup"],
      detail: { firstLook: true },
    });

    cards = { ano4012: card };
    vi.useRealTimers();
    render(
      <OrcidQueue
        data={{ summaries: data.summaries, filter: EMPTY_ORCID_QUEUE_FILTER }}
        basePath="/edit/orcid-queue"
        readOnly={false}
        pmBaseUrl={null}
      />,
    );
    const shown = await screen.findByTestId("orcid-queue-card-ano4012");
    expect(ORCID_SOURCE_LABEL.librarian_lookup).toBe("Added by a librarian from look-up");
    expect(within(shown).getByTestId("orcid-queue-evidence").textContent).toContain(
      "Added by a librarian from look-up",
    );
    const notes = within(shown).getAllByTestId("orcid-queue-first-look");
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes)
      expect(n.textContent).toBe("First look from look-up. The weekly run will rate it.");
    expect(ORCID_FIRST_LOOK_QUEUE_NOTE).toBe("First look from look-up. The weekly run will rate it.");
    for (const el of within(shown).getAllByText(ID)) expect(el.className).toContain("font-mono");
  });

  it("a pair the weekly run has scored carries no first-look line", async () => {
    await queue();
    // The weekly run's row: the same pair, its own detail, no marker.
    const scored = { ...evidence()!.evidenceDetail };
    delete scored.firstLook;
    evidence()!.evidenceDetail = scored;
    const card = await loadOrcidQueueCard(store() as never, "ano4012");
    expect(card!.candidates[0]!.detail?.firstLook).toBeUndefined();
    cards = { ano4012: card };
    vi.useRealTimers();
    render(
      <OrcidQueue
        data={{ summaries: (await loadOrcidQueue(store() as never)).summaries, filter: EMPTY_ORCID_QUEUE_FILTER }}
        basePath="/edit/orcid-queue"
        readOnly={false}
        pmBaseUrl={null}
      />,
    );
    const shown = await screen.findByTestId("orcid-queue-card-ano4012");
    expect(within(shown).queryByTestId("orcid-queue-first-look")).toBeNull();
  });
});

describe("Send to the queue: Undo", () => {
  it("removes exactly what the add wrote, and writes the undo audit row", async () => {
    await queue();
    h.appendAuditRow.mockClear();
    vi.setSystemTime(NOW.getTime() + 60_000);
    const res = await unqueue();
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual([{ cwid: "ano4012", ok: true }]);
    for (const t of WRITTEN) expect([t, store()[t].rows]).toEqual([t, []]);
    expect(audits()).toEqual([
      expect.objectContaining({
        actorCwid: "lha0001",
        action: "orcid_librarian_undo",
        targetEntityId: "ano4012",
        fieldsChanged: null,
        afterValues: { orcid: null, unqueued: [ID] },
      }),
    ]);
    // The pair can be sent again.
    expect((await queue()).status).toBe(200);
  });

  it("a pair another source names, and the weekly run has since scored, keeps that source and its evidence", async () => {
    const seenBefore = new Date("2026-11-01T00:00:00Z");
    store().orcidCandidate.rows.push({ cwid: "ano4012", orcid: ID, source: "orcid_name" });
    store().orcidPairSeen.rows.push({ cwid: "ano4012", orcid: ID, firstQueuedAt: seenBefore });
    // Another pair of hers, sent the same way: not touched by this undo.
    await queue(ID_THIN);
    await queue();
    // The weekly run scores the pair: its own row, no first-look marker.
    const scored = { ...evidence()!.evidenceDetail };
    delete scored.firstLook;
    Object.assign(evidence()!, { band: "moderate", evidenceDetail: scored });

    expect((await (await unqueue()).json()).results).toEqual([{ cwid: "ano4012", ok: true }]);
    expect(store().orcidCandidate.rows).toEqual([
      { cwid: "ano4012", orcid: ID, source: "orcid_name" },
      expect.objectContaining({ orcid: ID_THIN, source: "librarian_lookup" }),
    ]);
    expect(evidence()).toMatchObject({ band: "moderate" });
    expect(evidence(ID_THIN)).toBeTruthy();
    expect(store().orcidPairSeen.rows).toEqual([
      { cwid: "ano4012", orcid: ID, firstQueuedAt: seenBefore },
      { cwid: "ano4012", orcid: ID_THIN, firstQueuedAt: NOW },
    ]);
  });

  it("another source's row stays, and the first-look row goes, when the weekly run has not scored the pair", async () => {
    store().orcidCandidate.rows.push({ cwid: "ano4012", orcid: ID, source: "orcid_name" });
    await queue();
    await unqueue();
    expect(store().orcidCandidate.rows).toEqual([{ cwid: "ano4012", orcid: ID, source: "orcid_name" }]);
    expect(evidence()).toBeUndefined();
    expect(store().orcidPairSeen.rows).toEqual([]);
  });

  it("only the actor's own add, and only inside the undo window", async () => {
    await queue();
    h.appendAuditRow.mockClear();
    const before = snapshot();
    const other = await unqueue(ID, UNIT_ADMIN);
    expect((await other.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "state_changed" }]);
    vi.setSystemTime(NOW.getTime() + ORCID_UNDO_WINDOW_MS + 1000);
    const late = await unqueue();
    expect((await late.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "undo_expired" }]);
    // Nothing that was never added.
    const none = await unqueue(ID_THIN);
    expect((await none.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "state_changed" }]);
    expect(snapshot()).toBe(before);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("a malformed `queued` is a 400", async () => {
    for (const queued of ["all", ["nope"], Array.from({ length: 21 }, () => ID)]) {
      const res = await undo(req({ items: [{ cwid: "ano4012", queued }] }));
      expect(res.status).toBe(400);
    }
    expect((await undo(req({ items: [{ cwid: "ano4012", queued: [] }] }))).status).toBe(400);
  });
});

/* ── "Confirm" from the card: decision `queue_confirm` ── */

const confirmCard = (orcid = ID, extra: Row = {}, session = LIBRARIAN) =>
  decide(req({ cwid: "ano4012", orcid, decision: "queue_confirm", ...extra }, session));
const me = () => store().scholar.rows.find((s) => s.cwid === "ano4012")!;
/** The pair as a weekly run lists and scores it: no first-look marker. */
function weeklyCandidate(orcid = ID) {
  store().orcidCandidate.rows.push({ cwid: "ano4012", orcid, source: "orcid_works" });
  store().orcidCandidateEvidence.rows.push({
    cwid: "ano4012",
    orcid,
    band: "moderate",
    onFile: false,
    shared: 2,
    worksTotal: 9,
    newWorks: 7,
    nameAgrees: true,
    competitor: false,
    instMatch: true,
    historyMatch: false,
    emailVerified: false,
    evidenceDetail: { names: {}, institutions: [], shared: [], sources: ["orcid_works"] },
  });
}

describe("Confirm from the card: gates", () => {
  it.each(["ORCID_IDS_TABS", "ORCID_LOOKUP", "ORCID_LOOKUP_SEARCH"])(
    "404 with %s off: nothing read from ORCID, nothing written",
    async (flag) => {
      vi.stubEnv(flag, "off");
      const before = snapshot();
      expect((await confirmCard()).status).toBe(404);
      expect(asked).toEqual([]);
      expect(h.transaction).not.toHaveBeenCalled();
      expect(snapshot()).toBe(before);
    },
  );

  it("403 under View as, and for a unit administrator whose units do not cover the person", async () => {
    const before = snapshot();
    const viewAs = await decide(
      req({ cwid: "ano4012", orcid: ID, decision: "queue_confirm" }, LIBRARIAN, "ano4012"),
    );
    expect([viewAs.status, (await viewAs.json()).error]).toEqual([403, "impersonation_refused"]);
    h.reachOne.mockResolvedValue(null);
    const outside = await confirmCard(ID, {}, UNIT_ADMIN);
    expect([outside.status, (await outside.json()).error]).toEqual([403, "not_in_scope"]);
    expect(asked).toEqual([]);
    expect(h.transaction).not.toHaveBeenCalled();
    expect(snapshot()).toBe(before);
  });

  it("400 for the other decisions' options: never a Replace from the card", async () => {
    for (const body of [
      { replace: true },
      { dismissOthers: [ID_THIN] },
      { noneOfThese: true },
      { retireOthers: true },
      { shared: { cwid: "lha0001", belongs: true } },
      { alongside: "all" },
    ]) {
      const res = await confirmCard(ID, body);
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
    }
    expect(asked).toEqual([]);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("404 for a person outside the queue's population, with ORCID not asked", async () => {
    const res = await decide(req({ cwid: "old9009", orcid: ID, decision: "queue_confirm" }));
    expect([res.status, (await res.json()).error]).toEqual([404, "scholar_not_found"]);
    expect(asked).toEqual([]);
  });
});

describe("Confirm from the card: every refusal writes nothing", () => {
  const refused = async (orcid: string, status: number, code: string) => {
    const before = snapshot();
    const res = await confirmCard(orcid);
    expect([res.status, (await res.json()).error]).toEqual([status, code]);
    expect(snapshot()).toBe(before);
  };

  it("409 already_on_file when the iD is on file for the person", async () => {
    me().orcid = ID;
    await refused(ID, 409, "already_on_file");
  });

  it("409 dismissed when the iD was ruled out for the person, in the queue or not", async () => {
    store().orcidDismissal.rows.push({
      cwid: "ano4012",
      orcid: ID,
      dismissedBy: "lha0001",
      dismissedAt: NOW,
      reason: "not_this_person",
    });
    await refused(ID, 409, "dismissed");
    weeklyCandidate();
    await refused(ID, 409, "dismissed");
  });

  it("the record must be readable and the name must not differ, as for Send to the queue", async () => {
    await refused(ID_FAIL, 500, "orcid_unavailable");
    await refused(ID_DEP, 409, "no_orcid_record");
    await refused(ID_GONE, 409, "no_orcid_record");
    await refused(ID_COAUTHOR, 409, "name_differs");
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("409 on_file_differs for a person with another iD on file: the send is rolled back with the confirm", async () => {
    Object.assign(me(), { orcid: ID_THIN, orcidConfirmMethod: "self" });
    await refused(ID, 409, "on_file_differs");
    // The confirm failed after the send had written its rows: none remains.
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.appendAuditRow.mock.calls.map((c) => c[1].action)).toEqual(["orcid_librarian_queue_add"]);
    expect(store().orcidCandidate.rows).toEqual([]);
    expect(store().orcidCandidateEvidence.rows).toEqual([]);
    expect(store().orcidPairSeen.rows).toEqual([]);
    expect(me().orcid).toBe(ID_THIN);
  });

  it("409 held_by_other when another scholar holds the iD: no candidate row is left behind", async () => {
    Object.assign(store().scholar.rows.find((s) => s.cwid === "ua00001")!, { orcid: ID });
    await refused(ID, 409, "held_by_other");
    expect(store().orcidCandidate.rows).toEqual([]);
    expect(me().orcid).toBeNull();
  });

  it("a confirm whose audit row fails to write takes the send back too", async () => {
    h.appendAuditRow.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("audit insert failed"));
    await refused(ID, 500, "write_failed");
    expect(h.appendAuditRow).toHaveBeenCalledTimes(2);
  });
});

describe("Confirm from the card: the write", () => {
  it("a pair not in the queue: the send's rows and the confirm's, in one transaction, rated by the server", async () => {
    // A band and facts sent by the browser are ignored.
    const res = await confirmCard(ID, { band: "weak", evidence: { shared: 0 }, look: { band: "weak" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, decision: "queue_confirm", queued: true });
    expect(h.transaction).toHaveBeenCalledTimes(1);

    expect(store().orcidCandidate.rows).toEqual([
      { cwid: "ano4012", orcid: ID, source: "librarian_lookup", sourceDetail: "lha0001", syncedAt: NOW },
    ]);
    expect(store().orcidPairSeen.rows).toEqual([{ cwid: "ano4012", orcid: ID, firstQueuedAt: NOW }]);
    expect(evidence()).toMatchObject({ band: "strong", shared: 3, worksTotal: 5, onFile: false });
    expect(evidence()!.evidenceDetail.firstLook).toBe(true);
    expect(me()).toMatchObject({
      orcid: ID,
      orcidConfirmMethod: "librarian",
      orcidConfirmedBy: "lha0001",
      orcidConfirmedAt: NOW,
    });
    expect(store().orcidDismissal.rows).toEqual([]);

    // Both steps are in the audit trail, the confirm as To review writes it.
    expect(audits()).toEqual([
      expect.objectContaining({
        action: "orcid_librarian_queue_add",
        targetEntityId: "ano4012",
        afterValues: expect.objectContaining({ queued: ID, band: "strong", first_look: true }),
      }),
      expect.objectContaining({
        actorCwid: "lha0001",
        impersonatedCwid: null,
        targetEntityType: "scholar",
        targetEntityId: "ano4012",
        action: "orcid_librarian_confirm",
        fieldsChanged: ["orcid"],
        beforeValues: { orcid: null, method: null },
        afterValues: {
          orcid: ID,
          method: "librarian",
          band: "strong",
          evidence: {
            shared: 3,
            worksTotal: 5,
            newWorks: 2,
            nameAgrees: true,
            competitor: false,
            instMatch: true,
            historyMatch: true,
            emailVerified: false,
            sources: ["librarian_lookup"],
            firstLook: true,
          },
        },
        ts: NOW,
        requestId: "req-1",
      }),
    ]);
  });

  it("is the same, row for row and audit row for audit row, as Send to the queue followed by a To review confirm", async () => {
    await queue(ID, { alongside: [ID_TWIN] });
    const stepTwo = await decide(req({ cwid: "ano4012", orcid: ID, decision: "confirm" }));
    expect(stepTwo.status).toBe(200);
    const [rows, trail] = [snapshot(), JSON.stringify(audits())];

    h.store.current = database();
    h.appendAuditRow.mockClear();
    expect((await confirmCard(ID, { alongside: [ID_TWIN] })).status).toBe(200);
    expect(snapshot()).toBe(rows);
    expect(JSON.stringify(audits())).toBe(trail);
    // The rival the card named was read and counted by the server.
    expect(evidence()).toMatchObject({ band: "moderate", competitor: true, competitorOrcids: [ID_TWIN] });
  });

  it("a pair that is already a candidate: only the confirm is written", async () => {
    weeklyCandidate();
    const candidates = JSON.stringify([
      store().orcidCandidate.rows,
      store().orcidCandidateEvidence.rows,
      store().orcidPairSeen.rows,
    ]);
    const res = await confirmCard();
    expect(await res.json()).toEqual({ ok: true, decision: "queue_confirm", queued: false });
    expect(
      JSON.stringify([
        store().orcidCandidate.rows,
        store().orcidCandidateEvidence.rows,
        store().orcidPairSeen.rows,
      ]),
    ).toBe(candidates);
    expect(me()).toMatchObject({ orcid: ID, orcidConfirmMethod: "librarian", orcidConfirmedBy: "lha0001" });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: "orcid_librarian_confirm",
      // The weekly run's rating, not the card's first look.
      afterValues: { orcid: ID, band: "moderate", evidence: { shared: 2, sources: ["orcid_works"] } },
    });
    expect(audits()[0]!.afterValues.evidence).not.toHaveProperty("firstLook");
  });

  it("a pair this person sent to the queue earlier is confirmed without a second send", async () => {
    await queue();
    h.appendAuditRow.mockClear();
    expect(await (await confirmCard()).json()).toMatchObject({ queued: false });
    expect(store().orcidCandidate.rows).toHaveLength(1);
    expect(audits().map((a) => a.action)).toEqual(["orcid_librarian_confirm"]);
    expect(audits()[0]!.afterValues.evidence).toMatchObject({ firstLook: true });
  });

  it("a unit administrator's confirm is recorded as theirs, with the unit, on both audit rows", async () => {
    expect((await confirmCard(ID, {}, UNIT_ADMIN)).status).toBe(200);
    expect(me()).toMatchObject({ orcidConfirmMethod: "unit_admin", orcidConfirmedBy: "ua00001" });
    for (const a of audits())
      expect(a).toMatchObject({
        actorCwid: "ua00001",
        afterValues: { edited_via: "unit_admin", via_unit_type: "department", via_unit_code: "MED" },
      });
    expect(audits()[1]!.afterValues).toMatchObject({ method: "unit_admin" });
  });

  it("a second submission is refused and writes nothing more", async () => {
    expect((await confirmCard()).status).toBe(200);
    const before = snapshot();
    h.appendAuditRow.mockClear();
    const again = await confirmCard();
    expect([again.status, (await again.json()).error]).toEqual([409, "already_on_file"]);
    expect(snapshot()).toBe(before);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });
});

describe("Confirm from the card: Undo", () => {
  const unconfirm = (queued: boolean, session = LIBRARIAN) =>
    undo(
      req(
        { items: [{ cwid: "ano4012", confirmed: ID, ...(queued ? { queued: [ID] } : {}) }] },
        session,
      ),
    );

  it("a pair the confirm added: the iD comes off file and the send's rows go, in one transaction", async () => {
    const before = snapshot();
    await confirmCard();
    h.appendAuditRow.mockClear();
    h.transaction.mockClear();
    vi.setSystemTime(NOW.getTime() + 60_000);
    const res = await unconfirm(true);
    expect((await res.json()).results).toEqual([{ cwid: "ano4012", ok: true }]);
    expect(h.transaction).toHaveBeenCalledTimes(1);
    // The person is exactly as before the click.
    expect(snapshot()).toBe(before);
    expect(audits()).toEqual([
      expect.objectContaining({
        actorCwid: "lha0001",
        action: "orcid_librarian_undo",
        fieldsChanged: ["orcid"],
        beforeValues: { orcid: ID, method: "librarian" },
        afterValues: { orcid: null, unconfirmed: ID, unqueued: [ID] },
      }),
    ]);
  });

  it("a pair that was already a candidate: only the confirm is reversed", async () => {
    weeklyCandidate();
    // Another pair of hers, sent from the card: not this click's, so it stays.
    await queue(ID_THIN);
    const before = snapshot();
    expect(await (await confirmCard()).json()).toMatchObject({ queued: false });
    h.appendAuditRow.mockClear();
    const res = await unconfirm(false);
    expect((await res.json()).results).toEqual([{ cwid: "ano4012", ok: true }]);
    expect(snapshot()).toBe(before);
    expect(store().orcidCandidate.rows.map((r) => r.source)).toEqual(["orcid_works", "librarian_lookup"]);
    expect(audits()[0]!.afterValues).toEqual({ orcid: null, unconfirmed: ID });
  });

  it("all or nothing: asked to remove a send that was never this click's, the iD stays on file", async () => {
    weeklyCandidate();
    await confirmCard();
    const before = snapshot();
    h.appendAuditRow.mockClear();
    const res = await unconfirm(true);
    expect((await res.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "state_changed" }]);
    expect(snapshot()).toBe(before);
    expect(me().orcid).toBe(ID);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("only the actor's own confirm, and only inside the undo window", async () => {
    await confirmCard();
    const before = snapshot();
    h.appendAuditRow.mockClear();
    const other = await unconfirm(true, UNIT_ADMIN);
    expect((await other.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "state_changed" }]);
    vi.setSystemTime(NOW.getTime() + ORCID_UNDO_WINDOW_MS + 1000);
    const late = await unconfirm(true);
    expect((await late.json()).results).toEqual([{ cwid: "ano4012", ok: false, code: "undo_expired" }]);
    expect(snapshot()).toBe(before);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });
});

describe("the audit snapshot says when the evidence was a first look", () => {
  it("a To review confirm of a pair sent from the look-up carries firstLook", async () => {
    await queue();
    expect((await decide(req({ cwid: "ano4012", orcid: ID, decision: "confirm" }))).status).toBe(200);
    expect(audits().at(-1)).toMatchObject({
      action: "orcid_librarian_confirm",
      afterValues: { band: "strong", evidence: { shared: 3, firstLook: true } },
    });
  });

  it("a To review Not this person of such a pair carries it too", async () => {
    await queue();
    expect((await decide(req({ cwid: "ano4012", orcid: ID, decision: "dismiss" }))).status).toBe(200);
    expect(audits().at(-1)).toMatchObject({
      action: "orcid_librarian_dismiss",
      afterValues: { dismissed: [ID], evidence: { firstLook: true } },
    });
  });

  it("a pair the weekly run rated carries no such key, confirmed or ruled out", async () => {
    weeklyCandidate();
    weeklyCandidate(ID_THIN);
    await decide(req({ cwid: "ano4012", orcid: ID_THIN, decision: "dismiss" }));
    await decide(req({ cwid: "ano4012", orcid: ID, decision: "confirm" }));
    expect(audits().map((a) => a.action)).toEqual(["orcid_librarian_dismiss", "orcid_librarian_confirm"]);
    for (const a of audits()) {
      expect(a.afterValues.evidence).toBeTruthy();
      expect(a.afterValues.evidence).not.toHaveProperty("firstLook");
    }
  });
});

/* ── Flag for the library (ORCID_UNIT_ADMIN_FLAG) ── */

describe("Flag for the library", () => {
  const flag = (extra: Row = {}, session = UNIT_ADMIN) =>
    decide(req({ cwid: "ano4012", orcid: ID, decision: "flag", ...extra }, session));
  const unflag = (session = UNIT_ADMIN) =>
    undo(req({ items: [{ cwid: "ano4012", flagged: [ID] }] }, session));
  const flags = () => store().orcidCandidate.rows.filter((r) => r.source === "unit_admin_flag");
  beforeEach(() => vi.stubEnv("ORCID_UNIT_ADMIN_FLAG", "on"));

  it("404 with the flag off, and nothing written", async () => {
    vi.stubEnv("ORCID_UNIT_ADMIN_FLAG", "off");
    const before = snapshot();
    expect((await flag()).status).toBe(404);
    expect(snapshot()).toBe(before);
  });

  it("403 for a unit administrator whose units do not cover the in-unit person", async () => {
    h.reachOne.mockResolvedValue(null);
    const res = await flag();
    expect(res.status).toBe(403);
    expect(flags()).toEqual([]);
  });

  it("400 for another decision's option or a note longer than the limit", async () => {
    for (const extra of [{ replace: true }, { alongside: [] }, { note: "x".repeat(61) }, { note: 3 }])
      expect((await flag(extra)).status).toBe(400);
    expect(flags()).toEqual([]);
  });

  it("one candidate row for the in-unit person, with who and the note, and one audit row; nothing else", async () => {
    const before = store().scholar.rows.map((r) => ({ ...r }));
    const res = await flag({ note: "  Looks like  someone else  " });
    expect(res.status).toBe(200);
    expect(flags()).toEqual([
      {
        cwid: "ano4012",
        orcid: ID,
        source: "unit_admin_flag",
        sourceDetail: "ua00001|Looks like someone else",
        syncedAt: NOW,
      },
    ]);
    expect(store().orcidCandidateEvidence.rows).toEqual([]);
    expect(store().orcidDismissal.rows).toEqual([]);
    expect(store().scholar.rows).toEqual(before);
    expect(asked).toEqual([]);
    const [a] = audits();
    expect(audits()).toHaveLength(1);
    expect(a!.action).toBe("orcid_unit_admin_flag");
    expect(a!.actorCwid).toBe("ua00001");
    expect(a!.afterValues).toMatchObject({ flagged: ID, note: "Looks like someone else" });
  });

  it("409 dismissed when the iD was ruled out for the person", async () => {
    store().orcidDismissal.rows.push({ cwid: "ano4012", orcid: ID, dismissedBy: "lha0001" });
    const res = await flag();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("dismissed");
    expect(flags()).toEqual([]);
  });

  it("Undo removes the actor's own flag inside the window, and only theirs", async () => {
    await flag();
    // Someone else's Undo finds nothing of theirs.
    const other = await (await unflag(LIBRARIAN)).json();
    expect(other.results[0]).toMatchObject({ ok: false, code: "state_changed" });
    expect(flags()).toHaveLength(1);
    const mine = await (await unflag()).json();
    expect(mine.results[0]).toMatchObject({ ok: true });
    expect(flags()).toEqual([]);
    expect(audits().at(-1)).toMatchObject({
      action: "orcid_librarian_undo",
      afterValues: expect.objectContaining({ unflagged: [ID] }),
    });
  });

  it("Undo after the window is refused", async () => {
    await flag();
    vi.setSystemTime(new Date(NOW.getTime() + ORCID_UNDO_WINDOW_MS + 1000));
    const res = await (await unflag()).json();
    expect(res.results[0]).toMatchObject({ ok: false, code: "undo_expired" });
    expect(flags()).toHaveLength(1);
  });
});
