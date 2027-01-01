/** Downloads the viewer's matches with their reasons. The server decides whose: the page's filters
 *  don't change the file, and its About sheet says so. */
import { Button } from "@/components/ui/button";

export const DownloadMatches = () => (
  <Button asChild variant="outline" size="sm">
    <a href="/api/edit/funding-insights/export" download title="Every match with a reason, whatever the filters">
      Download matches
    </a>
  </Button>
);
