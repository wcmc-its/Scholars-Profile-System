/**
 * The download button of a `/edit/coi` tab, in the reports' style
 * (`ReportDownload`): the tab under its current filters as an `.xlsx`
 * (`app/edit/coi/export/route.ts`), or the Scholars roster as a `.csv`. The
 * page passes `href` only to viewers who pass the export gate; with `null`
 * this renders nothing. A plain server component, a plain download link.
 */
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";

export function CoiExportLink({
  href,
  format = "xlsx",
  testId = "coi-xlsx-export-link",
}: {
  href: string | null;
  format?: "xlsx" | "csv";
  testId?: string;
}) {
  if (!href) return null;
  return (
    <Button asChild variant="apollo">
      <a href={href} data-testid={testId}>
        <Download className="size-4" aria-hidden />
        Download .{format}
      </a>
    </Button>
  );
}
