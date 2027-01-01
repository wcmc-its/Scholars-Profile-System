/**
 * Render sample ORCID invitation emails to files for review. Sends nothing.
 *
 *   npx tsx scripts/render-orcid-email.ts [outDir]     (default: ./orcid-email-samples)
 *
 * Per sample: `.html` (open in a browser), `.txt` (the plain-text part) and
 * `.eml` (the exact raw message; open it in Outlook or Apple Mail).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { buildRawMessage } from "@/lib/edit/mailer";
import { orcidInviteEmail, type OrcidInvite } from "@/lib/mail/orcid-invite";
import { inlineImagesFor } from "@/lib/mail/images";
import { renderHtml, renderText } from "@/lib/mail/template";

const base = {
  displayName: "Dr. Jane Example",
  connectUrl: "https://scholars.weill.cornell.edu/edit?attr=identifiers-profiles",
  profileUrl: "https://scholars.weill.cornell.edu/jane-example",
  optOutUrl: "https://scholars.weill.cornell.edu/api/orcid-campaign/optout?c=SAMPLE&t=SAMPLE",
};
// 0000-0002-1825-0097 is ORCID's own documentation example iD.
const samples: Record<string, OrcidInvite> = {
  "confirm-invite": { ...base, orcid: "0000-0002-1825-0097", kind: "invite" },
  "connect-invite": { ...base, orcid: null, kind: "invite" },
  "suggested-invite": { ...base, orcid: null, suggestedOrcid: "0000-0001-5109-3700", kind: "invite" },
  "confirm-new-arrival": { ...base, orcid: "0000-0002-1825-0097", kind: "invite", newArrival: true },
  "confirm-reminder": { ...base, orcid: "0000-0002-1825-0097", kind: "reminder" },
  "connect-no-profile": { ...base, orcid: null, kind: "invite", profileUrl: undefined },
};

const outDir = path.resolve(process.argv[2] ?? "orcid-email-samples");
mkdirSync(outDir, { recursive: true });
for (const [name, invite] of Object.entries(samples)) {
  const { subject, content } = orcidInviteEmail(invite);
  const html = renderHtml(content);
  const text = renderText(content);
  const raw = buildRawMessage(
    { to: "jane.example@med.cornell.edu", subject, text, html, inlineImages: inlineImagesFor(html), fromName: "WCM Scholars" },
    "no-reply@scholars-mail.weill.cornell.edu",
  );
  // Browser preview: a browser cannot resolve `cid:`, so inline the logos as data URIs here only.
  const preview = inlineImagesFor(html).reduce(
    (h, i) => h.replaceAll(`cid:${i.cid}"`, `data:image/png;base64,${i.content.toString("base64")}"`),
    html,
  );
  writeFileSync(path.join(outDir, `${name}.html`), preview);
  writeFileSync(path.join(outDir, `${name}.txt`), `Subject: ${subject}\n\n${text}`);
  writeFileSync(path.join(outDir, `${name}.eml`), raw);
  console.log(`${name}: ${subject} (${raw.length} bytes)`);
}
console.log(`\nWrote ${Object.keys(samples).length} samples to ${outDir}`);
