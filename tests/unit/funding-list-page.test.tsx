/** `/edit/funding` — the sign-in gate, and the list's filters. */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const load = vi.fn();
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: () => getSession() }));
vi.mock("@/lib/funding/list", () => ({ loadFundingList: () => load() }));
vi.mock("@/components/edit/console-top-bar", () => ({ ConsoleTopBar: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

import FundingPage from "@/app/edit/funding/page";
import { FundingList } from "@/components/edit/funding-list";
import type { FundingListItem } from "@/lib/funding/list";

const item = (o: Partial<FundingListItem>): FundingListItem => ({
  id: o.title ?? "x",
  title: "A grant",
  sponsor: "Example Foundation",
  url: "https://example.org",
  status: "open",
  due: "2027-06-01",
  dueKind: null, dueStep: null, dueTime: null, dueRequired: null, subject: null,
  federal: false,
  grantsGov: false,
  prize: false,
  limited: false,
  outsideMedicine: false,
  who: [],
  area: null,
  amount: null,
  synopsis: "",
  eligibility: "",
  wcmLimit: null,
  wcmDeadline: null,
  confirmed: null,
  added: "2026-12-01",
  ...o,
});
const show = (items: FundingListItem[]) => render(<FundingList items={items} today="2026-12-24" />);
const titles = () => screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);
const box = (name: RegExp) => screen.getByRole("checkbox", { name });

beforeEach(() => vi.clearAllMocks());

describe("/edit/funding", () => {
  it("sends a signed-out visitor to sign in and reads nothing", async () => {
    getSession.mockResolvedValue(null);
    await expect(FundingPage()).rejects.toThrow(
      "redirect /api/auth/saml/login?return=/edit/funding",
    );
    expect(load).not.toHaveBeenCalled();
  });

  it("opens for any signed-in person, with no role", async () => {
    getSession.mockResolvedValue({ cwid: "abc1234", isSuperuser: false });
    load.mockResolvedValue([item({ title: "Seed Grant" })]);
    render(await FundingPage());
    expect(titles()).toEqual(["Seed Grant"]);
  });
});

describe("FundingList", () => {
  it("sorts by deadline with undated last, and leaves prizes out until asked", () => {
    show([
      item({ title: "Undated", due: null }),
      item({ title: "Later" }),
      item({ title: "Soon", due: "2026-12-25" }),
      item({ title: "Medal", prize: true }),
    ]);
    expect(titles()).toEqual(["Soon", "Later", "Undated"]);
    expect(screen.getByText("tomorrow")).toBeTruthy();
    fireEvent.click(box(/Prizes and awards/));
    expect(titles()).toContain("Medal");
  });

  it("keeps off-topic federal grants behind the box, with a count that matches", () => {
    show([
      item({ title: "Cancer" }),
      item({ title: "Qubits", outsideMedicine: true, federal: true }),
    ]);
    expect(titles()).toEqual(["Cancer"]);
    expect(box(/Include outside medicine/).closest("label")?.textContent).toMatch(/1$/);
    fireEvent.click(box(/Include outside medicine/));
    expect(titles()).toEqual(["Cancer", "Qubits"]);
    fireEvent.click(screen.getByText("Reset filters"));
    expect(titles()).toEqual(["Cancer"]);
  });

  it("shows no such box when nothing is off-topic", () => {
    show([item({})]);
    expect(screen.queryByRole("checkbox", { name: /outside medicine/ })).toBeNull();
  });

  it("matches every search word across title, sponsor and description", () => {
    show([
      item({ title: "Alpha", synopsis: "pediatric leukemia" }),
      item({ title: "Beta", synopsis: "pediatric asthma" }),
    ]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "example leukemia" } });
    expect(titles()).toEqual(["Alpha"]);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it("says what the date is, and opens the details in place", () => {
    show([
      item({
        title: "Limited",
        dueKind: "letter of intent",
        limited: true,
        wcmLimit: "2 per institution",
        wcmDeadline: "2027-01-05",
        confirmed: "2026-12-23",
      }),
    ]);
    const card = screen.getByRole("listitem");
    expect(within(card).getByText("Letter of intent due")).toBeTruthy();
    expect(within(card).getByText("Internal deadline Jan 5, 2027")).toBeTruthy();
    expect(card.textContent).not.toContain("2 per institution");
    fireEvent.click(within(card).getByRole("button", { name: "Limited" }));
    expect(card.textContent).toContain("2 per institution; internal deadline Jan 5, 2027");
    expect(card.textContent).toContain("Last confirmed Dec 23, 2026");
    expect(within(card).getByRole("link").getAttribute("rel")).toContain("noopener");
  });

  it("pages by 20 and returns to page 1 when a filter changes", () => {
    show(
      Array.from({ length: 25 }, (_, i) =>
        item({ title: `G${String(i).padStart(2, "0")}`, limited: i < 21 }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(titles()).toHaveLength(5);
    fireEvent.click(box(/Limited submission/));
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(titles()).toHaveLength(20);
  });
});

describe("use of the list", () => {
  const sent: Blob[] = [];
  const events = () => Promise.all(sent.map(async (b) => JSON.parse(await b.text())));
  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal("navigator", { sendBeacon: (_: string, b: Blob) => sent.push(b) > 0 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("records the view, an expanded grant and the funder link, but not a collapse", async () => {
    show([item({ id: "g1", title: "Seed Grant" })]);
    const title = screen.getByRole("button", { name: "Seed Grant" });
    fireEvent.click(title);
    fireEvent.click(screen.getByRole("link"));
    fireEvent(screen.getByRole("link"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    fireEvent(screen.getByRole("link"), new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    fireEvent.click(title);
    expect(await events()).toEqual([
      { kind: "view" },
      { kind: "open", opportunityId: "g1" },
      { kind: "funder", opportunityId: "g1" },
      { kind: "funder", opportunityId: "g1" },
    ]);
  });

  it("works when the browser refuses or lacks the beacon", () => {
    vi.stubGlobal("navigator", {
      sendBeacon: () => {
        throw new Error("blocked");
      },
    });
    show([item({ title: "Seed Grant" })]);
    fireEvent.click(screen.getByRole("button", { name: "Seed Grant" }));
    expect(screen.getByRole("link")).toBeTruthy();
    vi.stubGlobal("navigator", {});
    show([item({ title: "Other" })]);
    expect(titles()).toContain("Other");
  });
});
