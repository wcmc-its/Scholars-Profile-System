/**
 * `lib/api/coi-office-scholar.ts` — the scholar view's loaders: the header
 * (scoped like every COI office view; no public profile link for students),
 * the WRG disclosures (trimmed, NULL group kept as null), and the suggestions
 * grouped DB-side by `COALESCE(canonical_entity, normalized_entity)` and split
 * open-first. Synthetic data only.
 */
import { describe, expect, it, vi } from "vitest";

import {
  loadCoiScholarDisclosures,
  loadCoiScholarHeader,
  loadCoiScholarSuggestions,
  splitScholarGroups,
  toDisclosure,
} from "@/lib/api/coi-office-scholar";
import type { CoiSuggestionGroup } from "@/lib/api/coi-office";
import type { Prisma } from "@/lib/generated/prisma/client";

const NOW = new Date("2026-12-01T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function fakeClient(dispatch: (sql: string, values: unknown[]) => unknown[]) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const $queryRaw = vi.fn(async (q: Prisma.Sql) => {
    calls.push({ sql: q.sql, values: q.values });
    return dispatch(q.sql, q.values);
  });
  return { client: { $queryRaw } as never, calls };
}

describe("loadCoiScholarHeader", () => {
  it("returns the scholar, scoped, with the public slug", async () => {
    const { client, calls } = fakeClient(() => [
      {
        cwid: "zz0001",
        preferred_name: "Test Scholar One",
        primary_title: "Professor of Testing",
        slug: "test-scholar-one",
        role_category: "full_time_faculty",
        dept_name: "Department of Examples",
      },
    ]);
    const h = await loadCoiScholarHeader(client, "zz0001", false);
    expect(h).toEqual({
      cwid: "zz0001",
      name: "Test Scholar One",
      title: "Professor of Testing",
      dept: "Department of Examples",
      slug: "test-scholar-one",
    });
    expect(calls[0].sql).toContain("s.deleted_at IS NULL");
    expect(calls[0].sql).toContain("s.campus = 'wcm'");
    expect(calls[0].sql).toContain("s.role_category NOT IN");
    expect(calls[0].values).toContain("zz0001");
  });

  it("a superuser's scope includes students; a student gets no profile link", async () => {
    const { client, calls } = fakeClient(() => [
      {
        cwid: "zz0009",
        preferred_name: "Test Student",
        primary_title: null,
        slug: "test-student",
        role_category: "doctoral_student",
        dept_name: null,
      },
    ]);
    const h = await loadCoiScholarHeader(client, "zz0009", true);
    expect(calls[0].sql).not.toContain("role_category NOT IN");
    expect(h?.slug).toBeNull();
  });

  it("unknown (or out of scope) → null", async () => {
    const { client } = fakeClient(() => []);
    expect(await loadCoiScholarHeader(client, "zz9999", false)).toBeNull();
  });
});

describe("disclosures", () => {
  it("trims the company and keeps a NULL group as null", () => {
    expect(
      toDisclosure({
        id: "d1",
        entity: "  Examplecorp Inc.  ",
        activity_type: "Consulting",
        activity_group: null,
        value: "0-$4,999",
        activity_relates_to: "Self",
        chair_approval: "Yes",
        wcmc_facilities: "No",
        purchasing_procurement: " ",
      }),
    ).toEqual({
      id: "d1",
      entity: "Examplecorp Inc.",
      activityType: "Consulting",
      activityGroup: null,
      value: "0-$4,999",
      relatesTo: "Self",
      chairApproval: "Yes",
      wcmFacilities: "No",
      purchasingProcurement: null,
    });
  });

  it("reads coi_activity for the cwid only", async () => {
    const { client, calls } = fakeClient(() => [{ id: "d1", entity: "Samplebio" }]);
    const rows = await loadCoiScholarDisclosures(client, "zz0001");
    expect(rows).toHaveLength(1);
    expect(calls[0].sql).toContain("FROM coi_activity a");
    expect(calls[0].sql).toContain("WHERE a.cwid = ?");
    expect(calls[0].values).toEqual(["zz0001"]);
  });
});

function cand(over: Record<string, unknown>) {
  return {
    id: `c-${Math.random().toString(36).slice(2)}`,
    cwid: "zz0001",
    pmid: "100001",
    entity: "Examplecorp Inc.",
    normalized_entity: "examplecorp",
    canonical_entity: "Examplecorp",
    tier: "High",
    attribution: "scholar",
    source_sentence: "The author reports fees from Examplecorp Inc.",
    status: "new",
    feedback_reason: null,
    nearest_disclosed_entity: null,
    nearest_disclosed_score: null,
    opened_at: daysAgo(10),
    first_seen_at: daysAgo(10),
    title: "A synthetic paper",
    year: 2025,
    date_added_to_entrez: new Date("2025-03-04T00:00:00Z"),
    company_key: "Examplecorp",
    ...over,
  };
}

