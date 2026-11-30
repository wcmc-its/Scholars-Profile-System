/**
 * Report 26's ScrollToHash: folded lists (`<details>`) print open, then close again.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ScrollToHash } from "@/components/edit/reports/translational-portfolio-client";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const page = () =>
  render(
    <>
      <ScrollToHash />
      <details id="trials">
        <summary>1 clinical trial</summary>
        <p>list</p>
      </details>
      <details id="other">
        <summary>more</summary>
      </details>
      <details id="kept" data-print-closed>
        <summary>kept</summary>
      </details>
    </>,
  ).container;

describe("ScrollToHash", () => {
  it("prints every fold open and closes the ones it opened afterwards", () => {
    const c = page();
    const [trials, other, kept] = ["#trials", "#other", "#kept"].map((s) => c.querySelector(s) as HTMLDetailsElement);
    trials.open = true;
    window.dispatchEvent(new Event("beforeprint"));
    expect([trials.open, other.open, kept.open]).toEqual([true, true, false]);
    window.dispatchEvent(new Event("afterprint"));
    expect([trials.open, other.open, kept.open]).toEqual([true, false, false]);
  });
});
