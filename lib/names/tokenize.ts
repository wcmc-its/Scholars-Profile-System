/** Folded name and text tokens, with their place in the original text. */

/**
 * Fold a name fragment to lowercase ASCII letters/digits: NFKD-decompose,
 * drop combining marks (é→e, ñ→n), lowercase, strip anything else. Diacritic-
 * safe and symmetric — the scholar name and the article text both pass through
 * it, so "José" in prose matches a "José" scholar. (Mojibake — already-corrupt
 * bytes — will not fold and simply won't match; that is an upstream data bug,
 * not something a fold can repair.)
 */
export function foldToken(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritical marks
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Split arbitrary text into folded, non-empty tokens. Keeps accented letters
 *  attached to their word (so "José" tokenizes whole, then folds to "jose"). */
export function tokenize(text: string): string[] {
  return text
    .split(/[^0-9A-Za-zÀ-ɏ]+/)
    .map(foldToken)
    .filter((t) => t.length > 0);
}

/** One folded token from `tokenizeWithSpans`, plus its `[start, end)` character
 *  offset in the ORIGINAL (unfolded) string — the raw-text address a folded
 *  token-stream match needs to be sliced back out of `text` (#2578 follow-up
 *  context snippets). `tokenizeWithSpans(text).map((t) => t.token)` is always
 *  equal to `tokenize(text)`; this is the same split, just offset-tracking. */
export type SpannedToken = { token: string; start: number; end: number };

/** Same folding as tokenize(), but each token keeps its character span in
 *  `text` so a token-stream match can be mapped back to raw text. */
export function tokenizeWithSpans(text: string): SpannedToken[] {
  const out: SpannedToken[] = [];
  for (const m of text.matchAll(/[0-9A-Za-zÀ-ɏ]+/g)) {
    const token = foldToken(m[0]);
    if (token) out.push({ token, start: m.index, end: m.index + m[0].length });
  }
  return out;
}
