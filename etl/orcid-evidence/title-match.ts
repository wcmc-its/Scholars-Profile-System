/**
 * The title signal for etl/orcid-evidence: a Cornell employment entry on the
 * ORCID record carries the scholar's own title, or title and department, as
 * Scholars holds them (`scholar.primary_title`, `scholar.primary_department`).
 *
 * Comparison is exact equality after a conservative normalization: accents
 * folded, lowercased, "&" read as "and", punctuation to spaces, whitespace
 * collapsed. Nothing fuzzy: "Professor of Medicine" is not "Professor". For the
 * department only, a leading unit word is dropped from both sides, so
 * "Department of Medicine" is "Medicine" (staging, 2026-12-04: 90 of 2,418
 * Cornell entries matched on title and department without this).
 *
 * Pure; no I/O.
 */
import type { OrcidTitleDetail, OrcidTitleResult } from "@/lib/edit/orcid-queue";

/** A title or department as the comparison reads it. Empty when nothing is left. */
export function normalizeTitleText(v: string | null | undefined): string {
  return (v ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const same = (a: string | null | undefined, b: string | null | undefined) => {
  const x = normalizeTitleText(a);
  return x !== "" && x === normalizeTitleText(b);
};

/** A department without its leading unit word ("Department of", "Division of",
 *  "Dept of", "Section of"), on both sides. Titles never pass through this. */
const unitName = (v: string | null | undefined) =>
  normalizeTitleText(v).replace(/^(the )?(department|dept|division|section) of /, "");

const sameUnit = (a: string | null | undefined, b: string | null | undefined) => {
  const x = unitName(a);
  return x !== "" && x === unitName(b);
};

/** The first of our units (department, division) that one of the entries names, as we
 *  spell it. A Cornell Ithaca unit's college prefix ("CALS Food Science") is not part
 *  of its name. The caller passes the record's Cornell employment entries only. Pure. */
export function unitMatchOf(
  entries: readonly Pick<TitleEntry, "department">[],
  ours: readonly (string | null | undefined)[],
): string | null {
  return (
    ours.find((o) =>
      entries.some((e) => sameUnit(e.department?.trim().replace(/^CALS /, ""), o?.trim().replace(/^CALS /, ""))),
    ) ?? null
  );
}

export type TitleEntry = {
  title?: string | null;
  department?: string | null;
  name?: string | null;
};

/** One entry against ours: `title_dept` needs both on the SAME entry; a
 *  department match without the title is nothing. */
export function titleResultOf(
  entry: Pick<TitleEntry, "title" | "department">,
  ours: { title: string | null; department: string | null },
): OrcidTitleResult | null {
  if (!same(entry.title, ours.title)) return null;
  return sameUnit(entry.department, ours.department) ? "title_dept" : "title";
}

const RANK: Record<OrcidTitleResult, number> = { title_dept: 2, title: 1 };

/** The best of the given entries (the caller passes the record's Cornell
 *  employment entries only) beside ours: a `title_dept` entry, else a `title`
 *  one, else the first that carries a title, else the first with a department.
 *  Null when no entry carries either. */
export function titleDetailOf(
  entries: readonly TitleEntry[],
  ours: { title: string | null; department: string | null },
): OrcidTitleDetail | null {
  const clean = (v: string | null | undefined) => v?.trim() || null;
  const filled = entries.filter((e) => clean(e.title) || clean(e.department));
  if (filled.length === 0) return null;
  const scored = filled.map((e) => ({ e, result: titleResultOf(e, ours) }));
  const rank = (x: (typeof scored)[number]) => (x.result ? RANK[x.result] : 0);
  // Stable sort: among equals the record's own order stands.
  const top = [...scored].sort((x, y) => rank(y) - rank(x))[0]!;
  const best = top.result ? top : (scored.find((x) => clean(x.e.title)) ?? top);
  return {
    orcid: {
      title: clean(best.e.title),
      department: clean(best.e.department),
      organization: clean(best.e.name),
    },
    ours: { title: clean(ours.title), department: clean(ours.department) },
    result: best.result,
  };
}
