/** What Opus is asked for one person and every live grant. Marks mean the same as in the roster
 *  read (etl/grant-roster-read/prompt.ts), because both land in one table. */
import { createHash } from "node:crypto";

import { WCM_RULE } from "@/lib/grant-match/eligibility";

export const HEAD = `You advise people at a US medical school on funding. Below is a numbered list of open funding opportunities, one line each, then one person's record.

Mark every opportunity that fits this person, however many or few there are. Each one missed is a missed chance to apply; each weak match wastes their time.
3 = the opportunity matches work this person does now: its subject AND its kind of work (laboratory, clinical, population, data, care delivery, education)
2 = same field and a realistic stretch; a good adviser would mention it
Leave out everything else, including opportunities that share only a broad area with their work (both are cancer, both are brain research).
- Read the whole list. Good matches are spread through it.
- 3 also needs a research record in this area: papers they led, or grants or trials they lead. When the subject fits but the record there is thin, or their part was only as a co-author or statistician, mark 2.
- Leave out opportunities whose own words rule this person out (career stage, degree, kind of position). If it doesn't say, keep them.
- ${WCM_RULE}

# Opportunities
`;

export type ListedGrant = { id: string; title: string; sponsor: string; about: string; who: string };

/** Numbered from 1, in an order that mixes funders and is the same all through a run. */
export function grantList(grants: ListedGrant[]): { ids: string[]; text: string } {
  const key = (id: string) => createHash("sha256").update(id).digest("hex");
  const sorted = [...grants].sort((a, b) => (key(a.id) < key(b.id) ? -1 : 1));
  const line = (g: ListedGrant, i: number) =>
    `[${i + 1}] ${[g.title, g.sponsor, g.about, g.who && `Who: ${g.who}`].filter(Boolean).join(" | ").replace(/\s+/g, " ")}`;
  return { ids: sorted.map((g) => g.id), text: sorted.map(line).join("\n") };
}

export const question = (record: string): string => `

# Person
${record}

Reply with only two lines, numbers from the list, best first, each number once. Leave a line empty if nothing belongs there.
3: 1, 2
2: 3`;
