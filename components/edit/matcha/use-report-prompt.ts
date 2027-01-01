"use client";

/** The printable report: who it covers, and the prompt shown first when some of them have no brief.
 *  The prompt's dialog and its wording stay in the panel. */
import { useEffect, useMemo, useState } from "react";

import { briefAngle, type BriefWire } from "@/lib/edit/matcha-brief-types";

/** Matcha Phase 4 — the printable report's selection cap. The page enforces it too
 *  (`MATCHA_REPORT_CAP`, the scholar-export policy cap); this copy keeps the URL honest. */
const REPORT_MAX = 50;

/** The report page for `cwids` on this search. Opened in a new tab; printed by the browser. */
export function reportHref(submissionId: string, cwids: readonly string[]): string {
  return (
    `/edit/matcha/report?submissionId=${encodeURIComponent(submissionId)}` +
    `&cwids=${cwids.map(encodeURIComponent).join(",")}`
  );
}

/** The missing-brief prompt's state: who the report covers, who lacks a brief, and how far the
 *  "Draft N briefs, then open report" run has got. */
export type ReportPrompt = {
  cwids: string[];
  /** No brief, or a brief drafted before partnership angles (empty `briefAngle`). */
  missing: string[];
  /** How many of `missing` HAVE a brief, one that predates partnership angles. */
  outdated: number;
  /** "shortlisted" when the ticked rows are the selection, else "selected". */
  noun: string;
  phase: "ask" | "drafting" | "done";
  /** The tab could not be opened after drafting (popup blocker): offer a link instead. */
  blocked: boolean;
};

export function useReportPrompt({
  submissionId,
  briefsOn,
  wantsAngle,
  eligibleRows,
  shortlistRows,
  briefMap,
  briefDrafting,
  briefFailed,
  briefCanEdit,
  enqueueBriefs,
}: {
  submissionId: string | null;
  briefsOn: boolean;
  /** The purpose's briefs carry a partnership angle, so one without it counts as missing. */
  wantsAngle: boolean;
  /** The current view, and its ticked rows, both in rank order. */
  eligibleRows: readonly { c: { cwid: string } }[];
  shortlistRows: readonly { c: { cwid: string } }[];
  briefMap: ReadonlyMap<string, BriefWire>;
  briefDrafting: ReadonlySet<string>;
  briefFailed: ReadonlySet<string>;
  briefCanEdit: boolean;
  enqueueBriefs: (cwids: readonly string[]) => void;
}) {
  // Matcha Phase 4 — the missing-brief prompt in front of "Report (PDF)". Null = closed.
  const [reportPrompt, setReportPrompt] = useState<ReportPrompt | null>(null);

  /** Who "Report (PDF)" covers: the shortlist when anything is ticked (briefed or not — the
   *  prompt below says who lacks one), else every PI in the current view that HAS a brief.
   *  Capped at `REPORT_MAX`, in the view's rank order. */
  /** Every PI in the current view that has a brief: the report with nothing ticked, and the
   *  revised Export menu's "everyone with a brief" whatever is ticked. */
  const briefedReportCwids = useMemo(
    () =>
      briefsOn
        ? eligibleRows
            .filter(({ c }) => briefMap.has(c.cwid))
            .slice(0, REPORT_MAX)
            .map(({ c }) => c.cwid)
        : [],
    [briefsOn, eligibleRows, briefMap],
  );
  const reportCwids = useMemo(() => {
    if (!briefsOn) return [];
    return shortlistRows.length > 0
      ? shortlistRows.slice(0, REPORT_MAX).map(({ c }) => c.cwid)
      : briefedReportCwids;
  }, [briefsOn, shortlistRows, briefedReportCwids]);

  /** "Report (PDF)": straight to the new tab when every selected PI has a brief (synchronously,
   *  inside the click, so no popup blocker objects); otherwise the in-page prompt first. */
  function openReport(everyoneBriefed = false) {
    const cwids = everyoneBriefed ? briefedReportCwids : reportCwids;
    if (!submissionId || cwids.length === 0) return;
    // A brief drafted before partnership angles counts as missing: drafting it again (POST always
    // redrafts) adds the angle. A brief whose draft found no laboratory angle (`NO_LAB_ANGLE`) is
    // current: redrafting it would not add one.
    const missing = cwids.filter((c) => {
      const b = briefMap.get(c);
      return !b || (wantsAngle && !briefAngle(b));
    });
    if (missing.length === 0) {
      window.open(reportHref(submissionId, cwids), "_blank", "noopener");
      return;
    }
    setReportPrompt({
      cwids,
      missing,
      outdated: missing.filter((c) => briefMap.has(c)).length,
      noun: !everyoneBriefed && shortlistRows.length > 0 ? "shortlisted" : "selected",
      phase: "ask",
      blocked: false,
    });
  }

  /** "Open report without them": still a click, so the tab opens synchronously. */
  function openReportAnyway() {
    if (!submissionId || !reportPrompt) return;
    window.open(reportHref(submissionId, reportPrompt.cwids), "_blank", "noopener");
    setReportPrompt(null);
  }

  /** "Draft N briefs, then open report": the SAME queue as the toolbar (one POST per PI,
   *  `BRIEF_CONCURRENCY` in flight), for the missing PIs only. */
  function draftThenReport() {
    if (!reportPrompt || !briefCanEdit) return;
    enqueueBriefs(reportPrompt.missing);
    setReportPrompt({ ...reportPrompt, phase: "drafting" });
  }

  /** Missing PIs whose draft has landed (brief) or failed. An outdated brief is already in the
   *  map, so for it only leaving the drafting set counts (enqueueing adds it there at once). */
  const reportSettled = reportPrompt
    ? reportPrompt.missing.filter(
        (c) => !briefDrafting.has(c) && (briefMap.has(c) || briefFailed.has(c)),
      )
    : [];
  const reportFailed = reportPrompt ? reportSettled.filter((c) => briefFailed.has(c)) : [];

  // Every missing PI settled ⇒ open the report. This runs after an async wait, so a popup blocker
  // may refuse the tab: then the prompt stays up with an "Open report" link (a click) instead. A
  // failed PI is listed and still included, records only.
  useEffect(() => {
    if (!reportPrompt || reportPrompt.phase !== "drafting" || !submissionId) return;
    if (reportSettled.length < reportPrompt.missing.length) return;
    const tab = window.open(reportHref(submissionId, reportPrompt.cwids), "_blank");
    if (tab) tab.opener = null;
    if (tab && reportFailed.length === 0) setReportPrompt(null);
    else setReportPrompt({ ...reportPrompt, phase: "done", blocked: !tab });
  }, [reportPrompt, reportSettled.length, reportFailed.length, submissionId]);

  return {
    reportPrompt,
    setReportPrompt,
    briefedReportCwids,
    reportCwids,
    reportSettled,
    reportFailed,
    openReport,
    openReportAnyway,
    draftThenReport,
  };
}
