/**
 * `etl/orcid-registry/doi-search` — the ORCID_DOI_SEARCH step of the registry sweep:
 * the flag gate (exactly "on"; off makes no request and reads nothing), who is in the
 * pool, the 3-DOI floor and the least-recently-searched rotation with full-time
 * faculty first, the query, the name rule (full given name required), the decision
 * (3-paper floor, one iD per scholar, one scholar per iD, an iD already someone's),
 * rows carried for people not searched this run, the outage path that keeps earlier
 * rows, and the source's place in the label, filter and grading lists. Invented
 * people and ids only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/db", () => ({ db: { write: {} } }));

import {
  contestedIds,
  decideDoiSearch,
  DOI_SEARCH_SOURCE,
  DOIS_PER_SCHOLAR,
  doiQuery,
  doiSearchEnabled,
  doiSearchMax,
  doiSearchPool,
  recentDois,
  recordDoiSearched,
  recordNameAgrees,
  runDoiSearch,
  selectTargets,
  type DoiHit,
  type DoiPaper,
  type DoiSearchApi,
  type DoiSearchScholar,
  type DoiSearchStore,
} from "@/etl/orcid-registry/doi-search";
import { extractWorkIds, mergeForScholars, ORCID_SOURCES, ownedSources, type SourceRow } from "@/etl/orcid-registry/index";
import { expandedSearchAll } from "@/etl/orcid-registry/orcid-api";
import { OrcidHttpError, type ExpandedResult, type WorksResponse } from "@/lib/orcid/api-types";
import { inferenceSourceCounts, orcidVerdict } from "@/lib/edit/orcid-coverage";
import { orcidEvidenceLine } from "@/lib/edit/orcid";
import { isOrcidCandidateSource, ORCID_CANDIDATE_SOURCES, ORCID_SOURCE_LABEL } from "@/lib/edit/orcid-queue";

const ID_A = "0000-0002-1825-0097";
const ID_B = "0000-0001-5109-3700";
const ID_C = "0000-0002-1694-233X";

const scholar = (cwid: string, name: string, over: Partial<DoiSearchScholar> = {}): DoiSearchScholar => ({
  cwid,
  fullName: name,
  preferredName: name,
  orcid: null,
  status: "active",
  deletedAt: null,
  roleCategory: "affiliated_faculty",
  ...over,
});
const papersOf = (prefix: string, n: number, year = 2024): DoiPaper[] =>
  Array.from({ length: n }, (_, i) => ({ pmid: `${prefix}${i}`, doi: `10.5555/${prefix}.${i}`, year }));
const rec = (orcid: string, given: string, family: string): ExpandedResult => ({
  "orcid-id": orcid,
  "given-names": given,
  "family-names": family,
  "credit-name": null,
  "other-name": null,
  email: null,
  "institution-name": null,
});
const worksWith = (dois: string[], relationship = "self"): WorksResponse => ({
  "last-modified-date": { value: Date.UTC(2026, 10, 1) },
  group: dois.map((d) => ({
    "external-ids": {
      "external-id": [
        {
          "external-id-type": "doi",
          "external-id-value": d,
          "external-id-normalized": null,
          "external-id-relationship": relationship,
        },
      ],
    },
    "work-summary": null,
  })),
});
const row = (cwid: string, orcid: string, source: SourceRow["source"] = DOI_SEARCH_SOURCE, n = 4): SourceRow => ({
  cwid,
  orcid,
  source,
  articlesAccepted: n,
  articlesRejected: 0,
  sourceUpdatedAt: null,
});
const hit = (orcid: string, name: string, papers: number | null): DoiHit => ({
  orcid,
  names: [name],
  papers,
  updatedAt: null,
});

describe("flag and cap", () => {
  it("is on only for exactly \"on\"", () => {
    expect(doiSearchEnabled({ ORCID_DOI_SEARCH: "on" })).toBe(true);
    for (const v of ["On", "true", "1", "off", "", undefined]) expect(doiSearchEnabled({ ORCID_DOI_SEARCH: v })).toBe(false);
  });

  it("reads the per-run cap, falling back to 1500", () => {
    expect(doiSearchMax({ ORCID_DOI_SEARCH_MAX: "40" })).toBe(40);
    for (const v of ["0", "-3", "2.5", "many", undefined]) expect(doiSearchMax({ ORCID_DOI_SEARCH_MAX: v })).toBe(1500);
  });
});

describe("doiSearchPool", () => {
  const people = [
    scholar("a1", "Marisol Quenby"),
    scholar("a2", "Tobias Arkwell", { orcid: ID_A }),
    scholar("a3", "Ines Farrowdale", { status: "inactive" }),
    scholar("a4", "Corwin Ashgrove", { deletedAt: new Date() }),
    scholar("a5", "Delphine Marrow"),
    scholar("a6", "Anselm Thackery"),
    scholar("a7", "Odalys Brenwick"),
    scholar("a8", "Lucan Pettifer"),
  ];

  it("keeps active scholars with no iD and no candidate from any source", () => {
    const rows = [row("a5", ID_B, "orcid_works"), row("a6", ID_C, "orcid_name")];
    const pool = doiSearchPool(people, rows, new Set(["a7"]), new Set());
    // a2 has an iD, a3 inactive, a4 hidden, a5 settled this run, a6 has a name row,
    // a7 has a row from another mirror.
    expect(pool.map((s) => s.cwid)).toEqual(["a1", "a8"]);
  });

  it("keeps someone who holds a row from an earlier run, unless the sweep settled them", () => {
    const rows = [row("a5", ID_B, "orcid_crossref"), row("a6", ID_C, "orcid_name")];
    const pool = doiSearchPool(people, rows, new Set(["a7"]), new Set(["a5", "a6", "a7"]));
    expect(pool.map((s) => s.cwid)).toEqual(["a1", "a6", "a7", "a8"]);
  });
});

describe("selectTargets", () => {
  const pool = [
    scholar("c3", "Three"),
    scholar("c1", "One"),
    scholar("f2", "Two", { roleCategory: "full_time_faculty" }),
    scholar("f1", "Four", { roleCategory: "full_time_faculty" }),
    scholar("thin", "Thin"),
  ];
  const papers = new Map<string, DoiPaper[]>([
    ...["c1", "c3", "f1", "f2"].map((c) => [c, papersOf(c, 3)] as [string, DoiPaper[]]),
    // Two papers, one of them listed twice: still two.
    ["thin", [...papersOf("thin", 2), papersOf("thin", 1)[0]!]],
  ]);

  it("needs 3 papers with a DOI, and puts full-time faculty first on a first run", () => {
    const { eligible, targets } = selectTargets(pool, papers, new Map(), 3);
    expect(eligible).toEqual(["f1", "f2", "c1", "c3"]);
    expect(targets).toEqual(["f1", "f2", "c1"]);
  });

  it("rotates: the never searched, then the least recently searched", () => {
    const run1 = new Date("2026-12-06T00:00:00Z");
    const run2 = new Date("2026-12-13T00:00:00Z");
    // Run 1 searched f1, f2, c1. Run 2 must start with c3.
    const after1 = new Map([["f1", run1], ["f2", run1], ["c1", run1]]);
    expect(selectTargets(pool, papers, after1, 3).targets).toEqual(["c3", "f1", "f2"]);
    // Run 2 searched c3, f1, f2. Run 3 starts with c1, the oldest.
    const after2 = new Map([["f1", run2], ["f2", run2], ["c1", run1], ["c3", run2]]);
    expect(selectTargets(pool, papers, after2, 2).targets).toEqual(["c1", "f1"]);
  });

  it("does not count a DOI the query cannot carry", () => {
    const odd: DoiPaper[] = [...papersOf("o", 2), { pmid: "o9", doi: '10.5555/has"quote', year: 2024 }];
    expect(selectTargets([scholar("o1", "Odd")], new Map([["o1", odd]]), new Map(), 5).eligible).toEqual([]);
  });
});

describe("query", () => {
  it("takes the most recent DOIs, lowercased, one per DOI, up to the cap", () => {
    const many = [...papersOf("old", 30, 2010), { pmid: "n1", doi: "10.5555/NEW.1", year: 2025 }];
    const dois = recentDois(many);
    expect(dois).toHaveLength(DOIS_PER_SCHOLAR);
    expect(dois[0]).toBe("10.5555/new.1");
    expect(recentDois([...papersOf("d", 1), ...papersOf("d", 1)])).toEqual(["10.5555/d.0"]);
  });

  it("ORs digital-object-ids phrases and stops before the length cap", () => {
    expect(doiQuery(["10.5555/a.1", "10.5555/b.2"])).toBe(
      'digital-object-ids:"10.5555/a.1" OR digital-object-ids:"10.5555/b.2"',
    );
    expect(doiQuery(['10.5555/bad"one', "not-a-doi"])).toBeNull();
    const long = Array.from({ length: 200 }, (_, i) => `10.5555/${"x".repeat(40)}.${i}`);
    const q = doiQuery(long)!;
    expect(encodeURIComponent(q).length).toBeLessThanOrEqual(3000);
    expect(q.split(" OR ").length).toBeGreaterThan(20);
    expect(q.split(" OR ").length).toBeLessThan(200);
  });
});

describe("recordNameAgrees", () => {
  const s = scholar("a1", "Marisol J. Quenby");
  it("needs the surname, a compatible name and a full given name in common", () => {
    expect(recordNameAgrees(["Marisol Quenby"], s)).toBe(true);
    expect(recordNameAgrees(["M Quenby"], s)).toBe(false); // an initial is a namesake's too
    expect(recordNameAgrees(["Jonas Quenby"], s)).toBe(false);
    expect(recordNameAgrees(["Marisol Arkwell"], s)).toBe(false);
  });
  it("folds diacritics on the scholar's side", () => {
    expect(recordNameAgrees(["Ines Farrow"], scholar("a2", "Inés Farrow"))).toBe(true);
  });
});

describe("decideDoiSearch", () => {
  const mq = scholar("a1", "Marisol Quenby");
  const twin = scholar("a2", "Marisol Quenby");
  const scholars = new Map([mq, twin].map((s) => [s.cwid, s]));

  it("3 papers and an agreeing name → a row with the paper count; 2 papers → nothing", () => {
    const { rows } = decideDoiSearch(new Map([["a1", [hit(ID_A, "Marisol Quenby", 3)]]]), scholars);
    expect(rows).toEqual([
      { cwid: "a1", orcid: ID_A, source: "orcid_doi_search", articlesAccepted: 3, articlesRejected: 0, sourceUpdatedAt: null },
    ]);
    const weak = decideDoiSearch(new Map([["a1", [hit(ID_A, "Marisol Quenby", 2)]]]), scholars);
    expect(weak.rows).toEqual([]);
    expect(weak.dropped.fewPapers).toBe(1);
  });

  it("a record that lists the papers under another name is a co-author: nothing", () => {
    const out = decideDoiSearch(
      new Map([["a1", [hit(ID_A, "Tobias Arkwell", 9), hit(ID_B, "M Quenby", 9), hit(ID_C, "Jonas Quenby", null)]]]),
      scholars,
    );
    expect(out.rows).toEqual([]);
    expect(out.dropped.name).toBe(3);
  });

  it("two qualifying iDs for one scholar → nothing", () => {
    const out = decideDoiSearch(
      new Map([["a1", [hit(ID_A, "Marisol Quenby", 5), hit(ID_B, "Marisol Quenby", 3)]]]),
      scholars,
    );
    expect(out.rows).toEqual([]);
    expect(out.dropped.severalIds).toBe(1);
    // A second record under the bar does not block the first.
    expect(
      decideDoiSearch(new Map([["a1", [hit(ID_A, "Marisol Quenby", 5), hit(ID_B, "Marisol Quenby", 2)]]]), scholars)
        .rows.map((r) => r.orcid),
    ).toEqual([ID_A]);
  });

  it("an iD two scholars win is dropped for both", () => {
    const out = decideDoiSearch(
      new Map([
        ["a1", [hit(ID_A, "Marisol Quenby", 4)]],
        ["a2", [hit(ID_A, "Marisol Quenby", 3)]],
      ]),
      scholars,
    );
    expect(out.rows).toEqual([]);
    expect(out.dropped.sharedId).toBe(2);
  });

  it("an iD that is already someone's goes to nobody", () => {
    const out = decideDoiSearch(new Map([["a1", [hit(ID_A, "Marisol Quenby", 4)]]]), scholars, {
      taken: new Set([ID_A]),
    });
    expect(out.rows).toEqual([]);
    expect(out.dropped.taken).toBe(1);
  });

  it("carried rows stand beside new winners under the same rules", () => {
    const hits = new Map([["a1", [hit(ID_A, "Marisol Quenby", 4)]]]);
    expect(decideDoiSearch(hits, scholars, { carried: [row("a2", ID_B)] }).rows.map((r) => r.cwid)).toEqual(["a2", "a1"]);
    // The carried row names the iD a1 just won: both go.
    expect(decideDoiSearch(hits, scholars, { carried: [row("a2", ID_A)] }).rows).toEqual([]);
    expect(decideDoiSearch(new Map(), scholars, { carried: [row("a2", ID_B)], taken: new Set([ID_B]) }).rows).toEqual([]);
  });

  it("a contested iD goes to nobody, the new winner and a carried row alike", () => {
    const hits = new Map([["a1", [hit(ID_A, "Marisol Quenby", 4)]]]);
    const out = decideDoiSearch(hits, scholars, { carried: [row("a2", ID_A), row("a2", ID_B)], contested: new Set([ID_A]) });
    expect(out.rows.map((r) => [r.cwid, r.orcid])).toEqual([["a2", ID_B]]);
    expect(out.dropped.sharedId).toBe(2);
  });
});

describe("contestedIds", () => {
  const pool = [scholar("t1", "Marisol Quenby"), scholar("t2", "Marisol Quenby"), scholar("t3", "Tobias Arkwell")];
  const papers = new Map([
    ["t1", papersOf("t1p", 3)],
    ["t2", papersOf("t2p", 3)],
    ["t3", papersOf("t3p", 3)],
  ]);
  const ids = (dois: string[]) => extractWorkIds(worksWith(dois));
  const claim = (dois: string[]) => [{ cwid: "t1", orcid: ID_A, names: ["Marisol Quenby"], workIds: ids(dois) }];
  const dois = (prefix: string, n: number) => papersOf(prefix, n).map((p) => p.doi);

  it("another pool scholar with the name and 3 papers on the record contests it", () => {
    expect([...contestedIds(claim([...dois("t1p", 3), ...dois("t2p", 3)]), pool, papers)]).toEqual([ID_A]);
  });

  it("two papers, another name, or the claimant alone do not", () => {
    expect(contestedIds(claim([...dois("t1p", 3), ...dois("t2p", 2)]), pool, papers).size).toBe(0);
    expect(contestedIds(claim([...dois("t1p", 3), ...dois("t3p", 3)]), pool, papers).size).toBe(0);
    expect(contestedIds(claim(dois("t1p", 3)), pool, papers).size).toBe(0);
  });
});

describe("runDoiSearch", () => {
  const ON = { ORCID_DOI_SEARCH: "on" };
  const people = [
    scholar("a1", "Marisol Quenby", { roleCategory: "full_time_faculty" }),
    scholar("a2", "Tobias Arkwell"),
    scholar("a3", "Ines Farrowdale"),
    scholar("held", "Delphine Marrow", { orcid: ID_C }),
  ];
  const papers = new Map<string, DoiPaper[]>([
    ["a1", papersOf("a1p", 4)],
    ["a2", papersOf("a2p", 3)],
    ["a3", papersOf("a3p", 3)],
  ]);
  const makeStore = (over: Partial<DoiSearchStore> = {}): DoiSearchStore => ({
    loadOtherCandidateCwids: vi.fn(async () => new Set<string>()),
    loadPriorRows: vi.fn(async () => []),
    loadDoiPapers: vi.fn(async (cwids: string[]) => new Map(cwids.flatMap((c) => (papers.has(c) ? [[c, papers.get(c)!]] : [])) as Array<[string, DoiPaper[]]>)),
    loadSearchedAt: vi.fn(async () => new Map<string, Date>()),
    markSearched: vi.fn(async () => undefined),
    ...over,
  });
  /** a1's record lists 3 of a1's papers; a co-author's record lists them all. */
  const makeApi = (over: Partial<DoiSearchApi> = {}): DoiSearchApi => ({
    search: vi.fn(async (q: string) => {
      const results = q.includes("a1p")
        ? [rec(ID_A, "Marisol", "Quenby"), rec(ID_B, "Tobias", "Arkwell")]
        : [];
      return { numFound: results.length, results };
    }),
    works: vi.fn(async () => worksWith(["10.5555/A1P.0", "10.5555/a1p.1", "10.5555/a1p.2"])),
    ...over,
  });

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("flag off: no request, no read, nothing owned", async () => {
    const store = makeStore();
    const api = makeApi();
    for (const env of [{}, { ORCID_DOI_SEARCH: "off" }, { ORCID_DOI_SEARCH: "true" }]) {
      expect(await runDoiSearch({ scholars: people, rows: [] }, store, api, env)).toEqual({
        ran: false,
        rows: [],
        searched: [],
      });
    }
    for (const fn of [...Object.values(store), ...Object.values(api)]) expect(fn).not.toHaveBeenCalled();
    // The sweep's delete pass then leaves the source's earlier rows alone.
    expect(ownedSources(false)).not.toContain("orcid_doi_search");
    expect(ownedSources(false)).toEqual(ORCID_SOURCES.filter((s) => s !== "orcid_doi_search"));
    expect(ownedSources(true)).toEqual([...ORCID_SOURCES]);
  });

  it("searches each target once, reads works only for the name that agrees, writes the winner", async () => {
    const store = makeStore();
    const api = makeApi();
    const out = await runDoiSearch({ scholars: people, rows: [] }, store, api, ON);
    expect(out.ran).toBe(true);
    expect(out.rows).toEqual([
      {
        cwid: "a1",
        orcid: ID_A,
        source: "orcid_doi_search",
        articlesAccepted: 3,
        articlesRejected: 0,
        sourceUpdatedAt: new Date(Date.UTC(2026, 10, 1)),
      },
    ]);
    expect(out.searched).toEqual(["a1", "a2", "a3"]); // full-time faculty first
    expect(api.search).toHaveBeenCalledTimes(3);
    expect(api.works).toHaveBeenCalledTimes(1);
    expect(api.works).toHaveBeenCalledWith(ID_A);
    expect(store.markSearched).not.toHaveBeenCalled(); // the caller stamps after the write
  });

  it("a DOI the record lists only as a container does not count", async () => {
    const api = makeApi({ works: vi.fn(async () => worksWith(["10.5555/a1p.0", "10.5555/a1p.1", "10.5555/a1p.2"], "part-of")) });
    expect((await runDoiSearch({ scholars: people, rows: [] }, makeStore(), api, ON)).rows).toEqual([]);
  });

  it("the cap limits the requests; the rest keep the rows they hold", async () => {
    const store = makeStore({ loadPriorRows: vi.fn(async () => [row("a3", ID_B, DOI_SEARCH_SOURCE, 5)]) });
    const api = makeApi();
    const out = await runDoiSearch({ scholars: people, rows: [] }, store, api, { ...ON, ORCID_DOI_SEARCH_MAX: "1" });
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(out.searched).toEqual(["a1"]);
    expect(out.rows.map((r) => [r.cwid, r.orcid]).sort()).toEqual([["a1", ID_A], ["a3", ID_B]]);
  });

  it("a searched scholar's earlier row lapses when it no longer wins; a departed scholar's too", async () => {
    const store = makeStore({
      loadPriorRows: vi.fn(async () => [row("a2", ID_B), row("held", ID_A), row("gone", ID_C)]),
    });
    const out = await runDoiSearch({ scholars: people, rows: [] }, store, makeApi(), ON);
    expect(out.rows.map((r) => r.cwid)).toEqual(["a1"]);
  });

  it("never hands out an iD the sweep gave someone this run, or one on file", async () => {
    const given = await runDoiSearch(
      { scholars: people, rows: [row("a2", ID_A, "orcid_works")] },
      makeStore(),
      makeApi(),
      ON,
    );
    expect(given.rows).toEqual([]);
    const onFile = people.map((s) => (s.cwid === "held" ? { ...s, orcid: ID_A.toLowerCase() } : s));
    expect((await runDoiSearch({ scholars: onFile, rows: [] }, makeStore(), makeApi(), ON)).rows).toEqual([]);
  });

  it("ORCID refusing the request skips the step: nothing owned, so earlier rows stay", async () => {
    const store = makeStore({ loadPriorRows: vi.fn(async () => [row("a3", ID_B)]) });
    const api = makeApi({
      search: vi.fn(async () => {
        throw new OrcidHttpError(403, "https://pub.orcid.org/v3.0/expanded-search/");
      }),
    });
    const out = await runDoiSearch({ scholars: people, rows: [] }, store, api, ON);
    expect(out).toEqual({ ran: false, rows: [], searched: [] });
    expect(api.search).toHaveBeenCalledTimes(1); // stops at the first refusal
    await recordDoiSearched(out, store);
    expect(store.markSearched).not.toHaveBeenCalled();
  });

  it("five scholars failing in a row is an outage: skipped, without trying the rest", async () => {
    const crowd = Array.from({ length: 9 }, (_, i) => scholar(`z${i}`, `Person${i} Surname${i}`));
    const store = makeStore({
      loadDoiPapers: vi.fn(async (cwids: string[]) => new Map(cwids.map((c) => [c, papersOf(c, 3)]))),
    });
    const api = makeApi({
      search: vi.fn(async () => {
        throw new OrcidHttpError(503, "https://pub.orcid.org/v3.0/expanded-search/");
      }),
    });
    expect((await runDoiSearch({ scholars: crowd, rows: [] }, store, api, ON)).ran).toBe(false);
    expect(api.search).toHaveBeenCalledTimes(5);
  });

  it("one failed scholar: the run goes on, they keep their row and are not stamped", async () => {
    const store = makeStore({ loadPriorRows: vi.fn(async () => [row("a2", ID_B)]) });
    const api = makeApi({
      search: vi.fn(async (q: string) => {
        if (q.includes("a2p")) throw new Error("network");
        const results = q.includes("a1p") ? [rec(ID_A, "Marisol", "Quenby")] : [];
        return { numFound: results.length, results };
      }),
    });
    const out = await runDoiSearch({ scholars: people, rows: [] }, store, api, ON);
    expect(out.ran).toBe(true);
    expect(out.searched).toEqual(["a1", "a3"]);
    expect(out.rows.map((r) => [r.cwid, r.orcid]).sort()).toEqual([["a1", ID_A], ["a2", ID_B]]);
  });

  it("two namesakes on one record: neither is written, whichever cohort the cap puts them in", async () => {
    const twins = [scholar("t1", "Marisol Quenby"), scholar("t2", "Marisol Quenby")];
    const twinPapers = new Map([
      ["t1", papersOf("t1p", 3)],
      ["t2", papersOf("t2p", 3)],
    ]);
    const stamped = new Map<string, Date>();
    let prior: SourceRow[] = [];
    const store = makeStore({
      loadDoiPapers: vi.fn(async () => twinPapers),
      loadPriorRows: vi.fn(async () => prior),
      loadSearchedAt: vi.fn(async () => new Map(stamped)),
      markSearched: vi.fn(async (cwids: string[], now: Date) => {
        for (const c of cwids) stamped.set(c, now);
      }),
    });
    const api = makeApi({
      search: vi.fn(async () => ({ numFound: 1, results: [rec(ID_A, "Marisol", "Quenby")] })),
      works: vi.fn(async () => worksWith([...twinPapers.get("t1")!, ...twinPapers.get("t2")!].map((p) => p.doi))),
    });
    const order: string[] = [];
    for (let run = 1; run <= 4; run++) {
      const out = await runDoiSearch({ scholars: twins, rows: [] }, store, api, { ...ON, ORCID_DOI_SEARCH_MAX: "1" });
      expect(out.rows).toEqual([]);
      order.push(...out.searched);
      prior = out.rows;
      await recordDoiSearched(out, store, new Date(Date.UTC(2026, 11, run)));
    }
    expect(order).toEqual(["t1", "t2", "t1", "t2"]);
    // A row one of them was written before the rule existed goes too.
    prior = [row("t2", ID_A)];
    expect((await runDoiSearch({ scholars: twins, rows: [] }, store, api, { ...ON, ORCID_DOI_SEARCH_MAX: "1" })).rows).toEqual([]);
  });

  it("a record that answers 404 / 409 on /works is skipped; the scholar's search still completes", async () => {
    const api = makeApi({
      search: vi.fn(async (q: string) => {
        const results = q.includes("a1p") ? [rec(ID_B, "Marisol", "Quenby"), rec(ID_A, "Marisol", "Quenby")] : [];
        return { numFound: results.length, results };
      }),
      works: vi.fn(async (orcid: string) => {
        if (orcid === ID_B) throw new OrcidHttpError(409, `https://pub.orcid.org/v3.0/${orcid}/works`);
        return worksWith(["10.5555/a1p.0", "10.5555/a1p.1", "10.5555/a1p.2"]);
      }),
    });
    const out = await runDoiSearch({ scholars: people, rows: [] }, makeStore(), api, ON);
    expect(out.searched).toEqual(["a1", "a2", "a3"]);
    expect(out.rows.map((r) => [r.cwid, r.orcid])).toEqual([["a1", ID_A]]);
  });

  it("scholars whose hit can never be read do not stall the rotation", async () => {
    const stuck = Array.from({ length: 6 }, (_, i) => scholar(`s${i}`, `Stuck${i} Surname${i}`));
    const fine = Array.from({ length: 4 }, (_, i) => scholar(`w${i}`, `Fine${i} Other${i}`));
    const store = makeStore({
      loadDoiPapers: vi.fn(async (cwids: string[]) => new Map(cwids.map((c) => [c, papersOf(c, 3)]))),
    });
    const api = makeApi({
      search: vi.fn(async (q: string) => {
        const s = stuck.find((x) => q.includes(`/${x.cwid}.`));
        const results = s ? [rec(ID_A, s.fullName.split(" ")[0]!, s.fullName.split(" ")[1]!)] : [];
        return { numFound: results.length, results };
      }),
      works: vi.fn(async () => {
        throw new OrcidHttpError(409, "https://pub.orcid.org/v3.0/x/works");
      }),
    });
    const out = await runDoiSearch({ scholars: [...stuck, ...fine], rows: [] }, store, api, ON);
    expect(out.ran).toBe(true);
    expect(out.searched).toHaveLength(10);
    expect(api.works).toHaveBeenCalledTimes(6);
  });

  it("a 4xx answer to a scholar's query: stamped, their row kept, not counted toward an outage", async () => {
    const crowd = Array.from({ length: 7 }, (_, i) => scholar(`z${i}`, `Person${i} Surname${i}`));
    const store = makeStore({
      loadDoiPapers: vi.fn(async (cwids: string[]) => new Map(cwids.map((c) => [c, papersOf(c, 3)]))),
      loadPriorRows: vi.fn(async () => [row("z0", ID_B)]),
    });
    const api = makeApi({
      search: vi.fn(async (q: string) => {
        if (!q.includes("/z6.")) throw new OrcidHttpError(400, "https://pub.orcid.org/v3.0/expanded-search/");
        return { numFound: 0, results: [] };
      }),
    });
    const out = await runDoiSearch({ scholars: crowd, rows: [] }, store, api, ON);
    expect(out.ran).toBe(true);
    expect(api.search).toHaveBeenCalledTimes(7);
    expect(out.searched).toHaveLength(7);
    expect(out.rows.map((r) => [r.cwid, r.orcid])).toEqual([["z0", ID_B]]);
  });

  it("a database error in the step is swallowed too", async () => {
    const store = makeStore({
      loadSearchedAt: vi.fn(async () => {
        throw new Error("table missing");
      }),
    });
    expect(await runDoiSearch({ scholars: people, rows: [] }, store, makeApi(), ON)).toEqual({
      ran: false,
      rows: [],
      searched: [],
    });
  });

  it("recordDoiSearched stamps the searched scholars and never throws", async () => {
    const now = new Date("2026-12-06T08:00:00Z");
    const store = makeStore();
    await recordDoiSearched({ ran: true, rows: [], searched: ["a1", "a2"] }, store, now);
    expect(store.markSearched).toHaveBeenCalledWith(["a1", "a2"], now);
    const broken = makeStore({
      markSearched: vi.fn(async () => {
        throw new Error("down");
      }),
    });
    await expect(recordDoiSearched({ ran: true, rows: [], searched: ["a1"] }, broken, now)).resolves.toBeUndefined();
  });
});

