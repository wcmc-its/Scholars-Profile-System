/** Who can lead a grant, by rule and without AI, from what the reading recorded. */
import type { Eligibility } from "@/etl/grant-readings/reading";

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
