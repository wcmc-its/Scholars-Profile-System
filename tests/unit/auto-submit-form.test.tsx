/**
 * `components/edit/auto-submit-form.tsx` — the `/edit/reports/7` filter
 * island. A change on any control inside calls the form's native
 * `requestSubmit()`; the form renders as a GET form to its `action`; after
 * hydration it carries `data-hydrated` (the CSS hook that hides the no-JS
 * Apply button). Assertions are scoped to the form's own testid.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";

describe("AutoSubmitForm", () => {
  it("renders a GET form to its action and submits itself when a control changes", () => {
    const requestSubmit = vi.fn();
    HTMLFormElement.prototype.requestSubmit = requestSubmit;
    render(
      <AutoSubmitForm action="/edit/reports/7" data-testid="filters">
        <select name="tail" defaultValue="1">
          <option value="0">0</option>
          <option value="1">1</option>
        </select>
        <input type="checkbox" name="years" value="2025" />
        <button type="submit">Apply</button>
      </AutoSubmitForm>,
    );
    const form = screen.getByTestId("filters") as HTMLFormElement;
    expect(form.tagName).toBe("FORM");
    expect(form.getAttribute("method")).toBe("get");
    expect(form.getAttribute("action")).toBe("/edit/reports/7");
    expect(form.getAttribute("data-hydrated")).toBe("true");

    fireEvent.change(form.querySelector("select")!, { target: { value: "0" } });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(form.querySelector("input[type=checkbox]")!);
    expect(requestSubmit).toHaveBeenCalledTimes(2);
  });

  it("dims and announces Updating… once it submits", () => {
    render(
      <AutoSubmitForm action="/edit/reports/20" data-testid="filters">
        <button type="submit">Apply</button>
      </AutoSubmitForm>,
    );
    const form = screen.getByTestId("filters") as HTMLFormElement;
    expect(form.getAttribute("data-pending")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.submit(form);
    expect(form.getAttribute("data-pending")).toBe("true");
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Updating…");
  });

  it("with keepScrollKey, a submit keeps the scroll position for the next page, once", () => {
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    const form = (key?: string) => (
      <AutoSubmitForm action="/edit/reports/27" keepScrollKey={key} data-testid="filters">
        <button type="submit">Apply</button>
      </AutoSubmitForm>
    );
    Object.defineProperty(window, "scrollY", { value: 840, configurable: true });
    // Without a key nothing is kept.
    const plain = render(form());
    fireEvent.submit(screen.getByTestId("filters"));
    expect(sessionStorage.getItem("rail-scroll")).toBeNull();
    plain.unmount();
    const first = render(form("rail-scroll"));
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.submit(screen.getByTestId("filters"));
    expect(sessionStorage.getItem("rail-scroll")).toBe("840");
    first.unmount();
    // The next page puts it back and forgets it: a later visit by a link starts at the top.
    const next = render(form("rail-scroll"));
    expect(scrollTo).toHaveBeenCalledWith(0, 840);
    expect(sessionStorage.getItem("rail-scroll")).toBeNull();
    next.unmount();
    render(form("rail-scroll"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});
