/**
 * One person with a Cornell NetID row and an active CWID row: one iD, kept on the
 * CWID (`lib/edit/linked-records.ts`). The reads, the confirm, and the evidence run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const audit = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/edit/audit", () => ({
  appendAuditRow: vi.fn(async (_tx: unknown, row: Record<string, unknown>) => {
    audit.rows.push(row);
  }),
}));

import {
  candidatesByPerson,
  linkedNetids,
  linkedOnFile,
  withLinkedOrcid,
} from "@/lib/edit/linked-records";
import { matchesQueueSearch } from "@/lib/edit/orcid-queue";
import {
  confirmPair,
  loadBestOpenSuggestions,
  loadQueueState,
  ORCID_QUEUE_ALL,
  OrcidQueueRefused,
} from "@/lib/edit/orcid-queue.server";
import { carryOrcidsFromRetired } from "@/etl/ithaca-roster/carry-orcid";
import { ownEmailVerified } from "@/etl/orcid-evidence/index";

const ID = "0000-0002-1825-0097";
const ID_B = "0000-0001-5109-3700";

type Row = Record<string, unknown>;
/** The Prisma `where` operators these reads use. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "OR") return (v as Row[]).some((w) => matches(row, w));
    const have = row[k] ?? null;
    if (v === null || typeof v !== "object") return have === v;
    const op = v as { in?: unknown[]; notIn?: unknown[]; not?: unknown };
    return (
      (!op.in || op.in.includes(have)) &&
      (!op.notIn || !op.notIn.includes(have)) &&
      (!("not" in op) || have !== op.not)
    );
  });
}
const table = (rows: Row[]) => ({
  findMany: vi.fn(async (a: { where?: Row } = {}) => rows.filter((r) => matches(r, a.where))),
  // A copy, as a read is: a later write must not change what was read.
  findFirst: vi.fn(async (a: { where?: Row }) => {
    const r = rows.find((x) => matches(x, a.where));
    return r ? { ...r } : null;
  }),
  findUnique: vi.fn(async (a: { where: Row }) => {
    const w = (a.where.cwid_orcid as Row | undefined) ?? a.where;
    const r = rows.find((x) => matches(x, w));
    return r ? { ...r } : null;
  }),
  count: vi.fn(async (a: { where?: Row }) => rows.filter((r) => matches(r, a.where)).length),
  updateMany: vi.fn(async (a: { where: Row; data: Row }) => {
    const hit = rows.filter((r) => matches(r, a.where));
    for (const r of hit) Object.assign(r, a.data);
    return { count: hit.length };
  }),
  deleteMany: vi.fn(async (a: { where: Row }) => {
    const gone = rows.filter((r) => matches(r, a.where));
    for (const r of gone) rows.splice(rows.indexOf(r), 1);
    return { count: gone.length };
  }),
  createMany: vi.fn(async (a: { data: Row[] }) => {
    rows.push(...a.data);
    return { count: a.data.length };
  }),
  upsert: vi.fn(),
});

const wcm = (cwid: string, over: Row = {}): Row => ({
  cwid,
  campus: "wcm",
  status: "active",
  deletedAt: null,
  netid: null,
  orcid: null,
  orcidConfirmMethod: null,
  orcidConfirmedAt: null,
  orcidConfirmedBy: null,
  ...over,
});
const ithaca = (cwid: string, over: Row = {}) =>
  wcm(cwid, { campus: "ithaca", status: "external", ...over });
const evidence = (cwid: string, orcid = ID): Row => ({
  cwid,
  orcid,
  band: "strong",
  onFile: false,
  shared: 1,
  worksTotal: 5,
  newWorks: 0,
  nameAgrees: true,
  competitor: false,
  instMatch: true,
});

function store(o: {
  scholars: Row[];
  links?: Row[];
  evidence?: Row[];
  candidates?: Row[];
  dismissals?: Row[];
  people?: Row[];
}) {
  const t = {
    scholar: table(o.scholars),
    scholarIdentityLink: table(o.links ?? []),
    orcidCandidateEvidence: table(o.evidence ?? []),
    orcidCandidate: table(o.candidates ?? []),
    orcidDismissal: table(o.dismissals ?? []),
    personOrcid: table(o.people ?? []),
  };
  const client = { ...t, $transaction: (fn: (tx: unknown) => unknown) => fn(t) };
  return { t, client: client as never };
}
const known = (cwid: string, netid: string): Row => ({ cwid, netid, band: "known" });
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof OrcidQueueRefused ? e.code : String(e)),
  );
const meta = { actor: "lib0001", impersonatedCwid: null, requestId: null, ts: new Date() };

beforeEach(() => {
  audit.rows = [];
});

describe("linkedNetids", () => {
  it("takes a known link and a NetID ED lists; never a strong or possible match", async () => {
    const { client } = store({
      scholars: [
        wcm("abc2001"),
        wcm("abc2002", { netid: "ab2" }),
        wcm("abc2003"),
        ithaca("ab1"),
        ithaca("ab2"),
        ithaca("ab3"),
      ],
      links: [
        known("abc2001", "ab1"),
        { cwid: "abc2003", netid: "ab3", band: "strong" },
      ],
    });
    expect([...(await linkedNetids(client))]).toEqual([
      ["ab1", "abc2001"],
      ["ab2", "abc2002"],
    ]);
    expect([...(await linkedNetids(client, ["ab2"]))]).toEqual([["ab2", "abc2002"]]);
    expect([...(await linkedNetids(client, ["abc2001"]))]).toEqual([["ab1", "abc2001"]]);
  });

  it("no link once the CWID row is inactive or gone, and none for a NetID two CWIDs claim or an id equal to the CWID", async () => {
    const { client } = store({
      scholars: [
        wcm("abc2001", { netid: "ab1", status: "suppressed" }),
        wcm("abc2002", { netid: "ab2", deletedAt: new Date() }),
        wcm("abc2003", { netid: "ab3" }),
        wcm("abc2004", { netid: "ab3" }),
        wcm("abc2005", { netid: "abc2005" }),
        ithaca("ab1"),
        ithaca("ab2"),
        ithaca("ab3"),
      ],
    });
    expect((await linkedNetids(client)).size).toBe(0);
  });
});

describe("the queue", () => {
  const both = () =>
    store({
      scholars: [wcm("abc2001", { netid: "ab1" }), ithaca("ab1")],
      evidence: [evidence("abc2001"), evidence("ab1")],
      candidates: [
        { cwid: "abc2001", orcid: ID, source: "rpm_inferred", sourceDetail: null },
        { cwid: "ab1", orcid: ID, source: "cornell_affiliation_manager", sourceDetail: null },
      ],
    });

  it("lists the person once, under the CWID, with both records' sources and the NetID", async () => {
    const st = await loadQueueState(both().client, ORCID_QUEUE_ALL);
    expect(st.open.map((p) => p.cwid)).toEqual(["abc2001"]);
    expect(st.sources.get(`abc2001|${ID}`)).toEqual(["cornell_affiliation_manager", "rpm_inferred"]);
    expect([...st.netids]).toEqual([["abc2001", "ab1"]]);
    expect((await loadQueueState(both().client, ORCID_QUEUE_ALL, undefined, "ab1")).open).toEqual([]);
  });

  it("the NetID row is gone from the queue when the CWID already has the iD (the reported case)", async () => {
    const { client } = store({
      scholars: [wcm("abc2001", { orcid: ID }), ithaca("ab1")],
      links: [known("abc2001", "ab1")],
      evidence: [evidence("ab1")],
    });
    expect((await loadQueueState(client, ORCID_QUEUE_ALL)).open).toEqual([]);
  });

  it("the CWID's suggestion counts for the Cornell row; the NetID finds the person", async () => {
    const best = await loadBestOpenSuggestions(both().client);
    expect(best.get("ab1")).toEqual(best.get("abc2001"));
    const s = { name: "Jane Doe", cwid: "abc2001", netid: "ab1", candidates: [] };
    expect(matchesQueueSearch(s, "AB1")).toBe(true);
    expect(matchesQueueSearch({ ...s, netid: undefined }, "ab1")).toBe(false);
  });
});

describe("confirmPair", () => {
  it("refuses the Cornell record: kept_on_cwid, nothing written", async () => {
    const { t, client } = store({
      scholars: [wcm("abc2001", { netid: "ab1" }), ithaca("ab1")],
      evidence: [evidence("ab1")],
    });
    expect(await code(confirmPair(client, { cwid: "ab1", orcid: ID }, meta))).toBe("kept_on_cwid");
    expect(t.scholar.updateMany).not.toHaveBeenCalled();
  });

  const heldByNetid = (method: string) => {
    const mine = wcm("abc2001", { netid: "ab1" });
    const cornell = ithaca("ab1", { orcid: ID, orcidConfirmMethod: method, orcidConfirmedBy: "lib0002" });
    return { mine, cornell, ...store({ scholars: [mine, cornell], evidence: [evidence("abc2001")] }) };
  };

  it("takes the iD off the person's Cornell record and puts it on the CWID, an audit row each", async () => {
    const { mine, cornell, t, client } = heldByNetid("librarian");
    await confirmPair(client, { cwid: "abc2001", orcid: ID }, meta);
    expect(mine).toMatchObject({ orcid: ID, orcidConfirmMethod: "librarian", orcidConfirmedBy: "lib0001" });
    expect(cornell).toMatchObject({ orcid: null, orcidConfirmMethod: null, orcidConfirmedBy: null });
    expect(audit.rows.map((r) => [r.targetEntityId, r.action])).toEqual([
      ["ab1", "orcid_set"],
      ["abc2001", "orcid_librarian_confirm"],
    ]);
    expect(audit.rows[0]).toMatchObject({
      beforeValues: { orcid: ID, method: "librarian", confirmed_by: "lib0002" },
      afterValues: { orcid: null, kept_on_cwid: "abc2001" },
    });
    // Their own iD: nothing is ruled out.
    expect(t.orcidDismissal.upsert).not.toHaveBeenCalled();
  });

  it("leaves an iD the person confirmed themselves where it is", async () => {
    const { cornell, client } = heldByNetid("authenticated");
    expect(await code(confirmPair(client, { cwid: "abc2001", orcid: ID }, meta))).toBe(
      "confirmed_by_person",
    );
    expect(cornell.orcid).toBe(ID);
  });

  it("still refuses an iD an unlinked person holds", async () => {
    const { client } = store({
      scholars: [wcm("abc2001"), ithaca("zz9", { orcid: ID })],
      evidence: [evidence("abc2001")],
    });
    expect(await code(confirmPair(client, { cwid: "abc2001", orcid: ID }, meta))).toBe("held_by_other");
  });
});

describe("coverage", () => {
  it("a Cornell row reads its iD from the CWID, past a dismissal of that iD left by a Move", async () => {
    const { client } = store({
      scholars: [wcm("abc2001", { netid: "ab1", orcid: ID }), ithaca("ab1"), ithaca("ab9")],
    });
    const rows = [
      { cwid: "ab1", orcid: null as string | null },
      { cwid: "ab9", orcid: null },
      { cwid: "ab7", orcid: ID_B },
    ];
    const r = withLinkedOrcid(
      rows,
      [
        { cwid: "ab1", orcid: ID },
        { cwid: "ab1", orcid: ID_B },
        { cwid: "ab7", orcid: ID_B },
      ],
      await linkedOnFile(client),
    );
    expect(r.rows.map((x) => x.orcid)).toEqual([ID, null, ID_B]);
    expect(r.dismissals).toEqual([
      { cwid: "ab1", orcid: ID_B },
      { cwid: "ab7", orcid: ID_B },
    ]);
  });
});

describe("the evidence run", () => {
  it("scores the NetID's candidates under the CWID, but not one ruled out on the NetID", () => {
    const c = (cwid: string, orcid: string, source: string) => ({ cwid, orcid, source });
    expect(
      candidatesByPerson(
        [c("abc2001", ID, "rpm_inferred"), c("ab1", ID, "orcid_name"), c("ab1", ID_B, "orcid_name"), c("ab5", ID_B, "orcid_name")],
        new Map([["ab1", "abc2001"]]),
        new Set([`ab1|${ID_B}`]),
      ),
    ).toEqual([c("abc2001", ID, "rpm_inferred"), c("abc2001", ID, "orcid_name"), c("ab5", ID_B, "orcid_name")]);
  });

  it("an address on the Cornell record is not the scholar's own: no auto-confirm on it", () => {
    const r = (email: string | null) => ({ evidenceDetail: { email } });
    expect(ownEmailVerified(r("jd@med.cornell.edu"), { email: "JD@med.cornell.edu" })).toBe(true);
    expect(ownEmailVerified(r("ab1@cornell.edu"), { email: "jd@med.cornell.edu" })).toBe(false);
    expect(ownEmailVerified(r(null), { email: null })).toBe(false);
  });
});

describe("a retired CWID's ORCID decisions go to the NetID", () => {
  const CONFIRMED = new Date("2026-11-01T00:00:00Z");
  const RETIRED = new Date("2027-01-05T00:00:00Z");
  const retired = (over: Row = {}) =>
    wcm("abc2001", {
      netid: "ab1",
      deletedAt: RETIRED,
      orcid: ID,
      orcidConfirmMethod: "librarian",
      orcidConfirmedAt: CONFIRMED,
      orcidConfirmedBy: "lib0001",
      ...over,
    });
  const no = (cwid: string, orcid: string, dismissedAt = CONFIRMED, over: Row = {}): Row => ({
    cwid,
    orcid,
    dismissedAt,
    dismissedBy: "lib0001",
    reason: "not_this_person",
    keptOrcid: null,
    otherCwid: null,
    ...over,
  });

  it("copies the iD, how it was confirmed and the iDs ruled out, once, with an audit row", async () => {
    const [from, to] = [retired(), ithaca("ab1")];
    const dismissals = [no("abc2001", ID_B)];
    const { client } = store({ scholars: [from, to], dismissals });
    expect(await carryOrcidsFromRetired(client)).toEqual({ carried: ["ab1"], held: [], dismissals: 1 });
    expect(to).toMatchObject({
      orcid: ID,
      orcidConfirmMethod: "librarian",
      orcidConfirmedAt: CONFIRMED,
      orcidConfirmedBy: "lib0001",
    });
    // The retired row keeps its copy: a CWID that comes back has lost nothing.
    expect(from.orcid).toBe(ID);
    expect(dismissals.map((d) => [d.cwid, d.orcid])).toEqual([
      ["abc2001", ID_B],
      ["ab1", ID_B],
    ]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      actorCwid: "ETL",
      targetEntityId: "ab1",
      action: "orcid_set",
      afterValues: { orcid: ID, carried_from_cwid: "abc2001" },
    });
    expect(await carryOrcidsFromRetired(client)).toEqual({ carried: [], held: [], dismissals: 0 });
  });

  it("also when ED has already made the NetID row its own", async () => {
    const to = wcm("ab1");
    const { client } = store({ scholars: [retired(), to] });
    expect((await carryOrcidsFromRetired(client)).carried).toEqual(["ab1"]);
    expect(to.orcid).toBe(ID);
  });

  it("clears the ruled-out mark a Move to the CWID left on the NetID, but not a later one", async () => {
    const left = [no("ab1", ID, CONFIRMED, { reason: "removed" })];
    const a = store({ scholars: [retired(), ithaca("ab1")], dismissals: left });
    expect((await carryOrcidsFromRetired(a.client)).carried).toEqual(["ab1"]);
    expect(left).toEqual([]);

    // Removed from the NetID after the carry: it must not come back the next night.
    const later = [no("ab1", ID, new Date("2027-02-01T00:00:00Z"), { reason: "removed" })];
    const b = store({
      scholars: [retired({ deletedAt: new Date("2027-02-02T00:00:00Z") }), ithaca("ab1")],
      dismissals: later,
    });
    expect((await carryOrcidsFromRetired(b.client)).carried).toEqual([]);
    expect(later).toHaveLength(1);
  });

  it.each([
    ["the CWID is still active", [retired({ deletedAt: null }), ithaca("ab1")]],
    ["the CWID is hidden but still in ED", [retired({ deletedAt: null, status: "suppressed" }), ithaca("ab1")]],
    ["nobody confirmed the iD", [retired({ orcidConfirmMethod: null }), ithaca("ab1")]],
    ["the NetID row is gone too", [retired(), ithaca("ab1", { deletedAt: RETIRED })]],
    ["the NetID row has an iD", [retired(), ithaca("ab1", { orcid: ID_B })]],
    ["two CWIDs claim the NetID", [retired(), wcm("abc2002", { netid: "ab1", deletedAt: RETIRED }), ithaca("ab1")]],
  ])("nothing when %s", async (_name, scholars) => {
    const { t, client } = store({ scholars });
    expect((await carryOrcidsFromRetired(client)).carried).toEqual([]);
    expect(t.scholar.updateMany).not.toHaveBeenCalled();
  });

  it("not an iD another person has on file, in Scholars or not; it is reported", async () => {
    const a = store({ scholars: [retired(), ithaca("ab1"), wcm("zzz9001", { orcid: ID })] });
    expect(await carryOrcidsFromRetired(a.client)).toMatchObject({ carried: [], held: ["ab1"] });
    const b = store({ scholars: [retired(), ithaca("ab1")], people: [{ cwid: "zzz9002", orcid: ID }] });
    expect(await carryOrcidsFromRetired(b.client)).toMatchObject({ carried: [], held: ["ab1"] });
  });
});
