/**
 * The reports' person type default (`lib/edit/person-filter.ts`): no `type` in
 * the URL is full-time faculty, `type=any` (or the filter form's empty `type=`
 * marker) is every person type, and a list is itself. `parsePersonFilter`
 * itself is unchanged: the rosters and reports 7, 9 and 11 read the URL as it is.
 * The exception: a unit selection of centers alone opens on every person type
 * (a center's population is its members), `defaultPersonTypes`.
 */
import { describe, expect, it } from "vitest";

import {
  appendPersonTypes,
  DEFAULT_PERSON_TYPES,
  defaultPersonTypes,
  isDefaultPersonTypes,
  parsePersonFilter,
  parseReportPersonFilter,
  PERSON_TYPE_ANY,
  PERSON_TYPE_SENT,
  reportPersonTypes,
} from "@/lib/edit/person-filter";

const sp = (qs: string) => new URLSearchParams(qs);

describe("reportPersonTypes", () => {
  it("no `type` is full-time faculty, whatever else the URL holds", () => {
    expect(DEFAULT_PERSON_TYPES).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp(""))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp("unit=dept:N1&from=2020"))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes({})).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes({ unit: "dept:N1" })).toEqual(["full_time_faculty"]);
  });

  it("`type=any` is every person type, alone or beside others", () => {
    expect(PERSON_TYPE_ANY).toBe("any");
    expect(reportPersonTypes(sp("type=any"))).toEqual([]);
    expect(reportPersonTypes(sp("type=postdoc&type=any"))).toEqual([]);
    expect(reportPersonTypes({ type: "any" })).toEqual([]);
  });

  it("the form's empty marker: a submitted group with no box ticked is every type, never the default", () => {
    expect(PERSON_TYPE_SENT).toBe("");
    expect(reportPersonTypes(sp("type="))).toEqual([]);
    expect(reportPersonTypes({ type: "" })).toEqual([]);
    // Beside ticked boxes the marker is dropped.
    expect(reportPersonTypes(sp("type=&type=postdoc&type=fellow"))).toEqual(["postdoc", "fellow"]);
    expect(reportPersonTypes({ type: ["", "postdoc"] })).toEqual(["postdoc"]);
  });

  it("parseReportPersonFilter changes the types alone; parsePersonFilter still reads no `type` as none", () => {
    // A mixed selection (a department beside a center) keeps full-time faculty.
    const qs = "unit=dept:N1&unit=center:C7&list=AbCdEf123456";
    expect(parsePersonFilter(sp(qs)).types).toEqual([]);
    expect(parseReportPersonFilter(sp(qs))).toEqual({ ...parsePersonFilter(sp(qs)), types: ["full_time_faculty"] });
    expect(parsePersonFilter(sp("type=any")).types).toEqual(["any"]);
  });
});

describe("appendPersonTypes / isDefaultPersonTypes", () => {
  const written = (types: string[]) => {
    const q = sp("");
    appendPersonTypes(q, types);
    return q.toString();
  };

  it("always writes `type`, so the URL round-trips: every type is type=any", () => {
    expect(written([])).toBe("type=any");
    expect(written(["full_time_faculty"])).toBe("type=full_time_faculty");
    expect(written(["postdoc", "fellow"])).toBe("type=postdoc&type=fellow");
    for (const types of [[], ["full_time_faculty"], ["postdoc", "fellow"]]) {
      expect(reportPersonTypes(sp(written(types)))).toEqual(types);
    }
  });

  it("the default is exactly full-time faculty", () => {
    for (const units of [[], ["dept:N1"]]) {
      expect(isDefaultPersonTypes(["full_time_faculty"], units)).toBe(true);
      expect(isDefaultPersonTypes([], units)).toBe(false);
      expect(isDefaultPersonTypes(["postdoc"], units)).toBe(false);
      expect(isDefaultPersonTypes(["full_time_faculty", "postdoc"], units)).toBe(false);
    }
  });
});

describe("centers alone open on every person type", () => {
  it("defaultPersonTypes: every type for centers only; full-time faculty for no unit, a department, a division, an institution or a mix", () => {
    expect(defaultPersonTypes(["center:C7"])).toEqual([]);
    expect(defaultPersonTypes(["center:C7", "center:C8"])).toEqual([]);
    for (const units of [[], ["dept:N1"], ["div:D5"], ["inst:Q1"], ["dept:N1", "center:C7"], ["center:C7", "inst:Q1"], ["center:"], ["bogus"]]) {
      expect(defaultPersonTypes(units), units.join()).toEqual(["full_time_faculty"]);
    }
  });

  it("reportPersonTypes reads the URL's units; an explicit `type` wins either way", () => {
    expect(reportPersonTypes(sp("unit=center:C7"))).toEqual([]);
    expect(reportPersonTypes({ unit: ["center:C7", "center:C8"] })).toEqual([]);
    expect(parseReportPersonFilter(sp("unit=center:C7")).types).toEqual([]);
    expect(reportPersonTypes(sp("unit=dept:N1"))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp("unit=div:D5"))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp("unit=center:C7&unit=dept:N1"))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp("unit=center:C7&type=full_time_faculty"))).toEqual(["full_time_faculty"]);
    expect(reportPersonTypes(sp("unit=center:C7&type=postdoc"))).toEqual(["postdoc"]);
    expect(reportPersonTypes(sp("unit=dept:N1&type=any"))).toEqual([]);
    // A report that holds institutions apart passes its own unit selection.
    expect(reportPersonTypes(sp("unit=center:C7&unit=inst:Q1"), ["center:C7"])).toEqual([]);
  });

  it("isDefaultPersonTypes gives the same answer: for centers alone the default is every type, and full-time faculty is a choice", () => {
    expect(isDefaultPersonTypes([], ["center:C7"])).toBe(true);
    expect(isDefaultPersonTypes(["full_time_faculty"], ["center:C7"])).toBe(false);
    expect(isDefaultPersonTypes(["full_time_faculty"], ["center:C7", "dept:N1"])).toBe(true);
    expect(isDefaultPersonTypes([], ["center:C7", "dept:N1"])).toBe(false);
    // What a URL with no `type` parses to is always the default for its units.
    for (const qs of ["", "unit=center:C7", "unit=dept:N1", "unit=center:C7&unit=div:D5"]) {
      const f = parseReportPersonFilter(sp(qs));
      expect(isDefaultPersonTypes(f.types, f.unitValues), qs).toBe(true);
    }
  });
});
