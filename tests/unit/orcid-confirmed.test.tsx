/**
 * The ORCID queue's Confirmed view: iDs already on file, for rechecking.
 *
 *   - Pure rules: the reasons to recheck, the read-only rule, filter, sort.
 *   - Loaders (real, over a fake Prisma client): the scope (a superuser sees
 *     everyone, a unit administrator only their people), each reason, the
 *     default list (worth rechecking only), Bulk review read from the audit row,
 *     a recheck that the evidence has since overtaken, the card.
 *   - Routes: the flags, the session, View as, the scope; Still correct stamps
 *     and audits; Remove clears the iD and writes the `removed` dismissal; an iD
 *     the person confirmed is refused on the server for both.
 *   - Client: the third mode, its default list, the card, C and X (X asks
 *     twice), the read-only card, and a How confirmed count that opens its rows.
 *   - Undo (`ORCID_COMPARE_VIEW`): the real `recheck` and `undo` routes, each
 *     Undo putting back exactly what was there, every refusal writing nothing,
 *     the audit row; on the page, the Undo button and Z, Remove on one press.
 *   - Move to the other scholar (`ORCID_COMPARE_VIEW`): the Remove and the
 *     Confirm in one transaction, each refusal writing nothing, who may be the
 *     destination, the scope on both people, its Undo; on the page, when the
 *     button is there, M, and the row, toast and Undo that follow.
 *
 * Every person, CWID and iD here is invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const ID_A = "0000-0002-1825-0097";
const ID_C = "0000-0001-5109-3700";
const ID_D = "0000-0002-9079-593X";
const ID_E = "0000-0003-1415-9269";
const ID_F = "0000-0002-1694-233X";
const ID_G = "0000-0001-2345-6789";
const ID_H = "0000-0002-7183-4569";
const ID_I = "0000-0003-0000-0011";
const ID_J = "0000-0002-0000-0014";

type Scholar = {
  orcid: string | null;
  orcidConfirmMethod: string | null;
  orcidConfirmedAt: Date | null;
  orcidConfirmedBy: string | null;
  orcidRecheckedAt: Date | null;
  orcidRecheckedBy: string | null;
  fullName: string;
  primaryDepartment: string | null;
  status?: string;
  campus?: string;
  deletedAt?: Date | null;
};
type Evidence = {
  cwid: string;
  orcid: string;
  band: string;
  competitor?: boolean;
  nameAgrees?: boolean;
  onFile?: boolean;
  changedAt?: Date | null;
  computedAt?: Date;
  detail?: Record<string, unknown>;
  shared?: number;
  worksTotal?: number;
};

const h = vi.hoisted(() => {
  const state = {
    scholars: new Map<string, unknown>(),
    evidence: [] as unknown[],
    candidates: [] as Array<{ cwid: string; orcid: string; source: string }>,
    dismissals: [] as Array<Record<string, unknown>>,
    audit: [] as Array<{
      cwid: string;
      action: string;
      after_values: Record<string, unknown>;
      /** Rows the routes wrote (`keepAudit`): who, and what was there before. */
      actor?: string;
      before_values?: Record<string, unknown>;
    }>,
    /** The audit table cannot be read (no SELECT grant). */
    auditFails: false,
    /** The reader is behind: it has none of the rows the routes wrote. */
    auditBehind: false,
    /** A transaction that throws leaves nothing behind, as the database's does. */
    rollback: false,
  };
  return {
    state,
    session: vi.fn(),
    units: vi.fn(),
    readEditRequest: vi.fn(),
    appendAuditRow: vi.fn(),
    resolveUnit: vi.fn(),
    reachMany: vi.fn(),
    reflect: vi.fn(),
    revoke: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    /** One call per `db.write.$transaction`. */
    tx: vi.fn(),
  };
});

const scholars = () => h.state.scholars as Map<string, Scholar>;
const evidence = () => h.state.evidence as Evidence[];

/** A Prisma stand-in over `h.state`, enough for the loaders and the writes. */
function fakeClient() {
  const row = (cwid: string, s: Scholar) => ({
    cwid,
    slug: cwid,
    preferredName: s.fullName,
    postnominal: null,
    roleCategory: "full_time_faculty",
    primaryTitle: "Professor",
    status: "active",
    campus: "wcm",
    deletedAt: null,
    ...s,
  });
  const live = (s: Scholar) =>
    !s.deletedAt &&
    ((s.status ?? "active") === "active" || (s.status === "external" && s.campus === "ithaca"));
  const full = (e: Evidence) => ({
    cwid: e.cwid,
    orcid: e.orcid,
    band: e.band,
    instMatch: true,
    historyMatch: false,
    emailVerified: false,
    nameAgrees: e.nameAgrees ?? true,
    shared: e.shared ?? 2,
    competitor: e.competitor ?? false,
    competitorCwids: [],
    competitorOrcids: [],
    worksTotal: e.worksTotal ?? 6,
    newWorks: 4,
    newWorksSample: [],
    onFile: e.onFile ?? false,
    changedAt: e.changedAt ?? null,
    computedAt: e.computedAt ?? new Date("2026-11-30T08:00:00Z"),
    evidenceDetail: {
      names: {
        orcid: { credit: null, given: "Dana", family: "Kimura", other: [] },
        givenAgrees: true,
        surnameRule: "same",
      },
      institutions: [],
      shared: [],
      competitors: { cwids: [], orcids: [] },
      sources: [],
      ...(e.detail ?? {}),
    },
  });
  return {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("FROM orcid_candidate_evidence")) {
        return evidence()
          .filter((e) => scholars().get(e.cwid)?.orcid === e.orcid)
          .map((e) => {
            const d = full(e).evidenceDetail as Record<string, unknown>;
            const b = d.byline as Record<string, unknown> | undefined;
            return {
              cwid: e.cwid,
              orcid: e.orcid,
              band: e.band,
              // As the driver returns them: TINYINT as a number, JSON scalars as text.
              competitor: e.competitor ? 1 : 0,
              nameAgrees: (e.nameAgrees ?? true) ? 1 : 0,
              worksTotal: e.worksTotal ?? 6,
              changedAt: e.changedAt ?? null,
              computedAt: e.computedAt ?? new Date("2026-11-30T08:00:00Z"),
              nameOnly: d.nameOnly === undefined ? null : String(d.nameOnly),
              rpmRejected: d.rpmRejected === undefined ? null : String(d.rpmRejected),
              bylineRejected: b?.rejected === undefined ? null : String(b.rejected),
              bylineHolders: Array.isArray(b?.otherHolders) ? b.otherHolders.length : null,
              bylineIds: Array.isArray(b?.otherIds) ? b.otherIds.length : null,
            };
          });
      }
      if (h.state.auditFails) throw new Error("SELECT command denied");
      // `loadOnFileDecisions`: one actor's rows of one action, latest first.
      if (sql.includes("actor_cwid"))
        return h.state.audit
          .filter(
            (a) =>
              !h.state.auditBehind &&
              a.cwid === values[0] &&
              a.actor === values[1] &&
              a.action === values[2],
          )
          .map((a) => ({ before_values: a.before_values, after_values: a.after_values }))
          .reverse();
      if (sql.includes("'$.evidence.worksTotal'"))
        return h.state.audit
          .filter((a) => a.action === "orcid_librarian_confirm")
          .map((a) => ({
            cwid: a.cwid,
            orcid: a.after_values.orcid as string,
            worksTotal: (a.after_values.evidence as { worksTotal?: number } | undefined)?.worksTotal,
          }))
          // JSON scalars come back as text.
          .filter((a) => a.worksTotal !== undefined)
          .map((a) => ({ ...a, worksTotal: String(a.worksTotal) }));
      if (sql.includes("'$.bulk'"))
        return h.state.audit
          .filter((a) => a.action === "orcid_librarian_confirm" && a.after_values.bulk === true)
          .map((a) => ({ cwid: a.cwid, orcid: a.after_values.orcid as string }));
      return h.state.audit
        .filter((a) => a.cwid === values[0])
        .map((a) => ({ action: a.action, after_values: a.after_values }));
    }),
    scholar: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            cwid?: { in?: string[]; not?: string };
            orcid?: { not: null } | string;
            deletedAt?: null;
          };
        }) =>
          [...scholars()]
            .filter(([c]) => !where.cwid?.in || where.cwid.in.includes(c))
            .filter(([c]) => !where.cwid?.not || where.cwid.not !== c)
            .filter(([, s]) =>
              typeof where.orcid === "string"
                ? s.orcid === where.orcid
                : !where.orcid || s.orcid !== null,
            )
            // `QUEUE_SCHOLAR_WHERE` is spread in whenever the population matters.
            .filter(([, s]) => !("deletedAt" in where) || live(s))
            .map(([c, s]) => row(c, s)),
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { cwid: { in: string[] }; orcid: string } }) => {
          const hit = [...scholars()].find(([c, s]) => where.cwid.in.includes(c) && s.orcid === where.orcid);
          return hit ? row(...hit) : null;
        },
      ),
      findUnique: vi.fn(async ({ where }: { where: { cwid: string } }) => {
        const s = scholars().get(where.cwid);
        return s ? row(where.cwid, s) : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            cwid: string;
            orcid: string | null;
            orcidConfirmMethod?: string | null;
            orcidConfirmedBy?: string;
            orcidRecheckedBy?: string;
            orcidRecheckedAt?: Date;
          };
          data: Partial<Scholar>;
        }) => {
          const s = scholars().get(where.cwid);
          if (!s || s.orcid !== where.orcid) return { count: 0 };
          if ("orcidConfirmMethod" in where && s.orcidConfirmMethod !== where.orcidConfirmMethod)
            return { count: 0 };
          if ("orcidConfirmedBy" in where && s.orcidConfirmedBy !== where.orcidConfirmedBy)
            return { count: 0 };
          if ("orcidRecheckedBy" in where && s.orcidRecheckedBy !== where.orcidRecheckedBy)
            return { count: 0 };
          if (
            "orcidRecheckedAt" in where &&
            s.orcidRecheckedAt?.getTime() !== where.orcidRecheckedAt?.getTime()
          )
            return { count: 0 };
          Object.assign(s, data);
          return { count: 1 };
        },
      ),
    },
    orcidCandidateEvidence: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: {
            onFile?: boolean;
            cwid?: string | { in: string[] };
            orcid?: string;
            band?: { in: string[] };
          };
        }) =>
          evidence()
            .filter((e) => where.onFile === undefined || (e.onFile ?? false) === where.onFile)
            .filter(
              (e) =>
                !where.cwid ||
                (typeof where.cwid === "string" ? e.cwid === where.cwid : where.cwid.in.includes(e.cwid)),
            )
            .filter((e) => !where.orcid || e.orcid === where.orcid)
            .filter((e) => !where.band || where.band.in.includes(e.band))
            .map(full),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { cwid_orcid: { cwid: string; orcid: string } } }) => {
          const e = evidence().find(
            (x) => x.cwid === where.cwid_orcid.cwid && x.orcid === where.cwid_orcid.orcid,
          );
          return e ? full(e) : null;
        },
      ),
    },
    orcidCandidate: {
      findMany: vi.fn(
        async ({ where }: { where: { cwid: string | { in: string[] }; orcid?: string } }) =>
          h.state.candidates
            .filter((c) =>
              typeof where.cwid === "string" ? c.cwid === where.cwid : where.cwid.in.includes(c.cwid),
            )
            .filter((c) => !where.orcid || c.orcid === where.orcid)
            .map((c) => ({ ...c, sourceDetail: null })),
      ),
    },
    orcidDismissal: {
      findMany: vi.fn(async ({ where }: { where: { cwid: string | { in: string[] } } }) =>
        h.state.dismissals.filter((d) =>
          typeof where.cwid === "string"
            ? d.cwid === where.cwid
            : where.cwid.in.includes(d.cwid as string),
        ),
      ),
      upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => {
        h.state.dismissals.push({
          keptOrcid: null,
          otherCwid: null,
          dismissedAt: new Date("2026-12-03T15:00:00Z"),
          ...create,
        });
        return create;
      }),
      findUnique: vi.fn(
        async ({ where }: { where: { cwid_orcid: { cwid: string; orcid: string } } }) =>
          h.state.dismissals.find(
            (d) => d.cwid === where.cwid_orcid.cwid && d.orcid === where.cwid_orcid.orcid,
          ) ?? null,
      ),
      count: vi.fn(
        async ({ where }: { where: { cwid: string; reason: string; dismissedAt: { gt: Date } } }) =>
          h.state.dismissals.filter(
            (d) =>
              d.cwid === where.cwid &&
              d.reason === where.reason &&
              (d.dismissedAt as Date) > where.dismissedAt.gt,
          ).length,
      ),
      deleteMany: vi.fn(async ({ where }: { where: { cwid: string; orcid: string } }) => {
        const before = h.state.dismissals.length;
        h.state.dismissals = h.state.dismissals.filter(
          (d) => !(d.cwid === where.cwid && d.orcid === where.orcid),
        );
        return { count: before - h.state.dismissals.length };
      }),
    },
    scholarIdentityLink: { findMany: vi.fn(async (): Promise<{ cwid: string; netid: string }[]> => []) },
    personOrcid: { count: vi.fn(async () => 0) },
    orcidAuthentication: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    publicationAuthor: { count: vi.fn(async () => 212) },
  };
}

const client = vi.hoisted(() => ({ current: null as unknown }));
/** The fake, as its mocks (assertions). */
const fake = () => client.current as ReturnType<typeof fakeClient>;
/** The fake, as the loaders' client. */
const db = () => client.current as never;

vi.mock("@/lib/db", () => ({
  db: {
    get read() {
      return client.current;
    },
    write: {
      $transaction: async (fn: (tx: unknown) => unknown) => {
        h.tx();
        if (!h.state.rollback) return fn(client.current);
        const { scholars, dismissals, audit } = h.state;
        const kept = structuredClone({ scholars, dismissals, audit });
        try {
          return await fn(client.current);
        } catch (err) {
          Object.assign(h.state, kept);
          throw err;
        }
      },
    },
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, refresh: h.refresh }) }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: h.session }));
vi.mock("@/lib/edit/manageable-units", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/manageable-units")>()),
  loadManageableUnits: h.units,
}));
vi.mock("@/lib/edit/request", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: h.appendAuditRow }));
vi.mock("@/lib/edit/unit-scholar-authz", () => ({
  resolveEditableUnitViaUnitAdmin: h.resolveUnit,
  scholarsEditableViaUnitAdmin: h.reachMany,
}));
vi.mock("@/lib/edit/revalidation", () => ({ reflectOverviewEdit: h.reflect }));
vi.mock("@/lib/edit/orcid-connect", () => ({ revokeStoredTokens: h.revoke }));

import { GET as listRoute } from "@/app/api/edit/orcid-queue/confirmed/route";
import { GET as cardRoute } from "@/app/api/edit/orcid-queue/confirmed/scholar/route";
import { POST as recheck } from "@/app/api/edit/orcid-queue/recheck/route";
import { POST as undoRoute } from "@/app/api/edit/orcid-queue/undo/route";
import { OrcidQueue } from "@/components/edit/orcid-queue";
import {
  compareConfirmed,
  EMPTY_ORCID_CONFIRMED_FILTER,
  groupConfirmed,
  isPersonConfirmedMethod,
  matchesConfirmedFilter,
  recheckReasons,
  recheckSentence,
  type OrcidConfirmedCard,
  type OrcidConfirmedList,
  type OrcidRecheckFacts,
} from "@/lib/edit/orcid-confirmed";
import { loadOrcidConfirmed, loadOrcidConfirmedCard } from "@/lib/edit/orcid-confirmed.server";
import { EMPTY_ORCID_QUEUE_FILTER } from "@/lib/edit/orcid-queue";

const SUPER = { cwid: "lib0001", isSuperuser: true };
const STEWARD = { cwid: "cs00001", isSuperuser: false, isCommsSteward: true };
const UNIT_ADMIN = { cwid: "ua00001", isSuperuser: false };
const DEPT = { kind: "department", code: "N1000" };
const NO_UNITS = { departments: [], divisions: [], centers: [], cores: [], institutions: [], total: 0 };
/** The scholars the unit administrator's department covers. */
const REACH = ["aa0001", "dd0004", "ee0005"];

const person = (fullName: string, over: Partial<Scholar> = {}): Scholar => ({
  orcid: null,
  orcidConfirmMethod: null,
  orcidConfirmedAt: null,
  orcidConfirmedBy: null,
  orcidRecheckedAt: null,
  orcidRecheckedBy: null,
  fullName,
  primaryDepartment: "Surgery",
  ...over,
});
const confirmed = (
  fullName: string,
  orcid: string,
  method: string | null,
  at: string | null,
  over: Partial<Scholar> = {},
) =>
  person(fullName, {
    orcid,
    orcidConfirmMethod: method,
    orcidConfirmedAt: at ? new Date(at) : null,
    orcidConfirmedBy: method === "email_verified" ? "ETL" : method ? "lib0001" : null,
    ...over,
  });

function seed() {
  h.state.scholars = new Map<string, Scholar>([
    ["lib0001", person("Rosa Delgado", { primaryDepartment: "Library" })],
    // Librarian, one at a time: now Conflicting, a rejected paper, no source left,
    // and another person is a strong match for the same iD.
    ["aa0001", confirmed("Daniel Kimura", ID_A, "librarian", "2026-11-04T15:00:00Z")],
    ["bb0002", person("Dana Kimura", { primaryDepartment: "Neuroscience" })],
    // Bulk review: thin evidence, found by the name search only.
    ["cc0003", confirmed("Jia Zhou", ID_C, "librarian", "2026-11-26T15:00:00Z")],
    // Unit administrator: Moderate, a real source. Nothing to recheck.
    ["dd0004", confirmed("Marisol Reyes", ID_D, "unit_admin", "2026-12-02T15:00:00Z")],
    // The person's own confirm, weak now: listed under All, never worth rechecking.
    ["ee0005", confirmed("Thomas Brandt", ID_E, "self", "2026-10-29T15:00:00Z")],
    // The ETL's email confirm, not scored yet.
    ["ff0006", confirmed("Ana Lima", ID_F, "email_verified", "2026-10-20T15:00:00Z")],
    // Rechecked after the evidence last changed: no longer worth rechecking.
    [
      "gg0007",
      confirmed("Omar Haddad", ID_G, "librarian", "2026-10-01T15:00:00Z", {
        orcidRecheckedAt: new Date("2026-11-20T15:00:00Z"),
        orcidRecheckedBy: "lib0001",
      }),
    ],
    // Rechecked, but the evidence changed after that: worth rechecking again.
    [
      "hh0008",
      confirmed("Lena Fischer", ID_H, "librarian", "2026-10-01T15:00:00Z", {
        orcidRecheckedAt: new Date("2026-11-01T15:00:00Z"),
        orcidRecheckedBy: "lib0001",
      }),
    ],
    // WCM Identity's value, never confirmed in Scholars.
    ["ii0009", confirmed("Iris Novak", ID_I, null, null)],
    // Signed in to ORCID.
    ["jj0010", confirmed("Jun Park", ID_J, "authenticated", "2026-11-11T15:00:00Z")],
    // An iD on file for someone who has left: not in the queue's population.
    ["kk0011", confirmed("Karl Olsen", "0000-0002-0000-0030", "librarian", null, { deletedAt: new Date() })],
  ]);
  const changed = new Date("2026-11-10T08:00:00Z");
  h.state.evidence = [
    {
      cwid: "aa0001",
      orcid: ID_A,
      band: "weak",
      competitor: true,
      onFile: true,
      changedAt: changed,
      detail: { rpmRejected: 6 },
    },
    // Dana Kimura's open Strong pair for the iD Daniel holds.
    { cwid: "bb0002", orcid: ID_A, band: "strong", changedAt: changed },
    { cwid: "cc0003", orcid: ID_C, band: "weak", onFile: true, changedAt: changed, detail: { nameOnly: true } },
    { cwid: "dd0004", orcid: ID_D, band: "moderate", onFile: true, changedAt: changed },
    { cwid: "ee0005", orcid: ID_E, band: "weak", onFile: true, changedAt: changed },
    { cwid: "gg0007", orcid: ID_G, band: "weak", onFile: true, changedAt: changed },
    { cwid: "hh0008", orcid: ID_H, band: "weak", onFile: true, changedAt: changed },
    { cwid: "ii0009", orcid: ID_I, band: "weak", nameAgrees: false, onFile: true, changedAt: changed },
    {
      cwid: "jj0010",
      orcid: ID_J,
      band: "strong",
      onFile: true,
      changedAt: changed,
      detail: { byline: { papers: [], total: 2, rejected: 0, otherHolders: ["zz0099"], otherIds: [] } },
    },
  ] satisfies Evidence[];
  h.state.candidates = [
    { cwid: "cc0003", orcid: ID_C, source: "orcid_name" },
    { cwid: "dd0004", orcid: ID_D, source: "orcid_works" },
    { cwid: "ee0005", orcid: ID_E, source: "rpm_inferred" },
    { cwid: "ff0006", orcid: ID_F, source: "orcid_email" },
    { cwid: "gg0007", orcid: ID_G, source: "rpm_inferred" },
    { cwid: "hh0008", orcid: ID_H, source: "rpm_inferred" },
    { cwid: "ii0009", orcid: ID_I, source: "identity" },
    { cwid: "jj0010", orcid: ID_J, source: "rpm_inferred" },
    { cwid: "bb0002", orcid: ID_A, source: "orcid_works" },
  ];
  h.state.dismissals = [];
  h.state.audit = [
    {
      cwid: "aa0001",
      action: "orcid_librarian_confirm",
      after_values: {
        orcid: ID_A,
        method: "librarian",
        band: "shared_only",
        evidence: { shared: 4, nameAgrees: true, competitor: false },
      },
    },
    {
      cwid: "cc0003",
      action: "orcid_librarian_confirm",
      after_values: { orcid: ID_C, method: "librarian", band: "strong", bulk: true },
    },
    // An earlier confirm of a different iD for the same person: not this decision.
    {
      cwid: "cc0003",
      action: "orcid_librarian_confirm",
      after_values: { orcid: ID_J, method: "librarian", band: "weak" },
    },
  ];
  h.state.auditFails = false;
  h.state.auditBehind = false;
  h.state.rollback = false;
}

