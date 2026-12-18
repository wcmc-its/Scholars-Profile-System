/**
 * "Add a story" in the /edit news panels: the panel picks the kind (Media
 * highlights sends an outlet, News mentions never does) and the form posts the
 * scholar's cwid with `action: "add"`.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { NewsEditCard } from "@/components/edit/news-edit-card";

afterEach(() => vi.unstubAllGlobals());

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function addFrom(variant: "news" | "clips") {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<NewsEditCard cwid="abc1001" mode="superuser" scholarName="A Person" news={[]} variant={variant} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a story" }));
  fill("Link", "https://radio.example.org/story");
  fill("Title", "An invented story");
  if (variant === "clips") fill("Outlet", "Example Radio");
  fill("Date", "2026-10-24");
  fireEvent.click(screen.getByRole("button", { name: "Add story" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  return JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
}

describe("Add a story", () => {
  it("Media highlights adds press with its outlet", async () => {
    expect(await addFrom("clips")).toEqual({
      action: "add",
      cwid: "abc1001",
      url: "https://radio.example.org/story",
      title: "An invented story",
      outlet: "Example Radio",
      date: "2026-10-24",
    });
  });

  it("News mentions adds a Weill Cornell story, no outlet field", async () => {
    const body = await addFrom("news");
    expect(body.outlet).toBeUndefined();
    expect(body.action).toBe("add");
  });

  it("shows on an empty panel", () => {
    render(<NewsEditCard cwid="abc1001" mode="self" scholarName="A Person" news={[]} />);
    expect(screen.getByRole("button", { name: "Add a story" })).toBeTruthy();
  });
});
