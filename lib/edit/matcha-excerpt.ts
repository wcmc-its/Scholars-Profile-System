/**
 * The one-line excerpt under a saved Matcha request. CLIENT-SAFE (the panel bundles this file);
 * never import `@/lib/db` or anything server-only here.
 */

/** A mail header pasted along with the message, or the divider a forward puts above them. */
const MAIL_HEADER = /^(?:subject|from|to|sent|date|cc)\s*:/i;
const FORWARD_DIVIDER = /^(?:-{2,}.*-{2,}|begin forwarded message:?)$/i;
const GREETING = /^(?:hi|hello|hey|dear|greetings|good (?:morning|afternoon|evening|day))\b/i;
/** A greeting with no trailing comma still counts when it is this short ("Hello everyone"). */
const SHORT_GREETING_CHARS = 30;

/**
 * The first line of the request's body: blank lines, leading mail headers and one leading
 * greeting are skipped, so the excerpt is not "Subject: ..." or "Hi team,". A paste that is
 * nothing but those falls back to its first non-empty line.
 */
export function requestExcerpt(description: string): string {
  const lines = description
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let i = 0;
  while (i < lines.length && (MAIL_HEADER.test(lines[i]) || FORWARD_DIVIDER.test(lines[i]))) i++;
  if (
    i < lines.length &&
    GREETING.test(lines[i]) &&
    (lines[i].endsWith(",") || lines[i].length <= SHORT_GREETING_CHARS)
  ) {
    i++;
  }
  return lines[i] ?? lines[0] ?? "";
}
