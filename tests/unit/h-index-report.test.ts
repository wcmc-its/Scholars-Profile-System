/**
 * Report 28 (h-index) — params (report 8's person type default, `type=any`,
 * the search), the bare-URL unit default, the SQL scope (active, non-deleted,
 * the who-filter, nulls last), the row mapping and the workbook's two sheets,
 * and the h5-index: the SQL's window rule, modelled step for step, agrees with
 * the Bibliometrics tab's `h5IndexOf` on an invented fixture (boundary dates,
 * no add date, no year, no citations, ties). Invented data only.
 */
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/edit/report-audience", () => ({
  canRunEveryoneReports: async () => true,
  EVERYONE_AUDIENCE: "Everyone with a console role",
  EVERYONE_RULE: "everyone rule",
}));

const h = vi.hoisted(() => ({ queryRaw: vi.fn(), units: vi.fn(), list: vi.fn() }));

vi.mock("@/lib/db", () => ({ db: { read: { $queryRaw: h.queryRaw } } }));
vi.mock("@/lib/edit/manageable-units", () => ({ loadManageableUnits: h.units }));
vi.mock("@/lib/edit/cwid-list", () => ({ loadCwidList: h.list }));

import { h5IndexOf, hIndexOf } from "@/lib/edit/bibliometrics";
import {
  buildHIndexWorkbook,
  h5CutoffDate,
  describeHIndexCriteria,
  hIndexQueryString,
  loadHIndexRows,
  parseHIndexParams,
  resolveHIndexParams,
} from "@/lib/edit/h-index-report";

const ADMIN = { cwid: "zzz9001", isSuperuser: false, isCommsSteward: false };
const NO_UNITS = { departments: [], divisions: [], centers: [], institutions: [] };

beforeEach(() => {
  h.queryRaw.mockReset();
  h.units.mockReset().mockResolvedValue(NO_UNITS);
  h.list.mockReset();
});

describe("parseHIndexParams", () => {
  it("no `type` is full-time faculty; `type=any` every type; q is trimmed", () => {
    expect(parseHIndexParams(new URLSearchParams()).types).toEqual(["full_time_faculty"]);
    expect(parseHIndexParams(new URLSearchParams("type=any")).types).toEqual([]);
    const p = parseHIndexParams(new URLSearchParams("unit=dept:D1&list=abcdef12&q=%20doe%20"));
    expect(p).toMatchObject({ units: ["dept:D1"], list: "abcdef12", q: "doe" });
  });

  it("round-trips through the query string", () => {
    const p = parseHIndexParams(new URLSearchParams("type=any&unit=center:C1&q=x"));
    expect(parseHIndexParams(new URLSearchParams(hIndexQueryString(p)))).toEqual(p);
  });
});

describe("resolveHIndexParams", () => {
  it("a bare URL opens on the viewer's units; a submitted one does not", async () => {
    h.units.mockResolvedValue({ ...NO_UNITS, departments: [{ code: "D1" }] });
    const bare = new URLSearchParams();
    const r = await resolveHIndexParams(parseHIndexParams(bare), bare, ADMIN);
    expect(r).toMatchObject({ defaulted: true, params: { units: ["dept:D1"], types: ["full_time_faculty"] } });
    const sent = new URLSearchParams("f=1");
    expect((await resolveHIndexParams(parseHIndexParams(sent), sent, ADMIN)).params.units).toEqual([]);
  });

  it("resolves a CWID list", async () => {
    h.list.mockResolvedValue({ id: "abcdef12", found: true, cwids: ["aaa1001"], unmatched: [] });
    const sp = new URLSearchParams("list=abcdef12");
    const { params } = await resolveHIndexParams(parseHIndexParams(sp), sp, ADMIN);
    expect(params.listData?.cwids).toEqual(["aaa1001"]);
  });
});

