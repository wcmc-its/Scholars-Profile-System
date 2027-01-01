// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useTitleEdit } from "@/components/edit/matcha/use-title-edit";

/** The hook over search "s1", whose request named Harbor Labs. `reply` is what each PATCH answers;
 *  null refuses it. */
function open(reply: Record<string, unknown> | null) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return { ok: reply !== null, json: async () => reply };
    }),
  );
  const relabelHistory = vi.fn();
  const briefSubRef = { current: "s1" };
  const { result } = renderHook(() =>
    useTitleEdit({ submissionId: "s1", briefSubRef, relabelHistory }),
  );
  act(() => result.current.setRequester("Harbor Labs"));
  return { result, sent, relabelHistory };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("saves a rename and relabels Recent; typing back the generated title clears it", async () => {
  const { result, sent, relabelHistory } = open({ title: "Mine", titleOverride: "Mine" });
  act(() => {
    result.current.setRenaming(true);
    result.current.setTitleDraft(" Mine ");
  });
  await act(() => result.current.saveTitle("Generated"));
  expect(result.current.titleOverride).toBe("Mine");
  expect(result.current.renaming).toBe(false);
  expect(relabelHistory).toHaveBeenCalledWith("s1", "Mine");
  act(() => result.current.setTitleDraft("Generated"));
  await act(() => result.current.saveTitle("Generated"));
  expect(sent.map((b) => b.title)).toEqual(["Mine", ""]);
});

it("saves a requester and relabels Recent; typing back the one read clears it", async () => {
  const { result, sent, relabelHistory } = open({
    title: "Northlake — Sleep",
    requesterOverride: "Northlake",
  });
  act(() => {
    result.current.setEditingRequester(true);
    result.current.setRequesterDraft("Northlake");
  });
  await act(() => result.current.saveRequester());
  expect(result.current.effectiveRequester).toBe("Northlake");
  expect(result.current.editingRequester).toBe(false);
  expect(relabelHistory).toHaveBeenCalledWith("s1", "Northlake — Sleep");
  act(() => result.current.setRequesterDraft("Harbor Labs"));
  await act(() => result.current.saveRequester());
  expect(sent.map((b) => b.requester)).toEqual(["Northlake", ""]);
});

it("keeps the boxes open with an error when a save is refused", async () => {
  const { result, relabelHistory } = open(null);
  act(() => {
    result.current.setRenaming(true);
    result.current.setEditingRequester(true);
  });
  await act(() => result.current.saveTitle("Generated"));
  await act(() => result.current.saveRequester());
  expect([result.current.renaming, result.current.renameError]).toEqual([true, true]);
  expect([result.current.editingRequester, result.current.requesterError]).toEqual([true, true]);
  expect(relabelHistory).not.toHaveBeenCalled();
});

it("Edit request sends an empty requester when the one typed is the one read", async () => {
  const { result, sent } = open({ title: null, titleOverride: null, requesterOverride: null });
  const ok = await act(() =>
    result.current.applyRequestEdit(
      {
        sid: "s1",
        requester: "Harbor Labs",
        effectiveRequester: "Northlake",
        storedTitle: "Northlake — Renamed",
        generatedFor: (r) => `${r} — Sleep`,
      },
      { requester: "Harbor Labs" },
    ),
  );
  expect(ok).toBe(true);
  expect(sent).toEqual([{ submissionId: "s1", requester: "" }]);
});

it("Edit request sends an empty title when the topic typed is the generated one", async () => {
  const { result, sent } = open({ title: null, titleOverride: null });
  await act(() =>
    result.current.applyRequestEdit(
      {
        sid: "s1",
        requester: "Harbor Labs",
        effectiveRequester: "Harbor Labs",
        storedTitle: "Harbor Labs — Renamed",
        generatedFor: (r) => `${r} — Sleep`,
      },
      { title: "Sleep" },
    ),
  );
  expect(sent).toEqual([{ submissionId: "s1", title: "" }]);
});
