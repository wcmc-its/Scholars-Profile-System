/** US patent document ids and the stored patent details. */

export type PatentKind = "grant" | "application" | "reissue" | "design" | "other";

/** What the patent tables say about a citing patent document. */
export type PatentDetails = {
  kind: PatentKind;
  /** "YYYY-MM-DD". A pre-grant publication has no grant date, a grant no publication date. */
  grantDate: string | null;
  publicationDate: string | null;
  filingDate: string | null;
  /** The invention this document belongs to; also the row's `dedup_key`. */
  familyKey: string;
  /** Applications in the whole family, cited or not. */
  familySize: number;
  /** Names as printed, in the patent's order. Often empty for a pre-grant publication. */
  assignees: string[];
  inventors: Array<{ first: string; last: string }>;
  /** Release date of the patent tables the fields came from. */
  metadataRelease: string;
  /** Set when the tables had no row for the document; the title is then its number. */
  metadataMissing?: true;
};

export type PatentId = {
  kind: PatentKind;
  /** The patent tables' key: "90000001", "RE90001", "D900001", "H9001", or an eleven-digit publication number. */
  number: string;
  /** "US90000001B2": the number as public patent pages write it. */
  display: string;
};

/**
 * Read a dataset id ("us-90000001-b2"). Null for anything that is not a US
 * patent document number we can key on; the caller skips and logs those.
 *
 * The dataset writes a pre-grant publication with ten digits (year, then a
 * six-digit serial) where USPTO's number has eleven: a zero goes back after
 * the year. Two dataset ids can be one patent (a reissue under kinds `e` and
 * `e1`), and statutory invention registrations turn up zero-padded, so
 * `number` drops the kind code and any padding.
 */
export function parsePatentId(id: string): PatentId | null {
  const m = /^us-(\D*)(\d+)-([a-z]\d?)$/.exec(id);
  if (!m) return null;
  const [, prefix, digits, code] = m;
  const bare = String(Number(digits));
  const shown = (n: string) => `US${prefix.toUpperCase()}${n}${code.toUpperCase()}`;
  if (prefix === "") {
    if (digits.length === 10) {
      const number = `${digits.slice(0, 4)}0${digits.slice(4)}`;
      return { kind: "application", number, display: shown(number) };
    }
    if (digits.length === 11) return { kind: "application", number: digits, display: shown(digits) };
    if (["a", "b1", "b2"].includes(code)) return { kind: "grant", number: bare, display: shown(digits) };
    return null;
  }
  const kind = ({ re: "reissue", d: "design", h: "other", pp: "other" } as const)[prefix];
  return kind ? { kind, number: `${prefix.toUpperCase()}${bare}`, display: shown(digits) } : null;
}
