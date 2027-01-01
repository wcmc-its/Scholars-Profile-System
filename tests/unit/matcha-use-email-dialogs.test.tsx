// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useEmailDialogs } from "@/components/edit/matcha/use-email-dialogs";
import type { BriefWire } from "@/lib/edit/matcha-brief-types";

type Props = Parameters<typeof useEmailDialogs>[0];

const row = (cwid: string) => ({ c: { cwid, name: `Name ${cwid}` } });
const many = (n: number) => Array.from({ length: n }, (_, i) => row(`p${i + 1}`));
const ADA = { cwid: "p1", name: "Ada", email: "ada@example.org" };
const OFFICER = { name: "Olive Officer", email: "olive@example.org", dept: "Ventures Office" };

/** The hook over search "s1" showing p1 to p3 with p2 and p1 ticked, p1 briefed. `reply` is what
 *  every request answers; a non-`ok` one is refused. */
function setup(over: Partial<Props> = {}, reply: Record<string, unknown> | null = { ok: true }) {
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { body: string }) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return {
        ok: reply?.ok === true,
        json: async () => {
          if (!reply) throw new Error("not JSON");
          return reply;
        },
      };
    }),
  );
  const { result } = renderHook(() =>
    useEmailDialogs({
      submissionId: "s1",
      contactOn: true,
      contactFocus: "Sleep apnea",
      effectiveRequester: "Harbor Labs",
      eligibleRows: many(3),
      shortlistRows: [row("p2"), row("p1")],
      briefMap: new Map([["p1", { cwid: "p1", updatedAt: "v7" } as BriefWire]]),
      ...over,
    }),
  );
  return { result, sent };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("looks up the ticked people and fills in the message", async () => {
  const missing = [{ cwid: "p2", name: "Bea" }];
  const { result, sent } = setup({}, { ok: true, contacts: [ADA], missing, officer: OFFICER });
  let done!: Promise<void>;
  act(() => {
    done = result.current.openEmailDialog();
  });
  expect(result.current.emailDialog).toEqual({ kind: "loading" });
  await act(() => done);
  expect(sent).toEqual([
    { url: "/api/edit/matcha/contacts", body: { submissionId: "s1", cwids: ["p2", "p1"] } },
  ]);
  const dialog = result.current.emailDialog;
  if (dialog?.kind !== "ready") throw new Error("not ready");
  expect(dialog).toMatchObject({ contacts: [ADA], missing, officer: OFFICER, copied: null });
  const message = `${dialog.subject}\n${dialog.body}`;
  for (const part of ["sleep apnea", "Harbor Labs", "Olive Officer", "Ventures Office"]) {
    expect(message).toContain(part);
  }
});

it("says why the addresses were refused, or that they could not be loaded", async () => {
  for (const [reply, message] of [
    [{ ok: false, error: "over_contact_cap" }, /50 or fewer people/],
    [{ ok: false, error: "not_developer_contact" }, /Only Matcha drafters/],
    [{ ok: false, error: "impersonation_readonly" }, /viewing as someone else/],
    [{ ok: false, error: "other" }, /Couldn't load the email addresses/],
    [null, /Couldn't load the email addresses/],
  ] as const) {
    const { result } = setup({}, reply);
    await act(() => result.current.openEmailDialog());
    expect(result.current.emailDialog).toEqual({
      kind: "error",
      message: expect.stringMatching(message),
    });
  }
});

it("queues the ticked people in order, with the version of each one's brief", () => {
  const { result } = setup();
  act(() => result.current.openTargetedDialog());
  expect(result.current.targetedPeople).toEqual([
    { cwid: "p2", name: "Name p2", hasBrief: false, briefVersion: "" },
    { cwid: "p1", name: "Name p1", hasBrief: true, briefVersion: "v7" },
  ]);
});

it("queues 50 people but not 51", () => {
  const most = setup({ shortlistRows: many(50) });
  act(() => most.result.current.openTargetedDialog());
  expect(most.result.current.targetedPeople).toHaveLength(50);
  const over = setup({ shortlistRows: many(51) });
  act(() => over.result.current.openTargetedDialog());
  expect(over.result.current.targetedPeople).toBeNull();
});

it("emails one person, ticked or only in the view", () => {
  const { result } = setup({ eligibleRows: [row("p3")] });
  act(() => result.current.emailOne("p3"));
  expect(result.current.targetedPeople).toMatchObject([{ cwid: "p3", name: "Name p3" }]);
  act(() => result.current.emailOne("p1"));
  expect(result.current.targetedPeople).toMatchObject([{ cwid: "p1", name: "Name p1" }]);
});

it("opens nothing for someone who may not email, or with nobody ticked", async () => {
  for (const over of [{ contactOn: false }, { shortlistRows: [] }]) {
    const { result, sent } = setup(over);
    await act(() => result.current.openEmailDialog());
    act(() => result.current.openTargetedDialog());
    expect(result.current.emailDialog).toBeNull();
    expect(result.current.targetedPeople).toBeNull();
    expect(sent).toEqual([]);
  }
});

it("drafts the pitch from the search and the lines from one person, and throws when refused", async () => {
  const pitch = { pitch: "P", subject: "S" };
  const lines = { bullets: ["B"], idea: "I" };
  const { result, sent } = setup({}, { ok: true, ...pitch, ...lines });
  expect(await result.current.draftPitch()).toEqual(pitch);
  expect(await result.current.draftLines("p1")).toEqual(lines);
  expect(sent).toEqual([
    { url: "/api/edit/matcha/pitch", body: { submissionId: "s1" } },
    { url: "/api/edit/matcha/pitch", body: { submissionId: "s1", cwid: "p1" } },
  ]);
  const empty = setup();
  expect(await empty.result.current.draftPitch()).toEqual({ pitch: "", subject: "" });
  expect(await empty.result.current.draftLines("p1")).toEqual({ bullets: [], idea: "" });
  const refused = setup({}, { ok: false });
  await expect(refused.result.current.draftPitch()).rejects.toThrow("pitch_unavailable");
});
