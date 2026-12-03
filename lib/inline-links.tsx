import type { ReactNode } from "react";

/** `[label](https://…)` inside a plain-text unit description (e.g. an
 *  institute's partner institutions). https only; anything else stays text. */
const LINK = /\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;

/** The description with each link reduced to its label: for meta tags,
 *  JSON-LD, and cards that are themselves links. */
export function stripInlineLinks(text: string): string {
  return text.replace(LINK, "$1");
}

/** The description with each link rendered as an outbound anchor. */
export function renderInlineLinks(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    out.push(text.slice(last, m.index));
    out.push(
      <a key={m.index} href={m[2]} className="underline underline-offset-2 hover:text-foreground">
        {m[1]}
      </a>,
    );
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}
