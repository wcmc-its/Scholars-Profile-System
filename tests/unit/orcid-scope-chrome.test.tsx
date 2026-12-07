/**
 * Step 6 PR 4: a unit administrator with a single unit gets no Unit filter
 * (there is nothing to pick); one with several keeps it as the switcher.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { OrcidQueueFilterBar } from "@/components/edit/orcid-queue-filter-bar";
import { EMPTY_ORCID_QUEUE_FILTER } from "@/lib/edit/orcid-queue";

afterEach(cleanup);

const opt = (value: string) => ({ value, label: value, count: 1 });
const bar = (centers: string[]) =>
  render(
    <OrcidQueueFilterBar
      scoped
      facets={{
        roleCategories: [opt("full_time_faculty")],
        departments: [],
        centers: centers.map(opt),
        institutions: [],
      }}
      filter={EMPTY_ORCID_QUEUE_FILTER}
      basePath="/edit/orcid-queue"
      view={{ q: "", bands: [], decision: null, errorsOnly: false }}
      onView={() => {}}
      summaries={[]}
    />,
  );

describe("scoped Unit filter", () => {
  it("is dropped for a single unit and kept for several", () => {
    bar(["center:A"]);
    expect(screen.queryByRole("button", { name: /^Unit/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Person type/ })).toBeTruthy();
    cleanup();
    bar(["center:A", "center:B"]);
    expect(screen.getByRole("button", { name: /^Unit/ })).toBeTruthy();
  });
});
