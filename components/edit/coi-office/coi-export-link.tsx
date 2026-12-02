/**
 * "Export to Excel" on a `/edit/coi` tab: the tab under its current filters
 * as an `.xlsx` (`app/edit/coi/export/route.ts`). The page passes `href` only
 * to viewers who pass the export gate (`canExportCoiTab`); with `null` this
 * renders nothing. A plain server component, a plain download link.
 */
export function CoiExportLink({ href }: { href: string | null }) {
  if (!href) return null;
  return (
    <div className="mb-3 flex justify-end">
      <a
        href={href}
        className="text-apollo-slate text-sm hover:underline"
        data-testid="coi-xlsx-export-link"
      >
        Export to Excel
      </a>
    </div>
  );
}