describe("loadHIndexRows", () => {
  it("scopes to active, non-deleted scholars with the who-filter, nulls last, and maps rows", async () => {
    h.queryRaw.mockResolvedValue([
      { cwid: "aaa1001", preferred_name: "Ada Example", primary_title: "Professor", primary_department: "Medicine", h_index: BigInt(42), h5_index: "7" },
      { cwid: "bbb2002", preferred_name: "Ben Sample", primary_title: null, primary_department: null, h_index: null, h5_index: null },
    ]);
    const p = { ...parseHIndexParams(new URLSearchParams("unit=dept:D1&q=ex")) };
    const rows = await loadHIndexRows(p, new Date("2026-12-07T15:00:00Z"));
    expect(rows).toEqual([
      { cwid: "aaa1001", name: "Ada Example", title: "Professor", department: "Medicine", hIndex: 42, h5Index: 7 },
      { cwid: "bbb2002", name: "Ben Sample", title: null, department: null, hIndex: 0, h5Index: 0 },
    ]);
    const [strings, ...values] = h.queryRaw.mock.calls[0];
    const sql = (strings as string[]).join("?");
    expect(sql).toContain("s.deleted_at IS NULL AND s.status = 'active'");
    expect(sql).toContain("COALESCE(k.h_index, h.h_all, 0) AS h_index");
    expect(sql).toContain("ORDER BY COALESCE(k.h_index, h.h_all, 0) DESC, k.preferred_name");
    expect(sql).toContain("ROW_NUMBER() OVER (PARTITION BY cwid ORDER BY c DESC) AS rn");
    expect(sql).toContain("ROW_NUMBER() OVER (PARTITION BY cwid, w ORDER BY c DESC) AS rnw");
    expect(sql).toContain("SUM(w = 1 AND c >= rnw) AS h5_index");
    expect(sql).toContain("SUM(c >= rn)");
    expect(sql).toContain("pa.is_confirmed = 1");
    expect(sql).toContain("COALESCE(p.date_added_to_entrez, MAKEDATE(NULLIF(p.year, 0), 1)) >");
    const text = JSON.stringify(values);
    expect(text).toContain("dept_code");
    expect(text).toContain("%ex%");
    expect(values).toContain("2021-12-07");
  });

  it("a list that did not resolve matches nobody", async () => {
    h.queryRaw.mockResolvedValue([]);
    await loadHIndexRows({ ...parseHIndexParams(new URLSearchParams("list=abcdef12")), listData: null });
    expect(JSON.stringify(h.queryRaw.mock.calls[0].slice(1))).toContain("1 = 0");
  });
});

describe("workbook", () => {
  it("has the h-index sheet and a Criteria sheet with the who-filter and the note", async () => {
    const p = parseHIndexParams(new URLSearchParams("unit=dept:D1"));
    const rows = [{ cwid: "aaa1001", name: "Ada Example", title: "Professor", department: "Medicine", hIndex: 42, h5Index: 7 }];
    const at = new Date("2026-12-07T00:00:00Z");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildHIndexWorkbook(p, rows, at, new Map([["dept:D1", "Medicine"]]))) as never);
    const sheet = wb.getWorksheet("h-index")!;
    expect(sheet.getRow(1).values).toEqual([undefined, "Name", "CWID", "Primary title", "Department", "h-index", "h5-index"]);
    expect(sheet.getRow(2).values).toEqual([undefined, "Ada Example", "aaa1001", "Professor", "Medicine", 42, 7]);
    const criteria = Object.fromEntries(describeHIndexCriteria(p, at, new Map([["dept:D1", "Medicine"]])));
    expect(criteria["Department / division / center / institution"]).toBe("Medicine");
    expect(criteria["CWID list"]).toBe("None");
    expect(criteria.Note).toMatch(/NIH iCite/);
    expect(criteria["h5-index"]).toMatch(/last five years.*NIH iCite/);
    expect(wb.getWorksheet("Criteria")).toBeTruthy();
  });
});

