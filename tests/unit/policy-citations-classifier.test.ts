/**
 * The citing-document classifier (`classifyCitingDoc`, etl/policy-citations/
 * shape.ts) against a labelled sample, so the 2026-11-29 rules cannot drift
 * silently: every title below is invented, apart from the public guidelines
 * kept by name (decided 2026-11-29, quoted as PubMed titles them), and each is
 * labelled with the level it must get (null: not a citing document of any counted type) and the
 * rule that must fire. A change to the patterns that moves any of them fails
 * here.
 */
import { describe, expect, it } from "vitest";
import {
  bookshelfDoc,
  classifyCitingDoc,
  clinicalExclusion,
  excludedClinical,
  pubmedLevel,
  reclassifyStored,
  typesFromSummary,
  type CitingDocInput,
  type CitingRule,
  type Level,
  type PubmedTypes,
} from "@/etl/policy-citations/shape";

const T = (t: Partial<PubmedTypes>): PubmedTypes => ({
  guideline: false,
  consensus: false,
  review: false,
  ...t,
});
const pubmed = (title: string, types: Partial<PubmedTypes>): CitingDocInput => ({
  source: "pubmed",
  title,
  issuingBody: null,
  types: T(types),
});
const book = (title: string, issuingBody: string | null): CitingDocInput => ({
  source: "bookshelf",
  title,
  issuingBody,
});

type Sample = [input: CitingDocInput, level: Level | null, rule: CitingRule | null];

