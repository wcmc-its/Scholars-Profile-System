/**
 * The write path of the 2026-11-29 citing-document rules, and the ETL's wiring
 * to the classifier:
 *   - `applyReclassified` (etl/policy-citations/store.ts) retypes, nulls the
 *     issuing body of a row moved off `authority`, and deletes an excluded
 *     document's links before the document, only once nothing links to it;
 *   - the backfill `reclassify` writes nothing in its default dry run, and
 *     with `apply` writes the plan and recomputes the rollups; it leaves
 *     National Academies meeting records to the ETL's own prune;
 *   - pass 1's pure steps (`newPubmedDoc`, `pubmedRetype`) follow the
 *     classifier, and index.ts calls them, never the type-only level;
 *   - report 27 still labels an AHRQ evidence review "AHRQ".
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const calls: Array<[string, unknown]> = [];
  const rec =
    (name: string, result: (arg: unknown) => unknown = () => ({ count: 0 })) =>
    vi.fn(async (arg: unknown) => {
      calls.push([name, arg]);
      return result(arg);
    });
  return {
    calls,
    rec,
    stored: {
      pubmed: [] as unknown[],
      bookshelf: [] as unknown[],
      clinical: [] as Array<{ id: number; source: string; externalId: string; title: string; level: string; issuingBody: null }>,
    },
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    write: {
      citingDocument: {
        findMany: vi.fn(
          async (q: { where: { source: "pubmed" | "bookshelf"; level?: unknown; id?: { gt: number } }; take?: number }) =>
            q.where.level === "clinical"
              ? h.stored.clinical.filter((d) => d.id > q.where.id!.gt).slice(0, q.take)
              : h.stored[q.where.source],
        ),
        updateMany: h.rec("citingDocument.updateMany", (a) => ({
          count: (a as { where: { id: { in: number[] } } }).where.id.in.length,
        })),
        deleteMany: h.rec("citingDocument.deleteMany", (a) => ({
          count: (a as { where: { id: { in: number[] } } }).where.id.in.length,
        })),
      },
      publicationCitingDocument: {
        // The dry run's reach query; the rollup's authority read finds none.
        findMany: vi.fn(async (q: { where: { citingDocument?: unknown } }) =>
          q.where.citingDocument ? [] : [{ pmid: "100" }, { pmid: "101" }],
        ),
        deleteMany: h.rec("publicationCitingDocument.deleteMany", () => ({ count: 3 })),
        createMany: h.rec("publicationCitingDocument.createMany"),
        updateMany: h.rec("publicationCitingDocument.updateMany"),
      },
      publication: {
        findMany: vi.fn(async () => []),
        updateMany: h.rec("publication.updateMany"),
      },
      $executeRaw: h.rec("$executeRaw", () => 0),
      $transaction: vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops)),
    },
  },
}));

// Guideline 1, 2 and 5; 2 and 7 are consensus statements.
vi.mock("@/etl/policy-citations/ncbi", () => ({
  harvestPmids: vi.fn(async (term: string) =>
    term.startsWith("Practice Guideline")
      ? new Set([1, 2, 5])
      : term.startsWith("Consensus")
        ? new Set([2, 7])
        : new Set(),
  ),
}));

import { applyReclassified, reclassify } from "@/etl/policy-citations/store";
import { newPubmedDoc, pubmedRetype, type PubmedTypes } from "@/etl/policy-citations/shape";
import { citingSource } from "@/lib/edit/downstream-reach-report";

const writes = () => h.calls.filter(([name]) => !name.endsWith("findMany"));

beforeEach(() => {
  h.calls.length = 0;
  h.stored.pubmed = [
    { id: 11, source: "pubmed", externalId: "1", title: "Invented Topic: proceedings of a workshop", level: "guideline", issuingBody: null },
    { id: 12, source: "pubmed", externalId: "2", title: "Expert recommendations on example disease", level: "guideline", issuingBody: null },
    { id: 13, source: "pubmed", externalId: "3", title: "Clinical practice guideline for example disease", level: "guideline", issuingBody: null },
  ];
  h.stored.bookshelf = [
    { id: 21, source: "bookshelf", externalId: "NBK1", title: "Invented Therapy: A Systematic Review", level: "authority", issuingBody: "AHRQ" },
    { id: 22, source: "bookshelf", externalId: "NBK2", title: "WHO guidelines on example infection", level: "authority", issuingBody: "WHO" },
    { id: 23, source: "bookshelf", externalId: "NBK3", title: "Invented Topic: Proceedings of a Workshop", level: "authority", issuingBody: "National Academies" },
  ];
  // etl:clinical-citations' rows: a guideline that is workshop proceedings and a
  // consensus reporting guideline go; the same workshop title with no ranked
  // type (a clinical study), and a clinical row typed a guideline (pass 1's to
  // retype), stay.
  h.stored.clinical = [
    { id: 31, source: "pubmed", externalId: "5", title: "Invented Topic: summary of a workshop", level: "clinical", issuingBody: null },
    { id: 32, source: "pubmed", externalId: "6", title: "Invented Topic: summary of a workshop", level: "clinical", issuingBody: null },
    { id: 33, source: "pubmed", externalId: "8", title: "Clinical practice guideline for example disease", level: "clinical", issuingBody: null },
    { id: 34, source: "pubmed", externalId: "7", title: "CONSORT 2030 statement for invented trials", level: "clinical", issuingBody: null },
  ];
});

describe("applyReclassified", () => {
  it("retypes, nulls the issuer off authority, and deletes links before an unlinked document", async () => {
    const r = await applyReclassified([
      { id: 1, externalId: "1", title: "a", from: "guideline", to: "consensus", rule: "guideline-and-consensus" },
      { id: 2, externalId: "NBK2", title: "b", from: "authority", to: "review", rule: "ahrq-review" },
      { id: 3, externalId: "3", title: "c", from: "guideline", to: null, rule: "workshop" },
    ]);
    expect(writes()).toEqual([
      ["citingDocument.updateMany", { where: { id: { in: [1] } }, data: { level: "consensus", issuingBody: null } }],
      ["citingDocument.updateMany", { where: { id: { in: [2] } }, data: { level: "review", issuingBody: null } }],
      ["publicationCitingDocument.deleteMany", { where: { citingDocumentId: { in: [3] } } }],
      ["citingDocument.deleteMany", { where: { id: { in: [3] }, publications: { none: {} } } }],
    ]);
    expect(r).toEqual({ retyped: 2, removed: 1, linksRemoved: 3 });
  });

  it("writes nothing for no changes", async () => {
    expect(await applyReclassified([])).toEqual({ retyped: 0, removed: 0, linksRemoved: 0 });
    expect(writes()).toEqual([]);
  });
});

describe("reclassify (the backfill)", () => {
  it("writes nothing in its dry run, and reports each rule with its titles", async () => {
    const lines: string[] = [];
    const { changes, pruned, clinical } = await reclassify({ apply: false, sample: 10, log: (l) => lines.push(l) });
    expect(writes()).toEqual([]);
    expect(changes.map((c) => [c.id, c.to, c.rule])).toEqual([
      [11, null, "workshop"],
      [12, "consensus", "guideline-and-consensus"],
      [21, "review", "ahrq-review"],
    ]);
    // The Academies' meeting record is the weekly prune's: reported apart, not in the totals.
    expect(pruned.map((c) => [c.id, c.rule])).toEqual([[23, "meeting-record"]]);
    expect(clinical.map((c) => [c.id, c.from, c.to, c.rule])).toEqual([
      [31, "clinical", null, "workshop"],
      [34, "clinical", null, "reporting"],
    ]);
    const out = lines.join("\n");
    expect(out).toContain("bookshelf: 3 documents at a ranked level, 1 to change.");
    expect(out).toContain("(not this script's) meeting-record: 1 National Academies meeting records");
    expect(out).not.toContain("== meeting-record");
    expect(out).toContain("clinical: 4 clinical articles stored, 2 to remove.");
    expect(out).toContain("== clinical workshop: 1 documents, 2 links, 2 papers");
    expect(out).toContain("== clinical reporting: 1 documents, 2 links, 2 papers");
    expect(out).toContain("[7] CONSORT 2030 statement for invented trials");
    expect(out).toContain("5 documents to change;");
    expect(out).toContain("== workshop: 1 documents, 2 links, 2 papers");
    expect(out).toContain("guideline -> removed: 1");
    expect(out).toContain("[NBK1] Invented Therapy: A Systematic Review");
    expect(out).toContain("Dry run: nothing written.");
  });

  it("with apply, writes the plan and recomputes the rollups", async () => {
    await reclassify({ apply: true, sample: 0, log: () => {} });
    const names = writes().map(([n]) => n);
    expect(names).toContain("citingDocument.deleteMany");
    expect(names).toContain("publicationCitingDocument.deleteMany");
    expect(names.indexOf("$executeRaw")).toBeGreaterThan(names.lastIndexOf("citingDocument.deleteMany"));
    // The meeting record (id 23) is never the backfill's to delete.
    const deleted = h.calls
      .filter(([n]) => n.endsWith("deleteMany"))
      .flatMap(([, a]) => {
        const w = (a as { where: { id?: { in: number[] }; citingDocumentId?: { in: number[] } } }).where;
        return w.id?.in ?? w.citingDocumentId?.in ?? [];
      });
    expect(deleted).toContain(11);
    expect(deleted).not.toContain(23);
    // The excluded clinical rows go, links first; the others stay.
    expect(deleted).toEqual(expect.arrayContaining([31, 34]));
    expect(deleted).not.toContain(32);
    expect(deleted).not.toContain(33);
    const linkDelete = names.indexOf("publicationCitingDocument.deleteMany");
    expect(linkDelete).toBeLessThan(names.indexOf("citingDocument.deleteMany"));
  });

  it("reads every clinical row, a page at a time", async () => {
    h.stored.clinical = Array.from({ length: 20_001 }, (_, i) => ({
      id: 1000 + i,
      source: "pubmed",
      externalId: String(100_000 + i),
      title: "Invented Topic: summary of a workshop",
      level: "clinical",
      issuingBody: null,
    }));
    h.stored.clinical[20_000].externalId = "5";
    const lines: string[] = [];
    const { clinical } = await reclassify({ apply: false, sample: 0, log: (l) => lines.push(l) });
    expect(lines).toContain("clinical: 20001 clinical articles stored, 1 to remove.");
    expect(clinical.map((c) => c.id)).toEqual([21_000]);
    expect(writes()).toEqual([]);
  });
});

describe("pass 1 goes through the classifier", () => {
  const T = (t: Partial<PubmedTypes>): PubmedTypes => ({ guideline: false, consensus: false, review: false, ...t });

  it("newPubmedDoc stores the classifier's level, and nothing the rules exclude", () => {
    const doc = (title: string, t: Partial<PubmedTypes>) => newPubmedDoc(1, { title, pubdate: "2030" }, T(t));
    expect(doc("Guideline on example disease", { guideline: true, consensus: true })?.level).toBe("consensus");
    expect(doc("Guideline on example disease", { guideline: true })?.level).toBe("guideline");
    expect(doc("Example topic: proceedings of a workshop", { guideline: true })).toBeNull();
    expect(doc("CONSORT 2030 statement for invented trials", { guideline: true })).toBeNull();
    expect(doc("An ordinary cohort study", {})).toBeNull();
  });

  it("pubmedRetype moves by the rules but never removes, nor moves down", () => {
    const g = { level: "guideline", title: "Guideline on example disease" };
    expect(pubmedRetype(g, T({ guideline: true, consensus: true }))).toBe("consensus");
    expect(pubmedRetype(g, T({ guideline: true }))).toBeNull();
    expect(pubmedRetype({ level: "clinical", title: g.title }, T({ review: true }))).toBe("review");
    expect(pubmedRetype({ level: "clinical", title: "X: proceedings of a workshop" }, T({ guideline: true }))).toBeNull();
    expect(pubmedRetype({ level: "guideline", title: "X: proceedings of a workshop" }, T({ guideline: true }))).toBeNull();
    expect(pubmedRetype(g, T({}))).toBeNull();
  });

  it("index.ts stores and retypes through those steps, and removes by a rule only the meeting records", () => {
    const src = readFileSync(path.resolve(__dirname, "../../etl/policy-citations/index.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).toMatch(/newPubmedDoc\(p, /);
    expect(src).toMatch(/pubmedRetype\(stored, /);
    expect(src).toMatch(/bookshelfDoc\(record\)/);
    expect(src).toMatch(/levelOf\.get\(citingPmid\) \?/);
    expect(src).not.toMatch(/retypedLevel\(/);
    expect(src).not.toMatch(/applyReclassified|reclassifyStored|reclassify\(/);
    // #3676's prune runs every time, before the rollup, on `isMeetingRecord`.
    expect(src).toMatch(/isMeetingRecord\("National Academies", d\.title\)/);
    expect(src).toMatch(/await pruneMeetingRecords\(\);\s*await rollup\(\);/);
  });
});

describe("report 27 source label", () => {
  it("names AHRQ for an AHRQ review, which has no issuing body", () => {
    const row = { issuing_body: null, journal_abbrev: null, journal: null };
    expect(citingSource({ ...row, publisher: "Rockville (MD): Agency for Healthcare Research and Quality (US); 2030." })).toBe("AHRQ");
    expect(citingSource({ ...row, publisher: "Somewhere: An Unlisted Press; 2030." })).toBe("Somewhere: An Unlisted Press; 2030.");
    expect(citingSource({ ...row, issuing_body: "WHO", publisher: "x" })).toBe("WHO");
    expect(citingSource({ ...row, journal_abbrev: "J Ex", journal: "Journal of Examples" })).toBe("J Ex");
    expect(citingSource(row)).toBeNull();
  });
});
