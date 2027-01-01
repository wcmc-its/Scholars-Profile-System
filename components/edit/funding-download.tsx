/** The two downloads on Funding Opportunities. */
import { Button } from "@/components/ui/button";

/** Every answer on the matches, for superusers. The route checks again. */
export const DownloadAnswers = () => (
  <Button asChild variant="outline" size="sm">
    <a href="/api/edit/funding-insights/feedback/export" download title="What unit administrators and leaders answered, one row each">
      Download answers
    </a>
  </Button>
);

/** Downloads the viewer's matches with their reasons. The server decides whose: the page's filters
 *  don't change the file, and its About sheet says so. */
export const DownloadMatches = () => (
  <Button asChild variant="outline" size="sm">
    <a href="/api/edit/funding-insights/export" download title="Every match with a reason, whatever the filters">
      Download matches
    </a>
  </Button>
);
