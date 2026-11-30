import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Content formatting for rendered overview HTML — the marks the overview
 * editor's toolbar can actually produce (bold, italics, lists, links).
 *
 * #2579 — every surface that renders this HTML used to carry its own idea of
 * the intent. The public profile spelled these utilities out; both /edit
 * surfaces wrote `prose prose-sm` instead, which styles nothing here: the
 * project is on Tailwind v4, `app/globals.css` has no
 * `@plugin "@tailwindcss/typography"`, the package isn't installed, and no
 * `.prose` rule exists in any stylesheet. So an inserted link rendered as
 * plain text while composing AND in the read-only preview, and only became
 * visible once published — leaving an editor no way to spot a stray or missing
 * link short of reading the HTML, which they can't do.
 *
 * Keep this as ONE constant so the composing, preview and published views
 * can't drift apart again. Layout and chrome (padding, borders, min-height,
 * base text colour) stay local to each surface; only the content marks are
 * shared, so adopting it on the profile is a no-op there.
 */
export const OVERVIEW_HTML_CLASS =
  "[&_a]:text-[var(--color-accent-slate)] [&_a]:underline [&_a]:underline-offset-4 " +
  "[&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_p:last-child]:mb-0 " +
  "[&_strong]:font-semibold [&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:mb-1";

/**
 * Strip VIVO serializer artifacts from an HTML string before rendering.
 *
 * VIVO's Turtle exporter double-escapes Windows line endings, storing \\r\\n
 * in the .nq file. A bug in the vivo-overview ETL decoder processes \r/\n
 * escapes before \\, leaving orphaned backslashes (0x5C) in the database.
 * This function removes both the legacy dirty data and any literal \\r\\n
 * sequences that a corrected re-import would produce.
 */
export function sanitizeVIVOHtml(html: string): string {
  return html
    .replace(/\\(?=[\r\n])/g, "")     // legacy: orphaned \ before actual CR/LF
    .replace(/\\r\\n|\\r|\\n/g, "\n"); // literal \r\n text from double-escaping
}

/**
 * Convert an HTML string (potentially from VIVO or PubMed) to plain text
 * suitable for excerpts, search snippets, and CSV cells. Strips tags,
 * collapses whitespace, decodes the handful of HTML entities that appear
 * in VIVO data.
 *
 * PubMed inline whitelist tags (`<i>`, `<em>`, `<b>`, `<strong>`,
 * `<sup>`, `<sub>`, plus `<u>` and the search-highlight `<mark>`) are
 * stripped with NO replacement so chemical
 * formulas like `H<sub>2</sub>O` stay readable as `H2O` rather than
 * breaking into `H 2 O`. All other tags collapse to a single space so
 * adjacent block content doesn't run together.
 *
 * Pass `Number.POSITIVE_INFINITY` as `maxLength` to disable the
 * 200-char excerpt truncation (CSV exports want the full string).
 */
export function htmlToPlainText(html: string, maxLength = 200): string {
  // Strip markup FIRST, while real tags still use literal < >. Decoding
  // entities first turned escaped comparators — routine in clinical titles,
  // "aged &lt;18 … improvement &gt;10%" — into bare < / > that the tag-strip
  // regex then consumed as one giant fake tag, deleting the text between them.
  // Decoded entities are data, never markup, so they decode after the strip.
  // Repeat until stable: one pass can reassemble a tag from nested pieces
  // (`<<i>iframe>` → `<iframe>`), so a single pass is not a complete strip.
  let stripped = sanitizeVIVOHtml(html);
  let prev: string;
  do {
    prev = stripped;
    stripped = stripped
      // Inline markup → no replacement (preserve `H2O`). `<mark>` (search
      // highlight pills) and `<u>` are inline too: a space there would make
      // `(<mark>BRCA1</mark>)` read as `( BRCA1 )` in the aria-label.
      .replace(/<\/?(?:i|em|b|strong|sup|sub|mark|u)\b[^>]*>/gi, "")
      // Everything else (block tags, unknown markup) → single space. Only a
      // TAG-SHAPED `<` (followed by a letter, `/` or `!`) starts markup, so a
      // bare comparator — "aged <18 years and >65" — survives intact.
      // `[^<>]` so an orphan "<word" never swallows text up to a later tag.
      .replace(/<\/?[a-z!][^<>]*>/gi, " ");
  } while (stripped !== prev);
  const plain = stripped
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, hex: string) => codePointOr(parseInt(hex, 16), m))
    .replace(/&#(\d{1,7});/g, (m, dec: string) => codePointOr(parseInt(dec, 10), m))
    .replace(/&(?!amp;)[a-z]+;/g, " ") // catch remaining named entities
    // `&amp;` LAST, so an escaped entity (`&amp;lt;`) decodes once, to `&lt;`.
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) return plain;
  return plain.slice(0, maxLength).replace(/\s+\S*$/, "") + "…";
}

function codePointOr(cp: number, fallback: string): string {
  return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
    ? String.fromCodePoint(cp)
    : fallback;
}

/**
 * Whitelist-strip PubMed-style inline HTML for safe rendering. Use for any
 * user-visible PubMed string — title, journal, abstract.
 *
 * PubMed strings commonly carry inline markup for italicized Latin/foreign
 * terms (`<i>Primum Non Nocere:</i>`), gene/protein names (`<i>BRCA1</i>`),
 * and chemical formulae (`H<sub>2</sub>O`, `CO<sup>2</sup>`). Honor those
 * but strip anything else — no attributes, no scripts, no other tags. The
 * tag set is intentionally narrow because PubMed never emits anything else.
 *
 * Whitelisted tags are normalized to their bare form so attributes never
 * leak through (`<i class="foo">x</i>` → `<i>x</i>`). Any tag outside the
 * whitelist — including the orphaned closer of an attributed tag — is
 * removed entirely.
 *
 * Every other `<` left after that pass is escaped to `&lt;`. One pass cannot
 * be trusted on its own: removing a tag splices its neighbours together, so
 * `<<x>script>` would come out as a live `<script>`. A stray comparator
 * (`p < 0.05`) renders the same escaped or not.
 */
export function sanitizePubmedHtml(input: string): string {
  return input
    .replace(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi, (_, slash, raw) => {
      const name = (raw as string).toLowerCase();
      if (/^(?:i|em|b|strong|sup|sub)$/.test(name)) {
        return slash ? `</${name}>` : `<${name}>`;
      }
      return "";
    })
    .replace(/<(?!\/?(?:i|em|b|strong|sup|sub)>)/gi, "&lt;");
}

/** @deprecated Renamed to {@link sanitizePubmedHtml} — kept for back-compat. */
export const sanitizePubTitle = sanitizePubmedHtml;

/** First and last name's initials ("Augustine M.K. Choi" is AC); a trailing
 *  generational suffix is not a last name. */
export function initials(name: string): string {
  // "Jane Doe, MD": a degree after the comma is not a last name.
  const parts = name.split(",")[0].split(/\s+/).filter((p) => p && !/^(jr|sr|ii|iii|iv)\.?$/i.test(p));
  return [parts[0], parts.length > 1 ? parts[parts.length - 1] : undefined]
    .map((p) => p?.[0] ?? "")
    .join("")
    .toUpperCase();
}

/** Split `items` into `n` consecutive columns, longest first. */
export function chunkColumns<T>(items: T[], n: number): T[][] {
  const size = Math.ceil(items.length / Math.max(1, n));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
