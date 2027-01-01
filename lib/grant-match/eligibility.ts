/** Who can lead a grant, by rule and without AI, from what the reading recorded. */
import { z } from "zod";

const Answer = z.enum(["yes", "no", "?"]);

/** Every field is required: Sonnet 5.5 leaves optional ones out of its reply. */
export const EligibilitySchema = z.object({
  school: Answer,
  trainee: Answer,
  aimed: Answer,
  staff: Answer,
  early: Answer,
  senior: Answer,
  phd: Answer,
  md: Answer,
  part: Answer,
  member: z.string(),
  window: z.string(),
  quote: z.string(),
});

export type Eligibility = z.infer<typeof EligibilitySchema>;

/** WCM's rule for principal investigators, from its published policies (2026-12-28). */
export const WCM_RULE =
  "Weill Cornell's rule: a principal investigator must be a paid employee with a primary appointment in a department. Research associates and other academic staff qualify; don't mark them down for not being faculty unless the call asks for faculty. Postdocs, fellows and students may lead only opportunities that name trainees like them. Emeritus faculty can't lead. Voluntary, adjunct and affiliated faculty apply through the employer that pays them, which is allowed.";

type Fix = { codes: RegExp; how: "set" | "fill"; answers: Partial<Eligibility> };

/** NIH codes settle what a call's text often leaves out. "fill" answers only a "?"; "set"
 *  replaces the AI's answer, which took "trains postdocs" to mean "led by postdocs". */
const NIH_CODES: Fix[] = [
  // Institutional training grants: a faculty member leads them.
  { codes: /\b(T\d\d|K12|R25|R38|UE5|D43)\b/, how: "set", answers: { aimed: "no", trainee: "no", staff: "no" } },
  // Small businesses, and schools with little NIH money.
  { codes: /\b(R4[1-4]|SB1|U4[34]|SBIR|STTR|R15|R16)\b/, how: "set", answers: { school: "no" } },
  { codes: /\b(F3[012]|K99|KT1|K32)\b/, how: "fill", answers: { trainee: "yes", early: "no", senior: "no", staff: "no" } },
  // Senior fellowships: for established investigators, though F awards read as trainee ones.
  { codes: /\bF33\b/, how: "set", answers: { aimed: "no", senior: "yes" } },
  // Career awards need a full-time appointment.
  { codes: /\b(K01|K08|K23|K25|K76|KR1|KC1|K22)\b/, how: "fill", answers: { early: "yes", senior: "no", part: "no", staff: "no" } },
  { codes: /\b(K02|K07|K18|K24|K26|KS1)\b/, how: "fill", answers: { trainee: "no", part: "no", staff: "no" } },
  { codes: /\b(DP2|DP5)\b/, how: "fill", answers: { senior: "no" } },
  { codes: /\bR50\b/, how: "fill", answers: { staff: "yes", trainee: "no" } },
];

export function withNihCodes(e: Eligibility, title: string, mechanism: string | null): Eligibility {
  const out: Eligibility = { ...e };
  const text = `${title} ${mechanism ?? ""}`;
  // "R03 for K08 Recipients" is not a K08.
  if (!/Recipients/.test(text)) {
    for (const { codes, how, answers } of NIH_CODES) {
      if (!codes.test(text)) continue;
      for (const [k, v] of Object.entries(answers) as [keyof Eligibility, "yes" | "no"][])
        if (how === "set" || out[k] === "?") Object.assign(out, { [k]: v });
    }
  }
  // Only for people already on NIH's own staff, unlike work "with the NIH Intramural Research Program".
  if (/\bIntramural\b(?! Research Program)/.test(title)) out.school = "no";
  // Weill Cornell isn't on the lists of NCCN members (checked 2026-12-30).
  if (/\bNCCN Member Institution/i.test(out.member)) out.school = "no";
  return out;
}

/** Titles that limit a call to one kind of research, which only some researchers do. */
const ONE_KIND =
  /\b(pragmatic|comparative (clinical )?effectiveness|bioengineering|rigor projects|research software|data systems|data-enabled|multi-?site\b.*\btrials|international research scientist)\b/i;

/** Open to nearly any field, so never matched to people by topic. The AI takes some calls for one
 *  kind of research as having no subject, and may do so again on a reread, so the title decides. */
export function openToAnyField(aiAnswer: boolean, title: string): boolean {
  return aiAnswer && !ONE_KIND.test(title);
}

/** Why no faculty member here could lead it, or null. Pass answers from `withNihCodes`. */
export function closedToFaculty(e: Eligibility): string | null {
  if (e.school === "no") return "our school can't apply";
  if (e.aimed === "yes" && e.early !== "yes" && e.senior !== "yes") return "trainees only";
  return null;
}

const FACULTY = /\bProfessor\b/;
const NOT_FACULTY = /\b(Adjunct|Visiting|Voluntary|Courtesy)\b|\(Interim\)/i;
const JUNIOR = /\b(Assistant|Associate)\b/;
const NUMBERS = "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen".split(" ");
export const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export type AppointmentFacts = { title: string; startDate: Date | null; endDate: Date | null };

