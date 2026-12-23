/**
 * Report 22's "Not the same person": the route's gates and writes, which pairs
 * a dismissal hides (never one with stronger evidence since), and the button.
 * Every person and id is invented.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  readEditRequest: vi.fn(),
  appendAuditRow: vi.fn(),
  refresh: vi.fn(),
  directory: vi.fn(),
  tx: {
    scholarIdentityLink: { findUnique: vi.fn() },
    identityLinkDismissal: { findUnique: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@/lib/edit/request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/edit/request")>()),
  readEditRequest: h.readEditRequest,
}));
vi.mock("@/lib/edit/audit", () => ({ appendAuditRow: h.appendAuditRow }));
vi.mock("@/lib/db", () => ({
  db: { read: {}, write: { $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(h.tx)) } },
}));
vi.mock("@/lib/edit/directory-names", () => ({ resolveDirectoryNames: h.directory }));

import { POST } from "@/app/api/edit/identity-links/route";
import { IdentityLinkDecide } from "@/components/edit/reports/identity-links-decide";
import {
  hiddenPairs,
  loadIdentityLinkReport,
  parseIdentityLinkParams,
} from "@/lib/edit/identity-links-report";

const PAIR = { cwid: "zzz9002", netid: "pe99" };
const post = (
  body: Record<string, unknown>,
  { isSuperuser = true, viewAs = null as string | null } = {},
) => {
  h.readEditRequest.mockResolvedValue({
    ok: true,
    ctx: {
      session: { cwid: "zzz9001", isSuperuser },
      realCwid: "zzz9001",
      impersonatedCwid: viewAs,
      body,
      requestId: "req-1",
    },
  });
  return POST(new Request("http://x/api/edit/identity-links", { method: "POST" }) as never);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.tx.scholarIdentityLink.findUnique.mockResolvedValue({ band: "possible" });
  h.tx.identityLinkDismissal.findUnique.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("POST /api/edit/identity-links", () => {
  it("dismiss keeps who, why and the evidence at the time, with its audit row", async () => {
    const res = await post({ ...PAIR, decision: "dismiss", note: "  Different middle names " });
    expect(res.status).toBe(200);
    expect(h.tx.identityLinkDismissal.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { cwid_netid: PAIR },
        create: expect.objectContaining({
          ...PAIR,
          band: "possible",
          note: "Different middle names",
          dismissedBy: "zzz9001",
        }),
      }),
    );
    expect(h.appendAuditRow.mock.calls[0]![1]).toMatchObject({
      actorCwid: "zzz9001",
      targetEntityType: "scholar",
      targetEntityId: PAIR.cwid,
      action: "identity_link_dismiss",
      beforeValues: null,
      afterValues: { netid: PAIR.netid, band: "possible", note: "Different middle names" },
    });
  });

  it("restore deletes the decision and audits what it was; nothing to restore is a 404", async () => {
    expect((await post({ ...PAIR, decision: "restore" })).status).toBe(404);
    expect(h.appendAuditRow).not.toHaveBeenCalled();
    h.tx.identityLinkDismissal.findUnique.mockResolvedValue({ ...PAIR, band: "possible", note: null });
    expect((await post({ ...PAIR, decision: "restore" })).status).toBe(200);
    expect(h.tx.identityLinkDismissal.delete).toHaveBeenCalledWith({ where: { cwid_netid: PAIR } });
    expect(h.appendAuditRow.mock.calls[0]![1]).toMatchObject({
      action: "identity_link_restore",
      beforeValues: { netid: PAIR.netid, band: "possible", note: null },
      afterValues: null,
    });
  });

  it("refuses anyone but a superuser, View as, a known pair, an unknown pair and bad input", async () => {
    const dismiss = { ...PAIR, decision: "dismiss" };
    expect((await post(dismiss, { isSuperuser: false })).status).toBe(403);
    expect((await post(dismiss, { viewAs: "zzz9003" })).status).toBe(403);
    expect((await post({ ...dismiss, cwid: "a b" })).status).toBe(400);
    expect((await post({ ...dismiss, netid: undefined })).status).toBe(400);
    expect((await post({ ...PAIR, decision: "delete" })).status).toBe(400);
    expect((await post({ ...dismiss, note: "x".repeat(501) })).status).toBe(400);
    h.tx.scholarIdentityLink.findUnique.mockResolvedValue({ band: "known" });
    expect((await post(dismiss)).status).toBe(409);
    h.tx.scholarIdentityLink.findUnique.mockResolvedValue(null);
    expect((await post(dismiss)).status).toBe(404);
    expect(h.tx.identityLinkDismissal.upsert).not.toHaveBeenCalled();
    expect(h.appendAuditRow).not.toHaveBeenCalled();
  });
});

describe("which pairs are hidden", () => {
  it("a pair comes back when its evidence is stronger than when it was marked", () => {
    expect(hiddenPairs([{ ...PAIR, band: "possible" }, { ...PAIR, band: "strong" }])).toEqual([
      { ...PAIR, band: { in: ["possible"] } },
      { ...PAIR, band: { in: ["strong", "possible"] } },
    ]);
  });

  const load = (dismissals: unknown[], sp: Record<string, string>) => {
    const link = {
      groupBy: vi.fn().mockResolvedValue([{ band: "possible", _count: { _all: 2 } }]),
      count: vi.fn().mockResolvedValue(1),
      aggregate: vi.fn().mockResolvedValue({ _max: { computedAt: null } }),
      findMany: vi.fn().mockResolvedValue([
        {
          ...PAIR,
          band: "possible",
          signals: {},
          cornellName: null,
          cornellDepartment: null,
          cornellTitle: null,
          scholar: { preferredName: "Pat Example", primaryDepartment: null, deletedAt: null },
        },
      ]),
    };
    const client = {
      scholarIdentityLink: link,
      identityLinkDismissal: { findMany: vi.fn().mockResolvedValue(dismissals) },
      scholar: { findMany: vi.fn().mockResolvedValue([]) },
    };
    return loadIdentityLinkReport(client as never, parseIdentityLinkParams(sp)).then((r) => ({ r, link }));
  };
  const MADE = { ...PAIR, band: "possible", note: "why", dismissedBy: "zzz9001", dismissedAt: new Date(0) };
  const HIDDEN = { OR: [{ ...PAIR, band: { in: ["possible"] } }] };

  it("open pairs: the list and the band counts leave marked pairs out", async () => {
    const { r, link } = await load([MADE], {});
    expect(link.groupBy.mock.calls[0]![0].where).toEqual({ NOT: HIDDEN });
    expect(link.findMany.mock.calls[0]![0].where).toEqual({ AND: { NOT: HIDDEN } });
    expect(r.rows[0]!.dismissal).toBeNull();
    expect(h.directory).not.toHaveBeenCalled();
  });

  it("marked pairs: only those, with the decider's name from the directory", async () => {
    h.directory.mockResolvedValue(new Map([["zzz9001", "Sam Curator"]]));
    const { r, link } = await load([MADE], { show: "dismissed" });
    expect(link.findMany.mock.calls[0]![0].where).toEqual({ AND: HIDDEN });
    expect(r.rows[0]!.dismissal).toEqual({ by: "zzz9001", byName: "Sam Curator", at: new Date(0), note: "why" });
  });

  it("nothing marked: every pair is open, and the marked view is empty, not everything", async () => {
    expect((await load([], {})).link.findMany.mock.calls[0]![0].where).toEqual({ AND: {} });
    // `AND: { OR: [] }` returned every row on a real database.
    const { link } = await load([], { show: "dismissed" });
    expect(link.findMany.mock.calls[0]![0].where).toEqual({ AND: { id: { in: [] } } });
  });
});

describe("the button", () => {
  const button = (dismissed: boolean) =>
    render(<IdentityLinkDecide {...PAIR} who="Pat Example" dismissed={dismissed} noteMax={500} />);

  it("asks why, posts the pair and refreshes the page", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);
    button(false);
    fireEvent.click(screen.getByRole("button", { name: /^Not the same person/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Two people" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      ...PAIR,
      decision: "dismiss",
      note: "Two people",
    });
  });

  it("Undo posts a restore; a refusal is said and nothing refreshes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "not_found" }) }));
    button(true);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("This pair has changed. Reload the page.");
    expect(h.refresh).not.toHaveBeenCalled();
  });
});
