/**
 * Every `AuditAction` (lib/edit/audit.ts) must be in BOTH `action` ENUM lists
 * of scripts/sql/audit-log.sql: the CREATE TABLE and the ALTER TABLE … MODIFY
 * COLUMN that brings an existing table up to date. An action that is only in
 * the TypeScript union passes typecheck and every mocked test, and then MySQL
 * refuses each write with error 1265 and the whole transaction rolls back.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const actionsInTypeScript = (): string[] => {
  const src = readFileSync("lib/edit/audit.ts", "utf8");
  const start = src.indexOf("export type AuditAction =");
  const end = src.indexOf("export type AuditEntityType", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  // Comments first: they quote other actions and field names.
  const body = src.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  return [...body.matchAll(/\|\s*"([a-z0-9_]+)"/g)].map((m) => m[1]!);
};

const actionEnumsInSql = (): string[][] =>
  [...readFileSync("scripts/sql/audit-log.sql", "utf8").matchAll(/ENUM\('[^)]*\)/g)]
    .map((m) => m[0])
    .filter((e) => e.includes("'field_override'"))
    .map((e) => [...e.matchAll(/'([^']+)'/g)].map((m) => m[1]!));

describe("audit actions are registered in every SQL enum", () => {
  it("finds the union and the two action lists", () => {
    expect(actionsInTypeScript()).toContain("field_override");
    expect(actionsInTypeScript()).toContain("orcid_librarian_queue_add");
    expect(actionEnumsInSql()).toHaveLength(2);
  });

  it("every AuditAction is in the CREATE TABLE list and in the ALTER TABLE list", () => {
    const actions = actionsInTypeScript();
    for (const list of actionEnumsInSql())
      expect(actions.filter((a) => !list.includes(a))).toEqual([]);
  });

  it("the two SQL lists are the same list, so a fresh table and an altered one agree", () => {
    const [create, alter] = actionEnumsInSql();
    expect(alter).toEqual(create);
  });

  it("new actions go last: the unit administrator's flag follows the look-up's queue add", () => {
    for (const list of actionEnumsInSql())
      expect(list.slice(-3)).toEqual([
        "orcid_librarian_recheck",
        "orcid_librarian_queue_add",
        "orcid_unit_admin_flag",
      ]);
  });
});