const byCwid = (l: OrcidConfirmedList) => new Map(l.rows.map((r) => [r.cwid, r]));

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.stubEnv("ORCID_LIBRARIAN_QUEUE", "on");
  vi.stubEnv("ORCID_CONFIRMED_VIEW", "on");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  seed();
  client.current = fakeClient();
  // The card's one live read (the name on the ORCID record): not public here.
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
  h.session.mockResolvedValue(SUPER);
  h.units.mockResolvedValue(NO_UNITS);
  h.resolveUnit.mockImplementation(async (actor: string, cwid: string) =>
    actor === UNIT_ADMIN.cwid && REACH.includes(cwid) ? DEPT : null,
  );
  h.reachMany.mockImplementation(
    async (actor: string, cwids: string[]) =>
      new Set(actor === UNIT_ADMIN.cwid ? cwids.filter((c) => REACH.includes(c)) : []),
  );
});

describe("pure rules", () => {
  const facts: OrcidRecheckFacts = {
    band: "strong",
    competitor: false,
    nameOnly: false,
    rpmRejected: 0,
    bylineContested: false,
    sources: ["orcid_works"],
    otherStrong: false,
  };

  it("no reason when the evidence holds", () => {
    expect(recheckReasons(facts)).toEqual([]);
    // Not scored yet, with a live source: nothing says it is wrong.
    expect(recheckReasons({ ...facts, band: null })).toEqual([]);
  });

  it("each reason, from stored facts only", () => {
    expect(recheckReasons({ ...facts, band: "weak" })).toEqual(["weak"]);
    expect(recheckReasons({ ...facts, competitor: true })).toEqual(["contested"]);
    expect(recheckReasons({ ...facts, bylineContested: true })).toEqual(["contested"]);
    expect(recheckReasons({ ...facts, rpmRejected: 1 })).toEqual(["contested"]);
    expect(recheckReasons({ ...facts, otherStrong: true })).toEqual(["other_strong"]);
    expect(recheckReasons({ ...facts, sources: ["orcid_name"] })).toEqual(["name_only"]);
    expect(recheckReasons({ ...facts, sources: ["orcid_name", "identity"] })).toEqual([]);
    expect(recheckReasons({ ...facts, sources: [] })).toEqual(["no_candidate"]);
    // Scored as name-only, and even the name search no longer returns it.
    expect(recheckReasons({ ...facts, sources: [], nameOnly: true })).toEqual([
      "name_only",
      "no_candidate",
    ]);
  });

  it("an iD the person vouched for is read-only; staff, ETL and Identity values are not", () => {
    for (const m of ["self", "proxy", "authenticated", "something_new"])
      expect(isPersonConfirmedMethod(m)).toBe(true);
    for (const m of ["librarian", "unit_admin", "email_verified", null])
      expect(isPersonConfirmedMethod(m)).toBe(false);
  });

  it("filter and sort", async () => {
    const { rows } = await loadOrcidConfirmed(db(), { all: true }, "all");
    const pick = (f: Partial<typeof EMPTY_ORCID_CONFIRMED_FILTER>) =>
      rows
        .filter((r) => matchesConfirmedFilter(r, { ...EMPTY_ORCID_CONFIRMED_FILTER, ...f }))
        .map((r) => r.cwid)
        .sort();
    expect(pick({ hows: ["person"] })).toEqual(["ee0005"]);
    expect(pick({ hows: ["bulk", "identity"] })).toEqual(["cc0003", "ii0009"]);
    expect(pick({ evidence: ["none"] })).toEqual(["ff0006"]);
    expect(pick({ evidence: ["moderate", "strong"] })).toEqual(["dd0004", "jj0010"]);
    expect(pick({ rechecked: "yes" })).toEqual(["gg0007"]);
    expect(pick({ q: "kimura" })).toEqual(["aa0001"]);
    expect(pick({ q: "DD0004" })).toEqual(["dd0004"]);
    expect(pick({ q: ID_C.replace(/-/g, "") })).toEqual(["cc0003"]);
    expect(pick({ departments: ["Surgery"] })).toHaveLength(9);
    expect(pick({ departments: ["Neuroscience"] })).toEqual([]);

    const order = (sort: Parameters<typeof compareConfirmed>[0]) =>
      [...rows].sort(compareConfirmed(sort)).map((r) => r.cwid);
    // Conflicting first (most reasons first), Thin evidence, up the bands; not scored last.
    expect(order("weakest")).toEqual([
      "aa0001",
      "ii0009",
      "cc0003",
      "ee0005",
      "hh0008",
      "gg0007",
      "dd0004",
      "jj0010",
      "ff0006",
    ]);
    expect(order("recent").slice(0, 2)).toEqual(["dd0004", "cc0003"]);
    expect(order("recent").at(-1)).toBe("ii0009");
    expect(order("name").slice(0, 3)).toEqual(["ee0005", "hh0008", "gg0007"]);
  });
});

describe("loadOrcidConfirmed", () => {
  it("a superuser: every live scholar with an iD on file, how each was confirmed, and its reasons", async () => {
    const all = await loadOrcidConfirmed(db(), { all: true }, "all");
    const rows = byCwid(all);
    // The departed scholar and the two with no iD are not listed.
    expect([...rows.keys()].sort()).toEqual([
      "aa0001",
      "cc0003",
      "dd0004",
      "ee0005",
      "ff0006",
      "gg0007",
      "hh0008",
      "ii0009",
      "jj0010",
    ]);
    expect(rows.get("aa0001")).toMatchObject({
      name: "Daniel Kimura",
      orcid: ID_A,
      how: "librarian",
      band: "weak",
      competitor: true,
      reasons: ["contested", "other_strong", "weak", "no_candidate"],
      rechecked: false,
      worth: true,
    });
    // Bulk review is read from the confirm's audit row.
    expect(rows.get("cc0003")).toMatchObject({ how: "bulk", reasons: ["weak", "name_only"] });
    expect(rows.get("dd0004")).toMatchObject({ how: "unit_admin", band: "moderate", reasons: [], worth: false });
    expect(rows.get("ff0006")).toMatchObject({ how: "email_verified", band: null, reasons: [], worth: false });
    expect(rows.get("ii0009")).toMatchObject({ how: "identity", at: null, worth: true });
    // A byline that prints the iD on someone else's papers contests a Strong iD.
    expect(rows.get("jj0010")).toMatchObject({ how: "authenticated", reasons: ["contested"] });
    expect(all.counts).toEqual({
      total: 9,
      worth: 4,
      how: {
        person: 1,
        authenticated: 1,
        librarian: 3,
        bulk: 1,
        unit_admin: 1,
        email_verified: 1,
        identity: 1,
      },
    });
  });

  it("the default list is the rows worth rechecking, with the counts still over everyone", async () => {
    const list = await loadOrcidConfirmed(db(), { all: true });
    expect(list.view).toBe("recheck");
    expect(list.rows.map((r) => r.cwid).sort()).toEqual(["aa0001", "cc0003", "hh0008", "ii0009"]);
    expect(list.rows.every((r) => r.worth)).toBe(true);
    expect(list.counts.total).toBe(9);
  });

  it("an iD the person confirmed is never worth rechecking, whatever the evidence", async () => {
    const rows = byCwid(await loadOrcidConfirmed(db(), { all: true }, "all"));
    expect(rows.get("ee0005")).toMatchObject({ how: "self", band: "weak", worth: false });
    expect(rows.get("ee0005")!.reasons).toContain("weak");
    expect(rows.get("jj0010")!.worth).toBe(false);
  });

  it("Still correct holds until the evidence changes again", async () => {
    const rows = byCwid(await loadOrcidConfirmed(db(), { all: true }, "all"));
    // Rechecked 11-20, evidence last changed 11-10.
    expect(rows.get("gg0007")).toMatchObject({ rechecked: true, worth: false });
    // Rechecked 11-01, evidence changed 11-10.
    expect(rows.get("hh0008")).toMatchObject({ rechecked: false, worth: true });
    // Another person's Strong pair changing counts as a change too.
    scholars().get("aa0001")!.orcidRecheckedAt = new Date("2026-11-20T15:00:00Z");
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "all")).get("aa0001")!.rechecked).toBe(true);
    (evidence().find((e) => e.cwid === "bb0002") as Evidence).changedAt = new Date("2026-11-27T08:00:00Z");
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "all")).get("aa0001")!.rechecked).toBe(false);
  });

  it("a recheck stamped before the iD was confirmed does not stand", async () => {
    Object.assign(scholars().get("gg0007")!, { orcidConfirmedAt: new Date("2026-11-25T15:00:00Z") });
    const rows = byCwid(await loadOrcidConfirmed(db(), { all: true }, "all"));
    expect(rows.get("gg0007")!.rechecked).toBe(false);
  });

  it("another person's pair is a reason only while it is open: not once dismissed, not below Strong", async () => {
    h.state.dismissals = [{ cwid: "bb0002", orcid: ID_A }];
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "all")).get("aa0001")!.reasons).not.toContain(
      "other_strong",
    );
    h.state.dismissals = [];
    (evidence().find((e) => e.cwid === "bb0002") as Evidence).band = "moderate";
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "all")).get("aa0001")!.reasons).not.toContain(
      "other_strong",
    );
  });

  it("an unreadable audit table folds Bulk review into Librarian; the list still loads", async () => {
    h.state.auditFails = true;
    const all = await loadOrcidConfirmed(db(), { all: true }, "all");
    expect(byCwid(all).get("cc0003")!.how).toBe("librarian");
    expect(all.counts.how).toMatchObject({ librarian: 4, bulk: 0 });
  });

  it("a unit administrator: only the people their units cover, counts included", async () => {
    const scope = { all: false as const, actor: UNIT_ADMIN.cwid };
    const all = await loadOrcidConfirmed(db(), scope, "all");
    expect(all.rows.map((r) => r.cwid).sort()).toEqual(["aa0001", "dd0004", "ee0005"]);
    expect(all.counts).toMatchObject({ total: 3, worth: 1 });
    expect((await loadOrcidConfirmed(db(), scope)).rows.map((r) => r.cwid)).toEqual(["aa0001"]);
    // A viewer with no unit grant sees nobody.
    const none = await loadOrcidConfirmed(db(), { all: false, actor: STEWARD.cwid }, "all");
    expect(none.rows).toEqual([]);
    expect(none.counts.total).toBe(0);
  });
});

describe("loadOrcidConfirmedCard", () => {
  it("the iD on file as the card's one row, who confirmed it, evidence then and now, and the reasons with names", async () => {
    const c = (await loadOrcidConfirmedCard(db(), "aa0001", { all: true }))!;
    expect(c).toMatchObject({
      how: "librarian",
      readOnly: false,
      then: { band: "shared_only", shared: 4, nameAgrees: true, competitor: false },
      scoredAt: "2026-11-30T08:00:00.000Z",
      rechecked: false,
      recheckedAt: null,
      openCandidates: 0,
    });
    expect(c.card).toMatchObject({
      cwid: "aa0001",
      name: "Daniel Kimura",
      reciterTotal: 212,
      onFile: { orcid: ID_A, how: "librarian", by: "lib0001", byName: "Rosa Delgado" },
    });
    expect(c.card.candidates).toHaveLength(1);
    expect(c.card.candidates[0]).toMatchObject({
      orcid: ID_A,
      state: "on_file",
      band: "weak",
      competitor: true,
      autoConfirmed: false,
    });
    expect(c.reasons).toEqual([
      { code: "contested" },
      {
        code: "other_strong",
        others: [{ cwid: "bb0002", name: "Dana Kimura", department: "Neuroscience" }],
      },
      { code: "weak" },
      { code: "no_candidate" },
    ]);
  });

  it("Bulk review and no evidence kept: `then` carries the band alone; nothing when the row has none", async () => {
    const bulk = (await loadOrcidConfirmedCard(db(), "cc0003", { all: true }))!;
    expect(bulk.how).toBe("bulk");
    expect(bulk.then).toEqual({ band: "strong", shared: null, nameAgrees: null, competitor: null });
    // The ETL's email confirm and the person's own confirm keep no band.
    expect((await loadOrcidConfirmedCard(db(), "ff0006", { all: true }))!.then).toBeNull();
    expect((await loadOrcidConfirmedCard(db(), "ee0005", { all: true }))!.then).toBeNull();
  });

  it("not scored yet: no row, no reasons from evidence", async () => {
    const c = (await loadOrcidConfirmedCard(db(), "ff0006", { all: true }))!;
    expect(c.card.candidates).toEqual([]);
    expect(c.scoredAt).toBeNull();
    expect(c.reasons).toEqual([]);
    expect(c.card.onFile).toMatchObject({ how: "email_verified", by: "ETL", byName: null });
  });

  it("read-only for the person's own confirm; the recheck and who made it; other open iDs counted", async () => {
    expect((await loadOrcidConfirmedCard(db(), "ee0005", { all: true }))!.readOnly).toBe(true);
    expect((await loadOrcidConfirmedCard(db(), "jj0010", { all: true }))!.readOnly).toBe(true);
    const g = (await loadOrcidConfirmedCard(db(), "gg0007", { all: true }))!;
    expect(g).toMatchObject({
      rechecked: true,
      recheckedAt: "2026-11-20T15:00:00.000Z",
      recheckedBy: "lib0001",
      recheckedByName: "Rosa Delgado",
    });
    // Two more iDs in the evidence table for gg0007: one open, one ruled out.
    evidence().push({ cwid: "gg0007", orcid: ID_J, band: "moderate" }, { cwid: "gg0007", orcid: ID_I, band: "weak" });
    h.state.dismissals = [{ cwid: "gg0007", orcid: ID_I, dismissedAt: new Date(), dismissedBy: null }];
    expect((await loadOrcidConfirmedCard(db(), "gg0007", { all: true }))!.openCandidates).toBe(1);
  });

  it("null for a scholar with no iD on file, one who has left, and one outside a unit administrator's scope", async () => {
    expect(await loadOrcidConfirmedCard(db(), "bb0002", { all: true })).toBeNull();
    expect(await loadOrcidConfirmedCard(db(), "kk0011", { all: true })).toBeNull();
    const scope = { all: false as const, actor: UNIT_ADMIN.cwid };
    expect(await loadOrcidConfirmedCard(db(), "cc0003", scope)).toBeNull();
    const mine = (await loadOrcidConfirmedCard(db(), "aa0001", scope))!;
    // The other claimant is outside their units: flagged, and not named anywhere.
    expect(mine.reasons.find((r) => r.code === "other_strong")!.others).toEqual([
      { cwid: null, name: null, department: null, outOfScope: true },
    ]);
    expect(JSON.stringify(mine)).not.toMatch(/bb0002|Dana Kimura|Neuroscience/);
  });
});

