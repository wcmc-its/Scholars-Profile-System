/**
 * Lays out a funder's own text for reading. It is saved almost without line breaks, so paragraphs
 * and lists are rebuilt from its punctuation. Its words are never changed.
 */
export type TextBlock = { type: "p" | "h"; text: string } | { type: "ul" | "ol"; items: string[] };

/** A period that doesn't end a sentence. */
const ABBREVIATION =
  /(?:\b(?:e\.g|i\.e|etc|vs|Dr|Drs|Mr|Ms|Mrs|St|No|Nos|Inc|Ltd|Co|Corp|approx|max|Ph\.D|M\.D|U\.S|et al|Sec|Fig)|\b[A-Z])\.$/;
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”",
  ndash: "–", mdash: "—", bull: "•",
};

const tidy = (s: string) =>
  s
    .replace(/&#(\d{1,6});/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/^Other Eligible Applicants(?=[A-Z])/, "$&: ")
    .replace(/((?:[a-z]{2}|\d{4}|\))[.:;])(?=[A-Z][a-z])/g, "$1 ")
    .replace(/;(?=[A-Z])/g, "; ");

function sentences(s: string): string[] {
  const out: string[] = [];
  for (const part of s.split(/(?<=[.!?]["”)]?)\s+(?=["“(]?[A-Z])/)) {
    if (out.length > 0 && ABBREVIATION.test(out[out.length - 1])) out[out.length - 1] += ` ${part}`;
    else out.push(part);
  }
  return out;
}

/** About three sentences each, with no stub at the end. */
function paragraphs(s: string): TextBlock[] {
  const out: string[] = [];
  for (const x of sentences(s)) {
    if (out.length > 0 && (out[out.length - 1].length < 280 || x.length < 60)) out[out.length - 1] += ` ${x}`;
    else out.push(x);
  }
  if (out.length > 1 && out[out.length - 1].length < 110) out.push(out.splice(-2).join(" "));
  return out.filter(Boolean).map((text) => ({ type: "p", text }));
}

const items = (s: string) => s.split(";").map((i) => i.trim()).filter(Boolean);

function blocksOf(s: string): TextBlock[] {
  // "(1) ... (2) ...": every number in order, or it is not a list.
  const numbers = [...s.matchAll(/(?<=^|\s)\((\d)\)\s/g)];
  if (numbers.length >= 2 && numbers.every((m, i) => Number(m[1]) === i + 1)) {
    const all = numbers.map((m, i) => s.slice(m.index, numbers[i + 1]?.index).trim());
    const [last, ...after] = sentences(all[all.length - 1]);
    return [
      ...paragraphs(s.slice(0, numbers[0].index).trim()),
      { type: "ol", items: [...all.slice(0, -1), last] },
      ...paragraphs(after.join(" ")),
    ];
  }
  // "...the following: -One -Two -Three"
  const dashes = s.split(/\s[-•*]\s?(?=[A-Z])/);
  if (dashes.length >= 4) return [...paragraphs(dashes[0]), { type: "ul", items: dashes.slice(1) }];
  // "...the following: a; b; c; d", to the end, or to the end of the sentence.
  const colon = s.lastIndexOf(":");
  if (colon > 0 && /^\s[^;]*(?:;[^;]*){3}/.test(s.slice(colon + 1)) && !s.slice(0, colon).includes(";"))
    return [...paragraphs(s.slice(0, colon + 1)), { type: "ul", items: items(s.slice(colon + 1)) }];
  const list = s.match(/^([^;:]*:)\s((?:[^;.]+;){3,}[^;.]*\.)(.*)$/s);
  if (list) return [...paragraphs(list[1]), { type: "ul", items: items(list[2]) }, ...blocksOf(list[3].trim())];
  return paragraphs(s);
}

/** `title` and `sponsor` are left out when the text only repeats them at its start. */
export function layOutFunderText(raw: string, title = "", sponsor = ""): TextBlock[] {
  let s = tidy(raw).trim();
  for (const lead of [title, sponsor])
    if (lead && s.startsWith(`${lead}. `) && s.length > lead.length + 2) s = s.slice(lead.length + 2).trim();
  const out: TextBlock[] = [];
  for (const block of s.split(/\n\s*\n/)) {
    const award = block.match(/^Award:\s*([\s\S]+)/);
    if (award) out.push({ type: "h", text: "Award" });
    const lines = (award ? award[1] : block).split("\n").map((l) => l.trim()).filter(Boolean);
    let list: string[] | null = null;
    for (const line of lines.flatMap((l) => l.split(" | "))) {
      // Grants.gov ends with its standard list of organizations, after a "|".
      const orgs = items(line);
      if (orgs.length >= 4 && orgs.every((o) => o.length < 160) && !/[.:] [A-Z]/.test(line.replace(/U\.S\. /g, ""))) {
        out.push({ type: "ul", items: orgs });
      } else if (list && line.length < 400) {
        list.push(line);
      } else {
        list = null;
        out.push(...blocksOf(line));
        if (lines.length > 2 && line.endsWith(":")) out.push({ type: "ul", items: (list = []) });
      }
    }
  }
  return out.filter((b) => !("items" in b) || b.items.length > 0);
}