/** Years a call allows since training or a first appointment, or null. "At least 5 years" is the
 *  opposite kind of limit, and isn't one of these. */
export function yearsAllowed(window: string): number | null {
  if (/\bat least\b/i.test(window)) return null;
  const m = window.match(/\bwithin\s+(?:the\s+|their\s+)?(?:first\s+)?(\d+|[a-z]+)(?:\s*\(\d+\))?\s+years?\b/i);
  if (m) {
    const n = /^\d/.test(m[1]) ? Number(m[1]) : NUMBERS.indexOf(m[1].toLowerCase()) + 1;
    return n || null;
  }
  // NIH: ten years from the terminal degree or the end of training.
  return /\bearly[- ]stage investigator/i.test(window) ? 10 : null;
}

const COUNT = `(?:\\d+|${NUMBERS.join("|")}|first|second|third|fourth|fifth|sixth)`;
const IN_FIGURES = "(?:\\s*\\(\\d+\\))?";
// Not an age: "under 40 years old".
const LENGTH = `\\b${COUNT}\\b${IN_FIGURES}[\\s-]+(?:years?|months?)\\b(?!\\s+(?:old|of age)\\b)`;
const AT_LEAST = new RegExp(
  `\\b(?<!\\b(?:no|not)\\b[^;,.]{0,15})(?:at least|minimum(?: of)?|more than)\\s+(${COUNT})${IN_FIGURES}\\s+years?\\b(?!.{0,20}\\b(?:remaining|left)\\b)`,
  "gi",
);
// Tested once the minimums are taken out, so any "more than" left is "no more than".
const AT_MOST = new RegExp(
  `\\b(?:within|up to|at most|maximum of|between|exceed|under|more than|(?:fewer|less) than|first|past|last)\\b[^;]*?${LENGTH}` +
    `|${LENGTH}\\s+or\\s+(?:less|fewer)\\b|\\b${COUNT}\\s+or\\s+(?:less|fewer)\\s+years\\b|\\bearly[- ]stage investigator`,
  "i",
);

/** What a reading's "time limit" says: "most" for a limit on years since training, a degree or a
 *  job, the years needed for a minimum, or null for anything else the AI put there, such as a
 *  degree, an age or "?". */
export function timeLimit(window: string): "most" | number | null {
  const least = [...window.matchAll(AT_LEAST)].map(([, n]) => (/^\d/.test(n) ? Number(n) : NUMBERS.indexOf(n.toLowerCase()) + 1));
  if (AT_MOST.test(window.replace(AT_LEAST, ""))) return "most";
  return least.length > 0 ? Math.max(...least) : null;
}

const AGE = /\baged?\b|\byears old\b|\band (?:younger|under)\b/i;
/** Words for a limit that many faculty won't meet. Every faculty member has a degree and a job, so
 *  "holding a PhD" and "faculty members" are not limits. */
const LIMIT_WORDS =
  /\b(?:current(?:ly)?|active|award holders?)\b|(?<!\b(?:faculty |non-))\bmembers?\b(?! excluded)|\bholding\b(?! an? (?:M\.?D|Ph\.?D|terminal|doctoral|faculty)\b)/i;

/** True when `who` names something many faculty won't meet, so it is worth checking: a membership,
 *  an age, a time limit, or one career stage. Pass answers from `withNihCodes`. */
export function needsCheck(e: Eligibility, who: string): boolean {
  if (!who) return false;
  // Early career only, senior only, or neither: some calls are for associate professors alone.
  const oneStage = e.early !== "?" && e.senior !== "?" && (e.early === "no" || e.senior === "no");
  return Boolean(e.member) || timeLimit(e.window) !== null || AGE.test(e.window) || oneStage || LIMIT_WORDS.test(who);
}

/** True when a call's career-stage rule clearly shuts this person out, from their appointments
 *  here. Work elsewhere isn't in our data, so a doubtful case stays in: the page shows the limit.
 *  Training ends before a first faculty job, so that job's date also settles "since training". */
export function tooSenior(e: Eligibility, title: string | null, appointments: AppointmentFacts[], now = new Date()): boolean {
  const faculty = appointments.filter((a) => FACULTY.test(a.title) && !NOT_FACULTY.test(a.title));
  const current = [title ?? "", ...faculty.filter((a) => !a.endDate || a.endDate >= now).map((a) => a.title)];
  if (e.senior === "no" && current.some((t) => FACULTY.test(t) && !NOT_FACULTY.test(t) && !JUNIOR.test(t))) return true;
  const allowed = yearsAllowed(e.window);
  if (allowed === null) return false;
  const starts = faculty.flatMap((a) => (a.startDate ? [a.startDate.getTime()] : []));
  return starts.length > 0 && now.getTime() - Math.min(...starts) > allowed * MS_PER_YEAR;
}
