export type FilterChip = {
  group: string;
  value: string;
  /** The URL without this filter; null → a chip with no remove button
   *  (e.g. the year range, which always has a value). */
  removeHref: string | null;
  /** A CWID shown after the value, in monospace. */
  mono?: string;
};