describe("h5-index: the SQL's rule agrees with the Bibliometrics tab's h5IndexOf", () => {
  type Pub = { citedByCount: number | null; dateAddedToEntrez: Date | null; year: number | null };
  const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

  /** `loadHIndexRows`' CTEs, one step each: the window predicate
   *  (`COALESCE(date_added_to_entrez, MAKEDATE(NULLIF(year, 0), 1)) > cutoff`,
   *  a DATE against a date string), `ROW_NUMBER()` by citations high to low
   *  (`COALESCE(cited_by_count, 0)`), then `SUM(c >= rn)`. */
  function sqlH5(pubs: readonly Pub[], now: Date): number {
    const cutoff = h5CutoffDate(now);
    const added = (p: Pub) =>
      p.dateAddedToEntrez ? p.dateAddedToEntrez.toISOString().slice(0, 10) : p.year ? `${String(p.year).padStart(4, "0")}-01-01` : null;
    return pubs
      .filter((p) => {
        const a = added(p);
        return a !== null && a > cutoff;
      })
      .map((p) => p.citedByCount ?? 0)
      .sort((a, b) => b - a)
      .map((c, i) => ({ c, rn: i + 1 }))
      .filter(({ c, rn }) => c >= rn).length;
  }

  const FIXTURE: Pub[] = [
    { citedByCount: 50, dateAddedToEntrez: d("2025-03-01"), year: 2025 },
    { citedByCount: 9, dateAddedToEntrez: d("2024-06-30"), year: 2024 },
    { citedByCount: 4, dateAddedToEntrez: d("2023-01-15"), year: 2022 },
    { citedByCount: 4, dateAddedToEntrez: d("2022-11-02"), year: 2022 },
    { citedByCount: 3, dateAddedToEntrez: null, year: 2023 },
    { citedByCount: null, dateAddedToEntrez: d("2024-01-01"), year: 2024 },
    { citedByCount: 2, dateAddedToEntrez: d("2021-12-07"), year: 2021 },
    { citedByCount: 8, dateAddedToEntrez: d("2021-12-08"), year: 2021 },
    { citedByCount: 99, dateAddedToEntrez: d("2019-05-05"), year: 2019 },
    { citedByCount: 70, dateAddedToEntrez: null, year: null },
    { citedByCount: 70, dateAddedToEntrez: null, year: 0 },
    { citedByCount: 6, dateAddedToEntrez: null, year: 2021 },
  ];

  it.each([
    "2026-12-07T15:00:00Z",
    "2026-12-07T00:00:00Z",
    "2026-12-08T00:00:01Z",
    "2027-01-01T00:00:00Z",
    "2028-02-29T12:00:00Z",
  ])("now = %s", (iso) => {
    const now = new Date(iso);
    for (let n = 0; n <= FIXTURE.length; n++) {
      const pubs = FIXTURE.slice(0, n);
      expect(sqlH5(pubs, now)).toBe(h5IndexOf(pubs, now));
    }
    expect(h5IndexOf(FIXTURE, now)).toBeGreaterThan(0);
  });

  it("the boundary: a paper added exactly five years ago is out, the next day in", () => {
    const now = new Date("2026-12-07T15:00:00Z");
    expect(h5CutoffDate(now)).toBe("2021-12-07");
    const on = [{ citedByCount: 5, dateAddedToEntrez: d("2021-12-07"), year: 2021 }];
    const after = [{ citedByCount: 5, dateAddedToEntrez: d("2021-12-08"), year: 2021 }];
    expect([sqlH5(on, now), h5IndexOf(on, now)]).toEqual([0, 0]);
    expect([sqlH5(after, now), h5IndexOf(after, now)]).toEqual([1, 1]);
  });
});

describe("fallback h-index: the SQL's SUM(c >= rn) over every confirmed paper agrees with hIndexOf", () => {
  const sqlH = (cites: readonly (number | null)[]) =>
    cites
      .map((c) => c ?? 0)
      .sort((a, b) => b - a)
      .filter((c, i) => c >= i + 1).length;
  it.each([[[]], [[0]], [[1]], [[5, 5, 5]], [[10, 8, 5, 4, 3]], [[25, 8, 5, 3, 3, null, 2]], [[100, 1, 1, 1]], [[3, 3, 3, 3, 3]]])(
    "%j",
    (cites) => {
      expect(sqlH(cites)).toBe(hIndexOf(cites.map((c) => c ?? 0)));
    },
  );
});