describe("loadCoiScholarSuggestions", () => {
  const HEADER = { cwid: "zz0001", name: "Test Scholar One", title: null, dept: null };

  it("groups DB-side on the company key and folds papers by the DB's key", async () => {
    const { client, calls } = fakeClient(() => [
      cand({ id: "a", pmid: "100001", year: 2021 }),
      // A normalized-only row the DB grouped with the canonical one (collation).
      cand({
        id: "b",
        pmid: "100002",
        year: 2024,
        canonical_entity: null,
        normalized_entity: "examplecorp",
        entity: "EXAMPLECORP",
        company_key: "Examplecorp",
        nearest_disclosed_entity: "Examplecorp Holdings",
        nearest_disclosed_score: "0.81",
      }),
      cand({
        id: "c",
        pmid: "100003",
        entity: "Samplebio LLC",
        canonical_entity: null,
        normalized_entity: "samplebio",
        company_key: "samplebio",
        tier: "Medium",
        status: "dismissed",
        feedback_reason: "historical",
      }),
    ]);
    const r = await loadCoiScholarSuggestions(client, HEADER, NOW);
    const sql = calls[0].sql;
    expect(sql).toContain("GROUP BY COALESCE(c.canonical_entity, c.normalized_entity)");
    expect(sql).toContain("g.companyKey = COALESCE(c.canonical_entity, c.normalized_entity)");
    expect(calls[0].values.filter((v) => v === "zz0001")).toHaveLength(2);

    expect(r.open).toHaveLength(1);
    const g = r.open[0];
    expect(g.companyKey).toBe("Examplecorp");
    expect(g.evidence.map((e) => e.pmid)).toEqual(["100002", "100001"]);
    expect(g.nearestDisclosedEntity).toBe("Examplecorp Holdings");
    expect(g.nearestDisclosedScore).toBeCloseTo(0.81);
    expect(g.daysOpen).toBe(10);

    expect(r.reviewed).toHaveLength(1);
    expect(r.reviewed[0]).toMatchObject({
      companyKey: "samplebio",
      status: "dismissed",
      feedbackReasons: ["historical"],
      daysOpen: null,
    });
  });

  it("a group with any open paper counts as open", async () => {
    const { client } = fakeClient(() => [
      cand({ id: "a", status: "resolved" }),
      cand({ id: "b", pmid: "100002", status: "new" }),
    ]);
    const r = await loadCoiScholarSuggestions(client, HEADER, NOW);
    expect(r.open).toHaveLength(1);
    expect(r.reviewed).toHaveLength(0);
  });

  it("no candidates → both lists empty", async () => {
    const { client } = fakeClient(() => []);
    expect(await loadCoiScholarSuggestions(client, HEADER, NOW)).toEqual({
      open: [],
      reviewed: [],
    });
  });
});

describe("splitScholarGroups", () => {
  const g = (over: Partial<CoiSuggestionGroup>): CoiSuggestionGroup => ({
    cwid: "zz0001",
    hasDisclosures: true,
    scholarName: "Test Scholar One",
    scholarTitle: null,
    deptName: null,
    companyKey: "k",
    entities: ["K"],
    canonicalEntity: null,
    tier: "High",
    attribution: "scholar",
    status: "new",
    feedbackReasons: [],
    nearestDisclosedEntity: null,
    nearestDisclosedScore: null,
    daysOpen: 1,
    evidence: [],
    ...over,
  });

  it("open: High before Medium, then longest open, then company", () => {
    const { open } = splitScholarGroups([
      g({ companyKey: "m", tier: "Medium", daysOpen: 900 }),
      g({ companyKey: "b", daysOpen: 5 }),
      g({ companyKey: "a", daysOpen: 5 }),
      g({ companyKey: "c", daysOpen: 50 }),
    ]);
    expect(open.map((x) => x.companyKey)).toEqual(["c", "a", "b", "m"]);
  });

  it("reviewed keeps acknowledged, dismissed and resolved", () => {
    const { open, reviewed } = splitScholarGroups([
      g({ companyKey: "x", status: "acknowledged" }),
      g({ companyKey: "y", status: "dismissed" }),
      g({ companyKey: "z", status: "resolved" }),
    ]);
    expect(open).toEqual([]);
    expect(reviewed.map((x) => x.status).sort()).toEqual(["acknowledged", "dismissed", "resolved"]);
  });
});
