/** The logos `lib/mail/template.ts` shows, read from the repo. Apart from it so that file stays client-safe. */
import { readFileSync } from "node:fs";
import path from "node:path";

import type { InlineImage } from "@/lib/edit/mailer";
import { ITS_LOGO_CID } from "@/lib/mail/template";

// ponytail: read from the repo at send time. Fine for the ETL image (full
// source tree). A sender inside the Next server bundle would need these traced
// into the standalone output; import them as modules then.
const ASSET_DIR = path.join(process.cwd(), "lib", "mail", "assets");
const LOGO_FILES: Record<string, string> = { [ITS_LOGO_CID]: "wcm-its-logo.png" };

/** The CID images `html` references, and only those, read from `lib/mail/assets`. */
export function inlineImagesFor(html: string): InlineImage[] {
  return Object.entries(LOGO_FILES)
    .filter(([cid]) => html.includes(`cid:${cid}"`))
    .map(([cid, filename]) => ({ cid, filename, content: readFileSync(path.join(ASSET_DIR, filename)) }));
}
