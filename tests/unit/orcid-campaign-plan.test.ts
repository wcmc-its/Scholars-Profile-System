/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { parseAllowlist, planSends, type Candidate } from "@/etl/orcid-campaign/plan";

const now = new Date("2026-12-01T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const person = (cwid: string, over: Partial<Candidate> = {}): Candidate => ({
  cwid,
  preferredName: `Person ${cwid}`,
  email: `${cwid}@example.edu`,
  orcid: null,
  suggestedOrcid: null,
  slug: cwid,
  createdAt: daysAgo(400),
  ...over,
});
const opts = { now, cap: 100, allowlist: null };

describe("planSends", () => {
  it("invites someone never asked, once", () => {
    expect(planSends([person("a")], [], new Set(), opts).map((p) => [p.cwid, p.kind])).toEqual([["a", "invite"]]);
    const prior = [{ cwid: "a", kind: "invite", sentAt: daysAgo(3) }];
    expect(planSends([person("a")], prior, new Set(), opts)).toEqual([]);
  });

  it("reminds once, 30 days after the invite, then never again", () => {
    const invite = (d: number) => ({ cwid: "a", kind: "invite", sentAt: daysAgo(d) });
    expect(planSends([person("a")], [invite(29)], new Set(), opts)).toEqual([]);
    expect(planSends([person("a")], [invite(30)], new Set(), opts).map((p) => p.kind)).toEqual(["reminder"]);
    const both = [invite(90), { cwid: "a", kind: "reminder", sentAt: daysAgo(60) }];
    expect(planSends([person("a")], both, new Set(), opts)).toEqual([]);
  });

  it("skips people who opted out, for invites and reminders", () => {
    const prior = [{ cwid: "b", kind: "invite", sentAt: daysAgo(40) }];
    expect(planSends([person("a"), person("b")], prior, new Set(["a", "b"]), opts)).toEqual([]);
  });

  it("mails only the allowlist when there is one", () => {
    const out = planSends([person("a"), person("b")], [], new Set(), { ...opts, allowlist: new Set(["b"]) });
    expect(out.map((p) => p.cwid)).toEqual(["b"]);
  });

  it("caps the run, due reminders first", () => {
    const people = ["a", "b", "c", "d"].map((c) => person(c));
    const prior = [{ cwid: "d", kind: "invite", sentAt: daysAgo(31) }];
    const out = planSends(people, prior, new Set(), { ...opts, cap: 2 });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ cwid: "d", kind: "reminder" });
    expect(planSends(people, prior, new Set(), { ...opts, cap: 0 })).toEqual([]);
  });

  it("orders invites by the random draw", () => {
    const draws = [0.9, 0.1, 0.5];
    const out = planSends([person("a"), person("b"), person("c")], [], new Set(), { ...opts, random: () => draws.shift()! });
    expect(out.map((p) => p.cwid)).toEqual(["b", "c", "a"]);
  });

  it("marks a recent profile as a new arrival on the invite only", () => {
    const fresh = person("a", { createdAt: daysAgo(5) });
    expect(planSends([fresh, person("b")], [], new Set(), { ...opts, random: () => 0 }).map((p) => p.newArrival)).toEqual([true, false]);
  });
});

describe("parseAllowlist", () => {
  it("reads CWIDs and treats blank as no allowlist", () => {
    expect(parseAllowlist("a, b\nc")).toEqual(new Set(["a", "b", "c"]));
    expect(parseAllowlist(" ")).toBeNull();
    expect(parseAllowlist(undefined)).toBeNull();
  });
});
