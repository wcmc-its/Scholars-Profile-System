/** `/edit/funding-insights`: the gate, how a grant is graded, the filters, and the counts. */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ session: vi.fn(), can: vi.fn(), grants: vi.fn(), use: vi.fn(), granted: vi.fn() }));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: () => h.session() }));
vi.mock("@/lib/edit/dashboard-access", () => ({
  canViewDashboard: (...a: unknown[]) => h.can(...a),
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({
  registryAdmitsDashboard: (...a: unknown[]) => h.granted(...a),
}));
vi.mock("@/lib/db", () => ({ db: { read: {} } }));
vi.mock("@/lib/edit/request", () => ({ resolveEditIdentity: async () => ({ realCwid: "adm1", impersonatedCwid: null }) }));
vi.mock("@/lib/grant-match/feedback.server", () => ({ loadOwnFeedback: async () => [] }));
vi.mock("@/lib/edit/honor-queue", () => ({
  isHonorsQueueTabVisible: () => false,
  countPendingHonors: vi.fn(),
}));
vi.mock("@/lib/edit/slug-request", () => ({
  isSlugRequestEnabled: () => false,
  countPendingSlugRequests: vi.fn(),
}));
vi.mock("@/components/edit/console-shell", () => ({
  ConsoleShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/lib/funding/insights.server", async (orig) => ({
  ...(await orig<object>()),
  loadInsightGrants: (...a: unknown[]) => h.grants(...a),
  loadFundingUse: () => h.use(),
}));
vi.mock("@/lib/funding/unit-scope", () => ({ loadFundingScope: async () => [{ name: "Allergy", cwids: ["ann"] }] }));
vi.mock("@/lib/funding/unit-view.server", () => ({
  loadUnitView: async (scope: { name: string }[]) => ({
    units: scope.map((u) => u.name), people: {}, grants: [], read: 0, total: 0, unmatched: false, sent: [],
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
}));

import FundingInsightsPage from "@/app/edit/funding-insights/page";
import { FundingInsights } from "@/components/edit/funding-insights";
import {
  type InsightGrant,
  onTime,
  passes,
  reachOf,
  weekOf,
  weeksTo,
} from "@/lib/funding/insights";
import { stateOf } from "@/lib/funding/insights.server";

const TODAY = "2026-12-29";
const grant = (o: Partial<InsightGrant>): InsightGrant => ({
  id: o.title ?? "x",
  title: "A grant",
  sponsor: "Example Foundation",
  url: null,
  live: true,
  forecast: false,
  allYear: false,
  due: "2027-01-10",
  federal: false,
  grantsGov: false,
  limited: false,
  outsideMedicine: false,
  who: [],
  area: null,
  amount: null,
  wcmLimit: null,
  wcmDeadline: null,
  state: "ready",
  strong: 0,
  seen: "2026-12-22",
  posted: null,
  ...o,
});
const page = (q = {}) => FundingInsightsPage({ searchParams: Promise.resolve(q) });
const show = (grants: InsightGrant[], o: Partial<Parameters<typeof FundingInsights>[0]> = {}) =>
  render(
    <FundingInsights
      grants={grants}
      use={null}
      pipeline={false}
      today={TODAY}
      initial={{}}
      {...o}
    />,
  );
const count = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
  h.grants.mockResolvedValue([]);
  h.use.mockResolvedValue(null);
  h.granted.mockResolvedValue(false);
});

describe("the gate", () => {
  it("sends a signed-out visitor to sign in, and anyone else without it gets a 404", async () => {
    h.session.mockResolvedValue(null);
    await expect(page()).rejects.toThrow(
      "redirect /api/auth/saml/login?return=/edit/funding-insights",
    );
    h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: false });
    h.can.mockResolvedValue(false);
    await expect(page()).rejects.toThrow("not found");
    expect(h.can).toHaveBeenCalledWith(expect.anything(), "funding");
    expect(h.grants).not.toHaveBeenCalled();
  });

  it("keeps Pipeline health, and its grants, from everyone but superusers", async () => {
    h.can.mockResolvedValue(true);
    h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: false, isDeveloper: true });
    const { unmount } = render(await page({ tab: "pipeline" }));
    expect(h.grants).toHaveBeenLastCalledWith(expect.any(Date), false);
    expect(screen.queryByText("Pipeline health")).toBeNull();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    unmount();
    h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: true });
    render(await page({ tab: "pipeline" }));
    expect(h.grants).toHaveBeenLastCalledWith(expect.any(Date), true);
    expect(screen.getByText("New each week")).toBeTruthy();
  });
});

