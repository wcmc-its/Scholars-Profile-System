import type { RoleCategory } from "@/lib/eligibility";

/** One person on a publication or grant card, as `AuthorChipRow` renders it. */
export type AuthorChip = {
  name: string;
  cwid?: string | null;
  slug?: string | null;
  identityImageEndpoint?: string | null;
  isFirst: boolean;
  isLast: boolean;
  /** #536 — when the author is a hidden identity class (doctoral student), the
   *  chip renders the name as plain text rather than a profile link, and the
   *  navigating PersonPopover is downgraded to a static role tooltip. Omitted /
   *  null is treated as publicly displayed (isPubliclyDisplayed fail-open). */
  roleCategory?: RoleCategory | string | null;
  /** #2074 — GRANT surfaces only: this person's raw `Grant.role` on the award the
   *  chip belongs to (`PI` / `Co-PI` / `Co-I` / …). Publication chips never set
   *  it. Render through `grantRoleTitle` (lib/funding-roles.ts), never by
   *  hand — a chip whose role is unknown must not be described as a PI. Carried
   *  PER CHIP rather than per card because a card may show several investigators
   *  holding DIFFERENT roles once cards group by project (#2066). */
  grantRole?: string | null;
};
