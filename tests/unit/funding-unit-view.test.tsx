/** The unit view of Funding Opportunities: what is loaded, how it is grouped, and the page. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  list: vi.fn(), scholars: vi.fn(), opportunities: vi.fn(), matches: vi.fn(), groupBy: vi.fn(), sent: vi.fn(),
}));
vi.mock("@/lib/funding/list", () => ({ loadFundingList: h.list }));
vi.mock("@/lib/edit/person-names", () => ({ resolvePersonNames: async () => new Map([["adm1", "Ada Admin"]]) }));
vi.mock("@/lib/grant-match/best-people", async () => ({
  shownMark: (m: { mark: number | null; closeMark: number | null }) => {
    const x = m.closeMark ?? m.mark;
    return x === 3 || x === 2 ? x : null;
  },
  evidenceFor: vi.fn(),
}));
vi.mock("@/lib/api/profile", () => ({ getScholarFullProfileBySlug: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findMany: h.scholars },
      opportunity: { findMany: h.opportunities },
      opportunityMatch: { findMany: h.matches, groupBy: h.groupBy },
      fundingSent: { findMany: h.sent },
    },
  },
}));

import { FundingUnitView } from "@/components/edit/funding-unit-view";
import type { FundingListItem } from "@/lib/funding/list";
import { byMonth, groupsOf, isUrgent, timeLeft, titleParts, type UnitGrant, type UnitView } from "@/lib/funding/unit-view";
import type { FeedbackAccess } from "@/lib/grant-match/feedback";
import { loadUnitView, stageNote } from "@/lib/funding/unit-view.server";

const TODAY = "2026-12-30";
const NOW = new Date(`${TODAY}T12:00:00Z`);
const ANSWERS = {
  school: "yes", trainee: "?", aimed: "?", staff: "?", early: "?", senior: "?", phd: "?", md: "?", part: "?",
  member: "", window: "", quote: "",
} as const;
const item = (o: Partial<FundingListItem>) =>
  ({
    id: "g1", title: "A grant", sponsor: "Example Foundation", url: "https://example.org", status: "open",
    due: "2027-03-01", dueKind: "application", dueStep: null, dueTime: null, dueRequired: null, subject: null, federal: false, grantsGov: false, limited: false, area: null, amount: null,
    wcmLimit: null, wcmDeadline: null, ...o,
  }) as FundingListItem;
const reading = (id: string, o: object = {}) => ({
  opportunityId: id,
  title: id,
  mechanism: null,
  reading: { about: "Asthma research.", who: "", anyField: false, eligibility: ANSWERS, rosterHash: "h", ...o },
});
const scholar = (cwid: string, preferredName: string, title = "Assistant Professor of Medicine") => ({
  cwid, slug: cwid, preferredName, primaryTitle: title, division: { name: "Allergy" },
  appointments: [{ title, startDate: new Date("2020-07-01"), endDate: null }],
});
const match = (opportunityId: string, cwid: string, mark: number | null, closeMark: number | null = null, place: number | null = 1) => ({
  opportunityId, cwid, mark, closeMark, place, closeWhy: null,
});
const load = () => loadUnitView([{ name: "Allergy", cwids: ["ann", "bob"] }], NOW);

beforeEach(() => {
  vi.resetAllMocks();
  h.list.mockResolvedValue([item({})]);
  h.scholars.mockResolvedValue([scholar("bob", "Bob Zeal"), scholar("ann", "Ann Abel")]);
  h.opportunities.mockResolvedValue([reading("g1")]);
  h.matches.mockResolvedValue([match("g1", "bob", 3), match("g1", "ann", 3)]);
  h.groupBy.mockResolvedValue([{ opportunityId: "g1", _count: { _all: 2 } }]);
  h.sent.mockResolvedValue([]);
});

describe("loadUnitView", () => {
  it("asks only for the unit's people, and lists them by last name", async () => {
    const v = await load();
    expect(h.matches.mock.calls[0][0].where).toEqual({ cwid: { in: ["ann", "bob"] } });
    expect(v.grants[0].strong.map((m) => m.cwid)).toEqual(["ann", "bob"]);
  });

  it("lists the closest fits first, those without a place last, and sends no place", async () => {
    h.matches.mockResolvedValue([match("g1", "ann", 3, null, 4), match("g1", "bob", 3, null, 2)]);
    const v = await load();
    expect(v.grants[0].strong.map((m) => m.cwid)).toEqual(["bob", "ann"]);
    expect(JSON.stringify(v)).not.toContain("place");
    h.matches.mockResolvedValue([match("g1", "ann", null, 3, null), match("g1", "bob", 3, null, 2)]);
    expect((await load()).grants[0].strong.map((m) => m.cwid)).toEqual(["bob", "ann"]);
  });

  it("an empty scope shows nobody, even if a match came back", async () => {
    h.scholars.mockResolvedValue([]);
    const v = await loadUnitView([], NOW);
    expect(h.scholars.mock.calls[0][0].where.cwid).toEqual({ in: [] });
    expect(v).toMatchObject({ grants: [], people: {}, unmatched: false });
  });

  it("never sends a rejected match, or someone who isn't active full-time faculty", async () => {
    h.matches.mockResolvedValue([match("g1", "ann", 3, 0), match("g1", "bob", 2), match("g1", "left", 3)]);
    const v = await load();
    expect(v.grants[0]).toMatchObject({ strong: [], look: [{ cwid: "bob" }] });
    expect(Object.keys(v.people)).toEqual(["bob"]);
    expect(v.unmatched).toBe(true);
  });

  it("counts what was compared, and leaves out what faculty can't apply for", async () => {
    const ids = ["g1", "wait", "closed", "holders"];
    h.list.mockResolvedValue(ids.map((id) => item({ id, title: id === "holders" ? "Emergency Competitive Revision" : id })));
    h.opportunities.mockResolvedValue([
      reading("g1"),
      reading("wait", { rosterHash: null }),
      reading("closed", { eligibility: { ...ANSWERS, school: "no" } }),
      reading("holders"),
    ]);
    h.matches.mockResolvedValue(ids.map((id) => match(id, "ann", 3)));
    const v = await load();
    expect(v.grants.map((g) => g.id)).toEqual(["g1"]);
    expect([v.read, v.total]).toEqual([2, 3]);
  });

  it("makes one row of a call's versions, with each person once", async () => {
    h.list.mockResolvedValue([
      item({ id: "b", title: "Asthma Pilots (R01 Not Allowed)", due: "2027-03-05" }),
      item({ id: "a", title: "Asthma Pilots (R01 Required)", due: "2027-02-05" }),
    ]);
    h.opportunities.mockResolvedValue([reading("a"), reading("b")]);
    h.matches.mockResolvedValue([match("a", "ann", 2), match("b", "ann", 3), match("b", "bob", 2)]);
    const [g, ...rest] = (await load()).grants;
    expect(rest).toEqual([]);
    expect(g).toMatchObject({
      id: "a",
      also: [{ label: "R01 Not Allowed", due: "2027-03-05" }],
      strong: [{ cwid: "ann", opp: "b" }],
      look: [{ cwid: "bob" }],
    });
  });

  it("sets broad calls apart by how many fit school-wide, and sends no such count", async () => {
    h.groupBy.mockResolvedValue([{ opportunityId: "g1", _count: { _all: 61 } }]);
    const v = await load();
    expect(v.grants[0].broad).toBe(true);
    expect(JSON.stringify(v)).not.toContain("61");
  });
});

describe("stageNote", () => {
  const at = (title: string) => [{ title, startDate: new Date("2021-07-01"), endDate: null }];
  const note = (e: object, title: string, rank: string) => stageNote({ ...ANSWERS, ...e }, title, at(rank), NOW);
  it("flags a mismatch or a limit, and says nothing otherwise", () => {
    expect(note({ senior: "no" }, "Bridge for Mid-Career/Senior Investigators", "Assistant Professor of Medicine")).toBe(
      "Assistant Professor since 2021: this call is for mid-career or senior investigators",
    );
    expect(note({ senior: "no" }, "Bridge for Mid-Career/Senior Investigators", "Associate Professor")).toBeNull();
    // "Full professors can't apply" alone: some of these calls are for associate professors.
    expect(note({ early: "no", senior: "no" }, "Established Investigator Award", "Associate Professor")).toBeNull();
    expect(
      note({ early: "yes", senior: "no", window: "postdoctoral through associate professor level" }, "Award", "Associate Professor"),
    ).toBeNull();
    expect(note({ early: "yes", senior: "no" }, "New Investigator Award", "Associate Professor")).toMatch(/early-career/);
    expect(note({ window: "within 7 years of training" }, "Award", "Instructor in Medicine")).toMatch(/check the time limit/);
    expect(note({ window: "?" }, "Award", "Assistant Professor")).toBeNull();
    expect(note({ senior: "no" }, "Award", "Adjunct Associate Professor")).toBeNull();
    expect(note({ window: "Must hold an M.D. and/or Ph.D. by the LOI application deadline" }, "Award", "Instructor")).toBeNull();
  });
  it("warns about a minimum only when someone may be too new", () => {
    // Everyone here started in July 2021, five and a half years ago.
    const least = (n: string, rank: string) => note({ window: `At least ${n} years after training` }, "Award", rank);
    expect(least("three", "Assistant Professor")).toBeNull();
    expect(least("7", "Assistant Professor")).toBe(
      "Assistant Professor since 2021: may be too early in their career, check the time limit",
    );
    expect(least("7", "Professor of Medicine")).toBeNull();
    expect(note({ window: "At Associate Professor rank for at least 3 years" }, "Award", "Associate Professor")).toMatch(/check the time limit/);
    expect(least("three", "Instructor in Medicine")).toMatch(/too early/);
  });
});

const grant = (o: Partial<UnitGrant>): UnitGrant => ({
  id: o.title ?? "g", title: "A grant", sponsor: "Example Foundation", url: null, due: "2027-03-01", dueKind: null,
  dueStep: null, dueTime: null, dueRequired: null, subject: null,
  forecast: false, allYear: false, federal: false, limited: false, wcmLimit: null, wcmDeadline: null, area: null,
  amount: null, about: "", who: "", checkWho: false, broad: false, also: [],
  strong: [{ cwid: "ann", opp: "g", why: "Runs an asthma cohort", flag: null }], look: [], ...o,
});
const person = (name: string, o = {}) => ({ name, sort: name, slug: name, title: null, department: null, division: null, units: [0], ...o });
const show = (
  grants: UnitGrant[],
  o: Partial<UnitView> = {},
  feedback: FeedbackAccess = { saved: [], viewAs: false },
  canSend?: boolean,
) =>
  render(
    <FundingUnitView
      today={TODAY}
      viewer="adm1"
      feedback={feedback}
      canSend={canSend}
      view={{
        units: ["Allergy"], people: { ann: person("Ann Abel"), bob: person("Bob Zeal") }, grants,
        read: 6, total: 9, unmatched: false, sent: [], ...o,
      }}
    />,
  );

describe("the page's rules", () => {
  it("puts every grant in one group, and the months in order with undated grants last", () => {
    const look = [{ cwid: "bob", opp: "g", why: null, flag: null }];
    const names = (grants: UnitGrant[]) => grants.map((g) => g.title);
    const g = groupsOf([
      grant({ title: "soon", due: "2027-01-02" }),
      grant({ title: "any time", due: null, allYear: true }),
      grant({ title: "no date", due: null }),
      grant({ title: "next year", due: "2028-01-07" }),
      grant({ title: "later" }),
      grant({ title: "look", strong: [], look }),
      grant({ title: "broad", broad: true }),
    ]);
    expect(byMonth(g.strong).map((m) => [m.name, names(m.grants)])).toEqual([
      ["January 2027", ["soon"]],
      ["March 2027", ["later"]],
      ["January 2028", ["next year"]],
      ["No date given", ["no date"]],
      ["Open all year", ["any time"]],
    ]);
    expect([names(g.look), names(g.broad)]).toEqual([["look"], ["broad"]]);
  });

  it("calls a grant urgent by our own deadline when it comes first", () => {
    expect(isUrgent(grant({ due: "2027-01-13" }), TODAY)).toBe(true);
    expect(isUrgent(grant({ due: "2027-01-14" }), TODAY)).toBe(false);
    expect(isUrgent(grant({ wcmDeadline: "2027-01-05" }), TODAY)).toBe(true);
    expect(isUrgent(grant({ due: null }), TODAY)).toBe(false);
  });

  it("counts days, then weeks, then months, and never goes back up", () => {
    expect([0, 1, 14, 28, 62, 76, 77, 140, 371].map(timeLeft)).toEqual([
      "Today", "Tomorrow", "14 days left", "4 weeks left", "9 weeks left", "11 weeks left", "3 months left",
      "5 months left", "12 months left",
    ]);
  });

  it("makes chips of known brackets only, and leaves any others in the title", () => {
    const tags = (inside: string) => {
      const t = titleParts(`Asthma Pilots (${inside})`);
      expect(t.title).toBe(t.tags.length > 0 ? "Asthma Pilots" : `Asthma Pilots (${inside})`);
      return t.tags;
    };
    expect(tags("R01 Clinical Trial Optional")).toEqual(["R01", "Clinical trial optional"]);
    expect(tags("R61/R33 - Clinical Trials Not Allowed")).toEqual(["R61/R33", "No clinical trial"]);
    expect(tags("Parent K99/R00  Independent Clinical Trial Required")).toEqual(["Parent K99/R00", "Independent clinical trial required"]);
    expect(tags("U01- Clinical Trials Not Allowed")).toEqual(["U01", "No clinical trial"]);
    expect(tags("Clinical Trial Optional")).toEqual(["Clinical trial optional"]);
    expect(tags("U2C")).toEqual(["U2C"]);
    expect(tags("early career")).toEqual(["Early career"]);
    for (const other of ["2027", "ALS", "CA2PER", "Collaborative UG3/UH3 Clinical Trial Required", "K9CIN; U01 Clinical Trial Not Allowed", "up to $5,000", "-"])
      expect(tags(other)).toEqual([]);
    expect(titleParts("(R01)")).toEqual({ title: "(R01)", tags: [] });
  });
});

describe("the page", () => {
  it("says when a date is only the day the listing closes, and when nothing is listed", () => {
    show([grant({ dueKind: "closing" }), grant({ title: "B", who: "ACAAI members", checkWho: true })]);
    const [a, b] = screen.getAllByRole("heading", { level: 3 }).map((x) => x.closest("li")!);
    expect(a.textContent).toContain("Confirm date");
    expect(a.textContent).toContain("Amount not listed");
    expect(a.textContent).toContain("Eligibility not listed. See the call.");
    expect(b.textContent).toContain("Check eligibility: ACAAI members");
    expect(screen.getByText(/6 of 9 grants compared so far/)).toBeTruthy();
  });

  it("groups strong fits by month and folds the rest", () => {
    show([
      grant({ title: "Soon", due: "2027-01-05" }),
      grant({ title: "Later" }),
      grant({ title: "Weak", strong: [], look: grant({}).strong }),
    ]);
    const headings = () => screen.getAllByRole("heading", { level: 2 }).map((x) => x.textContent);
    expect(headings()).toEqual(["March 2027"]);
    fireEvent.click(screen.getByRole("button", { name: /Closing soon 1 grant, due within two weeks/ }));
    expect(headings()).toEqual(["January 2027", "March 2027"]);
    expect(screen.getByText("6 days left")).toBeTruthy();
    expect(screen.queryByText("Weak")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Worth a look only 1 grant/ }));
    expect(screen.getByText("Weak")).toBeTruthy();
  });

  it("counts our own earlier deadline as closing soon, and opens the fold when nothing else would show", () => {
    show([grant({ title: "Ours first", wcmDeadline: "2027-01-05" })]);
    const fold = screen.getByRole("button", { name: /Closing soon/ });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Jan 5, 2027 at Weill Cornell")).toBeTruthy();
    fireEvent.click(fold);
    expect(screen.queryByText("Ours first")).toBeNull();
    expect(screen.queryByText(/No strong fits/)).toBeNull();
  });

  it("shows three strong fits, and opens everyone else with one button", () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ evidence: {} })));
    const names = ["a", "b", "c", "d", "e"];
    const m = (cwid: string) => ({ cwid, opp: "g", why: "x", flag: null });
    show([grant({ strong: names.slice(0, 4).map(m), look: [m("e")] })], {
      people: Object.fromEntries(names.map((n) => [n, person(`Person ${n}`)])),
    });
    const shown = () => within(screen.getByRole("list", { name: "People" })).getAllByRole("link").map((x) => x.textContent);
    expect(shown()).toEqual(["Person a", "Person b", "Person c"]);
    fireEvent.click(screen.getByRole("button", { name: "Show 1 more strong fit and 1 more worth a look" }));
    expect(shown()).toEqual(names.map((n) => `Person ${n}`));
    expect(screen.getAllByText("Worth a look")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(shown()).toHaveLength(3);
  });

  it("counts the strong fits each funder type would show, and clears filters that leave none", () => {
    show([
      grant({ title: "Fed (R01 Clinical Trial Optional)", federal: true }),
      grant({ title: "Other", strong: [{ cwid: "bob", opp: "g", why: "x", flag: null }] }),
      grant({ title: "Weak", strong: [], look: grant({}).strong }),
    ]);
    const types = within(screen.getByRole("group", { name: "Funder type" }));
    const counts = () => types.getAllByRole("button").map((b) => b.textContent);
    const titles = () => screen.queryAllByRole("heading", { level: 3 }).map((x) => x.textContent);
    expect(counts()).toEqual(["All 2", "Federal 1", "Private 1"]);
    fireEvent.click(types.getByRole("button", { name: /^Federal/ }));
    expect(titles()).toEqual(["Fed"]);
    expect(screen.getByText("Clinical trial optional")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "bob" } });
    expect(counts()).toEqual(["All 1", "Federal 0", "Private 1"]);
    expect(screen.getByText("No strong fits from federal funders for Bob Zeal right now.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(titles()).toEqual(["Fed", "Other"]);
  });

  it("offers no funder types when every grant is of one", () => {
    show([grant({})]);
    expect(screen.queryByRole("group", { name: "Funder type" })).toBeNull();
  });

  it("loads related work only for people with no written reason, and asks once", async () => {
    const f = vi.fn(async (..._a: [string]) => Response.json({ evidence: { bob: [{ kind: "Paper", title: "Asthma in children" }] } }));
    vi.stubGlobal("fetch", f);
    show([
      grant({
        strong: [
          { cwid: "ann", opp: "g", why: "Runs an asthma cohort", flag: null },
          { cwid: "bob", opp: "g", why: null, flag: "Instructor: check the time limit" },
        ],
      }),
    ]);
    expect(await screen.findByText(/Paper: Asthma in children/)).toBeTruthy();
    expect(screen.getByText(/Runs an asthma cohort/)).toBeTruthy();
    expect(screen.getByText("Instructor: check the time limit")).toBeTruthy();
    expect(f.mock.calls.map(([u]) => u)).toEqual(["/api/edit/funding-insights/evidence?opp=g&cwids=bob"]);
  });

  const noReason = (cwid: string) => ({ cwid, opp: "g", why: null, flag: null });
  /** Answers each request for related work in turn; the last answer repeats. */
  const replies = (...all: (() => Response)[]) => {
    const f = vi.fn(async (..._a: [string]) => (all.length > 1 ? all.shift()! : all[0])());
    vi.stubGlobal("fetch", f);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return f;
  };

  it.each([401, 403])("says to reload when related work is refused (%i), never that there is none", async (status) => {
    const f = replies(() => new Response("{}", { status }));
    show([grant({ strong: [noReason("ann")], look: [noReason("bob")] })]);
    expect(await screen.findByText(/your view or sign-in has changed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeTruthy();
    expect(screen.queryByText(/No closely related work found|left out/)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("says when related work didn't load, and asks again on request", async () => {
    replies(
      () => new Response("{}", { status: 500 }),
      () => Response.json({ evidence: { ann: [{ kind: "Paper", title: "Asthma in children" }] } }),
    );
    show([grant({ strong: [noReason("ann")] })]);
    expect(await screen.findByText(/Related work didn’t load\./)).toBeTruthy();
    expect(screen.queryByText(/No closely related work found/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Paper: Asthma in children/)).toBeTruthy();
  });

  it("opens a grant's details: everyone's related work with links, and the funder's text", async () => {
    let down = true;
    const f = vi.fn(async (url: string) => {
      if (!url.startsWith("/api/opportunities/")) {
        const cwids = new URL(url, "http://x").searchParams.get("cwids")!.split(",");
        const work = [
          { kind: "Paper", title: "Asthma in children", ref: "PMID 12", href: "https://pubmed.ncbi.nlm.nih.gov/12/" },
          { kind: "Led trial", title: "An inhaler", ref: "Protocol 19-01" },
        ];
        return Response.json({ evidence: Object.fromEntries(cwids.map((c) => [c, work])) });
      }
      if (down) return new Response("{}", { status: 500 });
      return Response.json({ synopsis: "We fund asthma.", eligibilityRaw: "Faculty may apply.", numberOfAwards: 3, estimatedFunding: null, awardCeiling: 50000, awardFloor: null, openDate: null, lastConfirmed: null });
    });
    vi.stubGlobal("fetch", f);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const names = ["p0", "p1", "p2", "p3"];
    show(
      [grant({ id: "a:1", url: "https://example.org/call", wcmDeadline: "2027-02-01", strong: names.map((cwid) => ({ cwid, opp: "a:1", why: "Runs an asthma cohort", flag: null })) })],
      { people: Object.fromEntries(names.map((n) => [n, person(`Person ${n}`)])) },
    );
    expect(f).not.toHaveBeenCalled(); // Nothing extra loads until it is opened.
    fireEvent.click(screen.getByRole("button", { name: "Details of A grant" }));
    const box = within(await screen.findByRole("dialog"));
    expect(box.getByText(/Feb 1, 2027 at Weill Cornell/)).toBeTruthy();
    const [paper] = await box.findAllByRole("link", { name: /Asthma in children/ });
    expect(paper.getAttribute("href")).toBe("https://pubmed.ncbi.nlm.nih.gov/12/");
    expect(box.getAllByText("PMID 12")).toHaveLength(3);
    expect(box.queryByRole("link", { name: /An inhaler/ })).toBeNull();
    expect(box.getAllByText("Protocol 19-01")).toHaveLength(3);
    fireEvent.click(box.getByRole("button", { name: "Show 1 more strong fit" }));
    await waitFor(() => expect(box.getAllByText("PMID 12")).toHaveLength(4));

    down = false;
    fireEvent.click(await box.findByRole("button", { name: "Try again" }));
    expect(await box.findByText("We fund asthma.")).toBeTruthy();
    expect(box.getByText("Faculty may apply.")).toBeTruthy();
    expect(box.getByText("Largest award")).toBeTruthy();
    expect(box.queryByText("Smallest award")).toBeNull();
    expect(box.getByRole("link", { name: /Open the funder’s page/ }).getAttribute("href")).toBe("https://example.org/call");
    expect(f.mock.calls.filter(([u]) => u === "/api/opportunities/a%3A1")).toHaveLength(2);
    fireEvent.click(box.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Details of A grant" })));
  });

  it("says it once for a long card, and one Try again reloads everyone", async () => {
    let down = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const cwids = new URL(url, "http://x").searchParams.get("cwids")!.split(",");
      return down
        ? new Response("{}", { status: 500 })
        : Response.json({ evidence: Object.fromEntries(cwids.map((c) => [c, [{ kind: "Paper", title: `Work by ${c}` }]])) });
    }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Three rows, then groups of five and four, each with its own request.
    const names = Array.from({ length: 12 }, (_, i) => `p${i}`);
    show([grant({ strong: names.map(noReason) })], { people: Object.fromEntries(names.map((n) => [n, person(`Person ${n}`)])) });
    fireEvent.click(screen.getByRole("button", { name: /^Show 9 more/ }));
    await waitFor(() => expect(screen.getAllByText("Related work not loaded")).toHaveLength(12));
    // The card hears from its rows one render later.
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByText(/^Paper: Work by/)).toHaveLength(12));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("leaves out the worth-a-look people with nothing found, and says how many", async () => {
    replies(() => Response.json({ evidence: { ann: [], bob: [] } }));
    show([grant({ strong: [noReason("ann")], look: [noReason("bob")] })]);
    fireEvent.click(screen.getByRole("button", { name: /^Show 1 more/ }));
    expect(await screen.findByText(/1 person worth a look left out/)).toBeTruthy();
    const list = within(screen.getByRole("list", { name: "People" }));
    expect(list.queryByText("Bob Zeal")).toBeNull();
    // A strong fit stays: it is counted, and can be answered.
    expect(list.getByText("Ann Abel")).toBeTruthy();
    expect(list.getByText("No closely related work found")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    fireEvent.click(screen.getByRole("button", { name: /^Show 1 more/ }));
    expect(list.queryByText("Bob Zeal")).toBeNull();
    expect(screen.getByText(/1 person worth a look left out/)).toBeTruthy();
  });

  it("offers the download only when a match has a reason", () => {
    const { unmount } = show([grant({})]);
    expect(screen.getByRole("link", { name: "Download matches" }).getAttribute("href")).toBe(
      "/api/edit/funding-insights/export",
    );
    unmount();
    show([grant({ strong: [{ cwid: "ann", opp: "g", why: null, flag: null }] })]);
    expect(screen.queryByRole("link", { name: "Download matches" })).toBeNull();
  });

  it("filters by unit when the viewer has several", () => {
    show([grant({ title: "For Ann" }), grant({ title: "For Bob", strong: [{ cwid: "bob", opp: "g", why: "x", flag: null }] })], {
      units: ["Allergy", "Cardiology"],
      people: { ann: person("Ann Abel"), bob: person("Bob Zeal", { units: [1] }) },
    });
    fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "ann" } });
    fireEvent.change(screen.getByLabelText("Unit"), { target: { value: "Cardiology" } });
    expect(screen.getAllByRole("heading", { level: 3 }).map((x) => x.textContent)).toEqual(["For Bob"]);
    expect(within(screen.getByLabelText("Researcher")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Everyone", "Bob Zeal"]);
  });

  describe("answers", () => {
    const saves = (ok: () => boolean = () => true) => {
      const posts: object[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({}, { status: ok() ? 200 : 500 });
      }));
      return posts;
    };
    const about = (name: string) => within(screen.getByRole("group", { name: `Is ${name} a match?` }));
    const pressed = (name: string) =>
      about(name).getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
    const bob = { cwid: "bob", opp: "other version", why: "x", flag: null };

    it("saves on the click, asks why only after Not a match, and a second click takes it back", async () => {
      const posts = saves();
      show([grant({})]);
      fireEvent.click(about("Ann Abel").getByRole("button", { name: "Good match" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(screen.queryByText("Wrong topic")).toBeNull();
      fireEvent.click(about("Ann Abel").getByRole("button", { name: "Not a match" }));
      await waitFor(() => expect(posts).toHaveLength(2));
      fireEvent.click(screen.getByRole("button", { name: "The reason shown is wrong" }));
      await waitFor(() => expect(posts).toHaveLength(3));
      const note = screen.getByRole("textbox", { name: "Note on Ann Abel, optional" });
      fireEvent.change(note, { target: { value: " She left the field " } });
      fireEvent.blur(note);
      await waitFor(() => expect(posts).toHaveLength(4));
      fireEvent.click(about("Ann Abel").getByRole("button", { name: "Not a match" }));
      await waitFor(() => expect(posts).toHaveLength(5));
      expect(pressed("Ann Abel")).toEqual([]);
      const row = { opportunityId: "g", cwid: "ann" };
      expect(posts).toEqual([
        { ...row, answer: "good", reason: null, note: null },
        { ...row, answer: "bad", reason: null, note: null },
        { ...row, answer: "bad", reason: "bad_reason", note: null },
        { ...row, answer: "bad", reason: "bad_reason", note: "She left the field" },
        { ...row, answer: null },
      ]);
    });

    it("sends one save at a time for a row, and the last click is the one saved", async () => {
      const posts: { answer: string | null }[] = [];
      const replies: (() => void)[] = [];
      vi.stubGlobal("fetch", vi.fn((_u: string, init: RequestInit) => {
        posts.push(JSON.parse(String(init.body)));
        return new Promise((done) => replies.push(() => done(Response.json({}))));
      }));
      show([grant({})]);
      for (const name of ["Good match", "Not a match", "Not a match", "Good match"])
        fireEvent.click(about("Ann Abel").getByRole("button", { name }));
      expect(posts.map((p) => p.answer)).toEqual(["good"]);
      replies[0]();
      await waitFor(() => expect(posts.map((p) => p.answer)).toEqual(["good", "good"]));
      replies[1]();
      expect(pressed("Ann Abel")).toEqual(["Good match"]);
    });

    it("says on the row that a save failed, keeps the answer, and saves it on a retry", async () => {
      let ok = false;
      const posts = saves(() => ok);
      show([grant({})]);
      fireEvent.click(about("Ann Abel").getByRole("button", { name: "Good match" }));
      expect((await screen.findByRole("alert")).textContent).toContain("didn’t save");
      expect(pressed("Ann Abel")).toEqual(["Good match"]);
      ok = true;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(posts[1]).toEqual(posts[0]);
    });

    it("counts the strong fits shown, and opens the ones not reviewed, which stay when answered", async () => {
      saves();
      show([grant({ title: "One", federal: true }), grant({ title: "Two", id: "g2", strong: [bob] })], {}, {
        saved: [{ opp: "g", cwid: "ann", answer: "good", reason: null, note: null }],
        viewAs: false,
      });
      const titles = () => screen.getAllByRole("heading", { level: 3 }).map((x) => x.textContent);
      expect(pressed("Ann Abel")).toEqual(["Good match"]);
      fireEvent.click(screen.getByRole("button", { name: "1 of 2 strong fits reviewed" }));
      expect(titles()).toEqual(["Two"]);
      fireEvent.click(about("Bob Zeal").getByRole("button", { name: "Not a match" }));
      expect(titles()).toEqual(["Two"]);
      expect(screen.getByText("2 of 2 strong fits reviewed")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Show all" }));
      expect(titles()).toEqual(["One", "Two"]);
      fireEvent.click(within(screen.getByRole("group", { name: "Funder type" })).getByRole("button", { name: /^Federal/ }));
      expect(screen.getByText("1 of 1 strong fit reviewed")).toBeTruthy();
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    });

    it("keeps what isn't reviewed when a filter changes, and still sends to everyone matched", async () => {
      saves();
      const ann = { cwid: "ann", opp: "g", why: "x", flag: null };
      show([grant({ title: "One", strong: [ann, { ...bob, opp: "g" }] }), grant({ title: "Two", id: "g2", strong: [bob] })], {}, {
        saved: [{ opp: "g", cwid: "ann", answer: "good", reason: null, note: null }],
        viewAs: false,
      });
      fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "ann" } });
      expect(screen.getByText("1 of 1 strong fit reviewed")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "1 of 3 strong fits reviewed" }));
      expect(screen.queryByRole("group", { name: "Is Ann Abel a match?" })).toBeNull();
      fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "bob" } });
      expect(screen.getAllByRole("heading", { level: 3 }).map((x) => x.textContent)).toEqual(["One", "Two"]);
      fireEvent.change(screen.getByLabelText("Researcher"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Send One" }));
      expect(within(await screen.findByRole("dialog")).getAllByText(/Ann Abel/).length).toBeGreaterThan(0);
    });

    it("saves a typed note when the field goes away, and not after the answer is taken back", async () => {
      const posts = saves();
      const first = show([grant({})]);
      const type = () => {
        fireEvent.click(about("Ann Abel").getByRole("button", { name: "Not a match" }));
        fireEvent.change(screen.getByRole("textbox", { name: "Note on Ann Abel, optional" }), { target: { value: "Retired" } });
      };
      type();
      first.unmount();
      await waitFor(() => expect(posts.at(-1)).toMatchObject({ answer: "bad", note: "Retired" }));
      show([grant({})]);
      type();
      fireEvent.click(about("Ann Abel").getByRole("button", { name: "Not a match" }));
      await waitFor(() => expect(posts.at(-1)).toMatchObject({ answer: null }));
      expect(pressed("Ann Abel")).toEqual([]);
    });

    it("is off under View as, and says why", () => {
      const posts = saves();
      show([grant({})], {}, { saved: [], viewAs: true });
      for (const b of about("Ann Abel").getAllByRole("button")) fireEvent.click(b);
      expect(posts).toEqual([]);
      expect(pressed("Ann Abel")).toEqual([]);
      expect(screen.getByText(/Answers are off while you view as someone else/)).toBeTruthy();
      expect(screen.queryByText(/reviewed/)).toBeNull();
    });
  });

  /** The page's requests: who is signed in, related work, and Send. */
  const server = (reply: (cwids: string[]) => object, canSend = false) => {
    const posts: { opportunityIds: string[]; cwids: string[]; message?: { subject: string; before: string; after: string } }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "DELETE") return Response.json({ removed: 1 });
        if (init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return Response.json({ sender: { email: null }, missing: [], contacts: [], sent: [], ...reply(posts.at(-1)!.cwids) });
        }
        if (url.endsWith("/send")) return Response.json({ sender: { name: "Ada Admin", dept: "Example Dept" }, canSend });
        const cwids = new URL(url, "http://x").searchParams.get("cwids")!.split(",");
        return Response.json({
          evidence: Object.fromEntries(cwids.map((c) => [c, [{ kind: "Leads grant", title: `Asthma work by ${c}` }]])),
        });
      }),
    );
    return posts;
  };
  const row = (cwid: string) => ({ id: `s-${cwid}`, opportunityId: "g", cwid, by: "adm1", byName: "Ada Admin", at: "2026-12-30T15:00:00Z", emailed: false });
  const both = grant({ look: [{ cwid: "bob", opp: "g", why: null, flag: null }] });

  it("writes to each person in Matcha's form, and records each once", async () => {
    const write = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write } });
    const posts = server(([c]) =>
      c === "ann"
        ? { contacts: [{ cwid: "ann", email: "ann@example.org" }], sent: [row("ann")] }
        : { missing: [{ cwid: "bob", name: "Bob Zeal" }] },
    );
    show([both]);
    fireEvent.click(screen.getByRole("button", { name: "Send A grant" }));
    const dialog = screen.getByRole("dialog");
    const boxes = within(dialog).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    fireEvent.click(boxes[1]);
    const ann = within(dialog).getByRole("region", { name: "Message to Ann Abel" });
    expect(await within(ann).findByText("Dear Dr. Abel,")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Send from Scholars" })).toBeNull();
    // A reason written about her is not repeated to her.
    expect(ann.textContent).toContain("Why I thought of you:Your grant “Asthma work by ann”");
    expect(ann.textContent).not.toContain("Runs an asthma cohort");
    expect(ann.textContent).toContain("Best regards,Ada AdminExample Dept, Weill Cornell Medicine");

    fireEvent.click(within(ann).getByRole("button", { name: "Copy" }));
    expect(await within(ann).findByText(/^Copied/)).toBeTruthy();
    expect(within(ann).getByText("ann@example.org")).toBeTruthy();
    fireEvent.click(within(ann).getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    const bob = within(dialog).getByRole("region", { name: "Message to Bob Zeal" });
    await within(bob).findByText("Dear Dr. Zeal,");
    fireEvent.click(within(bob).getByRole("button", { name: "Open in my email" }));
    expect(await within(bob).findByText(/no email address for Bob Zeal/)).toBeTruthy();
    expect(within(bob).queryByRole("button")).toBeNull();
    expect(posts).toEqual([
      { opportunityIds: ["g"], cwids: ["ann"] },
      { opportunityIds: ["g"], cwids: ["bob"] },
    ]);

    fireEvent.click(within(dialog).getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText(/Draft for Ann Abel/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sent" }));
    expect(screen.getByText(/by Ada Admin/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Remove what was sent to Ann Abel/ }));
    expect(await screen.findByText(/Nothing sent yet/)).toBeTruthy();
  });

  it("sends from Scholars only when allowed, once, and says it went to the sender", async () => {
    const posts = server(() => ({ contacts: [{ cwid: "ann", email: "ann@example.org" }], sent: [{ ...row("ann"), emailed: true }] }), true);
    show([both]);
    fireEvent.click(screen.getByRole("button", { name: "Send A grant" }));
    const ann = screen.getByRole("region", { name: "Message to Ann Abel" });
    const frame = (await within(ann).findByTitle("The email")) as HTMLIFrameElement;
    expect(frame.srcdoc).toContain("Dear Dr. Abel,");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
    fireEvent.click(within(ann).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(ann).getByRole("textbox", { name: "Before the grant" }), { target: { value: "Hello Ann," } });
    expect(within(ann).getByText(/the email goes to you, not to Ann Abel/)).toBeTruthy();
    const button = within(ann).getByRole("button", { name: "Send from Scholars" }) as HTMLButtonElement;
    fireEvent.click(button);
    expect(await within(ann).findByText("✓ Sent to you, not to Ann Abel.")).toBeTruthy();
    expect(button.disabled).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ cwids: ["ann"], message: { subject: expect.stringContaining("A grant"), before: "Hello Ann," } });
    expect(posts[0].message!.after).toContain("Best regards,");
    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(await screen.findByText(/✓ Sent to Ann Abel/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sent" }));
    expect(screen.getByText(/Sent from Scholars · /)).toBeTruthy();
  });

  it("turns Send off under View as, on both lists, and says so", () => {
    show([grant({})], {}, { saved: [], viewAs: true }, false);
    const send = () => screen.getByRole("button", { name: /^Send / }) as HTMLButtonElement;
    expect(send().disabled).toBe(true);
    expect(screen.getByText(/Answers and Send are off while you view as someone else/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "By person" }));
    expect(send().disabled).toBe(true);
    expect(screen.getByText(/Answers and Send are off while you view as someone else/)).toBeTruthy();
  });

  it("leaves only the trial to someone who may try sending under View as", async () => {
    server(() => ({}), true);
    show([both], {}, { saved: [], viewAs: true }, true);
    fireEvent.click(screen.getByRole("button", { name: "Send A grant" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("checkbox")[1]);
    const ann = within(dialog).getByRole("region", { name: "Message to Ann Abel" });
    expect(await within(ann).findByRole("button", { name: "Send from Scholars" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /my email|draft|Copy/i })).toBeNull();
    expect(within(dialog).queryByRole("radio")).toBeNull();
  });

  it("still writes the email when related work didn't load, and says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      url.endsWith("/send") ? Response.json({ sender: { name: "Ada Admin", dept: null }, canSend: false }) : new Response("{}", { status: 500 })));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    show([grant({})]);
    fireEvent.click(screen.getByRole("button", { name: "Send A grant" }));
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText(/message below doesn’t name their work/)).toBeTruthy();
    expect(await within(dialog).findByText("Dear Dr. Abel,")).toBeTruthy();
  });

  it("writes one group message that names nobody and gives no reasons", async () => {
    const posts = server(() => ({ missing: [{ cwid: "bob", name: "Bob Zeal" }], sent: [row("ann")] }));
    show([both]);
    fireEvent.click(screen.getByRole("button", { name: "Send A grant" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("radio")).toBeNull();
    fireEvent.click(within(dialog).getAllByRole("checkbox")[1]);
    fireEvent.click(within(dialog).getByRole("radio", { name: /One group message/ }));
    const group = within(dialog).getByRole("region", { name: "Group message" });
    expect(await within(group).findByText("Dear colleague,")).toBeTruthy();
    expect(group.textContent).not.toMatch(/Why I thought of you|Abel|Zeal/);
    expect(within(dialog).queryByRole("region", { name: "Message to Ann Abel" })).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(group).getByLabelText("After the grant"), { target: { value: "My own words" } });
    fireEvent.click(within(group).getByRole("button", { name: "Open in my email" }));
    expect(await within(group).findByText(/no email address for Bob Zeal/)).toBeTruthy();
    expect((within(group).getByLabelText("After the grant") as HTMLTextAreaElement).value).toBe("My own words");
    expect(posts).toEqual([{ opportunityIds: ["g"], cwids: ["ann", "bob"] }]);
  });

  it("offers no Remove on what someone else sent", () => {
    show([], {
      sent: [{ id: "1", opportunityId: "x", title: "Old call", cwid: "ann", by: "other", byName: "Oz", at: "2026-12-01T15:00:00Z", emailed: false }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Sent" }));
    expect(screen.getByText("Old call")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove/ })).toBeNull();
  });

  it("lists each person's grants under By person", () => {
    show([grant({ title: "One" }), grant({ title: "Two" })], { unmatched: true });
    fireEvent.click(screen.getByRole("button", { name: "By person" }));
    expect(screen.getByText(/Some full-time faculty have no suggestion yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /2 strong fits/ }));
    expect(screen.getByText("Two")).toBeTruthy();
  });

  it("says how many grants a list leaves out for being due within two weeks", () => {
    const soon = { due: "2027-01-05" };
    const look = { strong: [], look: grant({}).strong };
    const line = (grants: UnitGrant[]) => {
      const { unmount } = show(grants);
      fireEvent.click(screen.getByRole("button", { name: "By person" }));
      fireEvent.click(screen.getByRole("button", { name: "Send Ann Abel a list" }));
      const text = screen.queryByText(/left out/)?.textContent ?? null;
      unmount();
      return text;
    };
    // The "worth a look" grant isn't in a list of strong fits, so it isn't counted.
    expect(line([grant({ title: "a" }), grant({ title: "b", ...soon }), grant({ title: "c", ...look, ...soon })])).toBe(
      "1 grant due within two weeks is left out.",
    );
    // Every strong fit is due too soon, so the list is the "worth a look" ones.
    expect(line([grant({ title: "a", ...soon }), grant({ title: "b", ...soon }), grant({ title: "c", ...look })])).toBe(
      "2 grants due within two weeks are left out.",
    );
    expect(line([grant({ title: "a" })])).toBeNull();
    // Nothing later to send, so the soon ones are in the list.
    expect(line([grant({ title: "a", ...soon })])).toBeNull();
  });
});
