/** Home panel "Open requests in myHelpdesk" (#520). */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { HomePanel } from "@/components/edit/home-panel";

const base = {
  basePath: "/edit",
  cwid: "self01",
  preferredName: "Jane Doe",
  identityImageEndpoint: "",
  hasBio: true,
  isHidden: false,
  totalPublications: 3,
  hiddenPublications: 0,
};
const REQUEST = {
  ritm: "RITM0000001",
  url: "https://x.service-now.com/r1",
  about: "Name & title",
  issue: "My title is wrong",
  state: "Work in Progress",
  sentAt: "2026-12-07T15:00:00.000Z",
};
const stub = (requests: unknown[]) => {
  const fn = vi.fn(async () => new Response(JSON.stringify({ requests })));
  vi.stubGlobal("fetch", fn);
  return fn;
};
afterEach(() => vi.unstubAllGlobals());

it("lists each open request with its status and a link", async () => {
  const fn = stub([REQUEST, { ...REQUEST, ritm: "RITM0000002", url: null }]);
  render(<HomePanel {...base} openRequestsEnabled />);
  const row = await screen.findByTestId("home-request-RITM0000001");
  expect(fn).toHaveBeenCalledWith("/api/edit/open-requests?cwid=self01");
  expect(row.textContent).toContain("Work in Progress · RITM0000001 · Sent Dec 7, 2026");
  expect(screen.getAllByRole("link", { name: /in myHelpdesk/ })).toHaveLength(1);
});

it("shows nothing when none are open, and fetches nothing when off", async () => {
  const fn = stub([]);
  const { rerender } = render(<HomePanel {...base} />);
  expect(fn).not.toHaveBeenCalled();
  rerender(<HomePanel {...base} openRequestsEnabled />);
  await waitFor(() => expect(fn).toHaveBeenCalledOnce());
  expect(screen.queryByTestId("home-open-requests")).toBeNull();
});