describe("expandedSearchAll result cap", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("stops paging once maxResults hits are in hand, and still reports num-found", async () => {
    const page = Array.from({ length: 200 }, (_, i) => rec(`0000-0000-0000-${String(i).padStart(4, "0")}`, "A", "B"));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ "num-found": 5000, "expanded-result": page })));
    vi.stubGlobal("fetch", fetchMock);
    const out = await expandedSearchAll('digital-object-ids:"10.5555/a.1"', 400);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out.numFound).toBe(5000);
    expect(out.results).toHaveLength(400);
  });
});

describe("the source is registered where sources are listed", () => {
  it("the sweep owns it, between Crossref and name", () => {
    expect(ORCID_SOURCES).toEqual(["orcid_email", "orcid_works", "orcid_crossref", "orcid_doi_search", "orcid_name"]);
    const both = [row("a1", ID_A, "orcid_name"), row("a1", ID_A, "orcid_doi_search")];
    expect(mergeForScholars(both, new Set(["a1"])).keep.map((r) => r.source)).toEqual(["orcid_doi_search"]);
  });

  it("the queue's How discovered filter lists it with its label", () => {
    expect(ORCID_CANDIDATE_SOURCES).toContain("orcid_doi_search");
    expect(isOrcidCandidateSource("orcid_doi_search")).toBe(true);
    expect(ORCID_SOURCE_LABEL.orcid_doi_search).toBe("ORCID search by DOI");
    // Every registry source has a label and a filter entry.
    for (const s of ORCID_SOURCES) expect(ORCID_SOURCE_LABEL[s]).toBeTruthy();
  });

  it("the profile evidence line names the papers", () => {
    expect(orcidEvidenceLine({ source: "orcid_doi_search", accepted: 4, rejected: 0 }, "Marisol")).toBe(
      "The ORCID record lists 4 of Marisol's papers",
    );
    expect(orcidEvidenceLine({ source: "orcid_doi_search", accepted: 3, rejected: 0 }, null)).toBe(
      "The ORCID record lists 3 of your papers",
    );
  });

  it("coverage grades it like shared works: strong at 3 papers, and counts it", () => {
    const c = (n: number) => ({ cwid: "x", orcid: ID_A, source: "orcid_doi_search", articlesAccepted: n, articlesRejected: 0 });
    expect(orcidVerdict([c(3)])).toEqual({ tier: "strong", orcid: ID_A, accepted: 0 });
    expect(orcidVerdict([c(2)]).tier).toBe("weak");
    const counts = inferenceSourceCounts([c(3)], new Set(["x"]));
    expect(counts.registryDoiSearch).toBe(1);
    expect(counts.registryWeak).toBe(0);
  });
});