describe("ORCID_COMPARE_VIEW: the On file rules and loaders", () => {
  const facts: OrcidRecheckFacts = {
    band: "strong",
    competitor: false,
    nameOnly: false,
    rpmRejected: 0,
    bylineContested: false,
    sources: ["orcid_works"],
    otherStrong: false,
  };
  const on = { compare: true };

  it("ReCiter's rejections are their own reason; the rest of contested stays", () => {
    expect(recheckReasons({ ...facts, rpmRejected: 2 }, true)).toEqual(["rejected"]);
    expect(
      recheckReasons({ ...facts, bylineContested: true, bylineRejected: 1, bylineOthers: false }, true),
    ).toEqual(["rejected"]);
    expect(
      recheckReasons({ ...facts, bylineContested: true, bylineRejected: 1, bylineOthers: true }, true),
    ).toEqual(["rejected", "contested"]);
    expect(recheckReasons({ ...facts, competitor: true }, true)).toEqual(["contested"]);
    // Off: one reason, as before.
    expect(recheckReasons({ ...facts, rpmRejected: 2, bylineRejected: 1, worksTotal: 0 })).toEqual([
      "contested",
    ]);
  });

  it("a record with no works now is a reason, unless it had none or a verified email holds it", () => {
    expect(recheckReasons({ ...facts, worksTotal: 0 }, true)).toEqual(["empty"]);
    expect(recheckReasons({ ...facts, worksTotal: 0, worksThen: 6 }, true)).toEqual(["empty"]);
    expect(recheckReasons({ ...facts, worksTotal: 0, worksThen: 0 }, true)).toEqual([]);
    expect(recheckReasons({ ...facts, band: "email_verified", worksTotal: 0 }, true)).toEqual([]);
    // Not scored: nothing says the record is empty.
    expect(recheckReasons({ ...facts, band: null, worksTotal: null }, true)).toEqual([]);
  });

  it("the reasons come in the design's order", () => {
    expect(
      recheckReasons(
        { ...facts, band: "weak", otherStrong: true, rpmRejected: 1, worksTotal: 0, sources: ["orcid_name"] },
        true,
      ),
    ).toEqual(["other_strong", "rejected", "empty", "name_only", "weak"]);
  });

  it("each reason as the row says it", () => {
    const other = { name: "Dana Kimura", shared: 11, more: 0 };
    expect(recheckSentence("other_strong", { worksTotal: 19, other }, null)).toBe(
      "11 of 19 works are Dana Kimura’s",
    );
    expect(recheckSentence("other_strong", { worksTotal: 0, other }, null)).toBe(
      "Dana Kimura is a strong match for this iD",
    );
    expect(recheckSentence("rejected", { rejected: 3 }, null)).toBe("3 rejected papers carry this iD");
    expect(recheckSentence("rejected", { rejected: 1 }, null)).toBe("1 rejected paper carries this iD");
    expect(recheckSentence("empty", { worksThen: 6 }, null)).toBe("Had 6 works when confirmed, 0 now");
    expect(recheckSentence("empty", { worksThen: 1 }, null)).toBe("Had 1 work when confirmed, 0 now");
    expect(recheckSentence("empty", {}, null)).toBe("0 works on the record now");
    expect(recheckSentence("weak", {}, "Conflicting")).toBe("The evidence is now Conflicting");
  });

  it("the list with the flag off carries none of it", async () => {
    const off = await loadOrcidConfirmed(db(), { all: true }, "all");
    expect(off).not.toHaveProperty("confirmers");
    for (const r of off.rows) {
      expect(r).not.toHaveProperty("by");
      expect(r).not.toHaveProperty("why");
      expect(r.reasons).not.toContain("rejected");
      expect(r.reasons).not.toContain("empty");
    }
    const card = (await loadOrcidConfirmedCard(db(), "aa0001", { all: true }))!;
    expect(card).not.toHaveProperty("alsoFits");
  });

  it("the list: who confirmed each iD by full name, and the facts behind each sentence", async () => {
    Object.assign(evidence().find((e) => e.cwid === "bb0002")!, { shared: 11 });
    const all = await loadOrcidConfirmed(db(), { all: true }, "all", on);
    const rows = byCwid(all);
    expect(rows.get("aa0001")).toMatchObject({
      by: "lib0001",
      reasons: ["other_strong", "rejected", "contested", "weak", "no_candidate"],
      why: { rejected: 6, worksTotal: 6, other: { name: "Dana Kimura", shared: 11, more: 0 } },
    });
    // The person's own, the ETL's and an Identity value have no confirmer to name.
    expect(rows.get("ee0005")!.by).toBe("person");
    expect(rows.get("jj0010")!.by).toBe("person");
    expect(rows.get("ff0006")!.by).toBe("auto");
    expect(rows.get("ii0009")!.by).toBe("auto");
    expect(all.confirmers).toEqual({ lib0001: "Rosa Delgado" });
    // The same people are worth rechecking: the split moves nobody.
    expect(all.counts.worth).toBe(4);
    const pick = (f: Partial<typeof EMPTY_ORCID_CONFIRMED_FILTER>) =>
      all.rows
        .filter((r) => matchesConfirmedFilter(r, { ...EMPTY_ORCID_CONFIRMED_FILTER, ...f }))
        .map((r) => r.cwid)
        .sort();
    expect(pick({ by: ["auto"] })).toEqual(["ff0006", "ii0009"]);
    expect(pick({ by: ["lib0001"] })).toEqual(["aa0001", "cc0003", "dd0004", "gg0007", "hh0008"]);
    expect(pick({ why: "other_strong" })).toEqual(["aa0001"]);
    // A row is listed under its first reason only.
    expect(pick({ why: "rejected" })).toEqual([]);
  });

  it("a confirmer with no scholar row is named from the directory, else maps to their CWID", async () => {
    scholars().get("aa0001")!.orcidConfirmedBy = "xx0404";
    scholars().get("cc0003")!.orcidConfirmedBy = "yy0505";
    const list = await loadOrcidConfirmed(db(), { all: true }, "recheck", on);
    expect(list.confirmers).toMatchObject({ xx0404: "xx0404" });
    const directory = vi.fn(async () => new Map([["xx0404", { name: "Priya Nair" }]]));
    const named = await loadOrcidConfirmed(db(), { all: true }, "recheck", { ...on, directory });
    expect(named.confirmers).toMatchObject({ xx0404: "Priya Nair", yy0505: "yy0505" });
    // Only the confirmers no scholar row names are asked for.
    expect(directory).toHaveBeenCalledWith(expect.not.arrayContaining(["lib0001"]));
  });

  it("the list for a unit administrator: a claimant outside their units is not named, nor their works counted", async () => {
    Object.assign(evidence().find((e) => e.cwid === "bb0002")!, { shared: 11 });
    Object.assign(evidence().find((e) => e.cwid === "aa0001")!, { worksTotal: 19 });
    const scope = { all: false as const, actor: UNIT_ADMIN.cwid };
    const row = async () => byCwid(await loadOrcidConfirmed(db(), scope, "recheck", on)).get("aa0001")!;
    expect((await row()).reasons).toContain("other_strong");
    expect((await row()).why).not.toHaveProperty("other");
    expect(recheckSentence("other_strong", (await row()).why, null)).toBe(
      "Another scholar is a strong match for this iD",
    );
    // In their units: named, with the works they share.
    h.reachMany.mockImplementation(async (_: string, cwids: string[]) => new Set(cwids));
    expect((await row()).why!.other).toEqual({ name: "Dana Kimura", shared: 11, more: 0 });
  });

  it("No works on the record adds its row to To recheck, with the works it had when the audit row kept them", async () => {
    Object.assign(evidence().find((e) => e.cwid === "dd0004")!, { worksTotal: 0 });
    expect((await loadOrcidConfirmed(db(), { all: true }, "all")).counts.worth).toBe(4);
    const without = await loadOrcidConfirmed(db(), { all: true }, "recheck", on);
    expect(without.counts.worth).toBe(5);
    expect(byCwid(without).get("dd0004")).toMatchObject({ reasons: ["empty"], why: { worksTotal: 0 } });
    expect(byCwid(without).get("dd0004")!.why).not.toHaveProperty("worksThen");
    h.state.audit.push({
      cwid: "dd0004",
      action: "orcid_librarian_confirm",
      after_values: { orcid: ID_D, band: "moderate", evidence: { worksTotal: 6 } },
    });
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "recheck", on)).get("dd0004")!.why).toMatchObject({
      worksThen: 6,
    });
    // An unreadable audit table: the reason stands on what the record has now.
    h.state.auditFails = true;
    expect(byCwid(await loadOrcidConfirmed(db(), { all: true }, "recheck", on)).get("dd0004")).toMatchObject({
      reasons: ["empty"],
    });
  });

  it("grouping: by reason in the chips' order, then the rest; by department; or one flat list", async () => {
    const { rows } = await loadOrcidConfirmed(db(), { all: true }, "all", on);
    expect(groupConfirmed(rows, "reason").map((g) => [g.label, g.rows.map((r) => r.cwid)])).toEqual([
      ["Works belong to another scholar", ["aa0001"]],
      ["Found by name search only", ["cc0003"]],
      ["Other reasons", ["ii0009", "ee0005", "hh0008", "gg0007", "jj0010"]],
      ["No reason to recheck", ["dd0004", "ff0006"]],
    ]);
    expect(groupConfirmed(rows, "dept").map((g) => [g.label, g.rows.length])).toEqual([["Surgery", 9]]);
    expect(groupConfirmed(rows, "name")).toHaveLength(1);
    expect(groupConfirmed(rows, "name")[0]!.label).toBeNull();
    expect(groupConfirmed([], "reason")).toEqual([]);
  });

  it("the card: the other scholar's own evidence for the iD, their publications and iD on file", async () => {
    Object.assign(evidence().find((e) => e.cwid === "bb0002")!, { shared: 11, worksTotal: 19 });
    const c = (await loadOrcidConfirmedCard(db(), "aa0001", { all: true }, on))!;
    expect(c.alsoFits).toHaveLength(1);
    expect(c.alsoFits![0]).toMatchObject({
      cwid: "bb0002",
      name: "Dana Kimura",
      slug: "bb0002",
      department: "Neuroscience",
      reciterTotal: 212,
      onFile: null,
      row: { cwid: "bb0002", orcid: ID_A, band: "strong", shared: 11, worksTotal: 19, state: "queue" },
    });
    expect(c.alsoFits![0]!.row.sources).toEqual(["orcid_works"]);
    expect(c.reasons.map((r) => r.code)).toEqual([
      "other_strong",
      "rejected",
      "contested",
      "weak",
      "no_candidate",
    ]);
    // Nobody else fits: an empty list, and the card is otherwise the same.
    expect((await loadOrcidConfirmedCard(db(), "cc0003", { all: true }, on))!.alsoFits).toEqual([]);
  });

  it("the card for a unit administrator: a claimant outside their units is counted, never named", async () => {
    Object.assign(evidence().find((e) => e.cwid === "bb0002")!, { shared: 11, worksTotal: 19 });
    const scope = { all: false as const, actor: UNIT_ADMIN.cwid };
    const c = (await loadOrcidConfirmedCard(db(), "aa0001", scope, on))!;
    expect(c.alsoFits).toEqual([]);
    expect(c.reasons.find((r) => r.code === "other_strong")!.others).toEqual([
      { cwid: null, name: null, department: null, outOfScope: true },
    ]);
    expect(JSON.stringify(c)).not.toMatch(/bb0002|Dana Kimura/);
    // In their units: the column is there.
    h.reachMany.mockImplementation(async (_: string, cwids: string[]) => new Set(cwids));
    expect((await loadOrcidConfirmedCard(db(), "aa0001", scope, on))!.alsoFits).toHaveLength(1);
  });

  it("the routes read ORCID_COMPARE_VIEW", async () => {
    const list = async () =>
      (await (
        await listRoute(get("/api/edit/orcid-queue/confirmed?view=all"))
      ).json()) as OrcidConfirmedList;
    const card = async () =>
      (await (
        await cardRoute(get("/api/edit/orcid-queue/confirmed/scholar?cwid=aa0001"))
      ).json()) as OrcidConfirmedCard;
    expect(await list()).not.toHaveProperty("confirmers");
    expect(await card()).not.toHaveProperty("alsoFits");
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    expect((await list()).confirmers).toEqual({ lib0001: "Rosa Delgado" });
    expect((await card()).alsoFits).toHaveLength(1);
  });
});

function post(
  body: Record<string, unknown>,
  session: Record<string, unknown> = SUPER,
  impersonatedCwid: string | null = null,
) {
  h.readEditRequest.mockResolvedValue({
    ok: true,
    ctx: {
      session,
      realCwid: session.cwid as string,
      impersonatedCwid,
      body,
      requestId: "req-1",
    },
  });
  return new Request("http://x/api/edit/orcid-queue/recheck", { method: "POST" }) as never;
}
const get = (path: string) =>
  ({ nextUrl: new URL(`http://x${path}`) }) as unknown as Parameters<typeof listRoute>[0];
const audits = () =>
  h.appendAuditRow.mock.calls.map(
    (c) =>
      c[1] as {
        action: string;
        actorCwid: string;
        targetEntityId: string;
        beforeValues: Record<string, unknown>;
        afterValues: Record<string, unknown>;
      },
  );

