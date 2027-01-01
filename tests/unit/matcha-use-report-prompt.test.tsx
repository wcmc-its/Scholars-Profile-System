// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useReportPrompt } from "@/components/edit/matcha/use-report-prompt";
import type { BriefWire } from "@/lib/edit/matcha-brief-types";

type Props = Parameters<typeof useReportPrompt>[0];

const rows = (...cwids: string[]) => cwids.map((cwid) => ({ c: { cwid } }));
const many = (n: number) => rows(...Array.from({ length: n }, (_, i) => `p${i + 1}`));
const brief = (cwid: string, angle = "An angle.") =>
  [
    cwid,
    { cwid, generated: { why: "Why.", angle, topics: [], removedCount: 0 }, edited: null },
  ] as unknown as [string, BriefWire];
const url = (...cwids: string[]) =>
  `/edit/matcha/report?submissionId=s1&cwids=${cwids.join(",")}`;

/** The hook over search "s1" showing p1 to p3, p1 briefed. `tab` is what `window.open` answers. */
function setup(over: Partial<Props> = {}, tab: { opener: unknown } | null = { opener: {} }) {
  const open = vi.fn(() => tab);
  vi.stubGlobal("open", open);
  const enqueueBriefs = vi.fn();
  const initialProps: Props = {
    submissionId: "s1",
    briefsOn: true,
    wantsAngle: true,
    eligibleRows: rows("p1", "p2", "p3"),
    shortlistRows: [],
    briefMap: new Map([brief("p1")]),
    briefDrafting: new Set(),
    briefFailed: new Set(),
    briefCanEdit: true,
    enqueueBriefs,
    ...over,
  };
  const { result, rerender } = renderHook((p: Props) => useReportPrompt(p), { initialProps });
  return {
    result,
    open,
    enqueueBriefs,
    update: (next: Partial<Props>) => rerender({ ...initialProps, ...next }),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("covers the ticked rows, or everyone with a brief when asked to, whatever is ticked", () => {
  const { result, open } = setup({ shortlistRows: rows("p2") });
  expect(result.current.reportCwids).toEqual(["p2"]);
  act(() => result.current.openReport(true));
  expect(open).toHaveBeenCalledWith(url("p1"), "_blank", "noopener");
  act(() => result.current.openReport());
  expect(result.current.reportPrompt).toMatchObject({ cwids: ["p2"], noun: "shortlisted" });
});

it("covers 50 people at most, and nobody with briefs off", () => {
  const all = many(60);
  const briefMap = new Map(all.map(({ c }) => brief(c.cwid)));
  const { result, update } = setup({ eligibleRows: all, shortlistRows: all, briefMap });
  expect(result.current.reportCwids).toHaveLength(50);
  expect(result.current.briefedReportCwids).toHaveLength(50);
  update({ eligibleRows: all, shortlistRows: all, briefMap, briefsOn: false });
  expect(result.current.reportCwids).toEqual([]);
  expect(result.current.briefedReportCwids).toEqual([]);
});

it("counts a brief with no angle as missing only when the purpose wants one", () => {
  const briefMap = new Map([brief("p1", "")]);
  const wanting = setup({ briefMap });
  act(() => wanting.result.current.openReport());
  expect(wanting.result.current.reportPrompt).toMatchObject({
    missing: ["p1"],
    outdated: 1,
    noun: "selected",
  });
  const plain = setup({ briefMap, wantsAngle: false });
  act(() => plain.result.current.openReport());
  expect(plain.result.current.reportPrompt).toBeNull();
  expect(plain.open).toHaveBeenCalledWith(url("p1"), "_blank", "noopener");
});

it("opens without the missing briefs and closes the prompt", () => {
  const { result, open } = setup({ shortlistRows: rows("p1", "p2") });
  act(() => result.current.openReport());
  expect(open).not.toHaveBeenCalled();
  act(() => result.current.openReportAnyway());
  expect(open).toHaveBeenCalledWith(url("p1", "p2"), "_blank", "noopener");
  expect(result.current.reportPrompt).toBeNull();
});

it("drafts the missing briefs, waits for all of them, then opens the report and closes", () => {
  const tab = { opener: {} };
  const shortlistRows = rows("p1", "p2", "p3");
  const { result, open, enqueueBriefs, update } = setup({ shortlistRows }, tab);
  act(() => result.current.openReport());
  act(() => result.current.draftThenReport());
  expect(enqueueBriefs).toHaveBeenCalledWith(["p2", "p3"]);
  const two = new Map([brief("p1"), brief("p2")]);
  update({ shortlistRows, briefMap: two, briefDrafting: new Set(["p3"]) });
  expect(result.current.reportSettled).toEqual(["p2"]);
  expect(open).not.toHaveBeenCalled();
  update({ shortlistRows, briefMap: new Map([...two, brief("p3")]) });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(url("p1", "p2", "p3"), "_blank");
  expect(tab.opener).toBeNull();
  expect(result.current.reportPrompt).toBeNull();
});

it("waits for an outdated brief to be redrafted, though it is already there", () => {
  const shortlistRows = rows("p1");
  const old = new Map([brief("p1", "")]);
  const { result, open, enqueueBriefs, update } = setup({ shortlistRows, briefMap: old });
  act(() => result.current.openReport());
  // Queueing a draft marks it as drafting at once, as `enqueueBriefs` does.
  enqueueBriefs.mockImplementation(() =>
    update({ shortlistRows, briefMap: old, briefDrafting: new Set(["p1"]) }),
  );
  act(() => result.current.draftThenReport());
  expect(open).not.toHaveBeenCalled();
  update({ shortlistRows });
  expect(open).toHaveBeenCalledTimes(1);
});

it("stays up to name a failed draft, and offers a link only when the tab was blocked", () => {
  for (const [tab, blocked] of [
    [{ opener: {} }, false],
    [null, true],
  ] as const) {
    const shortlistRows = rows("p1", "p2");
    const { result, open, update } = setup({ shortlistRows }, tab);
    act(() => result.current.openReport());
    act(() => result.current.draftThenReport());
    update({ shortlistRows, briefFailed: new Set(["p2"]) });
    expect(result.current.reportFailed).toEqual(["p2"]);
    expect(result.current.reportPrompt).toMatchObject({ phase: "done", blocked });
    expect(open).toHaveBeenCalledTimes(1);
  }
});

it("stays up when every draft landed but the tab was blocked", () => {
  const shortlistRows = rows("p1", "p2");
  const { result, update } = setup({ shortlistRows }, null);
  act(() => result.current.openReport());
  act(() => result.current.draftThenReport());
  update({ shortlistRows, briefMap: new Map([brief("p1"), brief("p2")]) });
  expect(result.current.reportPrompt).toMatchObject({ phase: "done", blocked: true });
});

it("does nothing without a saved search or anyone to cover, and drafts nothing for a reader", () => {
  for (const over of [{ submissionId: null }, { briefMap: new Map() }]) {
    const { result, open } = setup(over);
    act(() => result.current.openReport());
    expect(open).not.toHaveBeenCalled();
    expect(result.current.reportPrompt).toBeNull();
  }
  const reader = setup({ shortlistRows: rows("p2"), briefCanEdit: false });
  act(() => reader.result.current.openReport());
  act(() => reader.result.current.draftThenReport());
  expect(reader.enqueueBriefs).not.toHaveBeenCalled();
  expect(reader.result.current.reportPrompt?.phase).toBe("ask");
});
