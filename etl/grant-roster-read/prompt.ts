/** What Opus is asked for each grant and block of people, and how its answer is checked. */
import type { RosterBlock } from "./roster";

/** WCM's rule for principal investigators, from its published policies (2026-12-28). */
const WCM_RULE =
  "Weill Cornell's rule: a principal investigator must be a paid employee with a primary appointment in a department. Research associates and other academic staff qualify; don't mark them down for not being faculty unless the call asks for faculty. Postdocs, fellows and students may lead only opportunities that name trainees like them. Emeritus faculty can't lead. Voluntary, adjunct and affiliated faculty apply through the employer that pays them, which is allowed.";

/** As tested on 2026-12-28, except the sentence on thin records, which is new. */
export const HEAD = `You help a US medical school find the right people for a funding opportunity. Below is a numbered list of its people, one line each, then one opportunity.

Mark everyone whose work fits the opportunity, however many or few there are. Each person missed is a missed chance to apply; each weak match wastes someone's time.
3 = the opportunity matches work this person does now: its subject AND its kind of work (laboratory, clinical, population, data, care delivery, education)
2 = same field and a realistic stretch; a good adviser would mention it
Leave out everyone else, including people who share only a broad area (both are cancer, both are brain research).
- Read the whole list. Good matches are spread through it, and many are not the best-known people.
- Judge by the work shown, not by title or number of papers. A junior person whose work matches is a 3.
- 3 also needs a research record in this area: papers they led, or grants or trials they lead. When the subject fits but the record there is thin, or their part was only as a co-author or statistician, mark 2.
- Leave out people the opportunity's own words rule out (career stage, degree, kind of position). If it doesn't say, keep them.
- ${WCM_RULE}
- A line that shows no work is not a match.

# People
`;

export function question(block: RosterBlock, grant: string): string {
  const [a, b, c] = [0, 1, 2].map((n) => block.first + n);
  return `

# Opportunity
${grant}

Reply with only two lines, numbers from the list, best first, each number once. Leave a line empty if nobody belongs there.
3: ${a}, ${b}
2: ${c}`;
}

export type Mark = { cwid: string; mark: 2 | 3; place: number };

/** Throws on a reply that breaks the rules, so a wrong number never becomes a named person. */
export function parseMarks(reply: string, block: RosterBlock): Mark[] {
  const lines = [...reply.matchAll(/^\s*([32])\s*:(.*)$/gm)];
  if (lines.length !== 2 || lines[0][1] === lines[1][1]) throw new Error("reply isn't one line of 3s and one of 2s");
  const byMark = new Map(lines.map((l) => [l[1], l[2]]));
  const marks = (["3", "2"] as const).flatMap((m) => {
    const list = byMark.get(m)!.trim();
    if (list && !/^\d+(\s*,\s*\d+)*,?$/.test(list)) throw new Error(`text among the ${m}s`);
    return (list.match(/\d+/g) ?? []).map((n) => ({ n: Number(n), mark: Number(m) as 2 | 3 }));
  });
  if (new Set(marks.map((x) => x.n)).size !== marks.length) throw new Error("a number appears twice");
  return marks.map(({ n, mark }, i) => {
    const cwid = block.cwids[n - block.first];
    if (cwid === undefined) throw new Error(`${n} is outside the block`);
    return { cwid, mark, place: i + 1 };
  });
}
