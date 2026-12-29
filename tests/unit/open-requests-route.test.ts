/** GET /api/edit/open-requests — who may read, and which tickets count as open (#520). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { session, config, states, queryRaw } = vi.hoisted(() => ({
  session: vi.fn(),
  config: vi.fn(),
  states: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: session }));
vi.mock("@/lib/edit/servicenow", () => ({ serviceNowConfig: config, fetchTicketStates: states }));
vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: queryRaw } } }));

import { GET } from "@/app/api/edit/open-requests/route";

const row = (n: number, after: object = {}) => ({
  ts: "2026-12-07 15:00:00.000",
  request_id: `uuid-${n}`,
  after_values: JSON.stringify({
    attribute: "name-title",
    issue_id: "title-wrong",
    servicenow_ritm: `RITM000000${n}`,
    ...after,
  }),
});
const get = async (cwid = "self01") => {
  const res = await GET(new Request(`https://a.example/x?cwid=${cwid}`) as never);
  return (await res.json()).requests;
};

beforeEach(() => {
  vi.clearAllMocks();
  config.mockReturnValue({ base: "https://x.service-now.com" });
  session.mockResolvedValue({ cwid: "self01", isSuperuser: false });
  queryRaw.mockResolvedValue([]);
  states.mockResolvedValue(new Map());
});

describe("GET /api/edit/open-requests", () => {
  it("reads nothing when ticketing is off, signed out, or not this person's profile", async () => {
    config.mockReturnValueOnce(null);
    expect(await get()).toEqual([]);
    session.mockResolvedValueOnce(null);
    expect(await get()).toEqual([]);
    expect(await get("other9")).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(states).not.toHaveBeenCalled();
  });

  it("lets a superuser read another scholar's", async () => {
    session.mockResolvedValue({ cwid: "adm001", isSuperuser: true });
    await get("other9");
    expect(queryRaw.mock.calls[0].slice(1)).toEqual(["other9"]);
  });

  it("returns only tickets ServiceNow reports as not closed", async () => {
    queryRaw.mockResolvedValue([
      row(1, { servicenow_ritm_url: "https://x.service-now.com/r1" }),
      row(2),
      row(3),
      row(4), // unknown to ServiceNow
      row(5, { servicenow_ritm_url: "https://evil.com/", attribute: "gone", issue_id: "gone" }),
    ]);
    states.mockResolvedValue(
      new Map([
        ["RITM0000001", "Work in Progress"],
        ["RITM0000002", "Closed Complete"],
        ["RITM0000003", "Closed Incomplete"],
        ["RITM0000005", "Open"],
      ]),
    );
    expect(await get()).toEqual([
      {
        ritm: "RITM0000001",
        url: "https://x.service-now.com/r1",
        about: "Name & title",
        issue: "My title is wrong",
        state: "Work in Progress",
        sentAt: "2026-12-07T15:00:00.000Z",
      },
      {
        ritm: "RITM0000005",
        url: null,
        about: "Profile change",
        issue: null,
        state: "Open",
        sentAt: "2026-12-07T15:00:00.000Z",
      },
    ]);
    expect(states.mock.calls[0][1][0]).toBe("sps-uuid-1");
  });

  it("is empty, and logged, when ServiceNow fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    queryRaw.mockResolvedValue([row(1)]);
    states.mockRejectedValue(new Error("ServiceNow 503"));
    expect(await get()).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
