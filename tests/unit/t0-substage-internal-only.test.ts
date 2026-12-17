/**
 * The T0 substage labels (in vivo, tests a therapy) are INTERNAL ONLY: they say
 * who works in living animals, which Scholars hides from external viewers.
 *
 * Two guards:
 *   1. lib/db.ts leaves the columns out of every Prisma read by default.
 *   2. Only the files listed here may name the fields at all. Adding a file is
 *      a deliberate act: it must be a signed-in console surface (or the ETL),
 *      never a public route, a public export, generated public text, the
 *      profile list API, or a search-index build.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const NAMES = /\b(inVivo|in_vivo|therapeuticIntervention|therapeutic_intervention|substageConfidence|substage_confidence)\b/;
const ALLOWED = new Set([
  "lib/db.ts",
  "etl/dynamodb/translational-stage-mapper.ts",
  "etl/dynamodb/area-signal-mapper.ts",
  "etl/dynamodb/index.ts",
  "etl/translational-portfolio/index.ts",
  "lib/edit/t0-substage.ts",
  // Report 26 (console, signed in): raw SQL, and only when `canSeeT0Substage(session)`.
  "lib/edit/translational-portfolio-activities.ts",
  "lib/edit/translational-portfolio-report.ts",
  // Report 26's scholar page (console, signed in): raw SQL, only when `canSeeT0Substage(session)`.
  "lib/edit/translational-portfolio-scholar.ts",
  // Report 8 (console, signed in): the by-year split, raw SQL, only when the page passes `canSeeT0Substage(session)`; never the workbook.
  "lib/edit/article-count-report.ts",
  // Report 27 (console only): the columns in raw SQL, for a viewer who can see the split.
  "lib/edit/downstream-reach-report.ts",
]);

describe("T0 substage labels stay internal", () => {
  it("are omitted from Prisma reads by default", () => {
    const src = readFileSync(join(ROOT, "lib/db.ts"), "utf8");
    expect(src).toMatch(/inVivo: true,\s+therapeuticIntervention: true,\s+substageConfidence: true/);
    expect(src).toMatch(/publication: SUBSTAGE_OMIT,\s+areaSignalText: SUBSTAGE_OMIT,/);
    expect(src).toContain("translationalPortfolioAuthorPub: { inVivo: true, therapeuticIntervention: true }");
  });

  it("are named only in the allowlisted files", () => {
    const offenders: string[] = [];
    for (const dir of ["app", "components", "lib", "etl", "scripts"]) {
      for (const rel of readdirSync(join(ROOT, dir), { recursive: true }) as string[]) {
        const path = `${dir}/${rel}`;
        if (!/\.(ts|tsx|mjs)$/.test(path) || path.startsWith("lib/generated/")) continue;
        if (ALLOWED.has(path)) continue;
        if (NAMES.test(readFileSync(join(ROOT, path), "utf8"))) offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });
});
