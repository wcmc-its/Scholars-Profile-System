/** The GYN split decision carry-over (`planGynSplit`). Fixture CWIDs are invented. */
import { describe, expect, it } from "vitest";

import {
  type Decision,
  parseManualMap,
  planGynSplit,
} from "@/scripts/backfills/2026-12-12-cancer-disease-gyn-split";

const at = new Date("2026-09-01T00:00:00Z");
const dec = (cwid: string, decision: string, score: number | null, confidence: string | null): Decision => ({
  cwid, diseaseCode: "GYN", decision, decidedBy: "cur0001", decidedAt: at, scoreAtDecision: score, confidenceAtDecision: confidence,
});
const rows = [
  { cwid: "a", code: "GYN_OVARIAN", score: 40, confidence: "high" as const },
  { cwid: "a", code: "GYN_UTERINE", score: 5, confidence: "low" as const },
  { cwid: "a", code: "BREAST", score: 90, confidence: "high" as const },
];
const pick = (p: ReturnType<typeof planGynSplit>[number]) =>
  [p.action, p.writes.map((w) => [w.diseaseCode, w.decision, w.scoreAtDecision, w.confidenceAtDecision, w.skippedExisting])];

describe("planGynSplit", () => {
  it("confirmed with evidence -> confirmed on every sub-code, new snapshot, curator kept", () => {
    const [p] = planGynSplit([dec("a", "confirmed", 50, "high")], rows, new Set());
    expect(pick(p)).toEqual(["write", [["GYN_OVARIAN", "confirmed", 40, "high", false], ["GYN_UTERINE", "confirmed", 5, "low", false]]]);
    expect(p.writes[0].decidedBy).toBe("cur0001");
    expect(p.writes[0].decidedAt).toBe(at);
  });
  it("manual add with new evidence -> confirmed with the evidence snapshot", () => {
    expect(pick(planGynSplit([dec("a", "confirmed", null, null)], rows, new Set())[0])[0]).toBe("write");
  });
  it("confirmed with no sub-code evidence -> unresolved, unless --manual-map names codes", () => {
    expect(pick(planGynSplit([dec("b", "confirmed", null, null)], rows, new Set())[0])).toEqual(["unresolved", []]);
    const [p] = planGynSplit([dec("b", "confirmed", null, null)], rows, new Set(), new Map([["b", ["GYN_CERVICAL"]]]));
    expect(pick(p)).toEqual(["write", [["GYN_CERVICAL", "confirmed", null, null, false]]]);
  });
  it("rejected with evidence -> rejected on every sub-code, ORIGINAL GYN snapshot", () => {
    const [p] = planGynSplit([dec("a", "rejected", 12, "medium")], rows, new Set());
    expect(pick(p)).toEqual(["write", [["GYN_OVARIAN", "rejected", 12, "medium", false], ["GYN_UTERINE", "rejected", 12, "medium", false]]]);
  });
  it("rejected with no evidence -> delete", () => {
    expect(pick(planGynSplit([dec("b", "rejected", 3, "low")], rows, new Set())[0])).toEqual(["delete", []]);
  });
  it("an existing decision on the new code wins", () => {
    const [p] = planGynSplit([dec("a", "confirmed", 50, "high")], rows, new Set(["a|GYN_OVARIAN"]));
    expect(p.writes.map((w) => w.skippedExisting)).toEqual([true, false]);
  });
  it("idempotent: once the GYN rows are gone there is nothing to plan", () => {
    expect(planGynSplit([], rows, new Set())).toEqual([]);
  });
});

describe("parseManualMap", () => {
  it("groups codes by cwid and rejects non-split codes", () => {
    expect(parseManualMap("cwid,code\nb,GYN_CERVICAL\nb,GYN_OTHER\n").get("b")).toEqual(["GYN_CERVICAL", "GYN_OTHER"]);
    expect(() => parseManualMap("cwid,code\nb,BREAST\n")).toThrow(/not a GYN split code/);
  });
});
