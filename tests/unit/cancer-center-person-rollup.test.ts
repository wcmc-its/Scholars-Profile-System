/**
 * Data-integrity guard over the three curated CSVs behind the person disease
 * codes, plus the hardcoded `DISEASE_LABELS` (nothing else ties them together).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseCsv } from "@/lib/csv";
import { diseaseLabel } from "@/lib/cancer-center-disease-labels";
import {
  assertRollupCoversTopics,
  type RollupRow,
} from "@/scripts/cancer-center-disease-assignments";

const read = (f: string) => parseCsv(readFileSync(path.join(process.cwd(), "docs", f), "utf8"));
const ruleset = read("cancer-taxonomy-ruleset.csv");
const rollup = read("cancer-center-person-rollup.csv") as unknown as RollupRow[];
const specialty = read("cancer-center-specialty-map.csv");

// Every cancer-site category in NIH's RCDC table, spelled as NIH spells it
// (report.nih.gov/funding/categorical-spending, published 2026-06-23).
const RCDC_CANCER_SITES = new Set([
  "Brain Cancer", "Breast Cancer", "Cervical Cancer", "Childhood Leukemia", "Colorectal Cancer",
  "Esophageal Cancer", "Hodgkin's Disease", "Liver Cancer", "Lung Cancer", "Lymphoma", "Neuroblastoma",
  "Ovarian Cancer", "Pancreatic Cancer", "Pediatric Cancer", "Prostate Cancer", "Skin Cancer",
  "Stomach Cancer", "Testicular Cancer", "Uterine Cancer", "Vaginal Cancer",
]);

describe("person rollup CSVs", () => {
  it("every ruleset topic has a rollup row", () => {
    const buckets = new Set(rollup.map((r) => r.article_bucket));
    const topics = new Set(ruleset.map((r) => r.topic).filter(Boolean));
    expect([...topics].filter((t) => !buckets.has(t))).toEqual([]);
  });

  it("every person_code's display_label matches DISEASE_LABELS", () => {
    for (const r of rollup.filter((x) => x.person_code)) expect(diseaseLabel(r.person_code)).toBe(r.display_label);
  });

  it("the retired gynecologic bucket and GYN code are gone from the CSVs", () => {
    expect(ruleset.some((r) => r.topic === "gynecologic")).toBe(false);
    expect(rollup.some((r) => r.article_bucket === "gynecologic" || r.person_code === "GYN")).toBe(false);
    expect(specialty.some((r) => r.disease_code === "GYN")).toBe(false);
  });

  it("crosswalk RCDC values are real RCDC cancer-site category names", () => {
    const used = read("cancer-center-person-rollup.csv").flatMap((r) => (r.rcdc_categories ?? "").split("; ").filter(Boolean));
    expect(used.filter((c) => !RCDC_CANCER_SITES.has(c))).toEqual([]);
  });

  it("every coded row carries both crosswalk columns", () => {
    const missing = read("cancer-center-person-rollup.csv").filter(
      (r) => r.person_code && (r.rcdc_categories === undefined || r.registry_sites === undefined),
    );
    expect(missing).toEqual([]);
  });

  it("the specialty map points only at rollup codes", () => {
    const codes = new Set(rollup.map((r) => r.person_code).filter(Boolean));
    expect(specialty.filter((r) => !codes.has(r.disease_code))).toEqual([]);
  });
});

describe("assertRollupCoversTopics", () => {
  const rows: RollupRow[] = [
    { article_bucket: "breast", person_code: "BREAST", display_label: "Breast Cancer", note: "" },
    { article_bucket: "cc-biology", person_code: "", display_label: "", note: "" },
  ];
  it("passes for mapped and explicitly empty buckets", () => {
    expect(() => assertRollupCoversTopics(new Map([["D1", ["breast", "cc-biology"]], ["D2", []]]), rows)).not.toThrow();
  });
  it("throws on a topic with no rollup row (the stale-taxonomy window)", () => {
    expect(() => assertRollupCoversTopics(new Map([["D1", ["gynecologic"]]]), rows)).toThrow(/gynecologic/);
  });
});
