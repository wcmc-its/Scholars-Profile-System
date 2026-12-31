/** `etl/orcid-candidates/student-names`: which nameless students get a name. Invented people only. */
import { describe, expect, it, vi } from "vitest";

const { query, findMany, updateMany } = vi.hoisted(() => ({
  query: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn((a: unknown) => a),
}));
vi.mock("@/lib/db", () => ({
  db: { write: { studentPhdProgram: { findMany, updateMany }, $transaction: async (x: unknown[]) => x } },
}));
vi.mock("@/lib/sources/reciterdb", () => ({
  withReciterConnection: (fn: (c: unknown) => Promise<void>) => fn({ query }),
}));

import { fillStudentNames, namesToFill } from "@/etl/orcid-candidates/student-names";

describe("namesToFill", () => {
  it("matches the CWID in any case, needs a surname, and allows no first name", () => {
    const identity = [
      { cwid: "ZZA1001", givenName: " Mira ", surname: "Solberg" },
      { cwid: "zza1002", givenName: "Tobias", surname: " " },
      { cwid: "zza1003", givenName: null, surname: "Everhart" },
    ];
    expect(namesToFill(["zza1001", "zza1002", "zza1003", "zza1004"].map((cwid) => ({ cwid })), identity)).toEqual([
      { cwid: "zza1001", firstName: "Mira", lastName: "Solberg" },
      { cwid: "zza1003", firstName: null, lastName: "Everhart" },
    ]);
  });
});

describe("fillStudentNames", () => {
  it("writes only rows that still have no name", async () => {
    findMany.mockResolvedValueOnce([{ cwid: "zza1001" }]);
    query.mockResolvedValueOnce([{ cwid: "zza1001", givenName: "Mira", surname: "Solberg" }]);
    expect(await fillStudentNames()).toBe(1);
    expect(findMany.mock.calls[0]![0]).toMatchObject({ where: { lastName: null } });
    expect(updateMany).toHaveBeenCalledWith({
      where: { cwid: "zza1001", lastName: null },
      data: { firstName: "Mira", lastName: "Solberg" },
    });
  });

  it("does not open ReCiterDB when nobody is missing a name", async () => {
    findMany.mockResolvedValueOnce([]);
    query.mockClear();
    expect(await fillStudentNames()).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });
});
