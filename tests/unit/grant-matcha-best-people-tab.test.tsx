/** The "Best people" tab: when it appears, and that Matcha's paid search waits for its own tab. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const nav = { search: "opp=g1" };
vi.mock("next/navigation", () => ({
  usePathname: () => "/edit/grant-matcha",
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/components/edit/matcha-panel", () => ({ MatchaPanel: () => <div data-testid="matcha" /> }));

import { GrantMatchaPanel } from "@/components/edit/grant-matcha-panel";

const person = (n: number, over: object = {}) => ({
  cwid: `c${n}`, slug: `p-${n}`, name: `Person ${n}`, title: "Professor", department: n % 2 ? "Medicine" : "Surgery",
  areas: ["Heart Failure"], mark: 3, why: null, note: null, ...over,
});
const asked: string[] = [];
/** Whom the viewer may answer about, and their answers. */
let access: object;
function serve(people: object | "fail") {
  asked.length = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const body = url.startsWith("/api/opportunities/")
      ? { title: "Heart grant", synopsis: "Hearts.", eligibilityFlags: ["faculty_eligible"], eligibility: {} }
      : url.includes("&evidence=")
        ? { evidence: { c1: [{ kind: "Leads grant", title: "Heart study" }] } }
        : url.startsWith("/api/edit/funding-insights/feedback")
        ? access
        : people;
    return { ok: body !== "fail", status: 500, json: async () => body };
  });
}
beforeEach(() => {
  nav.search = "opp=g1";
  access = { saved: [], viewAs: false, cwids: [] };
});

describe("GrantMatchaPanel tabs", () => {
  it("shows Matcha as before, with no tabs, for a grant not read yet", async () => {
    serve({ state: "unread" });
    render(<GrantMatchaPanel />);
    await screen.findByTestId("matcha");
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("still shows Matcha when the list fails, and says so", async () => {
    serve("fail");
    render(<GrantMatchaPanel />);
    await screen.findByTestId("matcha");
    expect(screen.getByText(/Couldn.t check for a list/)).toBeTruthy();
  });

  it("opens on Best people and runs Matcha only once its tab is opened, then keeps it", async () => {
    serve({ state: "read", who: "", people: [person(1)] });
    const { rerender } = render(<GrantMatchaPanel />);
    await screen.findByText("Heart study");
    expect(screen.getByRole("link", { name: "Person 1" }).getAttribute("href")).toBe("/p-1");
    expect(screen.queryByTestId("matcha")).toBeNull();
    expect(screen.getByRole("tab", { name: "Matcha search" }).getAttribute("href")).toBe(
      "/edit/grant-matcha?opp=g1&view=matcha",
    );
    nav.search = "opp=g1&view=matcha";
    rerender(<GrantMatchaPanel />);
    const matcha = screen.getByTestId("matcha");
    nav.search = "opp=g1";
    rerender(<GrantMatchaPanel />);
    expect(screen.getByTestId("matcha")).toBe(matcha);
  });

  it("asks for related work five people at a time, and only for rows on screen", async () => {
    const people = Array.from({ length: 12 }, (_, i) => person(i + 1));
    serve({ state: "read", who: "", people });
    render(<GrantMatchaPanel />);
    const batches = () => asked.filter((u) => u.includes("&evidence=")).map((u) => u.split("&evidence=")[1]);
    await waitFor(() => expect(batches()).toEqual(["c1,c2,c3,c4,c5", "c6,c7,c8"]));
    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    await waitFor(() => expect(batches()).toHaveLength(3));
    expect(batches()[2]).toBe("c9,c10,c11,c12");
  });

  it("shows the closer read's reason and note instead of related work, and filters by department", async () => {
    serve({
      state: "read",
      who: "MDs only",
      people: [person(1, { mark: 2, why: "Runs heart trials", note: "Right topic, few papers in this area" }), person(2, { why: "x" })],
    });
    render(<GrantMatchaPanel />);
    await screen.findByText("Runs heart trials");
    expect(screen.getByText("Right topic, few papers in this area")).toBeTruthy();
    expect(screen.getByText("Who can apply: MDs only")).toBeTruthy();
    expect(asked.some((u) => u.includes("&evidence="))).toBe(false);
    fireEvent.change(screen.getByLabelText("Department"), { target: { value: "Medicine" } });
    expect(screen.queryByText("Person 2")).toBeNull();
  });

  it("has the answer buttons only for people the viewer may answer about, with their own answers", async () => {
    const two = { state: "read", who: "", people: [person(1, { why: "x" }), person(2, { why: "y" })] };
    serve(two);
    const first = render(<GrantMatchaPanel />);
    await screen.findByText("Person 1");
    expect(screen.queryByRole("group", { name: /a match/ })).toBeNull();
    first.unmount();
    access = {
      saved: [{ opp: "g1", cwid: "c1", answer: "bad", reason: "wrong_topic", note: null }],
      viewAs: false,
      cwids: ["c1"],
    };
    render(<GrantMatchaPanel />);
    await screen.findByRole("group", { name: "Is Person 1 a match?" });
    expect(screen.getByRole("button", { name: "Wrong topic" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("group", { name: "Is Person 2 a match?" })).toBeNull();
  });

  it.each([
    [{ state: "anyField", who: "" }, /Open to nearly any field/],
    [{ state: "closed", why: "trainees only" }, /can.t lead this grant: trainees only/],
    [{ state: "read", who: "", people: [] }, /No one here/],
  ])("explains %o", async (people, text) => {
    serve(people);
    render(<GrantMatchaPanel />);
    await screen.findByText(text);
    expect(screen.queryByTestId("matcha")).toBeNull();
  });
});
