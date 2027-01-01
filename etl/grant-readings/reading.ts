/** Pure pieces of the grant-reading job: what the AI is given, and what it must answer. */
import { createHash } from "node:crypto";

import { z } from "zod";
import { EligibilitySchema } from "@/lib/grant-match/eligibility";

/** The AI sometimes repeats the prompt ("Empty if none stated.") or leaves a tag or the end of its
 *  own JSON on a sentence. People read these two fields as written. */
export function cleanSentence(s: string): string {
  let out = s.replace(/<\/?[a-z][^<>]*>/gi, " ").replace(/\s+/g, " ").trim();
  out = out.replace(/[”"]?\s*\}+$/, "").trim();
  return /^empty if\b/i.test(out) ? "" : out;
}

export const ReadingSchema = z.object({
  about: z.string(),
  who: z.string(),
  terms: z.array(z.string()),
  anyField: z.boolean(),
  eligibility: EligibilitySchema,
});

/** The eligibility questions are worded as in the 1,164-grant test of 2026-12-28, where two
 *  models agreed on 99% of the yes and no answers. */
export const SYSTEM_PROMPT = `You read one funding opportunity for a US medical school and record what it says. Use only the text given. Don't guess from what funders usually do.

about: at most 20 words naming the disease, question, methods or population it pays for. Use the call's own specific terms. No funder name, no title repeated, no "supports research on".
who: at most 12 words of limits on the applicant (career stage, degree, membership, place). Empty if none are stated or if it only lists kinds of organization.
terms: the specific diseases, genes, organisms and research methods the text says it pays for, each as a short name a researcher would search for, such as "Angelman syndrome" or "cryo-electron microscopy". At most 8. Leave out broad words such as "cancer research" or "clinical trials". Empty if it names none.
anyField: true if it takes work from nearly any biomedical field, so the topic can't tell one researcher from another. That includes calls whose scope is only "biomedical research", "biological and physical sciences" or "medical problems of service members and the public". Priorities or examples named beside such a scope don't make it false when other work is also welcome. A subject limit does, even a wide one: any pediatric topic, any heart or lung disease. So does a limit to one kind of research that only some researchers do, even across all diseases: implementation research, comparative effectiveness or pragmatic trials, bioengineering, research software or data infrastructure, methods for rigor and reproducibility, global health. Ordinary words such as basic, clinical or translational research, and a rule on whether a clinical trial is allowed, are not such a limit. Nor are shared equipment, training or career development. A specialty the applicant must work in, such as anesthesiology, is a subject limit. Any other limit on the applicant, such as early-career only, doesn't make it false.

eligibility says who can lead an application (be the principal investigator or named applicant). Each answer from school to part is "yes" (the text says so, or clearly includes them), "no" (the text rules them out) or "?" (it doesn't say).
school: can a private non-profit US medical school in New York City be the applicant or the applicant's institution? "no" if only other kinds of applicant can apply: small businesses, state or tribal agencies, minority-serving institutions, one named organization, existing awardees of a program it can't be assumed to hold, sites outside New York. This school holds a Clinical and Translational Science Award (CTSA), so a call limited to CTSA holders is open to it, and one closed to them is not.
trainee: can a postdoc or clinical fellow lead it? "yes" only if the text names them.
aimed: is it aimed mainly at trainees (students, residents, fellows, postdocs)? yes or no. A grant to an institution to run a training program is led by faculty, so answer no.
staff: can a paid research associate without a faculty appointment lead it?
early: can an assistant professor or instructor in their first years lead it?
senior: can an established full professor with major grants lead it?
phd: can someone with a PhD and no clinical degree lead it?
md: can a physician (MD) lead it?
part: can someone who works part-time lead it?
member: the society the applicant must belong to, or "".
window: any time limit on the applicant, such as "within 7 years of terminal degree", or "".
quote: the words behind any "no", at most 25 words, or "".
If different tracks have different rules, answer "yes" when any track allows it.`;

export type GrantText = {
  title: string;
  sponsor: string;
  mechanism: string | null;
  synopsis: string;
  eligibilityRaw: string;
};

/** What the AI reads. Cut to the same lengths as in the test. */
export function grantText(g: GrantText): string {
  const flat = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max);
  return [
    [g.title, g.sponsor, g.mechanism ?? ""].map((s) => flat(s, 1000)).join(" | "),
    `About: ${flat(g.synopsis, 1100)}`,
    `Who may apply: ${flat(g.eligibilityRaw, 2600)}`,
  ].join("\n");
}

/** Changes only when the text above does, so dates, status and re-imports never cost a read. */
export function textHash(g: GrantText): string {
  return createHash("sha256").update(grantText(g)).digest("hex");
}