describe("use by name", () => {
  it("is read for a superuser or a dash:funding grant, not for the Development role alone", async () => {
    h.can.mockResolvedValue(true);
    const dev = { cwid: "abc1234", isSuperuser: false, isDeveloper: true };
    h.session.mockResolvedValue(dev);
    await page();
    expect(h.use).not.toHaveBeenCalled();
    h.granted.mockResolvedValue(true);
    await page();
    expect(h.granted).toHaveBeenLastCalledWith("abc1234", "funding");
    expect(h.use).toHaveBeenCalledTimes(1);
    h.granted.mockResolvedValue(false);
    h.session.mockResolvedValue({ ...dev, isSuperuser: true });
    await page();
    expect(h.use).toHaveBeenCalledTimes(2);
  });

  it("gives someone who only runs a unit that unit's page, and no whole-school data", async () => {
    h.can.mockResolvedValue(true);
    h.session.mockResolvedValue({ cwid: "abc1234", isSuperuser: false });
    render(await page({ tab: "pipeline" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Funding opportunities for Allergy");
    expect(h.grants).not.toHaveBeenCalled();
    expect(h.use).not.toHaveBeenCalled();
  });
});

describe("stateOf", () => {
  const eligibility = {
    school: "yes",
    trainee: "?",
    aimed: "no",
    staff: "?",
    early: "?",
    senior: "?",
    phd: "?",
    md: "?",
    part: "?",
    member: "",
    window: "",
    quote: "",
  };
  const reading = { eligibility, anyField: false, rosterHash: "h" as string | null };
  const g = { prize: false, title: "Seed Grant", mechanism: null, reading };

  it("grades each step a grant can be at", () => {
    expect(stateOf({ ...g, prize: true }, 0)).toBe("prize");
    expect(stateOf({ ...g, reading: null }, 0)).toBe("unread");
    expect(
      stateOf({ ...g, reading: { ...reading, eligibility: { ...eligibility, school: "no" } } }, 0),
    ).toBe("closed");
    expect(stateOf({ ...g, reading: { ...reading, anyField: true } }, 0)).toBe("any");
    // The title overrides the AI, as on the officers' page.
    expect(
      stateOf({ ...g, title: "Pragmatic Trials", reading: { ...reading, anyField: true } }, 1),
    ).toBe("matched");
    expect(stateOf({ ...g, reading: { ...reading, rosterHash: null } }, 0)).toBe("ready");
    expect(stateOf(g, 2)).toBe("matched");
    expect(stateOf(g, 0)).toBe("none");
  });
});

describe("the rules", () => {
  it("hides prizes and grants outside medicine until asked", () => {
    expect(passes(grant({ state: "prize" }), {}, TODAY)).toBe(false);
    expect(passes(grant({ state: "prize" }), { prizes: "1" }, TODAY)).toBe(true);
    expect(passes(grant({ outsideMedicine: true }), {}, TODAY)).toBe(false);
    expect(passes(grant({ outsideMedicine: true }), { outside: "1" }, TODAY)).toBe(true);
  });

  it("filters on several fields at once, and ignores a value it doesn't know", () => {
    const g = grant({ federal: true, amount: 100_000, due: "2027-01-12" });
    expect(passes(g, { type: "federal", size: "m", due: "14" }, TODAY)).toBe(true);
    expect(passes(g, { type: "federal", size: "s" }, TODAY)).toBe(false);
    expect(passes(g, { due: "nonsense" }, TODAY)).toBe(true);
    expect(passes(g, { type: "other" }, TODAY, "type")).toBe(true);
  });

  it("keeps forecasts, closed, any-field and already-read grants out of Needs attention", () => {
    const r = reachOf(
      [
        grant({ title: "late", due: "2027-01-28" }),
        grant({ title: "soon", due: "2026-12-29", state: "unread" }),
        grant({ title: "forecast", forecast: true }),
        grant({ title: "after 30 days", due: "2027-01-29" }),
        ...(["matched", "none", "any", "closed", "prize"] as const).map((state) =>
          grant({ title: state, state }),
        ),
      ],
      TODAY,
    );
    expect(r.attention.map((g) => g.title)).toEqual(["soon", "late"]);
    expect(r.forecasts.map((g) => g.title)).toEqual(["forecast"]);
    expect(r.people).toHaveLength(5);
    expect(r.unread.map((g) => g.title)).toEqual(["soon"]);
  });

  it("counts a week from posting, and Mondays", () => {
    expect(onTime(grant({ posted: "2026-12-15", seen: "2026-12-22" }))).toBe(true);
    expect(onTime(grant({ posted: "2026-12-14", seen: "2026-12-22" }))).toBe(false);
    expect(onTime(grant({}))).toBeNull();
    expect(weekOf("2026-12-27")).toBe("2026-12-21");
    expect(weekOf("2026-12-28")).toBe("2026-12-28");
    expect(weeksTo(TODAY)).toHaveLength(13);
    expect(weeksTo(TODAY)[0]).toBe("2026-10-05");
  });
});

describe("FundingInsights", () => {
  it("offers the whole school's matches to superusers only", () => {
    const { unmount } = show([]);
    expect(screen.queryByRole("link", { name: "Download matches" })).toBeNull();
    unmount();
    show([], { superuser: true });
    expect(screen.getByRole("link", { name: "Download matches" })).toBeTruthy();
  });

  it("opens a list with as many grants as the number says", () => {
    show([
      grant({ title: "One" }),
      grant({ title: "Two" }),
      grant({ title: "Matched", state: "matched", strong: 1 }),
    ]);
    fireEvent.click(count("Due within 30 days, not matched: 2, open list"));
    const rows = within(screen.getByRole("dialog")).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("One"),
      expect.stringContaining("Two"),
    ]);
  });

  it("opens the people behind a strong fit count, over the list, and leaves the list open", async () => {
    const person = {
      cwid: "ann", slug: "ann-example", name: "Ann Example", title: "Professor", department: "Medicine",
      areas: [], mark: 3, why: "Leads a trial in this area.", note: null,
    };
    const fetched = vi.fn(async (url: string) =>
      Response.json(url.includes("/feedback") ? { saved: [], viewAs: false, cwids: [] } : { state: "read", who: "", people: [person, { ...person, cwid: "bo", name: "Bo Example", mark: 2 }] }),
    );
    vi.stubGlobal("fetch", fetched);
    show([grant({ id: "g1", title: "Matched", state: "matched", strong: 1 }), grant({ id: "g2", title: "Looks", state: "matched" })]);
    fireEvent.click(count("Matched to faculty: 2, open list"));
    expect(screen.getByText("Worth a look only")).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
    fireEvent.click(count("Matched: 1 strong fit, open people"));
    expect((await screen.findByRole("link", { name: "Ann Example" })).getAttribute("href")).toContain("ann-example");
    expect(within(screen.getByRole("region", { name: "Strong fit" })).queryByText("Bo Example")).toBeNull();
    expect(fetched.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "/api/edit/grant-matcha/people?opp=g1",
      "/api/edit/funding-insights/feedback?opp=g1",
    ]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByText("Ann Example")).toBeNull();
    expect(screen.getByText("2 in this list")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("leaves grants nobody has read out of what our faculty can apply for", () => {
    show([
      grant({ title: "Read" }),
      grant({ title: "Unread", state: "unread" }),
      grant({ title: "Unread too", state: "unread", due: null }),
    ]);
    expect(count("Live grants our faculty can apply for: 1, open list")).toBeTruthy();
    expect(count("Not processed: 2, open list")).toBeTruthy();
    expect(count("Due within 30 days, not matched: 2, open list")).toBeTruthy();
    expect(count("Due within 30 days, not processed: 1, open list")).toBeTruthy();
  });

  it("says nothing about unread grants once all are read, and no share of none", () => {
    const { unmount } = show([grant({ title: "Read" })]);
    expect(screen.queryByText(/not processed yet/)).toBeNull();
    unmount();
    show([grant({ state: "unread" })]);
    expect(screen.queryByText(/0% of/)).toBeNull();
    expect(screen.getByText(/Most grants have not been compared/)).toBeTruthy();
  });

  it("changes the numbers with a filter, keeps it in the address, and clears it", () => {
    show([grant({ title: "Fed", federal: true }), grant({ title: "Other" })]);
    fireEvent.change(screen.getByLabelText(/Funder type/), { target: { value: "federal" } });
    expect(count("Live grants our faculty can apply for: 1, open list")).toBeTruthy();
    expect(window.location.search).toBe("?type=federal");
    fireEvent.click(screen.getByText("Clear filters"));
    expect(count("Live grants our faculty can apply for: 2, open list")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("shows closed grants only in the pipeline, open ones first", () => {
    const grants = [
      grant({ title: "Shut", live: false, due: "2026-12-23" }),
      grant({ title: "Open one" }),
    ];
    show(grants, { pipeline: true });
    expect(screen.queryByText("Shut")).toBeNull();
    fireEvent.click(screen.getByText("Pipeline health"));
    expect(count("Closed, week of Dec 21: 1, open list")).toBeTruthy();
    const names = screen.getAllByRole("row").map((r) => r.textContent ?? "");
    expect(names.findIndex((t) => t.includes("Open one"))).toBeLessThan(
      names.findIndex((t) => t.includes("Shut")),
    );
  });

  it("shows use only once there is some", () => {
    const { unmount } = show([]);
    expect(screen.queryByText("Who uses Browse grants")).toBeNull();
    unmount();
    const visits = [{ label: "Visit", day: "2026-12-28" }];
    show([], {
      use: {
        people: [
          {
            cwid: "abc1234",
            name: "Example Person",
            visits,
            opened: [],
            funder: [],
            last: "2026-12-28",
          },
        ],
        grants: [],
      },
    });
    expect(count("Example Person: visits: 1, open list")).toBeTruthy();
  });
});