const SAMPLES: Sample[] = [
  // Rule 1: workshop and symposium proceedings count as nothing. A National
  // Academies book is decided by `isMeetingRecord` (#3676, rule "meeting-record",
  // pruned by every ETL run); any other issuer's, or a PubMed document, by "workshop".
  [
    book("Advancing Imaginary Therapies: Proceedings of a Workshop", "National Academies"),
    null,
    "meeting-record",
  ],
  [
    book("Rethinking Example Care: Proceedings of a Workshop—in Brief", "National Academies"),
    null,
    "meeting-record",
  ],
  [
    book("Sample Health Futures: Proceedings of a Workshop Series", "National Academies"),
    null,
    "meeting-record",
  ],
  [book("Placeholder Medicine: Workshop Summary", "National Academies"), null, "meeting-record"],
  [book("Invented Outcomes: Proceedings of a Symposium", "National Academies"), null, "meeting-record"],
  [book("Fictional Data Sharing: Workshop in Brief", "National Academies"), null, "meeting-record"],
  [book("Notional Screening: Summary of a Joint Workshop", "National Academies"), null, "meeting-record"],
  [book("Hypothetical Vaccines: Proceedings of a Virtual Workshop", "WHO"), null, "workshop"],
  [
    pubmed("Made-up biomarkers: proceedings of the second international symposium", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [
    pubmed("Example therapy research priorities: summary of a workshop", { guideline: true }),
    null,
    "workshop",
  ],
  [
    book("Example Care Costs: Proceedings of the National Example Policy Forum Workshop", "National Academies"),
    null,
    "meeting-record",
  ],
  [
    pubmed("Global strategy for example lung disease. An invented global initiative workshop summary", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [
    pubmed("Example disease research priorities: summary of a workshop organized by an invented society", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [book("Placeholder Science Symposia Summary", "National Academies"), null, "meeting-record"],
  [book("Notional Topic: Workshop\u2014in Brief", "National Academies"), null, "meeting-record"],
  // #3676's rule is wider for the Academies: conferences, seminar series, and a
  // workshop title that also names guidelines are meeting records too.
  [book("Invented Topic: Report of a Conference", "National Academies"), null, "meeting-record"],
  [book("Invented Topic: Proceedings of a Seminar Series", "National Academies"), null, "meeting-record"],
  [
    book("Invented Guidelines for Example Care: Proceedings of a Workshop", "National Academies"),
    null,
    "meeting-record",
  ],
  // Another issuer's conference proceedings are not the Academies' rule, and keep their level.
  [book("Invented Futures: Proceedings of a Conference", "WHO"), "authority", null],

  // Rule 2: reporting guidelines are not clinical-practice guidelines; they count as nothing.
  [
    pubmed("ESMO Guidance for Reporting Oncology real-World evidence (GROW)", { guideline: true }),
    null,
    "reporting",
  ],
  [
    pubmed("CONSORT 2030 statement: updated guidelines for reporting imaginary trials", {
      guideline: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("The PRISMA 2030 statement: an updated guideline for reporting example reviews", {
      guideline: true,
      review: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("STROBE-Example: an extension for invented cohort studies", { guideline: true }),
    null,
    "reporting",
  ],
  [
    pubmed("Standards for reporting placeholder qualitative research", { consensus: true }),
    null,
    "reporting",
  ],
  [
    pubmed("A reporting checklist for made-up prediction models", {
      guideline: true,
      consensus: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("Consolidated Example Economic Evaluation Reporting Standards 2030", { guideline: true }),
    null,
    "reporting",
  ],
  [
    pubmed("Transparent reporting of an invented prediction model: the TRIPOD-Example statement", {
      guideline: true,
    }),
    null,
    "reporting",
  ],
  [book("Reporting guidelines for fictional surveillance studies", "CDC"), null, "reporting"],
  [
    pubmed("CONSORT-Example extension for invented cluster trials", { guideline: true }),
    null,
    "reporting",
  ],
  [pubmed("The ARRIVE guidelines 3.0 for invented animal research", { guideline: true }), null, "reporting"],
  [
    pubmed("PRISMA-Example checklist and explanation for invented reviews", { consensus: true }),
    null,
    "reporting",
  ],
  [
    pubmed("Minimum reporting standards for studies of an invented intervention", {
      consensus: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("Placeholder Research Reporting Standards for an example procedure", {
      guideline: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("A checklist for reporting and appraising example laboratory studies", {
      consensus: true,
    }),
    null,
    "reporting",
  ],
  [
    pubmed("Uniform reporting of outcomes from invented education research: a consensus report", {
      consensus: true,
    }),
    null,
    "reporting",
  ],

  // Rule 3: an AHRQ evidence review is a systematic review.
  [book("Treatments for Imaginary Pain: A Systematic Review", "AHRQ"), "review", "ahrq-review"],
  [
    book("Example Therapy in Adults: Comparative Effectiveness Review No. 999", "AHRQ"),
    "review",
    "ahrq-review",
  ],
  [book("Invented Screening Tools: Evidence Review", "AHRQ"), "review", "ahrq-review"],
  [
    book("Placeholder Interventions. Evidence Report/Technology Assessment No. 999", "AHRQ"),
    "review",
    "ahrq-review",
  ],
  [book("Notional Drug Classes: An Updated Meta-Analysis", "AHRQ"), "review", "ahrq-review"],
  [
    book("Screening for Example Disease: A Systematic Evidence Review for an Invented Task Force", "AHRQ"),
    "review",
    "ahrq-review",
  ],
  [book("Invented Therapy: An Update of a Systematic Review", "AHRQ"), "review", "ahrq-review"],
  // ...but an AHRQ document about doing reviews, or one that only mentions them, does not move,
  [
    book("Methods Guide for Effectiveness and Comparative Effectiveness Reviews", "AHRQ"),
    "authority",
    null,
  ],
  [book("Future Research Needs for Systematic Reviews of Example Therapy", "AHRQ"), "authority", null],
  [
    book("Comparative Effectiveness Review Summary Guides for Clinicians", "AHRQ"),
    "authority",
    null,
  ],
  [book("Example Therapy: Research Protocol for a Systematic Review", "AHRQ"), "authority", null],
  // an AHRQ technology assessment not framed as a review stays an authority document,
  [
    book("Placeholder Device for Example Conditions: Technology Assessment", "AHRQ"),
    "authority",
    null,
  ],
  [book("Making Healthcare Safer: An Invented Patient Safety Practice", "AHRQ"), "authority", null],
  // and no other issuer's evidence review moves.
  [book("Evidence review for an invented intervention", "NICE"), "authority", null],

  // Rule 4: a guideline that is also a consensus statement is a consensus statement.
  [
    pubmed("Expert consensus recommendations on managing example disease", {
      guideline: true,
      consensus: true,
    }),
    "consensus",
    "guideline-and-consensus",
  ],
  [
    pubmed("Joint society guidance on imaginary syndrome", {
      guideline: true,
      consensus: true,
      review: true,
    }),
    "consensus",
    "guideline-and-consensus",
  ],

  // True guidelines, consensus statements, reviews and authority documents keep their level.
  [
    pubmed("Clinical practice guideline for the management of example disease", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Guidelines for the treatment of invented infection: 2030 update", {
      guideline: true,
      review: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Recommendations for screening placeholder cancer", { guideline: true }),
    "guideline",
    null,
  ],
  [
    pubmed("Guideline on reporting of suspected example abuse by clinicians", { guideline: true }),
    "guideline",
    null,
  ],
  // How a clinician reports a scan, a biopsy or a lab value is clinical practice, not a reporting guideline.
  [
    pubmed("Updated recommendations for reporting example MRI in patients on active surveillance", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Consensus reporting standards for CT and MRI of invented pancreatitis", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Clinical practice guidelines for reporting example capillaroscopy: a Delphi consensus",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed("Best practice guidelines for analysis and reporting of an invented tumour marker", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed(
      "Minimum reporting standards for example assessments by dietitians in invented practice: a consensus study",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed("An international consensus statement on imaginary syndrome", { consensus: true }),
    "consensus",
    null,
  ],
  [
    pubmed("NIH Consensus Development Conference statement on example therapy", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed("Example therapy for invented disease: a systematic review and meta-analysis", {
      review: true,
    }),
    "review",
    null,
  ],
  // A systematic review about reporting quality is still a review.
  [
    pubmed("Adherence to the CONSORT reporting guideline in example trials: a systematic review", {
      review: true,
    }),
    "review",
    null,
  ],
  [
    pubmed("Spirit of collaboration in invented care: a meta-analysis", { review: true }),
    "review",
    null,
  ],
  [book("WHO guidelines on the management of example infection", "WHO"), "authority", null],
  [
    book("Example condition: diagnosis and management. NICE guideline NG999", "NICE"),
    "authority",
    null,
  ],
  [book("Sample Vaccine Recommendations of the Advisory Committee", "CDC"), "authority", null],
  [book("Strengthening the Fictional Health Workforce", "National Academies"), "authority", null],
  [book("IARC Monographs on an Invented Agent, Volume 999", "WHO"), "authority", null],
  [book("ALL CAPS TITLE ABOUT THE SPIRIT OF A NATIONAL STRATEGY", "WHO"), "authority", null],
  // A trial, consensus or review that shares a reporting guideline's name is not one.
  [
    pubmed("Example society statement on elective induction in invented patients: the ARRIVE trial", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Selecting end points for example trials: the SPIRIT consensus from an invented group", {
      consensus: true,
      review: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed("Example allergy care: a PRISMA-compliant systematic review - an invented position paper", {
      consensus: true,
      review: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed("Guidelines for blood pressure targets: results from the SPIRIT trial cohort", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Recommendations from the CONSORT group's invented clinical network on example care", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  // Clinical and public-health reporting of data, evaluations and evidence is practice, not research reporting.
  [
    pubmed("Recommendations for reporting histopathology data in example resections", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Guidelines for reporting of the evaluation of example nodules on ultrasound", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Consensus statement on standardized reporting elements for the evaluation of example MRI", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  [book("WHO guidelines for reporting of surveillance data on example influenza", "WHO"), "authority", null],
  [book("Guidelines for reporting of notifiable example disease data", "CDC"), "authority", null],
  // A guideline written by a standing workshop group, or a society's workshop report, is not proceedings.
  [
    pubmed(
      "Guidelines for the treatment of example leukemia: a report from the international workshop on example leukemia",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed("An official example society workshop report: management of invented crisis", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Example research society workshop summary: consensus guidelines for invented therapy", {
      consensus: true,
      review: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed("Updated consensus diagnostic criteria for example disease: proceedings of an invented conference", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  // (Was "Invented Futures: Proceedings of a Conference" from the National
  // Academies at `authority`; #3676 makes that a meeting record, above.)
  // Returning results to participants is research ethics, not a reporting guideline.
  [
    pubmed("Ethical and practical guidelines for reporting example research results to study participants", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed("Proceedings of the example consensus development conference on invented therapy", {
      consensus: true,
    }),
    "consensus",
    null,
  ],

  // Kept (decided 2026-11-29): de-facto clinical guidelines and criteria the
  // workshop and reporting rules would remove. Real titles, as PubMed has them.
  [
    pubmed(
      "Global strategy for the diagnosis, management, and prevention of chronic obstructive pulmonary disease. NHLBI/WHO Global Initiative for Chronic Obstructive Lung Disease (GOLD) Workshop summary.",
      { consensus: true, review: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Diagnosis of asymptomatic primary hyperparathyroidism: proceedings of the Fourth International Workshop.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Current issues in the presentation of asymptomatic primary hyperparathyroidism: proceedings of the Fourth International Workshop.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Medical management of primary hyperparathyroidism: proceedings of the fourth International Workshop on the Management of Asymptomatic Primary Hyperparathyroidism.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "The surgical management of asymptomatic primary hyperparathyroidism: proceedings of the Fourth International Workshop.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  // Kept (decided 2026-11-30).
  [
    pubmed("Summary of the international consensus symposium on management of HIV, CMV and hepatitis virus infections.", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  [
    pubmed("Summary of the III International Consensus Symposium on Combined Antiviral Therapy.", { consensus: true }),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Consensus recommendations for the uniform reporting of clinical trials: report of the International Myeloma Workshop Consensus Panel 1.",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed("Inflammatory bowel disease biopsies: updated British Society of Gastroenterology reporting guidelines.", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  [
    pubmed(
      "A clinically based classification system for acute pancreatitis. Summary of the International Symposium on Acute Pancreatitis, Atlanta, Ga, September 11 through 13, 1992.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Periviable birth: executive summary of a joint workshop by the Eunice Kennedy Shriver National Institute of Child Health and Human Development, Society for Maternal-Fetal Medicine, American Academy of Pediatrics, and American College of Obstetricians and Gynecologists.",
      { consensus: true },
    ),
    "consensus",
    null,
  ],
  [
    pubmed(
      "Guidelines for the management of asymptomatic primary hyperparathyroidism: summary statement from the Fourth International Workshop.",
      { guideline: true, consensus: true },
    ),
    "consensus",
    "guideline-and-consensus",
  ],
  [
    pubmed(
      "Revised recommendations of the International Working Group for Diagnosis, Standardization of Response Criteria, Treatment Outcomes, and Reporting Standards for Therapeutic Trials in Acute Myeloid Leukemia.",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed(
      "Eligibility and outcomes reporting guidelines for clinical trials for patients in the state of a rising prostate-specific antigen: recommendations from the Prostate-Specific Antigen Working Group.",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed(
      "Design and end points of clinical trials for patients with progressive prostate cancer and castrate levels of testosterone: recommendations of the Prostate Cancer Clinical Trials Working Group.",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  [
    pubmed(
      "Trial Design and Objectives for Castration-Resistant Prostate Cancer: Updated Recommendations From the Prostate Cancer Clinical Trials Working Group 3.",
      { guideline: true },
    ),
    "guideline",
    null,
  ],
  // The general rules behind those keeps, on invented titles: a workshop title
  // that OPENS with a clinical aim, and trial eligibility or response criteria.
  [
    pubmed("Management of invented disease: proceedings of the second international workshop", {
      consensus: true,
    }),
    "consensus",
    null,
  ],
  [
    book("Prevention of example infection: summary of a workshop", "WHO"),
    "authority",
    null,
  ],
  [
    pubmed("Standardized response criteria and reporting standards for invented trials in example lymphoma", {
      guideline: true,
    }),
    "guideline",
    null,
  ],
  // ...which do not reopen the classes removed: an aim further into the title,
  // another workshop series, eligibility outside trials, or a trial reporting
  // guideline with no criteria are still removed.
  [
    pubmed("Approaches to the treatment of example syndrome: a workshop summary report", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [
    pubmed("Research priorities in the diagnosis of example disease: summary of a workshop", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [
    pubmed("Current issues in invented osteoporosis: proceedings of the Fourth International Workshop", {
      consensus: true,
    }),
    null,
    "workshop",
  ],
  [
    pubmed("Reporting standards for eligibility in example cohort studies", { guideline: true }),
    null,
    "reporting",
  ],
  [
    pubmed("Guidelines for reporting outcomes in invented trial protocols: the SPIRIT-Example extension", {
      guideline: true,
    }),
    null,
    "reporting",
  ],

  // Not a citing document of any counted type, and no rule involved.
  [pubmed("An ordinary cohort study of example disease", {}), null, null],
  [book("A textbook chapter on example disease", null), null, null],
];

describe("classifyCitingDoc: labelled sample", () => {
  it.each(SAMPLES)("%#: %o", (input, level, rule) => {
    expect(classifyCitingDoc(input)).toEqual({ level, rule });
  });

  it("covers every rule, and both outcomes for every source", () => {
    const rules = new Set(SAMPLES.map((s) => s[2]));
    for (const r of ["meeting-record", "workshop", "reporting", "ahrq-review", "guideline-and-consensus", null])
      expect(rules).toContain(r);
    expect(SAMPLES.filter((s) => s[2] === null && s[1] !== null).length).toBeGreaterThanOrEqual(15);
  });
});

describe("pubmedLevel", () => {
  it("makes a guideline that is also a consensus statement a consensus statement", () => {
    const sets = {
      guideline: new Set([1, 3]),
      consensus: new Set([1]),
      review: new Set([1, 2, 3]),
    };
    expect([1, 2, 3, 4].map((p) => pubmedLevel(p, sets))).toEqual([
      "consensus",
      "review",
      "guideline",
      null,
    ]);
  });
});

describe("bookshelfDoc goes through the classifier", () => {
  const info = (title: string, statement: string) =>
    `<Info><Path><Parent id="b" role="source" type="book" uid="1"><Title>${title}</Title></Parent></Path>` +
    `<Citation><ParentRecord><PublicationStatement>${statement}</PublicationStatement></ParentRecord></Citation></Info>`;

  it("drops workshop proceedings", () => {
    expect(
      bookshelfDoc({
        bookaccessionid: "NBK1",
        bookinfo: info(
          "Invented Topic: Proceedings of a Workshop",
          "Washington (DC): National Academies Press (US); 2030.",
        ),
      }),
    ).toBeNull();
  });

  it("stores an AHRQ evidence review as a review with no issuing body", () => {
    expect(
      bookshelfDoc({
        bookaccessionid: "NBK2",
        bookinfo: info(
          "Invented Therapy: A Systematic Review",
          "Rockville (MD): Agency for Healthcare Research and Quality (US); 2030 Jan.",
        ),
      }),
    ).toMatchObject({
      level: "review",
      issuingBody: null,
      publisher: expect.stringContaining("Agency for Healthcare"),
    });
  });

  it("keeps an AHRQ technology assessment as an authority document", () => {
    expect(
      bookshelfDoc({
        bookaccessionid: "NBK3",
        bookinfo: info(
          "Placeholder Device: Technology Assessment",
          "Rockville (MD): Agency for Healthcare Research and Quality (US); 2030.",
        ),
      }),
    ).toMatchObject({ level: "authority", issuingBody: "AHRQ" });
  });
});

describe("reclassifyStored", () => {
  const row = (over: Partial<Parameters<typeof reclassifyStored>[0]>) => ({
    id: 1,
    source: "pubmed",
    externalId: "1",
    title: "Clinical practice guideline for example disease",
    level: "guideline",
    issuingBody: null,
    ...over,
  });

  it("removes an excluded row and retypes the others a rule moves", () => {
    expect(
      reclassifyStored(row({ title: "X: proceedings of a workshop" }), T({ guideline: true })),
    ).toMatchObject({
      to: null,
      rule: "workshop",
      from: "guideline",
    });
    expect(reclassifyStored(row({}), T({ guideline: true, consensus: true }))).toMatchObject({
      to: "consensus",
      rule: "guideline-and-consensus",
    });
    expect(
      reclassifyStored(
        row({
          source: "bookshelf",
          level: "authority",
          issuingBody: "AHRQ",
          title: "Y: A Systematic Review",
        }),
      ),
    ).toMatchObject({ to: "review", rule: "ahrq-review" });
    // A stored National Academies meeting record is named for the weekly prune.
    expect(
      reclassifyStored(
        row({
          source: "bookshelf",
          level: "authority",
          issuingBody: "National Academies",
          title: "Z: Proceedings of a Workshop",
        }),
      ),
    ).toMatchObject({ to: null, rule: "meeting-record" });
  });

  it("leaves alone what no rule moves", () => {
    // An ordinary guideline; one already a consensus statement; one whose types are gone.
    expect(reclassifyStored(row({}), T({ guideline: true }))).toBeNull();
    expect(
      reclassifyStored(row({ level: "consensus" }), T({ guideline: true, consensus: true })),
    ).toBeNull();
    expect(reclassifyStored(row({ title: "X: proceedings of a workshop" }), T({}))).toBeNull();
    // Reclassified once, an AHRQ review has no issuing body, so it stays put.
    expect(
      reclassifyStored(
        row({ source: "bookshelf", level: "review", title: "Y: A Systematic Review" }),
      ),
    ).toBeNull();
  });

  it("never touches another import's rows", () => {
    const workshop = "X: proceedings of a workshop";
    for (const level of ["clinical", "trial", "patent"]) {
      expect(reclassifyStored(row({ level, title: workshop }), T({ guideline: true }))).toBeNull();
    }
    expect(
      reclassifyStored(
        row({ source: "ctgov", level: "guideline", title: workshop }),
        T({ guideline: true }),
      ),
    ).toBeNull();
  });
});

describe("the clinical import's exclusion is the classifier's", () => {
  it("reads the TYPE_TERMS publication types off an ESummary record", () => {
    expect(typesFromSummary({ pubtype: ["Journal Article", "Practice Guideline"] })).toEqual(T({ guideline: true }));
    expect(
      typesFromSummary({ pubtype: ["Consensus Development Conference, NIH", "Meta-Analysis"] }),
    ).toEqual(T({ consensus: true, review: true }));
    expect(typesFromSummary({ pubtype: ["Randomized Controlled Trial"] })).toEqual(T({}));
    expect(typesFromSummary({})).toEqual(T({}));
  });

  it("leaves out exactly what classifyCitingDoc leaves out by a title rule", () => {
    for (const [input, level, rule] of SAMPLES) {
      if (input.source !== "pubmed") continue;
      expect(clinicalExclusion(input.title, input.types!)).toBe(level === null ? rule : null);
    }
  });

  it("never leaves out a clinical study with no ranked type, nor a workshop's guideline", () => {
    const workshop = "Example therapy research priorities: summary of a workshop";
    const reporting = "CONSORT 2030 statement: updated guidelines for reporting imaginary trials";
    expect(clinicalExclusion(workshop, T({ guideline: true }))).toBe("workshop");
    expect(clinicalExclusion(reporting, T({ guideline: true }))).toBe("reporting");
    expect(clinicalExclusion(workshop, T({}))).toBeNull();
    expect(clinicalExclusion(reporting, T({}))).toBeNull();
    // A systematic review of reporting is a review; a workshop-titled review is still proceedings.
    expect(clinicalExclusion(reporting, T({ review: true }))).toBeNull();
    expect(clinicalExclusion(workshop, T({ review: true }))).toBe("workshop");
    expect(
      clinicalExclusion(
        "Diagnosis of asymptomatic primary hyperparathyroidism: proceedings of the Fourth International Workshop.",
        T({ consensus: true }),
      ),
    ).toBeNull();
  });

  it("excludedClinical removes only clinical PubMed rows", () => {
    const row = {
      id: 7,
      source: "pubmed",
      externalId: "7",
      title: "X: proceedings of a workshop",
      level: "clinical",
      issuingBody: null,
    };
    expect(excludedClinical(row, T({ guideline: true }))).toEqual({
      id: 7,
      externalId: "7",
      title: row.title,
      from: "clinical",
      to: null,
      rule: "workshop",
    });
    expect(excludedClinical(row, T({}))).toBeNull();
    expect(excludedClinical({ ...row, title: "A randomized trial of example therapy" }, T({ guideline: true }))).toBeNull();
    for (const level of ["guideline", "consensus", "trial", "patent"]) {
      expect(excludedClinical({ ...row, level }, T({ guideline: true }))).toBeNull();
    }
    expect(excludedClinical({ ...row, source: "bookshelf" }, T({ guideline: true }))).toBeNull();
  });
});