describe("POST /api/edit/orcid-queue/recheck", () => {
  const STILL = { cwid: "aa0001", orcid: ID_A, action: "still_correct" };
  const REMOVE = { cwid: "aa0001", orcid: ID_A, action: "remove" };

  it.each([["ORCID_LIBRARIAN_QUEUE"], ["ORCID_CONFIRMED_VIEW"]])(
    "404 with %s off, before the preamble",
    async (flag) => {
      vi.stubEnv(flag, "off");
      for (const body of [STILL, REMOVE]) expect((await recheck(post(body))).status).toBe(404);
      expect(h.readEditRequest).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["still_correct", STILL],
    ["remove", REMOVE],
  ])("%s: View as is refused, nothing written", async (_n, body) => {
    const res = await recheck(post(body, SUPER, "aa0001"));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("impersonation_refused");
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it.each([
    ["still_correct", STILL],
    ["remove", REMOVE],
  ])("%s: a viewer with no unit grant is 403 not_in_scope, nothing written", async (_n, body) => {
    const res = await recheck(post(body, STEWARD));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("not_in_scope");
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("400 on a bad iD or action, before any write", async () => {
    expect((await recheck(post({ ...STILL, orcid: "0000-0002-1825-0090" }))).status).toBe(400);
    expect((await recheck(post({ ...STILL, action: "replace" }))).status).toBe(400);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
  });

  it("Still correct: stamps who and when, leaves the iD alone, audits orcid_librarian_recheck", async () => {
    const res = await recheck(post(STILL));
    expect(res.status).toBe(200);
    expect(fake().scholar.updateMany).toHaveBeenCalledTimes(1);
    expect(fake().scholar.updateMany).toHaveBeenCalledWith({
      where: { cwid: "aa0001", orcid: ID_A },
      data: { orcidRecheckedAt: expect.any(Date), orcidRecheckedBy: "lib0001" },
    });
    expect(scholars().get("aa0001")).toMatchObject({ orcid: ID_A, orcidConfirmMethod: "librarian" });
    expect(audits()).toEqual([
      expect.objectContaining({
        action: "orcid_librarian_recheck",
        actorCwid: "lib0001",
        targetEntityId: "aa0001",
        beforeValues: { orcid: ID_A, method: "librarian", rechecked_at: null },
        afterValues: { orcid: ID_A, method: "librarian", band: "weak", still_correct: true },
      }),
    ]);
    expect(h.state.dismissals).toEqual([]);
    // The profile shows the same iD: nothing to re-reflect.
    expect(h.reflect).not.toHaveBeenCalled();
    // It has left Worth rechecking.
    expect((await loadOrcidConfirmed(db(), { all: true })).rows.map((r) => r.cwid)).not.toContain("aa0001");
  });

  it("Remove: the iD and its confirmation come off file, the pair is dismissed as removed, one orcid_set audit row", async () => {
    scholars().get("aa0001")!.orcidRecheckedAt = new Date("2026-11-20T15:00:00Z");
    scholars().get("aa0001")!.orcidRecheckedBy = "lib0001";
    const res = await recheck(post(REMOVE));
    expect(res.status).toBe(200);
    expect(scholars().get("aa0001")).toMatchObject({
      orcid: null,
      orcidConfirmedAt: null,
      orcidConfirmMethod: null,
      orcidConfirmedBy: null,
      // The recheck vouched for the iD that is gone.
      orcidRecheckedAt: null,
      orcidRecheckedBy: null,
    });
    expect(fake().orcidDismissal.upsert).toHaveBeenCalledWith({
      where: { cwid_orcid: { cwid: "aa0001", orcid: ID_A } },
      create: { cwid: "aa0001", orcid: ID_A, dismissedBy: "lib0001", reason: "removed" },
      update: {},
    });
    expect(audits()).toEqual([
      expect.objectContaining({
        action: "orcid_set",
        actorCwid: "lib0001",
        beforeValues: { orcid: ID_A },
        afterValues: {
          orcid: null,
          removed: true,
          dismissed: [ID_A],
          recheck_remove: true,
          method: "librarian",
          band: "weak",
        },
      }),
    ]);
    expect(h.reflect).toHaveBeenCalledWith("aa0001");
  });

  it.each([
    ["an email auto-confirm", "ff0006", ID_F],
    ["an unconfirmed Identity value", "ii0009", ID_I],
    ["a unit administrator's confirm", "dd0004", ID_D],
  ])("Remove is allowed on %s", async (_n, cwid, orcid) => {
    expect((await recheck(post({ cwid, orcid, action: "remove" }))).status).toBe(200);
    expect(scholars().get(cwid)!.orcid).toBeNull();
  });

  it.each([
    ["self", "ee0005", ID_E],
    ["authenticated", "jj0010", ID_J],
    ["proxy", "ee0005", ID_E],
  ])(
    "an iD confirmed by the person (%s) is read-only: 409 for Still correct and Remove, nothing written",
    async (method, cwid, orcid) => {
      scholars().get(cwid)!.orcidConfirmMethod = method;
      for (const action of ["still_correct", "remove"]) {
        const res = await recheck(post({ cwid, orcid, action }));
        expect(res.status).toBe(409);
        expect((await res.json()).error).toBe("confirmed_by_person");
      }
      expect(scholars().get(cwid)).toMatchObject({ orcid, orcidRecheckedAt: null });
      expect(fake().scholar.updateMany).not.toHaveBeenCalled();
      expect(fake().orcidDismissal.upsert).not.toHaveBeenCalled();
      expect(h.appendAuditRow).not.toHaveBeenCalled();
    },
  );

  it("409 state_changed when a different iD is on file by now; 404 for a scholar that is gone", async () => {
    for (const action of ["still_correct", "remove"]) {
      const res = await recheck(post({ cwid: "aa0001", orcid: ID_C, action }));
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("state_changed");
    }
    expect(scholars().get("aa0001")!.orcid).toBe(ID_A);
    const gone = await recheck(post({ cwid: "zz9999", orcid: ID_A, action: "remove" }));
    expect(gone.status).toBe(404);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("Remove: the person confirming the same iD between the read and the write wins (409, nothing removed)", async () => {
    // The self-confirm commits after `readRecheckable` and `writeScholarOrcid`
    // have both read the row, and before the UPDATE.
    const real = fake().scholar.updateMany.getMockImplementation()!;
    fake().scholar.updateMany.mockImplementationOnce(async (args) => {
      Object.assign(scholars().get("aa0001")!, {
        orcidConfirmMethod: "self",
        orcidConfirmedBy: "aa0001",
      });
      return real(args);
    });
    const res = await recheck(post(REMOVE));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("state_changed");
    expect(fake().scholar.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { cwid: "aa0001", orcid: ID_A, orcidConfirmMethod: "librarian" },
      }),
    );
    expect(scholars().get("aa0001")).toMatchObject({ orcid: ID_A, orcidConfirmMethod: "self" });
    expect(fake().orcidDismissal.upsert).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });

  it("Remove on an Identity value nobody confirmed asks for a NULL method, and removes it", async () => {
    expect((await recheck(post({ cwid: "ii0009", orcid: ID_I, action: "remove" }))).status).toBe(200);
    expect(fake().scholar.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { cwid: "ii0009", orcid: ID_I, orcidConfirmMethod: null },
      }),
    );
  });

  it("a unit administrator: their own people only, the unit on the audit row", async () => {
    const out = await recheck(post({ cwid: "cc0003", orcid: ID_C, action: "remove" }, UNIT_ADMIN));
    expect(out.status).toBe(403);
    expect(scholars().get("cc0003")!.orcid).toBe(ID_C);

    expect((await recheck(post(STILL, UNIT_ADMIN))).status).toBe(200);
    expect(scholars().get("aa0001")!.orcidRecheckedBy).toBe("ua00001");
    expect(audits().at(-1)!.afterValues).toMatchObject({
      edited_via: "unit_admin",
      via_unit_type: "department",
      via_unit_code: "N1000",
    });
    expect((await recheck(post(REMOVE, UNIT_ADMIN))).status).toBe(200);
    expect(audits().at(-1)).toMatchObject({
      action: "orcid_set",
      actorCwid: "ua00001",
      afterValues: { removed: true, edited_via: "unit_admin", via_unit_code: "N1000" },
    });
  });

  it("a unit administrator may not Remove an email auto-confirm; Still correct stands", async () => {
    Object.assign(scholars().get("aa0001")!, { orcidConfirmMethod: "email_verified" });
    const n = audits().length;
    const res = await recheck(post(REMOVE, UNIT_ADMIN));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("librarian_only");
    expect(scholars().get("aa0001")!.orcid).toBe(ID_A);
    expect(audits()).toHaveLength(n);
    expect((await recheck(post(STILL, UNIT_ADMIN))).status).toBe(200);
    // A librarian may.
    expect((await recheck(post(REMOVE))).status).toBe(200);
  });
});

describe("POST /api/edit/orcid-queue/undo: decisions made on the On file tab (ORCID_COMPARE_VIEW)", () => {
  const STILL = { cwid: "aa0001", orcid: ID_A, action: "still_correct" };
  const REMOVE = { cwid: "aa0001", orcid: ID_A, action: "remove" };
  const UNDO_STILL = { cwid: "aa0001", rechecked: ID_A };
  const UNDO_REMOVE = { cwid: "aa0001", removed: ID_A };
  const OTHER_SUPER = { cwid: "lib0002", isSuperuser: true };
  const EARLIER = new Date("2026-11-20T15:00:00.000Z");

  const undo = (
    item: Record<string, unknown>,
    session: Record<string, unknown> = SUPER,
    impersonatedCwid: string | null = null,
  ) => undoRoute(post({ items: [item] }, session, impersonatedCwid));
  const result = async (res: Response) =>
    ((await res.json()) as { results: Array<{ cwid: string; ok: boolean; code?: string }> })
      .results[0]!;
  const snap = (cwid = "aa0001") => structuredClone(scholars().get(cwid)!);
  /** A decision is made; what was written up to here is the baseline. */
  const decided = async (body: Record<string, unknown>, session = SUPER) => {
    expect((await recheck(post(body, session))).status).toBe(200);
    const writes = fake().scholar.updateMany.mock.calls.length;
    const rows = h.appendAuditRow.mock.calls.length;
    const after = snap(body.cwid as string);
    const dismissals = structuredClone(h.state.dismissals);
    /** The Undo was refused: nothing was written. */
    return async (res: Response, code: string) => {
      expect(await result(res)).toEqual({ cwid: body.cwid, ok: false, code });
      expect(fake().scholar.updateMany.mock.calls.length).toBe(writes);
      expect(h.appendAuditRow.mock.calls.length).toBe(rows);
      expect(scholars().get(body.cwid as string)).toEqual(after);
      expect(h.state.dismissals).toEqual(dismissals);
      expect(h.reflect).toHaveBeenCalledTimes(body.action === "remove" ? 1 : 0);
    };
  };

  beforeEach(() => {
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    // The rows the routes write can be read back, as from the audit table.
    h.appendAuditRow.mockImplementation(
      async (
        _tx: unknown,
        row: {
          targetEntityId: string;
          action: string;
          actorCwid: string;
          beforeValues: Record<string, unknown>;
          afterValues: Record<string, unknown>;
        },
      ) => {
        h.state.audit.push({
          cwid: row.targetEntityId,
          action: row.action,
          actor: row.actorCwid,
          before_values: row.beforeValues,
          after_values: row.afterValues,
        });
      },
    );
    return () => h.appendAuditRow.mockReset();
  });

  it("Still correct, never rechecked before: Undo clears the stamp and changes nothing else", async () => {
    const before = snap();
    await decided(STILL);
    expect(audits()[0]).toMatchObject({
      action: "orcid_librarian_recheck",
      beforeValues: { orcid: ID_A, method: "librarian", rechecked_at: null, rechecked_by: null },
      afterValues: { still_correct: true, decided_at: scholars().get("aa0001")!.orcidRecheckedAt!.toISOString() },
    });
    const at = scholars().get("aa0001")!.orcidRecheckedAt!;

    expect(await result(await undo(UNDO_STILL))).toEqual({ cwid: "aa0001", ok: true });
    expect(scholars().get("aa0001")).toEqual(before);
    expect(fake().scholar.updateMany).toHaveBeenLastCalledWith({
      where: { cwid: "aa0001", orcid: ID_A, orcidRecheckedBy: "lib0001", orcidRecheckedAt: at },
      data: { orcidRecheckedAt: null, orcidRecheckedBy: null },
    });
    expect(audits()).toHaveLength(2);
    expect(audits()[1]).toEqual(
      expect.objectContaining({
        action: "orcid_librarian_undo",
        actorCwid: "lib0001",
        targetEntityId: "aa0001",
        fieldsChanged: null,
        beforeValues: {
          orcid: ID_A,
          method: "librarian",
          rechecked_at: at.toISOString(),
          rechecked_by: "lib0001",
        },
        afterValues: {
          orcid: ID_A,
          method: "librarian",
          undid: "still_correct",
          rechecked_at: null,
          rechecked_by: null,
        },
      }),
    );
    expect(h.state.dismissals).toEqual([]);
    // The profile shows the same iD throughout.
    expect(h.reflect).not.toHaveBeenCalled();
    // It is back in To recheck.
    expect((await loadOrcidConfirmed(db(), { all: true })).rows.map((r) => r.cwid)).toContain("aa0001");
  });

  it("Still correct over an earlier recheck: Undo puts that stamp back, who and when", async () => {
    Object.assign(scholars().get("aa0001")!, { orcidRecheckedAt: EARLIER, orcidRecheckedBy: "lib0002" });
    const before = snap();
    await decided(STILL);
    expect(scholars().get("aa0001")!.orcidRecheckedBy).toBe("lib0001");
    expect(await result(await undo(UNDO_STILL))).toEqual({ cwid: "aa0001", ok: true });
    expect(scholars().get("aa0001")).toEqual(before);
    expect(audits()[1]!.afterValues).toMatchObject({
      undid: "still_correct",
      rechecked_at: EARLIER.toISOString(),
      rechecked_by: "lib0002",
    });
  });

  it("a Still correct whose row did not keep the earlier stamp (made with the flag off) undoes to not rechecked", async () => {
    Object.assign(scholars().get("aa0001")!, { orcidRecheckedAt: EARLIER, orcidRecheckedBy: "lib0002" });
    vi.stubEnv("ORCID_COMPARE_VIEW", "off");
    await decided(STILL);
    // As today: neither who made the earlier stamp nor the decision's time.
    expect(audits()[0]).toMatchObject({
      beforeValues: { orcid: ID_A, method: "librarian", rechecked_at: EARLIER.toISOString() },
      afterValues: { orcid: ID_A, method: "librarian", band: "weak", still_correct: true },
    });
    expect(audits()[0]!.beforeValues).not.toHaveProperty("rechecked_by");
    expect(audits()[0]!.afterValues).not.toHaveProperty("decided_at");
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    expect(await result(await undo(UNDO_STILL))).toEqual({ cwid: "aa0001", ok: true });
    expect(scholars().get("aa0001")).toMatchObject({
      orcid: ID_A,
      orcidRecheckedAt: null,
      orcidRecheckedBy: null,
    });
  });

  it("Remove: its audit row keeps what was on file; Undo puts the iD back exactly as it was and deletes the dismissal", async () => {
    Object.assign(scholars().get("aa0001")!, {
      orcidConfirmMethod: "unit_admin",
      orcidConfirmedBy: "ua00001",
      orcidRecheckedAt: EARLIER,
      orcidRecheckedBy: "lib0002",
    });
    const before = snap();
    await decided(REMOVE);
    expect(scholars().get("aa0001")!.orcid).toBeNull();
    const removedAt = h.state.dismissals[0]!.dismissedAt as Date;
    expect(h.state.dismissals).toEqual([
      expect.objectContaining({ cwid: "aa0001", orcid: ID_A, dismissedBy: "lib0001", reason: "removed" }),
    ]);
    expect(audits()[0]).toEqual(
      expect.objectContaining({
        action: "orcid_set",
        beforeValues: {
          orcid: ID_A,
          method: "unit_admin",
          confirmed_by: "ua00001",
          confirmed_at: "2026-11-04T15:00:00.000Z",
          rechecked_at: EARLIER.toISOString(),
          rechecked_by: "lib0002",
        },
        afterValues: {
          orcid: null,
          removed: true,
          dismissed: [ID_A],
          recheck_remove: true,
          method: "unit_admin",
          band: "weak",
          decided_at: removedAt.toISOString(),
        },
      }),
    );

    expect(await result(await undo(UNDO_REMOVE))).toEqual({ cwid: "aa0001", ok: true });
    expect(scholars().get("aa0001")).toEqual(before);
    expect(h.state.dismissals).toEqual([]);
    // The write is the editor's own, on a row that still has no iD.
    expect(fake().scholar.updateMany).toHaveBeenLastCalledWith({
      where: { cwid: "aa0001", orcid: null },
      data: {
        orcid: ID_A,
        orcidConfirmedAt: new Date("2026-11-04T15:00:00.000Z"),
        orcidConfirmMethod: "unit_admin",
        orcidConfirmedBy: "ua00001",
        orcidRecheckedAt: EARLIER,
        orcidRecheckedBy: "lib0002",
      },
    });
    expect(fake().orcidDismissal.deleteMany).toHaveBeenCalledWith({
      where: { cwid: "aa0001", orcid: ID_A },
    });
    expect(audits()).toHaveLength(2);
    expect(audits()[1]).toEqual(
      expect.objectContaining({
        action: "orcid_librarian_undo",
        actorCwid: "lib0001",
        targetEntityId: "aa0001",
        fieldsChanged: ["orcid"],
        beforeValues: { orcid: null },
        afterValues: {
          orcid: ID_A,
          undid: "remove",
          method: "unit_admin",
          confirmed_by: "ua00001",
          confirmed_at: "2026-11-04T15:00:00.000Z",
          rechecked_at: EARLIER.toISOString(),
          rechecked_by: "lib0002",
          undismissed: [ID_A],
        },
      }),
    );
    // The profile's sameAs: once for Remove, once for the iD coming back.
    expect(h.reflect).toHaveBeenCalledTimes(2);
    expect(h.reflect).toHaveBeenLastCalledWith("aa0001");
    // Its confirmation reads as it did: not a new one by the person undoing.
    const card = (await loadOrcidConfirmedCard(db(), "aa0001"))!;
    expect(card.card.onFile).toMatchObject({ orcid: ID_A, how: "unit_admin", by: "ua00001" });
  });

  it("Remove of an Identity value nobody confirmed: Undo puts it back unconfirmed", async () => {
    const before = snap("ii0009");
    await decided({ cwid: "ii0009", orcid: ID_I, action: "remove" });
    expect(await result(await undo({ cwid: "ii0009", removed: ID_I }))).toEqual({
      cwid: "ii0009",
      ok: true,
    });
    expect(scholars().get("ii0009")).toEqual(before);
    expect(before).toMatchObject({ orcidConfirmMethod: null, orcidConfirmedAt: null, orcidConfirmedBy: null });
  });

  it.each([
    ["still_correct", STILL, UNDO_STILL],
    ["remove", REMOVE, UNDO_REMOVE],
  ])("%s: someone else cannot undo it (not_your_decision)", async (_n, body, item) => {
    const refused = await decided(body);
    await refused(await undo(item, OTHER_SUPER), "not_your_decision");
  });

  it("past the 15 minutes: undo_expired, for both", async () => {
    const long = new Date(Date.now() - 16 * 60 * 1000);
    await decided(STILL);
    scholars().get("aa0001")!.orcidRecheckedAt = long;
    fake().scholar.updateMany.mockClear();
    h.appendAuditRow.mockClear();
    expect(await result(await undo(UNDO_STILL))).toEqual({ cwid: "aa0001", ok: false, code: "undo_expired" });
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();

    await decided({ cwid: "cc0003", orcid: ID_C, action: "remove" });
    h.state.dismissals[0]!.dismissedAt = long;
    expect(await result(await undo({ cwid: "cc0003", removed: ID_C }))).toEqual({
      cwid: "cc0003",
      ok: false,
      code: "undo_expired",
    });
    expect(scholars().get("cc0003")!.orcid).toBeNull();
    expect(h.state.dismissals).toHaveLength(1);
    expect(h.appendAuditRow).toHaveBeenCalledTimes(1);
  });

  it("Undo of Remove is refused when the person has an iD on file again (on_file_now)", async () => {
    await decided(REMOVE);
    Object.assign(scholars().get("aa0001")!, { orcid: ID_C, orcidConfirmMethod: "self" });
    const now = snap();
    expect(await result(await undo(UNDO_REMOVE))).toEqual({ cwid: "aa0001", ok: false, code: "on_file_now" });
    expect(scholars().get("aa0001")).toEqual(now);
    expect(h.state.dismissals).toHaveLength(1);
    expect(audits()).toHaveLength(1);
  });

  it("Undo of Remove is refused when the iD is now on file for someone else (held_by_other)", async () => {
    const refused = await decided(REMOVE);
    Object.assign(scholars().get("bb0002")!, { orcid: ID_A, orcidConfirmMethod: "librarian" });
    await refused(await undo(UNDO_REMOVE), "held_by_other");
    expect(scholars().get("bb0002")!.orcid).toBe(ID_A);
  });

  it.each([
    [
      "someone else rechecked it",
      () => Object.assign(scholars().get("aa0001")!, { orcidRecheckedAt: new Date(), orcidRecheckedBy: "lib0002" }),
    ],
    [
      "it was confirmed again (the stamp is gone)",
      () => Object.assign(scholars().get("aa0001")!, { orcidRecheckedAt: null, orcidRecheckedBy: null }),
    ],
    ["it was removed", () => Object.assign(scholars().get("aa0001")!, { orcid: null })],
    ["a different iD is on file", () => Object.assign(scholars().get("aa0001")!, { orcid: ID_C })],
  ])("Undo of Still correct is refused once %s (state_changed)", async (_n, change) => {
    await decided(STILL);
    change();
    const now = snap();
    fake().scholar.updateMany.mockClear();
    expect(await result(await undo(UNDO_STILL))).toEqual({ cwid: "aa0001", ok: false, code: "state_changed" });
    expect(scholars().get("aa0001")).toEqual(now);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(1);
  });

  it.each([
    [
      "someone else removed it again since",
      () => Object.assign(h.state.dismissals[0]!, { dismissedBy: "lib0002" }),
    ],
    ["the dismissal is gone", () => (h.state.dismissals = [])],
    [
      "another iD was confirmed and removed since",
      () =>
        h.state.dismissals.push({
          cwid: "aa0001",
          orcid: ID_C,
          dismissedBy: "lib0002",
          reason: "removed",
          dismissedAt: new Date(Date.now() + 1000),
        }),
    ],
  ])("Undo of Remove is refused once %s (state_changed)", async (_n, change) => {
    await decided(REMOVE);
    change();
    const dismissals = structuredClone(h.state.dismissals);
    fake().scholar.updateMany.mockClear();
    expect(await result(await undo(UNDO_REMOVE))).toEqual({ cwid: "aa0001", ok: false, code: "state_changed" });
    expect(scholars().get("aa0001")!.orcid).toBeNull();
    expect(h.state.dismissals).toEqual(dismissals);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(1);
  });

  it("Undo of Remove: an iD landing between the read and the write wins (state_changed, nothing put back)", async () => {
    await decided(REMOVE);
    const real = fake().scholar.updateMany.getMockImplementation()!;
    fake().scholar.updateMany.mockImplementationOnce(async (args) => {
      scholars().get("aa0001")!.orcid = ID_C;
      return real(args);
    });
    expect(await result(await undo(UNDO_REMOVE))).toEqual({ cwid: "aa0001", ok: false, code: "state_changed" });
    expect(scholars().get("aa0001")!.orcid).toBe(ID_C);
    expect(h.state.dismissals).toHaveLength(1);
    expect(audits()).toHaveLength(1);
  });

  it("a Remove whose row kept no values (made with the flag off) cannot be undone here (undo_unavailable)", async () => {
    vi.stubEnv("ORCID_COMPARE_VIEW", "off");
    await decided(REMOVE);
    expect(audits()[0]!.beforeValues).toEqual({ orcid: ID_A });
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    // In the window, and the actor's own.
    h.state.dismissals[0]!.dismissedAt = new Date();
    fake().scholar.updateMany.mockClear();
    expect(await result(await undo(UNDO_REMOVE))).toEqual({
      cwid: "aa0001",
      ok: false,
      code: "undo_unavailable",
    });
    expect(scholars().get("aa0001")!.orcid).toBeNull();
    expect(h.state.dismissals).toHaveLength(1);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(1);
  });

  it.each([
    ["still_correct", STILL, UNDO_STILL],
    ["remove", REMOVE, UNDO_REMOVE],
  ])("%s: the reader does not have the decision's row yet: undo_not_ready, to try again", async (_n, body, item) => {
    const refused = await decided(body);
    h.state.auditBehind = true;
    await refused(await undo(item), "undo_not_ready");
    h.state.auditBehind = false;
    expect(await result(await undo(item))).toEqual({ cwid: "aa0001", ok: true });
  });

  it("an audit table that cannot be read: write_failed, nothing written", async () => {
    const refused = await decided(REMOVE);
    h.state.auditFails = true;
    await refused(await undo(UNDO_REMOVE), "write_failed");
  });

  it.each([
    ["still_correct", STILL, UNDO_STILL],
    ["remove", REMOVE, UNDO_REMOVE],
  ])("%s: View as is refused (403), nothing written", async (_n, body, item) => {
    await decided(body);
    const after = snap();
    const rows = h.appendAuditRow.mock.calls.length;
    const res = await undo(item, SUPER, "aa0001");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("impersonation_refused");
    expect(scholars().get("aa0001")).toEqual(after);
    expect(h.appendAuditRow.mock.calls.length).toBe(rows);
  });

  it("a unit administrator: their own decision on their own people, the unit on the audit row; nobody outside their units", async () => {
    await decided(STILL, UNIT_ADMIN);
    expect(await result(await undo(UNDO_STILL, UNIT_ADMIN))).toEqual({ cwid: "aa0001", ok: true });
    expect(scholars().get("aa0001")).toMatchObject({ orcidRecheckedAt: null, orcidRecheckedBy: null });
    expect(audits().at(-1)).toMatchObject({
      action: "orcid_librarian_undo",
      actorCwid: "ua00001",
      afterValues: {
        undid: "still_correct",
        edited_via: "unit_admin",
        via_unit_type: "department",
        via_unit_code: "N1000",
      },
    });

    // Jia Zhou is outside the department: a superuser's Remove is not theirs to undo.
    await decided({ cwid: "cc0003", orcid: ID_C, action: "remove" });
    const rows = h.appendAuditRow.mock.calls.length;
    const res = await undo({ cwid: "cc0003", removed: ID_C }, UNIT_ADMIN);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("not_in_scope");
    expect(scholars().get("cc0003")!.orcid).toBeNull();
    expect(h.appendAuditRow.mock.calls.length).toBe(rows);
  });

  it.each([["ORCID_COMPARE_VIEW"], ["ORCID_CONFIRMED_VIEW"]])(
    "with %s off the route does not read an On file item (400), and nothing is written",
    async (flag) => {
      await decided(REMOVE);
      vi.stubEnv(flag, "off");
      for (const item of [UNDO_STILL, UNDO_REMOVE]) {
        const res = await undo(item);
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe("invalid_body");
      }
      expect(scholars().get("aa0001")!.orcid).toBeNull();
      expect(audits()).toHaveLength(1);
    },
  );

  it("400 for an item that is two decisions, or an On file decision beside a To review one", async () => {
    for (const item of [
      { cwid: "aa0001", rechecked: ID_A, removed: ID_A },
      { cwid: "aa0001", removed: ID_A, dismissed: [ID_C] },
      { cwid: "aa0001", rechecked: ID_A, confirmed: ID_A },
      { cwid: "aa0001", removed: "0000-0002-1825-0090" },
    ])
      expect((await undo(item)).status).toBe(400);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });
});

describe("POST /api/edit/orcid-queue/recheck: Move to the other scholar (ORCID_COMPARE_VIEW)", () => {
  // Daniel Kimura holds the iD; Dana Kimura is the open Strong match for it.
  const MOVE = { cwid: "aa0001", orcid: ID_A, action: "move", to: "bb0002" };
  const UNDO_MOVE = { cwid: "aa0001", moved: ID_A, to: "bb0002" };
  const OTHER_SUPER = { cwid: "lib0002", isSuperuser: true };
  const undo = (item: Record<string, unknown>, session: Record<string, unknown> = SUPER) =>
    undoRoute(post({ items: [item] }, session));
  const result = async (res: Response) =>
    ((await res.json()) as { results: Array<{ cwid: string; ok: boolean; code?: string }> })
      .results[0]!;
  /** Everything a Move or its Undo may write. */
  const world = () =>
    structuredClone({
      scholars: h.state.scholars as Map<string, Scholar>,
      dismissals: h.state.dismissals,
      audit: h.state.audit,
    });
  /** The request was refused, and the database is as it was before it. */
  const refused = async (
    res: Response,
    status: number,
    code: string,
    before: ReturnType<typeof world>,
  ) => {
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(code);
    expect(world()).toEqual(before);
    expect(h.reflect).not.toHaveBeenCalled();
    expect(h.revoke).not.toHaveBeenCalled();
  };
  /** A second person who is an open match for an iD someone else holds. */
  const claim = (cwid: string, orcid: string, band = "strong") =>
    evidence().push({ cwid, orcid, band });

  beforeEach(() => {
    vi.stubEnv("ORCID_COMPARE_VIEW", "on");
    h.state.rollback = true;
    // The rows the routes write can be read back, as from the audit table.
    h.appendAuditRow.mockImplementation(
      async (
        _tx: unknown,
        row: {
          targetEntityId: string;
          action: string;
          actorCwid: string;
          beforeValues: Record<string, unknown>;
          afterValues: Record<string, unknown>;
        },
      ) => {
        h.state.audit.push({
          cwid: row.targetEntityId,
          action: row.action,
          actor: row.actorCwid,
          before_values: row.beforeValues,
          after_values: row.afterValues,
        });
      },
    );
    return () => h.appendAuditRow.mockReset();
  });

  it("one transaction: exactly the Remove's rows and the Confirm's rows, and both audit rows", async () => {
    Object.assign(scholars().get("aa0001")!, {
      orcidRecheckedAt: new Date("2026-11-20T15:00:00.000Z"),
      orcidRecheckedBy: "lib0002",
    });
    const before = world();
    const res = await recheck(post(MOVE));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ action: "move" });
    expect(h.tx).toHaveBeenCalledTimes(1);

    // The Remove: the iD and its confirmation off file, the pair ruled out.
    expect(scholars().get("aa0001")).toEqual({
      ...before.scholars.get("aa0001")!,
      orcid: null,
      orcidConfirmMethod: null,
      orcidConfirmedAt: null,
      orcidConfirmedBy: null,
      orcidRecheckedAt: null,
      orcidRecheckedBy: null,
    });
    expect(h.state.dismissals).toHaveLength(1);
    expect(h.state.dismissals[0]).toMatchObject({
      cwid: "aa0001",
      orcid: ID_A,
      dismissedBy: "lib0001",
      reason: "removed",
    });
    const at = h.state.dismissals[0]!.dismissedAt as Date;
    // The Confirm: made by the actor now, as a To review Confirm records it.
    expect(scholars().get("bb0002")).toEqual({
      ...before.scholars.get("bb0002")!,
      orcid: ID_A,
      orcidConfirmMethod: "librarian",
      orcidConfirmedAt: at,
      orcidConfirmedBy: "lib0001",
    });
    // Two writes to `scholar`, and nobody else touched.
    expect(fake().scholar.updateMany).toHaveBeenCalledTimes(2);
    for (const [cwid, s] of before.scholars)
      if (cwid !== "aa0001" && cwid !== "bb0002") expect(scholars().get(cwid)).toEqual(s);

    expect(audits()).toHaveLength(2);
    expect(audits()[0]).toEqual(
      expect.objectContaining({
        action: "orcid_set",
        actorCwid: "lib0001",
        targetEntityId: "aa0001",
        beforeValues: {
          orcid: ID_A,
          method: "librarian",
          confirmed_by: "lib0001",
          confirmed_at: "2026-11-04T15:00:00.000Z",
          rechecked_at: "2026-11-20T15:00:00.000Z",
          rechecked_by: "lib0002",
        },
        afterValues: {
          orcid: null,
          removed: true,
          dismissed: [ID_A],
          recheck_remove: true,
          method: "librarian",
          band: "weak",
          decided_at: at.toISOString(),
          movedTo: "bb0002",
        },
      }),
    );
    expect(audits()[1]).toEqual(
      expect.objectContaining({
        action: "orcid_librarian_confirm",
        actorCwid: "lib0001",
        targetEntityId: "bb0002",
        beforeValues: { orcid: null, method: null },
        afterValues: expect.objectContaining({
          orcid: ID_A,
          method: "librarian",
          band: "strong",
          movedFrom: "aa0001",
          decided_at: at.toISOString(),
        }),
      }),
    );
    // Both profiles carry the iD in sameAs: reflected after commit.
    expect(h.reflect.mock.calls.map((c) => c[0])).toEqual(["aa0001", "bb0002"]);
  });

  it("the other scholar already has an iD on file: other_on_file, nothing written", async () => {
    Object.assign(scholars().get("bb0002")!, { orcid: ID_C, orcidConfirmMethod: "librarian" });
    const before = world();
    await refused(await recheck(post(MOVE)), 409, "other_on_file", before);
    expect(scholars().get("aa0001")!.orcid).toBe(ID_A);
    expect(scholars().get("bb0002")!.orcid).toBe(ID_C);
  });

  it("to the same person's Cornell record: other_linked_record, nothing written", async () => {
    // The confirm's own check cannot see it: after the Remove nobody holds the iD.
    Object.assign(scholars().get("bb0002")!, { campus: "ithaca", status: "external" });
    fake().scholarIdentityLink.findMany.mockResolvedValue([{ cwid: "aa0001", netid: "bb0002" }]);
    const before = world();
    await refused(await recheck(post(MOVE)), 409, "other_linked_record", before);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    fake().scholarIdentityLink.findMany.mockResolvedValue([]);
  });

  it("from the person's Cornell record to their CWID: moved", async () => {
    Object.assign(scholars().get("aa0001")!, { campus: "ithaca", status: "external" });
    fake().scholarIdentityLink.findMany.mockResolvedValue([{ cwid: "bb0002", netid: "aa0001" }]);
    expect((await recheck(post(MOVE))).status).toBe(200);
    expect(scholars().get("aa0001")!.orcid).toBeNull();
    expect(scholars().get("bb0002")!.orcid).toBe(ID_A);
    fake().scholarIdentityLink.findMany.mockResolvedValue([]);
  });

  it("the confirm refused AFTER the remove step: the iD is still on file for the first person", async () => {
    // Ruled out for Dana: the queue's confirm refuses it, once Daniel's Remove has run.
    h.state.dismissals.push({
      cwid: "bb0002",
      orcid: ID_A,
      dismissedBy: "lib0002",
      reason: "not_this_person",
      dismissedAt: new Date("2026-11-01T15:00:00Z"),
    });
    const before = world();
    await refused(await recheck(post(MOVE)), 409, "other_dismissed", before);
    // The Remove did run inside the transaction, and went back with it.
    expect(fake().scholar.updateMany).toHaveBeenCalledTimes(1);
    expect(fake().scholar.updateMany.mock.calls[0]![0]).toMatchObject({
      where: { cwid: "aa0001", orcid: ID_A },
      data: { orcid: null },
    });
    expect(h.tx).toHaveBeenCalledTimes(1);
    expect(scholars().get("aa0001")).toEqual(before.scholars.get("aa0001"));
    expect(scholars().get("bb0002")!.orcid).toBeNull();
  });

  it("another record holds the iD too: held_by_other after the remove step, nothing written", async () => {
    Object.assign(scholars().get("cc0003")!, { orcid: ID_A });
    const before = world();
    await refused(await recheck(post(MOVE)), 409, "held_by_other", before);
    expect(fake().scholar.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each([["self"], ["proxy"], ["authenticated"]])(
    "an iD the person confirmed (%s) is refused as Remove refuses it, nothing written",
    async (method) => {
      Object.assign(scholars().get("aa0001")!, { orcidConfirmMethod: method });
      const before = world();
      await refused(await recheck(post(MOVE)), 409, "confirmed_by_person", before);
      expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    },
  );

  it("View as is refused, nothing written", async () => {
    const before = world();
    await refused(await recheck(post(MOVE, SUPER, "aa0001")), 403, "impersonation_refused", before);
    expect(h.tx).not.toHaveBeenCalled();
  });

  it("the person no longer holds that iD: state_changed, nothing written", async () => {
    Object.assign(scholars().get("aa0001")!, { orcid: ID_C });
    const before = world();
    await refused(await recheck(post(MOVE)), 409, "state_changed", before);
    Object.assign(scholars().get("aa0001")!, { orcid: null });
    await refused(await recheck(post(MOVE)), 409, "state_changed", world());
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
  });

  it("an arbitrary destination is refused: only an open Strong match in the queue's population", async () => {
    // A weaker open pair, a scored on-file row, and a Strong pair of someone who has left.
    scholars().set("ll0012", person("Lucia Moreno"));
    scholars().set("mm0013", person("Mateo Silva"));
    claim("ll0012", ID_A, "moderate");
    evidence().push({ cwid: "mm0013", orcid: ID_A, band: "strong", onFile: true });
    claim("kk0011", ID_A);
    const before = world();
    for (const to of ["cc0003", "lib0001", "zz9999", "ll0012", "mm0013", "kk0011"])
      await refused(await recheck(post({ ...MOVE, to })), 404, "other_not_claimant", before);
    for (const to of ["aa0001", "", undefined, 7, "x".repeat(33)])
      await refused(await recheck(post({ ...MOVE, to })), 400, "invalid_cwid", before);
    expect(fake().scholar.updateMany).not.toHaveBeenCalled();
    expect(h.tx).toHaveBeenCalledTimes(6);
  });

  it("a unit administrator needs BOTH people in their units", async () => {
    // Dana (Neuroscience) is outside the department.
    const before = world();
    await refused(await recheck(post(MOVE, UNIT_ADMIN)), 403, "other_not_in_scope", before);
    // Jia is outside it; Marisol, inside, is a match for Jia's iD.
    claim("dd0004", ID_C);
    await refused(
      await recheck(post({ cwid: "cc0003", orcid: ID_C, action: "move", to: "dd0004" }, UNIT_ADMIN)),
      403,
      "not_in_scope",
      world(),
    );
    expect(h.tx).not.toHaveBeenCalled();

    // Both inside: Daniel's iD moves to Marisol, each row carrying the unit.
    Object.assign(scholars().get("dd0004")!, {
      orcid: null,
      orcidConfirmMethod: null,
      orcidConfirmedAt: null,
      orcidConfirmedBy: null,
    });
    claim("dd0004", ID_A);
    const res = await recheck(post({ ...MOVE, to: "dd0004" }, UNIT_ADMIN));
    expect(res.status).toBe(200);
    expect(scholars().get("aa0001")!.orcid).toBeNull();
    expect(scholars().get("dd0004")).toMatchObject({
      orcid: ID_A,
      orcidConfirmMethod: "unit_admin",
      orcidConfirmedBy: "ua00001",
    });
    const via = { edited_via: "unit_admin", via_unit_type: "department", via_unit_code: "N1000" };
    expect(audits().map((a) => [a.action, a.targetEntityId])).toEqual([
      ["orcid_set", "aa0001"],
      ["orcid_librarian_confirm", "dd0004"],
    ]);
    expect(audits()[0]!.afterValues).toMatchObject({ ...via, movedTo: "dd0004" });
    expect(audits()[1]!.afterValues).toMatchObject({ ...via, method: "unit_admin", movedFrom: "aa0001" });
  });

  it("flag off: `move` is a 400 like any unknown action, and the Undo item is not read", async () => {
    vi.stubEnv("ORCID_COMPARE_VIEW", "off");
    const before = world();
    await refused(await recheck(post(MOVE)), 400, "invalid_body", before);
    await refused(await undo(UNDO_MOVE), 400, "invalid_body", before);
    expect(h.tx).not.toHaveBeenCalled();
  });

  describe("Undo", () => {
    /** The Move is made; the world before it and after it. */
    const moved = async (session: Record<string, unknown> = SUPER) => {
      const before = world();
      expect((await recheck(post(MOVE, session))).status).toBe(200);
      h.reflect.mockClear();
      return { before, after: world() };
    };
    /** The Undo was refused: both people are as the Move left them. */
    const kept = async (res: Response, code: string, after: ReturnType<typeof world>) => {
      expect(await result(res)).toEqual({ cwid: "aa0001", ok: false, code });
      expect(world()).toEqual(after);
      expect(h.reflect).not.toHaveBeenCalled();
    };

    it("both people exactly as they were, and nothing else: one transaction, two undo rows", async () => {
      Object.assign(scholars().get("aa0001")!, {
        orcidConfirmMethod: "unit_admin",
        orcidConfirmedBy: "ua00001",
        orcidRecheckedAt: new Date("2026-11-20T15:00:00.000Z"),
        orcidRecheckedBy: "lib0002",
      });
      const { before } = await moved();
      h.tx.mockClear();
      expect(await result(await undo(UNDO_MOVE))).toEqual({ cwid: "aa0001", ok: true });
      expect(h.tx).toHaveBeenCalledTimes(1);
      // Everyone, the dismissals included: as before the Move.
      expect(h.state.scholars).toEqual(before.scholars);
      expect(h.state.dismissals).toEqual([]);
      expect(audits().slice(2)).toEqual([
        expect.objectContaining({
          action: "orcid_librarian_undo",
          actorCwid: "lib0001",
          targetEntityId: "bb0002",
          beforeValues: { orcid: ID_A, method: "librarian" },
          afterValues: { orcid: null, unconfirmed: ID_A, undid: "move", movedFrom: "aa0001" },
        }),
        expect.objectContaining({
          action: "orcid_librarian_undo",
          actorCwid: "lib0001",
          targetEntityId: "aa0001",
          beforeValues: { orcid: null },
          afterValues: {
            orcid: ID_A,
            undid: "move",
            movedTo: "bb0002",
            method: "unit_admin",
            confirmed_by: "ua00001",
            confirmed_at: "2026-11-04T15:00:00.000Z",
            rechecked_at: "2026-11-20T15:00:00.000Z",
            rechecked_by: "lib0002",
            undismissed: [ID_A],
          },
        }),
      ]);
      expect(h.reflect.mock.calls.map((c) => c[0])).toEqual(["aa0001", "bb0002"]);
    });

    it.each([
      ["has a different iD now", () => Object.assign(scholars().get("bb0002")!, { orcid: ID_C })],
      [
        "lost the iD",
        () =>
          Object.assign(scholars().get("bb0002")!, {
            orcid: null,
            orcidConfirmMethod: null,
            orcidConfirmedAt: null,
            orcidConfirmedBy: null,
          }),
      ],
      [
        "confirmed the same iD themselves",
        () =>
          Object.assign(scholars().get("bb0002")!, {
            orcidConfirmMethod: "self",
            orcidConfirmedBy: "bb0002",
            orcidConfirmedAt: new Date(Date.now() + 1000),
          }),
      ],
      [
        "had it confirmed again by the same reviewer",
        () => Object.assign(scholars().get("bb0002")!, { orcidConfirmedAt: new Date(Date.now() + 1000) }),
      ],
      [
        "had it confirmed by someone else at that moment",
        () => Object.assign(scholars().get("bb0002")!, { orcidConfirmedBy: "lib0002" }),
      ],
      [
        "was marked still correct since",
        () =>
          Object.assign(scholars().get("bb0002")!, {
            orcidRecheckedAt: new Date(Date.now() + 1000),
            orcidRecheckedBy: "lib0002",
          }),
      ],
    ])("refused once the other scholar %s (state_changed), nothing written", async (_n, change) => {
      await moved();
      change();
      fake().scholar.updateMany.mockClear();
      await kept(await undo(UNDO_MOVE), "state_changed", world());
      expect(fake().scholar.updateMany).not.toHaveBeenCalled();
      expect(scholars().get("aa0001")!.orcid).toBeNull();
    });

    it("the second half refused after the first: the other scholar keeps the iD", async () => {
      const { after } = await moved();
      // A third record took the same iD: it cannot go back on file for Daniel.
      Object.assign(scholars().get("cc0003")!, { orcid: ID_A });
      fake().scholar.updateMany.mockClear();
      await kept(await undo(UNDO_MOVE), "held_by_other", world());
      // Dana's half ran inside the transaction and went back with it.
      expect(fake().scholar.updateMany).toHaveBeenCalledTimes(1);
      expect(scholars().get("bb0002")).toEqual(after.scholars.get("bb0002"));
      expect(scholars().get("aa0001")!.orcid).toBeNull();
    });

    it("a Move is undone as a Move to that scholar: never as a plain Remove, never to someone else", async () => {
      const { after } = await moved();
      await kept(await undo({ cwid: "aa0001", removed: ID_A }), "state_changed", after);
      await kept(await undo({ ...UNDO_MOVE, to: "cc0003" }), "state_changed", after);
      // Even once the other scholar no longer has it.
      Object.assign(scholars().get("bb0002")!, { orcid: null });
      await kept(await undo({ cwid: "aa0001", removed: ID_A }), "state_changed", world());
      // And a plain Remove is not undone as a Move.
      expect((await recheck(post({ cwid: "cc0003", orcid: ID_C, action: "remove" }))).status).toBe(200);
      claim("dd0004", ID_C);
      expect(await result(await undo({ cwid: "cc0003", moved: ID_C, to: "dd0004" }))).toEqual({
        cwid: "cc0003",
        ok: false,
        code: "state_changed",
      });
      expect(scholars().get("cc0003")!.orcid).toBeNull();
    });

    it("only the person who moved it, and only inside the 15 minutes", async () => {
      const { after } = await moved();
      await kept(await undo(UNDO_MOVE, OTHER_SUPER), "not_your_decision", after);
      const late = new Date(Date.now() - 16 * 60 * 1000);
      h.state.dismissals[0]!.dismissedAt = late;
      scholars().get("bb0002")!.orcidConfirmedAt = late;
      Object.assign(h.state.audit.find((a) => a.after_values.movedTo)!.after_values, {
        decided_at: late.toISOString(),
      });
      await kept(await undo(UNDO_MOVE), "undo_expired", world());
    });

    it("a unit administrator: both people in their units, or 403 for the request", async () => {
      await moved();
      const after = world();
      const res = await undo(UNDO_MOVE, UNIT_ADMIN);
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("not_in_scope");
      expect(world()).toEqual(after);
    });

    it("400 for a Move item with no destination, its own CWID, or another decision beside it", async () => {
      const { after } = await moved();
      for (const item of [
        { cwid: "aa0001", moved: ID_A },
        { cwid: "aa0001", moved: ID_A, to: "aa0001" },
        { cwid: "aa0001", moved: ID_A, to: "bb0002", removed: ID_A },
        { cwid: "aa0001", moved: ID_A, to: "bb0002", confirmed: ID_A },
        { cwid: "aa0001", removed: ID_A, to: "bb0002" },
      ])
        expect((await undo(item)).status).toBe(400);
      expect(world()).toEqual(after);
    });
  });
});

describe("GET /api/edit/orcid-queue/confirmed and .../confirmed/scholar", () => {
  it.each([["ORCID_LIBRARIAN_QUEUE"], ["ORCID_CONFIRMED_VIEW"]])(
    "404 with %s off, before the session is read",
    async (flag) => {
      vi.stubEnv(flag, "off");
      expect((await listRoute(get("/c"))).status).toBe(404);
      expect((await cardRoute(get("/c?cwid=aa0001"))).status).toBe(404);
      expect(h.session).not.toHaveBeenCalled();
    },
  );

  it("401 without a session", async () => {
    h.session.mockResolvedValue(null);
    expect((await listRoute(get("/c"))).status).toBe(401);
    expect((await cardRoute(get("/c?cwid=aa0001"))).status).toBe(401);
  });

  it("403 for a viewer with no unit grant, and under an observer's View as", async () => {
    h.session.mockResolvedValue(STEWARD);
    expect((await listRoute(get("/c"))).status).toBe(403);
    expect((await cardRoute(get("/c?cwid=aa0001"))).status).toBe(403);
    h.session.mockResolvedValue({ ...SUPER, sensitiveDashboardsBlocked: true });
    expect((await listRoute(get("/c"))).status).toBe(403);
    expect((await cardRoute(get("/c?cwid=aa0001"))).status).toBe(403);
  });

  it("the list defaults to Worth rechecking and returns everyone only for view=all", async () => {
    const worth = (await (await listRoute(get("/c"))).json()) as OrcidConfirmedList;
    expect(worth.view).toBe("recheck");
    expect(worth.rows).toHaveLength(4);
    const junk = (await (await listRoute(get("/c?view=everything"))).json()) as OrcidConfirmedList;
    expect(junk.view).toBe("recheck");
    const all = (await (await listRoute(get("/c?view=all"))).json()) as OrcidConfirmedList;
    expect(all.rows).toHaveLength(9);
    expect(h.units).not.toHaveBeenCalled();
  });

  it("a unit administrator gets their own people; a card outside their units is 403", async () => {
    h.session.mockResolvedValue(UNIT_ADMIN);
    h.units.mockResolvedValue({ ...NO_UNITS, departments: [{ code: "N1000" }], total: 1 });
    const all = (await (await listRoute(get("/c?view=all"))).json()) as OrcidConfirmedList;
    expect(all.rows.map((r) => r.cwid).sort()).toEqual(["aa0001", "dd0004", "ee0005"]);
    expect((await cardRoute(get("/c?cwid=aa0001"))).status).toBe(200);
    expect((await cardRoute(get("/c?cwid=cc0003"))).status).toBe(403);
  });

  it("the card: 400 without a cwid, 404 when the scholar has no iD on file", async () => {
    expect((await cardRoute(get("/c"))).status).toBe(400);
    expect((await cardRoute(get("/c?cwid=bb0002"))).status).toBe(404);
    const res = await cardRoute(get("/c?cwid=aa0001"));
    expect(res.status).toBe(200);
    expect(((await res.json()) as OrcidConfirmedCard).card.cwid).toBe("aa0001");
  });
});

describe("client: the Confirmed mode", () => {
  type FetchCall = [string, RequestInit | undefined];

  /** Renders the queue; GETs are answered by the real loaders, POSTs succeed. */
  async function mount(
    opts: {
      confirmedView?: boolean;
      readOnly?: boolean;
      scoped?: boolean;
      tabs?: boolean;
      notInScholars?: number | null;
      /** `ORCID_COMPARE_VIEW`: the page's prop, and what the two routes read. */
      compare?: boolean;
      lookup?: boolean;
      lookupSearch?: boolean;
      /** The viewer the loaders answer for; a superuser by default. */
      scope?: { all: false; actor: string };
      /** A POST's answer; null leaves it to succeed with `{ ok: true }`. */
      answer?: (url: string, body: Record<string, unknown>) => Response | null;
    } = {},
  ) {
    const scope = opts.scope ?? { all: true as const };
    const flags = { compare: opts.compare ?? false };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return (
          opts.answer?.(url, JSON.parse(init.body as string) as Record<string, unknown>) ??
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        );
      const u = new URL(url, "http://x");
      if (u.pathname === "/api/edit/orcid-queue/confirmed")
        return Response.json(
          await loadOrcidConfirmed(
            db(),
            scope,
            u.searchParams.get("view") === "all" ? "all" : "recheck",
            flags,
          ),
        );
      if (u.pathname === "/api/edit/orcid-queue/confirmed/scholar") {
        const c = await loadOrcidConfirmedCard(db(), u.searchParams.get("cwid")!, scope, flags);
        return c ? Response.json(c) : new Response(null, { status: 404 });
      }
      return new Response(null, { status: 404 });
    });
    // `fetchOrcidName` (server) and the page (client) share the global here.
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OrcidQueue
        data={{
          summaries: [],
          filter: EMPTY_ORCID_QUEUE_FILTER,
          ...(opts.scoped ? { scoped: true as const } : {}),
        }}
        basePath="/edit/orcid-queue"
        readOnly={opts.readOnly ?? false}
        confirmedView={opts.confirmedView ?? true}
        tabs={opts.tabs ?? false}
        notInScholars={opts.notInScholars ?? null}
        compare={opts.compare ?? false}
        lookup={opts.lookup ?? false}
        lookupSearch={opts.lookupSearch ?? false}
      />,
    );
    const calls = () => fetchMock.mock.calls as unknown as FetchCall[];
    return {
      gets: () => calls().filter(([, i]) => i?.method !== "POST").map(([u]) => u),
      posts: () =>
        calls()
          .filter(([, i]) => i?.method === "POST")
          .map(([u, i]) => [u, JSON.parse(i!.body as string)] as [string, Record<string, unknown>]),
    };
  }
  const open = async () => {
    fireEvent.click(screen.getByTestId("orcid-queue-mode-confirmed"));
    await screen.findByTestId("orcid-confirmed-card-aa0001");
  };
  const press = (key: string) =>
    act(() => {
      fireEvent.keyDown(window, { key });
    });

  it("is not offered with the flag off, and nothing is fetched for it", async () => {
    const m = await mount({ confirmedView: false });
    expect(screen.queryByTestId("orcid-queue-mode-confirmed")).toBeNull();
    expect(screen.getByTestId("orcid-queue-mode-bulk")).toBeTruthy();
    expect(m.gets()).toEqual([]);
  });

  it("is the third mode beside One at a time and Bulk review, and loads only when opened", async () => {
    const m = await mount();
    const tabs = within(screen.getByTestId("orcid-queue-mode")).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["One at a time", "Bulk review", "Confirmed"]);
    expect(m.gets()).toEqual([]);
    await open();
    expect(m.gets()[0]).toBe("/api/edit/orcid-queue/confirmed?view=recheck");
    // The queue's own filter bar gives way to the Confirmed one.
    expect(screen.queryByTestId("orcid-queue-filters")).toBeNull();
    expect(screen.getByTestId("orcid-confirmed-filters")).toBeTruthy();
    // The tab carries the Worth rechecking count once it is known.
    expect(screen.getByTestId("orcid-queue-confirmed-count").textContent).toBe("4");
  });

  it("a unit administrator gets One at a time and Confirmed, no Bulk review", async () => {
    await mount({ scoped: true });
    const tabs = within(screen.getByTestId("orcid-queue-mode")).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["One at a time", "Confirmed"]);
  });

  it("lists Worth rechecking, weakest first, each row with its evidence now, reasons and how it was confirmed", async () => {
    await mount();
    await open();
    expect(screen.getByTestId("orcid-confirmed-count").textContent).toBe("4 confirmed iDs in this view");
    const items = within(screen.getByTestId("orcid-confirmed-list")).getAllByRole("option");
    expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
      "orcid-confirmed-item-aa0001",
      "orcid-confirmed-item-ii0009",
      "orcid-confirmed-item-cc0003",
      "orcid-confirmed-item-hh0008",
    ]);
    expect(items[0]!.textContent).toContain("Daniel Kimura");
    expect(items[0]!.textContent).toContain("aa0001");
    expect(items[0]!.textContent).toContain("Conflicting now");
    expect(items[0]!.textContent).toContain("4 reasons to recheck");
    expect(items[0]!.textContent).toContain("Librarian · Nov 4, 2026");
    expect(items[2]!.textContent).toContain("Thin evidence now");
    expect(items[2]!.textContent).toContain("Bulk review");
    // The CWID is monospace.
    expect(within(items[0]!).getByText("aa0001").className).toContain("font-mono");
    expect(screen.getByTestId("orcid-confirmed-show-recheck").textContent).toBe("Worth rechecking4");
    expect(screen.getByTestId("orcid-confirmed-show-all").textContent).toBe("All confirmed9");
  });

  it("the card: the iD on file, who confirmed it, evidence then and now, the reasons, then the queue's evidence row", async () => {
    await mount();
    await open();
    const card = screen.getByTestId("orcid-confirmed-card-aa0001");
    const facts = within(card).getByTestId("orcid-confirmed-facts");
    expect(within(facts).getByText(ID_A).getAttribute("href")).toBe(`https://orcid.org/${ID_A}`);
    expect(within(card).getByTestId("orcid-confirmed-how").textContent).toBe(
      "By Rosa Delgado lib0001, librarian, one at a time on Nov 4, 2026",
    );
    expect(within(card).getByText("lib0001").className).toContain("font-mono");
    expect(within(card).getByTestId("orcid-confirmed-then").textContent).toBe(
      "Shared papers· with shared works, name agreed, no competitor",
    );
    expect(within(card).getByTestId("orcid-confirmed-now").textContent).toContain("Conflicting");
    expect(within(card).getByTestId("orcid-confirmed-now").textContent).toContain("scored Nov 30, 2026");
    const reasons = within(card).getByTestId("orcid-confirmed-reasons").textContent!;
    expect(reasons).toContain("Another scholar or iD competes for the papers on this record.");
    expect(reasons).toContain("ReCiter rejected papers that carry this iD for this person.");
    expect(reasons).toContain("Another person, Dana Kimura bb0002 (Neuroscience), is a strong match for this iD.");
    expect(reasons).toContain("The evidence is now Conflicting.");
    expect(reasons).toContain("No source suggests this iD for this person any more.");
    // The publication count opens the list it counts.
    expect(within(card).getByTestId("orcid-confirmed-publications").textContent).toBe("212 publications");
    expect(within(card).getByTestId("orcid-confirmed-publications").getAttribute("href")).toBe("/aa0001");
    // The queue's own evidence row, for the iD on file, with nothing to decide in it.
    expect(within(card).getByTestId(`orcid-queue-row-aa0001-${ID_A}`)).toBeTruthy();
    expect(within(card).queryByTestId("orcid-queue-undo")).toBeNull();
    expect(within(card).getByTestId("orcid-confirmed-still").textContent).toBe("Still correct C");
    expect(within(card).getByTestId("orcid-confirmed-remove").textContent).toBe(
      "Remove: not this person X",
    );
  });

  it("a confirmer or rechecker with no scholar row is their CWID once, in mono", async () => {
    Object.assign(scholars().get("aa0001")!, {
      orcidConfirmedBy: "xx0404",
      // After the confirm, before the evidence changed: still worth rechecking.
      orcidRecheckedAt: new Date("2026-11-05T15:00:00Z"),
      orcidRecheckedBy: "xx0404",
    });
    await mount();
    await open();
    const card = screen.getByTestId("orcid-confirmed-card-aa0001");
    const how = within(card).getByTestId("orcid-confirmed-how");
    expect(how.textContent).toBe("By xx0404, librarian, one at a time on Nov 4, 2026");
    expect(within(how).getByText("xx0404").className).toContain("font-mono");
    const rechecked = within(card).getByTestId("orcid-confirmed-rechecked");
    expect(rechecked.textContent).toContain("Marked still correct by xx0404 on ");
    expect(within(rechecked).getByText("xx0404").className).toContain("font-mono");
  });

  it("C marks the iD still correct and moves on; J and K move through the list", async () => {
    const m = await mount();
    await open();
    press("c");
    await waitFor(() =>
      expect(m.posts()).toEqual([
        ["/api/edit/orcid-queue/recheck", { cwid: "aa0001", orcid: ID_A, action: "still_correct" }],
      ]),
    );
    expect(await screen.findByTestId("orcid-confirmed-card-ii0009")).toBeTruthy();
    expect(
      within(screen.getByTestId("orcid-confirmed-item-aa0001")).getByTestId("orcid-confirmed-item-outcome")
        .textContent,
    ).toContain("Still correct");
    expect(screen.getByTestId("orcid-queue-status").textContent).toContain("Marked still correct");
    press("j");
    expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
    press("k");
    expect(await screen.findByTestId("orcid-confirmed-card-ii0009")).toBeTruthy();
  });

  it("X asks before it removes: the first press arms it, Esc backs out, the second press removes", async () => {
    const m = await mount();
    await open();
    press("x");
    expect(screen.getByTestId("orcid-confirmed-decision-bar").textContent).toContain(
      `Take ${ID_A} off file? This can’t be undone here.`,
    );
    expect(m.posts()).toEqual([]);
    press("Escape");
    expect(screen.getByTestId("orcid-confirmed-still")).toBeTruthy();
    press("x");
    press("x");
    await waitFor(() =>
      expect(m.posts()).toEqual([
        ["/api/edit/orcid-queue/recheck", { cwid: "aa0001", orcid: ID_A, action: "remove" }],
      ]),
    );
    expect(await screen.findByTestId("orcid-confirmed-card-ii0009")).toBeTruthy();
    expect(screen.getByTestId("orcid-confirmed-item-aa0001").textContent).toContain("Removed");
    // No undo is offered for it.
    expect(within(screen.getByTestId("orcid-queue-status")).queryByText("Undo")).toBeNull();
  });

  it("a How confirmed count opens that filter over every iD on file; the person's own iD is read-only", async () => {
    const m = await mount();
    await open();
    expect(screen.getByTestId("orcid-confirmed-how-counts").textContent).toBe(
      "Every iD on file, by how it was confirmed:By the person 1· Signed in to ORCID 1· Librarian 3· Bulk review 1· Unit administrator 1· Verified email 1· WCM Identity, never confirmed 1",
    );
    fireEvent.click(screen.getByTestId("orcid-confirmed-how-person"));
    const card = await screen.findByTestId("orcid-confirmed-card-ee0005");
    expect(m.gets()).toContain("/api/edit/orcid-queue/confirmed?view=all");
    expect(screen.getByTestId("orcid-confirmed-count").textContent).toBe("1 confirmed iD in this view");
    expect(within(card).getByTestId("orcid-confirmed-how").textContent).toBe(
      "By the person, on their profile on Oct 29, 2026",
    );
    expect(within(card).getByTestId("orcid-confirmed-read-only").textContent).toContain(
      "The person confirmed this iD on their own profile, so it can’t be changed here.",
    );
    expect(within(card).queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
    // The shortcuts do nothing on it either.
    press("c");
    press("x");
    press("x");
    expect(m.posts()).toEqual([]);
  });

  it("All confirmed is fetched only when asked for; an iD not scored yet says so", async () => {
    const m = await mount();
    await open();
    expect(m.gets().filter((u) => u.includes("view=all"))).toEqual([]);
    fireEvent.click(screen.getByTestId("orcid-confirmed-show-all"));
    await waitFor(() =>
      expect(screen.getByTestId("orcid-confirmed-count").textContent).toBe("9 confirmed iDs in this view"),
    );
    expect(m.gets().filter((u) => u.includes("view=all"))).toHaveLength(1);
    fireEvent.click(screen.getByTestId("orcid-confirmed-item-ff0006"));
    const card = await screen.findByTestId("orcid-confirmed-card-ff0006");
    expect(within(card).getByTestId("orcid-confirmed-now").textContent).toContain("Not scored yet");
    expect(within(card).getByTestId("orcid-confirmed-how").textContent).toBe(
      "Automatically, from a verified email on the ORCID record on Oct 20, 2026",
    );
    expect(within(card).queryByTestId("orcid-confirmed-reasons")).toBeNull();
    expect(within(card).queryByTestId("orcid-confirmed-then")).toBeNull();
  });

  it("search narrows the list by name, CWID or iD", async () => {
    await mount();
    await open();
    fireEvent.change(screen.getByTestId("orcid-confirmed-search"), {
      target: { value: ID_C.replace(/-/g, "") },
    });
    expect(screen.getByTestId("orcid-confirmed-count").textContent).toBe("1 confirmed iD in this view");
    expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
  });

  it("View as: the card reads, with no decision bar and no shortcuts", async () => {
    const m = await mount({ readOnly: true });
    await open();
    expect(screen.queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
    press("c");
    press("x");
    press("x");
    expect(m.posts()).toEqual([]);
  });

  it("another person who is a strong match opens in One at a time", async () => {
    await mount();
    await open();
    fireEvent.click(screen.getByTestId("orcid-confirmed-open-bb0002"));
    expect(screen.getByTestId("orcid-queue-mode-one").getAttribute("aria-selected")).toBe("true");
    expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("bb0002");
  });

  describe("ORCID_IDS_TABS: three tabs", () => {
    const tabs = () =>
      within(screen.getByTestId("orcid-queue-tabs"))
        .getAllByRole("tab")
        .map((t) => [t.textContent, t.getAttribute("aria-selected")]);
    const openOnFile = async () => {
      fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
      await screen.findByTestId("orcid-confirmed-card-aa0001");
    };

    it("unscoped: To review, On file and Not in Scholars, with One at a time / Bulk review inside To review", async () => {
      const m = await mount({ tabs: true, notInScholars: 713 });
      expect(tabs()).toEqual([
        ["To review0", "true"],
        ["On file", "false"],
        ["Former and alumni713", "false"],
      ]);
      // The two review modes are a toggle inside the tab, not tabs.
      const toggle = screen.getByTestId("orcid-queue-mode");
      expect(within(toggle).queryAllByRole("tab")).toEqual([]);
      expect(within(toggle).getAllByRole("button").map((b) => b.textContent)).toEqual([
        "One at a time",
        "Bulk review",
      ]);
      expect(screen.getByTestId("orcid-queue-mode-one").getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("orcid-queue-filters")).toBeTruthy();
      // Nothing is fetched for a tab until it is opened.
      expect(m.gets()).toEqual([]);
    });

    it("On file is the Confirmed view: it loads when opened, and its tab then counts the list it opens", async () => {
      const m = await mount({ tabs: true });
      expect(screen.queryByTestId("orcid-queue-confirmed-count")).toBeNull();
      await openOnFile();
      expect(m.gets()[0]).toBe("/api/edit/orcid-queue/confirmed?view=recheck");
      expect(tabs()).toEqual([
        ["To review0", "false"],
        ["On file4 to recheck", "true"],
      ]);
      // The tab opens Worth rechecking, so that is the one number it carries.
      // The total sits on "All on file" below, which opens its own list.
      expect(screen.getByTestId("orcid-queue-confirmed-count").textContent).toBe("4 to recheck");
      // The review toggle and the queue's filter bar belong to To review.
      expect(screen.queryByTestId("orcid-queue-mode")).toBeNull();
      expect(screen.queryByTestId("orcid-queue-filters")).toBeNull();
      expect(screen.getByTestId("orcid-confirmed-show-all").textContent).toBe("All on file9");
      expect(screen.getByTestId("orcid-confirmed-show-recheck").textContent).toBe(
        "Worth rechecking4",
      );
    });

    it("To review reopens on the review mode it was left on", async () => {
      await mount({ tabs: true });
      fireEvent.click(screen.getByTestId("orcid-queue-mode-bulk"));
      expect(screen.getByTestId("orcid-queue-mode-bulk").getAttribute("aria-pressed")).toBe("true");
      await openOnFile();
      fireEvent.click(screen.getByTestId("orcid-queue-tab-review"));
      expect(screen.getByTestId("orcid-queue-mode-bulk").getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("orcid-queue-tab-review").getAttribute("aria-selected")).toBe(
        "true",
      );
    });

    it("another person who is a strong match opens in To review, One at a time", async () => {
      await mount({ tabs: true });
      await openOnFile();
      fireEvent.click(screen.getByTestId("orcid-confirmed-open-bb0002"));
      expect(screen.getByTestId("orcid-queue-tab-review").getAttribute("aria-selected")).toBe(
        "true",
      );
      expect(screen.getByTestId("orcid-queue-mode-one").getAttribute("aria-pressed")).toBe("true");
      expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("bb0002");
    });

    it("a unit administrator: To review and On file, no Bulk review toggle, no Not in Scholars", async () => {
      await mount({ tabs: true, scoped: true });
      expect(tabs()).toEqual([
        ["To review0", "true"],
        ["On file", "false"],
      ]);
      expect(screen.queryByTestId("orcid-queue-mode")).toBeNull();
      expect(screen.queryByTestId("orcid-queue-mode-bulk")).toBeNull();
      expect(screen.queryByTestId("orcid-queue-tab-nis")).toBeNull();
    });

    it("no tab for a view whose own flag is off; with neither, no tab row at all", async () => {
      await mount({ tabs: true, confirmedView: false, scoped: true });
      expect(screen.queryByTestId("orcid-queue-tabs")).toBeNull();
      expect(screen.queryByTestId("orcid-queue-mode")).toBeNull();
      expect(screen.getByTestId("orcid-queue-filters")).toBeTruthy();
    });

    it("without On file an unscoped viewer still has the review toggle and Not in Scholars", async () => {
      await mount({ tabs: true, confirmedView: false, notInScholars: 5 });
      expect(tabs()).toEqual([
        ["To review0", "true"],
        ["Former and alumni5", "false"],
      ]);
      expect(screen.getByTestId("orcid-queue-mode-bulk")).toBeTruthy();
    });
  });

  describe("ORCID_COMPARE_VIEW: On file in line with the design", () => {
    const openOnFile = async (opts: Parameters<typeof mount>[0] = {}) => {
      const m = await mount({ tabs: true, compare: true, ...opts });
      fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
      await screen.findByTestId("orcid-confirmed-card-aa0001");
      return m;
    };
    const text = (id: string) => screen.getByTestId(id).textContent;
    beforeEach(() => {
      // Daniel's record: 19 works, 4 his; Dana shares 11 of them.
      Object.assign(evidence().find((e) => e.cwid === "aa0001")!, { shared: 4, worksTotal: 19 });
      Object.assign(evidence().find((e) => e.cwid === "bb0002")!, { shared: 11, worksTotal: 19 });
    });

    it("flag off: none of it, and the wording is today's", async () => {
      await mount({ tabs: true });
      fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
      const card = await screen.findByTestId("orcid-confirmed-card-aa0001");
      for (const id of [
        "orcid-confirmed-why",
        "orcid-confirmed-session",
        "orcid-confirmed-filter-by",
        "orcid-confirmed-chip",
        "orcid-confirmed-whose",
        "orcid-compare-pubs",
        "orcid-confirmed-group-other_strong",
      ])
        expect(screen.queryByTestId(id)).toBeNull();
      expect(text("orcid-confirmed-show-recheck")).toBe("Worth rechecking4");
      expect(text("orcid-confirmed-count")).toBe("4 confirmed iDs in this view");
      expect((screen.getByTestId("orcid-confirmed-search") as HTMLInputElement).placeholder).toBe(
        "Name, CWID or ORCID iD",
      );
      expect(within(card).getByTestId("orcid-confirmed-facts")).toBeTruthy();
      expect(within(card).getByTestId(`orcid-queue-row-aa0001-${ID_A}`)).toBeTruthy();
      expect(text("orcid-confirmed-item-aa0001")).toContain("4 reasons to recheck");
    });

    it("the filter strip: To recheck / All on file, Filter this list, Confirmed by, and the Why chips with the rows they list", async () => {
      await openOnFile();
      expect(text("orcid-confirmed-show-recheck")).toBe("To recheck4");
      expect(text("orcid-confirmed-show-all")).toBe("All on file9");
      const box = screen.getByTestId("orcid-confirmed-search") as HTMLInputElement;
      expect(box.placeholder).toBe("Filter this list");
      expect(box.getAttribute("aria-label")).toBe("Filter this list by name, CWID or ORCID iD");
      expect(text("orcid-confirmed-filter-by")).toBe("Confirmed by");
      const chips = within(screen.getByTestId("orcid-confirmed-why")).getAllByRole("button");
      expect(chips.map((c) => [c.textContent, c.getAttribute("aria-pressed")])).toEqual([
        ["Any reason4", "true"],
        ["Works belong to another scholar1", "false"],
        ["ReCiter rejected its papers0", "false"],
        ["No works on the record0", "false"],
        ["Found by name search only1", "false"],
        ["Other reasons2", "false"],
      ]);
      // Reasons with no chip of their own are listed under "Other reasons".
      fireEvent.click(screen.getByTestId("orcid-confirmed-why-other"));
      expect(text("orcid-confirmed-count")).toBe("2 to recheck");
      fireEvent.click(screen.getByTestId("orcid-confirmed-why-other"));
      expect(text("orcid-confirmed-count")).toBe("4 to recheck");
      // A chip's count opens the rows it counts; the chip again is any reason.
      fireEvent.click(screen.getByTestId("orcid-confirmed-why-name_only"));
      expect(text("orcid-confirmed-count")).toBe("1 to recheck");
      expect(
        within(screen.getByTestId("orcid-confirmed-list"))
          .getAllByRole("option")
          .map((o) => o.getAttribute("data-testid")),
      ).toEqual(["orcid-confirmed-item-cc0003"]);
      fireEvent.click(screen.getByTestId("orcid-confirmed-why-name_only"));
      expect(text("orcid-confirmed-count")).toBe("4 to recheck");
      // The chips are over To recheck only.
      fireEvent.click(screen.getByTestId("orcid-confirmed-show-all"));
      await waitFor(() => expect(text("orcid-confirmed-count")).toBe("9 on file"));
      expect(screen.queryByTestId("orcid-confirmed-why")).toBeNull();
    });

    it("the list: grouped by reason, each row a name, department and CWID, and the reason as a sentence", async () => {
      await openOnFile();
      expect(text("orcid-confirmed-count")).toBe("4 to recheck");
      expect(text("orcid-confirmed-session")).toBe("0 rechecked this session");
      expect(text("orcid-confirmed-sort")).toBe("Group: Reason");
      expect(text("orcid-confirmed-group-other_strong")).toBe("Works belong to another scholar · 1");
      expect(text("orcid-confirmed-group-name_only")).toBe("Found by name search only · 1");
      expect(text("orcid-confirmed-group-other")).toBe("Other reasons · 2");
      const items = within(screen.getByTestId("orcid-confirmed-list")).getAllByRole("option");
      expect(items.map((i) => i.getAttribute("data-testid"))).toEqual([
        "orcid-confirmed-item-aa0001",
        "orcid-confirmed-item-cc0003",
        "orcid-confirmed-item-ii0009",
        "orcid-confirmed-item-hh0008",
      ]);
      // The other scholar by full name, never a CWID.
      expect(items[0]!.textContent).toBe(
        "Daniel KimuraSurgery · aa000111 of 19 works are Dana Kimura’s · +4 more",
      );
      expect(within(items[0]!).getByText("aa0001").className).toContain("font-mono");
      expect(items[1]!.textContent).toContain("Found by the ORCID name search and nothing else · +1 more");
      expect(items[2]!.textContent).toContain("The evidence is now Conflicting");
      expect(items[3]!.textContent).toContain("The evidence is now Thin");
    });

    it("rejected papers and an emptied record are reasons of their own, with their sentences", async () => {
      // No competitor and no other claimant: the rejected papers stand alone.
      Object.assign(evidence().find((e) => e.cwid === "aa0001")!, { competitor: false, band: "moderate" });
      h.state.evidence = evidence().filter((e) => e.cwid !== "bb0002");
      h.state.candidates.push({ cwid: "aa0001", orcid: ID_A, source: "orcid_works" });
      // Marisol's record had 6 works when it was confirmed and has none now.
      Object.assign(evidence().find((e) => e.cwid === "dd0004")!, { worksTotal: 0 });
      h.state.audit.push({
        cwid: "dd0004",
        action: "orcid_librarian_confirm",
        after_values: { orcid: ID_D, method: "unit_admin", band: "moderate", evidence: { worksTotal: 6 } },
      });
      await openOnFile();
      expect(text("orcid-confirmed-show-recheck")).toBe("To recheck5");
      expect(text("orcid-confirmed-why-rejected")).toBe("ReCiter rejected its papers1");
      expect(text("orcid-confirmed-why-empty")).toBe("No works on the record1");
      expect(text("orcid-confirmed-item-aa0001")).toContain("6 rejected papers carry this iD");
      expect(text("orcid-confirmed-item-dd0004")).toContain("Had 6 works when confirmed, 0 now");
      fireEvent.click(screen.getByTestId("orcid-confirmed-item-dd0004"));
      const card = await screen.findByTestId("orcid-confirmed-card-dd0004");
      expect(within(card).getByTestId("orcid-confirmed-reasons").textContent).toBe(
        "1 reason to recheck: the record has no works now, down from 6.",
      );
      // Nobody else fits: the table has the one side.
      expect(within(card).getByTestId("orcid-confirmed-onfile-for")).toBeTruthy();
      expect(within(card).queryByTestId("orcid-confirmed-also-fits")).toBeNull();
    });

    it("the card: the institution, department and title the match rests on", async () => {
      evidence().find((e) => e.cwid === "aa0001")!.detail = {
        institutions: [
          {
            orcid: { name: "Example Cancer Center", kind: "employment", start: 2019, end: null },
            ours: { name: "Example Cancer Center", source: "identity" },
          },
          {
            orcid: { name: "Example Cancer Center", kind: "employment", start: 2019, end: null },
            ours: { name: "ECC", source: "identity" },
          },
        ],
        titles: {
          orcid: { title: "PhD Candidate", department: "Department of Surgery", organization: "Cornell University" },
          ours: { title: "Professor", department: "Surgery" },
          result: null,
        },
      };
      await openOnFile();
      const table = within(screen.getByTestId("orcid-confirmed-card-aa0001")).getByTestId("orcid-confirmed-whose");
      const cells = (id: string) =>
        within(within(table).getByTestId(id))
          .getAllByRole("cell")
          .map((c) => c.textContent);
      expect(cells("orcid-confirmed-row-institutions")[0]).toBe(
        "Example Cancer Center, 2019–presentMatches ReCiter Identity",
      );
      // The other scholar's record stores neither: said in place.
      expect(cells("orcid-confirmed-row-title")).toEqual([
        "PhD Candidate, Department of SurgeryCornell University. Same department, different title",
        "Not stored from the ORCID record",
      ]);
    });

    it("the card: the iD in the header chip, then and now side by side, and the two scholars in the compare card's cells", async () => {
      await openOnFile();
      const card = screen.getByTestId("orcid-confirmed-card-aa0001");
      const chip = within(card).getByTestId("orcid-confirmed-chip");
      expect(chip.textContent).toBe(`On file ${ID_A}`);
      expect(within(chip).getByText(ID_A).getAttribute("href")).toBe(`https://orcid.org/${ID_A}`);
      expect(within(chip).getByText(ID_A).className).toContain("font-mono");
      // The stored number, not "with shared works".
      expect(within(card).getByTestId("orcid-confirmed-then").textContent).toBe(
        "When confirmed · Nov 4, 2026Moderateshared papers, no institution4 shared works, name agreed, no competitor.By Rosa Delgado lib0001, librarian, one at a time",
      );
      const now = within(card).getByTestId("orcid-confirmed-now").textContent!;
      expect(now).toContain("Now · scored Nov 30, 2026");
      expect(now).toContain("Conflicting");
      expect(within(card).getByTestId("orcid-confirmed-reasons").textContent).toBe(
        "5 things changed: another scholar holds most of the record’s works, ReCiter rejected 6 of its papers for this person, another scholar or iD competes for its papers, the evidence is now Conflicting, and no source suggests this iD for this person any more.",
      );
      // The old definition list, reasons box and candidate grid are gone.
      expect(within(card).queryByTestId("orcid-confirmed-facts")).toBeNull();
      expect(within(card).queryByTestId(`orcid-queue-row-aa0001-${ID_A}`)).toBeNull();

      const table = within(card).getByTestId("orcid-confirmed-whose");
      expect(table.textContent).toContain(`Who does ${ID_A} belong to?`);
      expect(table.textContent).toContain("Name on ORCID: Dana Kimura · 19 works");
      expect(within(table).getByTestId("orcid-confirmed-record").getAttribute("href")).toBe(
        `https://orcid.org/${ID_A}`,
      );
      expect(within(table).getByTestId("orcid-confirmed-onfile-for").textContent).toBe(
        "On file forDaniel Kimura · SurgeryConflicting",
      );
      expect(within(table).getByTestId("orcid-confirmed-also-fits").textContent).toBe(
        "Also fitsDana Kimura bb0002 · NeuroscienceStrong",
      );
      const cells = (id: string) =>
        within(within(table).getByTestId(id))
          .getAllByRole("cell")
          .map((c) => c.textContent);
      expect(cells("orcid-confirmed-row-cwid")).toEqual([
        "aa0001 · 212 publications",
        "bb0002 · 212 publications",
      ]);
      expect(cells("orcid-confirmed-row-shared")).toEqual(["4 of 19", "11 of 19"]);
      expect(cells("orcid-confirmed-row-rejected")).toEqual([
        "ReCiter rejected 6 papers that carry this iD for this person",
        "None",
      ]);
      expect(cells("orcid-confirmed-row-onfile")).toEqual(["This one", "None"]);
      expect(cells("orcid-confirmed-row-institutions")).toEqual([
        "A matching institution on the record",
        "A matching institution on the record",
      ]);
      // Neither record stores a Cornell title or department: no row.
      expect(within(table).queryByTestId("orcid-confirmed-row-title")).toBeNull();
      // Each publication count opens that scholar's publications.
      expect(within(table).getByTestId("orcid-confirmed-pubs-fit").getAttribute("href")).toBe("/bb0002");
      // The publications block is the compare card's, once per scholar.
      const pubs = within(card).getByTestId("orcid-compare-pubs");
      expect(within(pubs).getByTestId("orcid-compare-works-onfile").textContent).toContain(
        "On file for Daniel Kimura",
      );
      expect(within(pubs).getByTestId("orcid-compare-works-candidate").textContent).toContain(
        "Also fits Dana Kimura",
      );
      // A shared count opens the list it counts.
      fireEvent.click(within(table).getByRole("button", { name: "11 shared with Dana Kimura: list them" }));
      expect(within(pubs).getByTestId("orcid-compare-list-accepted")).toBeTruthy();
      // Move first, naming the other scholar in full, then the two decisions.
      const bar = within(card).getByTestId("orcid-confirmed-decision-bar");
      expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual([
        "Move to Dana Kimura M",
        "Still correct C",
        "Remove: not this person X",
      ]);
      expect(bar.textContent).toContain("J / K to move");
      // Evidence first, then decide: the bar comes after the publications.
      expect(pubs.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("the other scholar's name opens them in To review: that person, on a list read again", async () => {
      await openOnFile();
      const link = screen.getByTestId("orcid-confirmed-open-bb0002");
      expect(link.textContent).toBe("Dana Kimura");
      fireEvent.click(link);
      expect(screen.getByTestId("orcid-queue-tab-review").getAttribute("aria-selected")).toBe("true");
      expect(screen.getByTestId("orcid-queue-mode-one").getAttribute("aria-pressed")).toBe("true");
      expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("bb0002");
      // They were not in the page's list: it is read again.
      expect(h.refresh).toHaveBeenCalledTimes(1);
    });

    it("a unit administrator: a scholar outside their units is not named, with no link and no column", async () => {
      await openOnFile({ scoped: true, scope: { all: false, actor: UNIT_ADMIN.cwid } });
      const card = screen.getByTestId("orcid-confirmed-card-aa0001");
      expect(within(card).queryByTestId("orcid-confirmed-open-bb0002")).toBeNull();
      expect(within(card).queryByTestId("orcid-confirmed-also-fits")).toBeNull();
      expect(within(card).queryByTestId("orcid-compare-works-candidate")).toBeNull();
      expect(within(card).getByTestId("orcid-confirmed-outside").textContent).toBe(
        "Someone outside your units is a strong match for this iD.",
      );
      expect(within(card).getByTestId("orcid-confirmed-onfile-for")).toBeTruthy();
      expect(card.textContent).not.toContain("11 of 19");
    });

    it("a unit administrator on an email auto-confirm: Still correct only, and why", async () => {
      Object.assign(scholars().get("aa0001")!, { orcidConfirmMethod: "email_verified" });
      await openOnFile({ scoped: true, scope: { all: false, actor: UNIT_ADMIN.cwid } });
      const card = screen.getByTestId("orcid-confirmed-card-aa0001");
      expect(within(card).getByTestId("orcid-confirmed-still")).toBeTruthy();
      expect(within(card).queryByTestId("orcid-confirmed-remove")).toBeNull();
      expect(within(card).queryByTestId("orcid-confirmed-replace")).toBeNull();
      expect(within(card).queryByTestId("orcid-confirmed-move")).toBeNull();
      expect(within(card).getByTestId("orcid-confirmed-librarian-only").textContent).toBe(
        "Confirmed from a verified email. Only a librarian can remove or replace it.",
      );
    });

    it("N rechecked this session opens the iDs it counts; the list count goes back", async () => {
      await openOnFile();
      expect((screen.getByTestId("orcid-confirmed-session") as HTMLButtonElement).disabled).toBe(true);
      press("c");
      await waitFor(() => expect(text("orcid-confirmed-session")).toBe("1 rechecked this session"));
      expect(text("orcid-queue-status")).toContain("It leaves To recheck until its evidence changes.");
      fireEvent.click(screen.getByTestId("orcid-confirmed-session"));
      expect(
        within(screen.getByTestId("orcid-confirmed-list"))
          .getAllByRole("option")
          .map((o) => o.getAttribute("data-testid")),
      ).toEqual(["orcid-confirmed-item-aa0001"]);
      expect(screen.getByTestId("orcid-confirmed-session").getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(screen.getByTestId("orcid-confirmed-count"));
      expect(within(screen.getByTestId("orcid-confirmed-list")).getAllByRole("option")).toHaveLength(4);
    });

    it("an iD not scored yet, confirmed by the ETL: who, how and when on the left, Not scored yet on the right, no table", async () => {
      await openOnFile();
      fireEvent.click(screen.getByTestId("orcid-confirmed-show-all"));
      fireEvent.click(await screen.findByTestId("orcid-confirmed-item-ff0006"));
      const card = await screen.findByTestId("orcid-confirmed-card-ff0006");
      expect(within(card).getByTestId("orcid-confirmed-then").textContent).toBe(
        "When confirmed · Oct 20, 2026Automatically, from a verified email on the ORCID record",
      );
      expect(within(card).getByTestId("orcid-confirmed-now").textContent).toContain("Not scored yet");
      expect(within(card).queryByTestId("orcid-confirmed-reasons")).toBeNull();
      expect(within(card).queryByTestId("orcid-confirmed-whose")).toBeNull();
      // A row with no reason keeps how and when it was confirmed.
      expect(text("orcid-confirmed-item-ff0006")).toBe("Ana LimaSurgery · ff0006Verified email · Oct 20, 2026");
      expect(text("orcid-confirmed-group-none")).toContain("No reason to recheck");
    });

    it("the person's own iD stays read-only", async () => {
      await openOnFile();
      fireEvent.click(screen.getByTestId("orcid-confirmed-show-all"));
      fireEvent.click(await screen.findByTestId("orcid-confirmed-item-ee0005"));
      const card = await screen.findByTestId("orcid-confirmed-card-ee0005");
      expect(within(card).getByTestId("orcid-confirmed-read-only")).toBeTruthy();
      expect(within(card).queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
    });

    describe("Replace with another iD", () => {
      const replace = () => screen.queryByTestId("orcid-confirmed-replace");
      const shown = (tab: string) =>
        screen.getByTestId(`orcid-queue-tab-${tab}`).getAttribute("aria-selected");

      it("other iDs open for the person: R and the button open them in To review, nothing written", async () => {
        // Daniel has another iD open in the queue.
        evidence().push({ cwid: "aa0001", orcid: ID_J, band: "moderate" });
        const m = await openOnFile();
        const bar = screen.getByTestId("orcid-confirmed-decision-bar");
        expect(
          within(bar)
            .getAllByRole("button")
            .map((b) => b.textContent),
        ).toEqual([
          "Move to Dana Kimura M",
          "Still correct C",
          "Remove: not this person X",
          "Replace with another iD… R",
        ]);
        expect(replace()!.getAttribute("data-to")).toBe("review");
        press("r");
        expect(shown("review")).toBe("true");
        expect((screen.getByTestId("orcid-queue-search") as HTMLInputElement).value).toBe("aa0001");
        expect(m.posts()).toEqual([]);
        // The button does the same.
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        fireEvent.click(replace()!);
        expect(shown("review")).toBe("true");
        expect(m.posts()).toEqual([]);
      });

      it("none open: the look-up on that person, only with ORCID_LOOKUP and ORCID_LOOKUP_SEARCH", async () => {
        const m = await openOnFile({ lookup: true, lookupSearch: true });
        expect(replace()!.getAttribute("data-to")).toBe("lookup");
        press("r");
        expect(await screen.findByTestId("orcid-queue-tab-lookup")).toBeTruthy();
        expect(screen.getByTestId("orcid-queue-tab-lookup").textContent).toContain(
          "Look up: aa0001",
        );
        expect(m.posts()).toEqual([]);
      });

      it("none open and the look-up's search off: not offered, and R does nothing", async () => {
        const m = await openOnFile({ lookup: true });
        expect(replace()).toBeNull();
        press("r");
        expect(screen.queryByTestId("orcid-queue-tab-lookup")).toBeNull();
        expect(shown("confirmed")).toBe("true");
        expect(m.posts()).toEqual([]);
      });

      it("View as: no bar, so no Replace, and R does nothing", async () => {
        evidence().push({ cwid: "aa0001", orcid: ID_J, band: "moderate" });
        await openOnFile({ readOnly: true, lookup: true, lookupSearch: true });
        expect(replace()).toBeNull();
        press("r");
        expect(shown("confirmed")).toBe("true");
      });
    });

    it("Department: the scholar's primary department, with the rows each one lists", async () => {
      scholars().get("cc0003")!.primaryDepartment = "Medicine";
      await openOnFile();
      fireEvent.click(screen.getByTestId("orcid-confirmed-filter-dept"));
      const pop = await screen.findByRole("dialog");
      expect(pop.textContent).toContain("Surgery3");
      expect(pop.textContent).toContain("Medicine1");
      fireEvent.click(within(pop).getByText("Medicine"));
      await waitFor(() => expect(text("orcid-confirmed-count")).toBe("1 to recheck"));
      expect(
        within(screen.getByTestId("orcid-confirmed-list"))
          .getAllByRole("option")
          .map((o) => o.getAttribute("data-testid")),
      ).toEqual(["orcid-confirmed-item-cc0003"]);
    });

    describe("Move to the other scholar", () => {
      const RECHECK = "/api/edit/orcid-queue/recheck";
      const UNDO = "/api/edit/orcid-queue/undo";
      const MOVE = { cwid: "aa0001", orcid: ID_A, action: "move", to: "bb0002" };
      const undoOk = (url: string, body: Record<string, unknown>) =>
        url === UNDO
          ? Response.json({
              results: (body.items as Array<{ cwid: string }>).map((i) => ({ cwid: i.cwid, ok: true })),
            })
          : null;
      const outcome = (cwid: string) =>
        within(screen.getByTestId(`orcid-confirmed-item-${cwid}`)).queryByTestId(
          "orcid-confirmed-item-outcome",
        );
      const moveButton = () => screen.queryByTestId("orcid-confirmed-move");

      it("the button is there only with an Also fits scholar the viewer may see", async () => {
        await openOnFile();
        expect(moveButton()!.textContent).toBe("Move to Dana Kimura M");
        // Jia Zhou's iD fits nobody else.
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-cc0003"));
        await screen.findByTestId("orcid-confirmed-card-cc0003");
        expect(screen.getByTestId("orcid-confirmed-decision-bar")).toBeTruthy();
        expect(moveButton()).toBeNull();
      });

      it("a unit administrator with the other scholar outside their units: no button, and M does nothing", async () => {
        const m = await openOnFile({ scoped: true, scope: { all: false, actor: UNIT_ADMIN.cwid } });
        expect(screen.getByTestId("orcid-confirmed-decision-bar")).toBeTruthy();
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
      });

      it("an iD the person confirmed, and View as: no button", async () => {
        // Thomas Brandt confirmed his own; Dana is a strong match for it.
        evidence().push({ cwid: "bb0002", orcid: ID_E, band: "strong" });
        const m = await openOnFile();
        fireEvent.click(screen.getByTestId("orcid-confirmed-show-all"));
        fireEvent.click(await screen.findByTestId("orcid-confirmed-item-ee0005"));
        const card = await screen.findByTestId("orcid-confirmed-card-ee0005");
        expect(within(card).getByTestId("orcid-confirmed-also-fits")).toBeTruthy();
        expect(within(card).getByTestId("orcid-confirmed-read-only")).toBeTruthy();
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
      });

      it("View as: no button", async () => {
        const m = await openOnFile({ readOnly: true });
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
      });

      it("flag off: no button, and M does nothing", async () => {
        const m = await mount({ tabs: true });
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        await screen.findByTestId("orcid-confirmed-card-aa0001");
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
      });

      it("no button and no M for an Also fits scholar who has an iD on file", async () => {
        Object.assign(scholars().get("bb0002")!, { orcid: ID_C, orcidConfirmMethod: "librarian" });
        scholars().set("ll0012", person("Lucia Moreno", { primaryDepartment: "Medicine" }));
        evidence().push({ cwid: "ll0012", orcid: ID_A, band: "strong", shared: 3, worksTotal: 19 });
        const m = await openOnFile();
        expect(screen.getByTestId("orcid-confirmed-card-aa0001").textContent).toContain(
          `A different iD: ${ID_C}`,
        );
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
        // The other one has none: the button comes with their column.
        fireEvent.click(
          within(screen.getByTestId("orcid-confirmed-fits")).getByRole("button", { name: /Lucia Moreno/ }),
        );
        expect(moveButton()!.textContent).toBe("Move to Lucia Moreno M");
      });

      it("no button and no M when the iD on file is not scored: no column is drawn", async () => {
        h.state.evidence = evidence().filter((e) => e.cwid !== "aa0001");
        const m = await openOnFile();
        expect(screen.queryByTestId("orcid-confirmed-fits")).toBeNull();
        expect(moveButton()).toBeNull();
        press("m");
        expect(m.posts()).toEqual([]);
      });

      it("with several, the button names the one whose column is showing, and moves to them", async () => {
        scholars().set("ll0012", person("Lucia Moreno", { primaryDepartment: "Medicine" }));
        evidence().push({ cwid: "ll0012", orcid: ID_A, band: "strong", shared: 3, worksTotal: 19 });
        const m = await openOnFile();
        expect(moveButton()!.textContent).toBe("Move to Dana Kimura M");
        fireEvent.click(
          within(screen.getByTestId("orcid-confirmed-fits")).getByRole("button", { name: /Lucia Moreno/ }),
        );
        expect(moveButton()!.textContent).toBe("Move to Lucia Moreno M");
        fireEvent.click(moveButton()!);
        await waitFor(() => expect(m.posts()).toEqual([[RECHECK, { ...MOVE, to: "ll0012" }]]));
        await waitFor(() => expect(outcome("aa0001")!.textContent).toBe("Moved to Lucia Moreno"));
      });

      it("M moves it: one write, the row marked, the view moves on, the count follows, the toast names both", async () => {
        const m = await openOnFile();
        press("m");
        await waitFor(() => expect(m.posts()).toEqual([[RECHECK, MOVE]]));
        expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
        expect(outcome("aa0001")!.textContent).toBe("Moved to Dana Kimura");
        expect(text("orcid-confirmed-session")).toBe("1 rechecked this session");
        expect(text("orcid-queue-status")).toContain(
          "Moved. The iD is off file for Daniel Kimura and on file for Dana Kimura.",
        );
        expect(screen.getByTestId("orcid-queue-status-undo")).toBeTruthy();
        // The line that replaces the bar: the iD and the other scholar, in full.
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        const line = await screen.findByTestId("orcid-confirmed-resolved");
        expect(line.textContent).toBe(
          `Moved ${ID_A} to Dana Kimura bb0002. It is off file and ruled out for this person.`,
        );
        for (const mono of [ID_A, "bb0002"])
          expect(within(line).getByText(mono).className).toContain("font-mono");
        expect(screen.queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
        // Decided: M does nothing more here.
        press("m");
        expect(m.posts()).toHaveLength(1);
      });

      it("Z undoes it for both people, and the toast names both", async () => {
        const m = await openOnFile({ answer: undoOk });
        press("m");
        expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
        press("z");
        await waitFor(() =>
          expect(m.posts().filter(([u]) => u === UNDO)).toEqual([
            [UNDO, { items: [{ cwid: "aa0001", moved: ID_A, to: "bb0002" }] }],
          ]),
        );
        await screen.findByTestId("orcid-confirmed-card-aa0001");
        await waitFor(() => expect(outcome("aa0001")).toBeNull());
        expect(moveButton()!.textContent).toBe("Move to Dana Kimura M");
        expect(text("orcid-confirmed-session")).toBe("0 rechecked this session");
        expect(text("orcid-queue-status")).toContain(
          "Undone. The iD is back on file for Daniel Kimura as it was, and off file for Dana Kimura.",
        );
      });

      it("Undo on the outcome line and on the toast send the same item", async () => {
        const m = await openOnFile({ answer: undoOk });
        fireEvent.click(moveButton()!);
        await screen.findByTestId("orcid-confirmed-card-cc0003");
        fireEvent.click(screen.getByTestId("orcid-queue-status-undo"));
        await waitFor(() => expect(outcome("aa0001")).toBeNull());
        fireEvent.click(await screen.findByTestId("orcid-confirmed-move"));
        await waitFor(() => expect(outcome("aa0001")).not.toBeNull());
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        fireEvent.click(await screen.findByTestId("orcid-confirmed-undo"));
        await waitFor(() => expect(m.posts().filter(([u]) => u === UNDO)).toHaveLength(2));
        for (const [, body] of m.posts().filter(([u]) => u === UNDO))
          expect(body).toEqual({ items: [{ cwid: "aa0001", moved: ID_A, to: "bb0002" }] });
      });

      it("M only while the On file tab shows, the look-up is closed and focus is not in a field", async () => {
        const m = await openOnFile({ lookup: true });
        // In a field.
        fireEvent.keyDown(screen.getByTestId("orcid-confirmed-search"), { key: "m" });
        // On another tab.
        fireEvent.click(screen.getByTestId("orcid-queue-tab-review"));
        press("m");
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        // Under the look-up.
        fireEvent.change(screen.getByTestId("orcid-lookup-box"), { target: { value: "bb0002" } });
        fireEvent.click(screen.getByTestId("orcid-lookup-submit"));
        await waitFor(() =>
          expect(screen.getByTestId("orcid-queue-tab-confirmed").getAttribute("aria-selected")).toBe("false"),
        );
        press("m");
        expect(m.posts()).toEqual([]);
        // With a modifier it is the browser's.
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        act(() => {
          fireEvent.keyDown(window, { key: "m", metaKey: true });
        });
        expect(m.posts()).toEqual([]);
        press("m");
        await waitFor(() => expect(m.posts()).toEqual([[RECHECK, MOVE]]));
      });

      it("a refusal says why and decides nothing", async () => {
        await openOnFile({
          answer: (url) =>
            url === RECHECK ? Response.json({ error: "other_on_file" }, { status: 409 }) : null,
        });
        press("m");
        expect((await screen.findByTestId("orcid-queue-error")).textContent).toContain(
          "The other scholar already has an iD on file, so nothing was moved. Open them and decide there.",
        );
        expect(outcome("aa0001")).toBeNull();
        expect(moveButton()).toBeTruthy();
        expect(screen.getByTestId("orcid-confirmed-card-aa0001")).toBeTruthy();
      });
    });

    describe("Undo", () => {
      const UNDO = "/api/edit/orcid-queue/undo";
      /** The undo route's answer for one item. */
      const undoSays = (code?: string) => (url: string, body: Record<string, unknown>) =>
        url === UNDO
          ? Response.json({
              results: (body.items as Array<{ cwid: string }>).map((i) => ({
                cwid: i.cwid,
                ok: !code,
                ...(code ? { code } : {}),
              })),
            })
          : null;
      const undos = (m: Awaited<ReturnType<typeof mount>>) =>
        m.posts().filter(([u]) => u === UNDO).map(([, b]) => b);
      const outcome = (cwid: string) =>
        within(screen.getByTestId(`orcid-confirmed-item-${cwid}`)).queryByTestId(
          "orcid-confirmed-item-outcome",
        );
      const chips = () =>
        within(screen.getByTestId("orcid-confirmed-why"))
          .getAllByRole("button")
          .map((c) => c.textContent);

      it("the hint names Z; Remove writes on the first press and no longer says it can't be undone", async () => {
        const m = await openOnFile();
        expect(text("orcid-confirmed-decision-bar")).toContain("J / K to move · Z to undo");
        press("x");
        await waitFor(() =>
          expect(m.posts()).toEqual([
            ["/api/edit/orcid-queue/recheck", { cwid: "aa0001", orcid: ID_A, action: "remove" }],
          ]),
        );
        expect(screen.queryByTestId("orcid-confirmed-remove-confirm")).toBeNull();
        expect(document.body.textContent).not.toContain("be undone here");
        expect(text("orcid-queue-status")).toContain(
          "Removed. The iD is off file and won't be suggested for this person again.",
        );
        expect(text("orcid-queue-status")).not.toContain("enter it on their profile");
        expect(outcome("aa0001")!.textContent).toContain("Removed");
      });

      it("flag off: the hint is J / K alone, Remove still asks twice, and no Undo is offered", async () => {
        const m = await mount({ tabs: true });
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        await screen.findByTestId("orcid-confirmed-card-aa0001");
        expect(text("orcid-confirmed-decision-bar")).toContain("J / K to move");
        expect(text("orcid-confirmed-decision-bar")).not.toContain("Z to undo");
        fireEvent.click(screen.getByTestId("orcid-confirmed-remove"));
        expect(text("orcid-confirmed-decision-bar")).toContain("This can’t be undone here.");
        expect(m.posts()).toEqual([]);
        fireEvent.click(screen.getByTestId("orcid-confirmed-remove-confirm"));
        await waitFor(() => expect(m.posts()).toHaveLength(1));
        fireEvent.click(await screen.findByTestId("orcid-confirmed-item-aa0001"));
        expect(await screen.findByTestId("orcid-confirmed-resolved")).toBeTruthy();
        expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull();
        expect(screen.queryByTestId("orcid-queue-status-undo")).toBeNull();
        press("z");
        expect(m.posts()).toHaveLength(1);
      });

      it("Undo on the line that replaces the bar: the row, the card and the counts are as they were", async () => {
        const m = await openOnFile({ answer: undoSays() });
        const before = chips();
        expect(text("orcid-confirmed-count")).toBe("4 to recheck");
        press("c");
        await waitFor(() => expect(text("orcid-confirmed-session")).toBe("1 rechecked this session"));
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        expect(text("orcid-confirmed-resolved")).toContain(`Marked ${ID_A} still correct.`);
        expect(screen.queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
        fireEvent.click(screen.getByTestId("orcid-confirmed-undo"));
        await waitFor(() => expect(undos(m)).toEqual([{ items: [{ cwid: "aa0001", rechecked: ID_A }] }]));
        await waitFor(() => expect(screen.queryByTestId("orcid-confirmed-resolved")).toBeNull());
        // Decidable again, on the same card; no longer counted as rechecked here.
        expect(within(screen.getByTestId("orcid-confirmed-card-aa0001")).getByTestId("orcid-confirmed-still")).toBeTruthy();
        expect(outcome("aa0001")).toBeNull();
        expect(text("orcid-confirmed-session")).toBe("0 rechecked this session");
        expect(text("orcid-confirmed-count")).toBe("4 to recheck");
        expect(chips()).toEqual(before);
        expect(text("orcid-queue-status")).toContain("Undone.");
        expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull();
      });

      it("Z undoes the last decision made here, a Remove included, and goes back to that person", async () => {
        const m = await openOnFile({ answer: undoSays() });
        press("x");
        expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
        press("z");
        await waitFor(() => expect(undos(m)).toEqual([{ items: [{ cwid: "aa0001", removed: ID_A }] }]));
        const card = await screen.findByTestId("orcid-confirmed-card-aa0001");
        expect(within(card).getByTestId("orcid-confirmed-remove")).toBeTruthy();
        expect(outcome("aa0001")).toBeNull();
        expect(text("orcid-queue-status")).toContain("Undone. The iD is back on file as it was.");
        // Nothing left to undo.
        press("z");
        expect(undos(m)).toHaveLength(1);
      });

      it("the toast carries Undo once the view has moved on to the next person", async () => {
        const m = await openOnFile({ answer: undoSays() });
        press("x");
        // The next person's card is showing; the removed one's outcome line is not.
        expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
        expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull();
        expect(text("orcid-queue-status")).toContain("Removed.");
        fireEvent.click(screen.getByTestId("orcid-queue-status-undo"));
        await waitFor(() => expect(undos(m)).toEqual([{ items: [{ cwid: "aa0001", removed: ID_A }] }]));
        expect(await screen.findByTestId("orcid-confirmed-card-aa0001")).toBeTruthy();
        expect(outcome("aa0001")).toBeNull();
        expect(text("orcid-queue-status")).toContain("Undone. The iD is back on file as it was.");
        expect(screen.queryByTestId("orcid-queue-status-undo")).toBeNull();
      });

      it("the toast's Undo is for the decision it reports, not an earlier one", async () => {
        const m = await openOnFile({ answer: undoSays() });
        press("c");
        expect(await screen.findByTestId("orcid-confirmed-card-cc0003")).toBeTruthy();
        press("x");
        await waitFor(() => expect(m.posts()).toHaveLength(2));
        await waitFor(() => expect(text("orcid-queue-status")).toContain("Removed."));
        fireEvent.click(screen.getByTestId("orcid-queue-status-undo"));
        await waitFor(() => expect(undos(m)).toHaveLength(1));
        expect(undos(m)[0]).toEqual({ items: [expect.objectContaining({ cwid: "cc0003" })] });
        expect(outcome("aa0001")).not.toBeNull();
      });

      it("the session's list empties with its last Undo and the full list comes back", async () => {
        await openOnFile({ answer: undoSays() });
        press("c");
        await waitFor(() => expect(text("orcid-confirmed-session")).toBe("1 rechecked this session"));
        fireEvent.click(screen.getByTestId("orcid-confirmed-session"));
        expect(within(screen.getByTestId("orcid-confirmed-list")).getAllByRole("option")).toHaveLength(1);
        fireEvent.click(await screen.findByTestId("orcid-confirmed-undo"));
        await waitFor(() => expect(text("orcid-confirmed-session")).toBe("0 rechecked this session"));
        expect(within(screen.getByTestId("orcid-confirmed-list")).getAllByRole("option")).toHaveLength(4);
      });

      it("Z belongs to the tab that is showing: not On file's from To review, nor under the look-up", async () => {
        const m = await openOnFile({ answer: undoSays(), lookup: true });
        press("c");
        await waitFor(() => expect(m.posts()).toHaveLength(1));
        fireEvent.click(screen.getByTestId("orcid-queue-tab-review"));
        press("z");
        fireEvent.click(screen.getByTestId("orcid-queue-tab-confirmed"));
        expect(undos(m)).toEqual([]);
        press("z");
        await waitFor(() => expect(undos(m)).toHaveLength(1));
      });

      it("a failed write keeps the offer; a refusal that will not change drops it and says why", async () => {
        let code = "write_failed";
        const m = await openOnFile({ answer: (u, b) => undoSays(code)(u, b) });
        press("c");
        await waitFor(() => expect(m.posts()).toHaveLength(1));
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        fireEvent.click(await screen.findByTestId("orcid-confirmed-undo"));
        expect((await screen.findByTestId("orcid-queue-error")).textContent).toContain(
          "We couldn't record that. Please try again.",
        );
        expect(screen.getByTestId("orcid-confirmed-undo")).toBeTruthy();
        expect(screen.getByTestId("orcid-queue-status-undo")).toBeTruthy();
        expect(outcome("aa0001")).not.toBeNull();

        code = "undo_not_ready";
        fireEvent.click(screen.getByTestId("orcid-confirmed-undo"));
        await waitFor(() =>
          expect(text("orcid-queue-error")).toContain("isn't ready to undo yet. Try again in a moment."),
        );
        expect(screen.getByTestId("orcid-confirmed-undo")).toBeTruthy();

        code = "state_changed";
        fireEvent.click(screen.getByTestId("orcid-confirmed-undo"));
        await waitFor(() => expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull());
        expect(screen.queryByTestId("orcid-queue-status-undo")).toBeNull();
        expect(text("orcid-queue-error")).toContain("changed since the page loaded");
        // Still decided, and Z has nothing to undo.
        expect(text("orcid-confirmed-resolved")).toContain("still correct");
        expect(outcome("aa0001")).not.toBeNull();
        press("z");
        expect(undos(m)).toHaveLength(3);
      });

      it("a request that fails outright keeps the offer too", async () => {
        const m = await openOnFile({
          answer: (u) => (u === UNDO ? new Response(JSON.stringify({ error: "write_failed" }), { status: 500 }) : null),
        });
        press("c");
        await waitFor(() => expect(m.posts()).toHaveLength(1));
        press("z");
        expect(await screen.findByTestId("orcid-queue-error")).toBeTruthy();
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        expect(await screen.findByTestId("orcid-confirmed-undo")).toBeTruthy();
      });

      it("the offer ends with the 15 minutes", async () => {
        const timeouts = vi.spyOn(globalThis, "setTimeout");
        await openOnFile({ answer: undoSays() });
        press("c");
        await waitFor(() => expect(text("orcid-confirmed-session")).toBe("1 rechecked this session"));
        fireEvent.click(screen.getByTestId("orcid-confirmed-item-aa0001"));
        expect(await screen.findByTestId("orcid-confirmed-undo")).toBeTruthy();
        const end = timeouts.mock.calls.find(([, ms]) => ms === 15 * 60 * 1000)![0] as () => void;
        expect(screen.getByTestId("orcid-queue-status-undo")).toBeTruthy();
        act(() => end());
        expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull();
        expect(screen.queryByTestId("orcid-queue-status-undo")).toBeNull();
        expect(text("orcid-confirmed-resolved")).toContain("still correct");
      });

      it("View as: no Undo", async () => {
        await openOnFile({ readOnly: true });
        expect(screen.queryByTestId("orcid-confirmed-undo")).toBeNull();
        expect(screen.queryByTestId("orcid-confirmed-decision-bar")).toBeNull();
      });
    });
  });
});
