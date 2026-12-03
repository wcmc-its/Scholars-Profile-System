"use client";

/**
 * Report 14's client islands: "Send to review" on an award row, and the
 * department table's CSV (aggregates only, no names), shown in the report
 * header.
 */
import { useState } from "react";
import { Download } from "lucide-react";

import { postRequeue } from "@/components/edit/grant-attribution-shared";
import { Button } from "@/components/ui/button";

export function RequeueButton({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  if (state === "done")
    return <span className="text-muted-foreground text-[13px]">In To review</span>;
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={state === "busy"}
        onClick={async () => {
          setState("busy");
          setError(null);
          const r = await postRequeue(id);
          if (r.ok) setState("done");
          else {
            setState("idle");
            setError(r.message);
          }
        }}
        className="text-apollo-slate rounded-md px-2 py-1 text-[13px] whitespace-nowrap"
      >
        Send to review
      </button>
      {error ? (
        <span role="alert" className="text-destructive max-w-[220px] text-right text-xs">
          {error}
        </span>
      ) : null}
    </span>
  );
}

const cell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** The header's download (`ReportRender.aside`): the same button and note
 *  line as `ReportDownload`, but the file is built here from `rows` (the
 *  server's department roll-up), so it is a button, not a link. */
export function DownloadCsvButton({
  filename,
  rows,
  note,
}: {
  filename: string;
  rows: ReadonlyArray<ReadonlyArray<string | number>>;
  note?: string;
}) {
  return (
    <>
      <Button
        type="button"
        variant="apollo"
        data-testid="grant-attribution-download"
        onClick={() => {
          const csv = rows.map((r) => r.map(cell).join(",")).join("\n");
          const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
        }}
      >
        <Download className="size-4" aria-hidden />
        Download .csv
      </Button>
      {note && (
        <p className="text-muted-foreground m-0 text-[13px]" data-testid="grant-attribution-download-note">
          {note}
        </p>
      )}
    </>
  );
}
