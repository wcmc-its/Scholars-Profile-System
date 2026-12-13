/**
 * Example requests, revealed under the request box by "Examples": raw text of the kind staff
 * paste from an email, an announcement or a call, each tied to the purpose it opens. Picking one
 * fills the box and switches to that purpose; it never runs the search. A sign-in without the
 * purpose gets the next one listed that it has (Donor falls back to General, ...), or does not
 * see the example. Every text was run on staging before it was added.
 * CLIENT-SAFE (the panel bundles this file); never import `@/lib/db` or anything server-only here.
 * Names, companies and addresses in the texts are made up.
 */
import type { MatchaPurpose } from "@/lib/edit/matcha-purposes";

export type MatchaExample = {
  /** One line in the list. */
  label: string;
  /** The purpose it opens, then the ones to fall back to, in order. */
  purposes: readonly [MatchaPurpose, ...MatchaPurpose[]];
  /** Pasted into the request box as it is. */
  text: string;
};

/** The examples this sign-in may use, each with the purpose it opens: the current purpose's own
 *  first, then the rest in list order. */
export function examplesFor(
  available: readonly MatchaPurpose[],
  current: MatchaPurpose,
): { example: MatchaExample; purpose: MatchaPurpose }[] {
  const usable = MATCHA_EXAMPLES.flatMap((example) => {
    const purpose = example.purposes.find((p) => available.includes(p));
    return purpose ? [{ example, purpose }] : [];
  });
  return [
    ...usable.filter((e) => e.purpose === current),
    ...usable.filter((e) => e.purpose !== current),
  ];
}

const GENERAL = ["general"] as const;
const INDUSTRY = ["industry", "general"] as const;
const DONOR = ["donor", "general"] as const;
const PRESS = ["press", "general"] as const;
const TECHNICAL = ["technical", "general"] as const;
const CLINICAL = ["clinical", "general"] as const;

export const MATCHA_EXAMPLES: readonly MatchaExample[] = [
  // General expertise
  {
    label: "Visiting delegation: dementia and healthy aging",
    purposes: GENERAL,
    text: `Hi all,

A delegation of six faculty from a university medical school in Seoul will be on campus the week of March 9. Their group studies Alzheimer's disease and healthy brain aging, mostly cohort studies of cognitive decline and blood biomarkers of neurodegeneration. They would like 30-minute meetings with WCM faculty doing related work.

Could you suggest four or five people? Their visit coordinator needs names by Friday.

Thanks,
Dana
Office of Global Engagement`,
  },
  {
    label: "New recruit looking for collaborators: microbiome and IBD",
    purposes: GENERAL,
    text: `From the Dean's office:

Please welcome our newest Assistant Professor of Medicine, who joins us from a West Coast institution. Her lab studies how gut bacteria shape mucosal immunity, with a focus on Crohn's disease and ulcerative colitis, using gnotobiotic mice and patient-derived samples.

She has asked to be introduced to colleagues working on the intestinal microbiome, inflammatory bowel disease and gut immunology. Suggestions welcome.`,
  },
  {
    label: "Conference organizers seeking speakers: sepsis",
    purposes: GENERAL,
    text: `Dear colleagues,

The program committee for the regional critical care symposium (Boston, October) is seeking two speakers for a session titled "Sepsis: from early recognition to recovery". Topics of interest include early warning scores, fluid and vasopressor strategies, and long-term outcomes after sepsis survival.

Please send nominations of faculty active in sepsis research to the committee by June 1.`,
  },
  {
    label: "Chair building a working group: AI in radiology",
    purposes: GENERAL,
    text: `Team,

I'd like to pull together an informal working group on artificial intelligence in medical imaging: deep learning for CT and MRI interpretation, radiomics, and how these models perform once deployed in the clinic. Could you find me the faculty who are publishing in this space, inside and outside Radiology? First meeting in about a month.

Sent from my iPhone`,
  },
  {
    label: "Student asking for a mentor: tuberculosis",
    purposes: GENERAL,
    text: `Hello,

I am a second-year medical student hoping to spend the summer on a research project in global health. I am especially interested in tuberculosis: diagnosis, drug-resistant TB, and TB and HIV coinfection in low-resource settings. Could you point me to faculty who work on this and might take a student?

Thank you so much,
Priya`,
  },
  {
    label: "Program officer's newsletter: long COVID",
    purposes: GENERAL,
    text: `FW: Funder update, new initiative

Our foundation is launching a three-year initiative on long COVID (post-acute sequelae of SARS-CoV-2 infection), including persistent fatigue, dysautonomia and cognitive symptoms. We hope to fund groups that combine patient cohorts with mechanistic work on immune dysregulation and viral persistence.

Letters of intent are due in the spring. Who at Weill Cornell is working on this?`,
  },
  {
    label: "Collaborator abroad: kidney transplant rejection",
    purposes: GENERAL,
    text: `Dear Dr. Albert,

Our nephrology group in Milan studies noninvasive biomarkers of kidney transplant rejection, including urinary mRNA signatures and donor-derived cell-free DNA. We would welcome a collaboration with transplant nephrologists or immunologists at Weill Cornell who work on allograft rejection and tolerance.

With best regards,
Prof. M. Rossi`,
  },
  {
    label: "Internal announcement: opioid use disorder",
    purposes: GENERAL,
    text: `ANNOUNCEMENT

The Office of Research is forming a cross-department initiative on opioid use disorder: medications for addiction treatment such as buprenorphine and methadone, overdose prevention and naloxone, and care for people with addiction in emergency and hospital settings. Faculty with active research in these areas are invited to a kickoff lunch. Please help us build the invitation list.`,
  },

  // Industry research partnership
  {
    label: "Pharma BD email: ADC targets in solid tumors",
    purposes: INDUSTRY,
    text: `Hi,

I lead external innovation for oncology at a mid-size pharma company. We are building our antibody-drug conjugate pipeline and are looking for academic partners to help validate new tumor-surface targets in solid tumors, particularly breast, lung and gastric cancer. Areas of interest: target expression and heterogeneity in patient tissue, mechanisms of ADC resistance, and payload toxicity.

Would anyone at Weill Cornell be open to a call?

Best regards,
Head of Oncology Search & Evaluation`,
  },
  {
    label: "Medtech startup: wearable ECG for atrial fibrillation",
    purposes: INDUSTRY,
    text: `Hello WCM team,

We're a seed-stage medtech startup with a patch-based wearable ECG and an algorithm for detecting atrial fibrillation and other arrhythmias. We are looking for a clinical research partner to run a validation study against Holter monitoring and to advise on detection of silent AF after cryptogenic stroke.

Happy to share our deck.
Thanks, Sam (CEO)`,
  },
  {
    label: "Partnering meeting request: RNA therapies for rare liver disease",
    purposes: INDUSTRY,
    text: `Partnering meeting request, BIO International Convention

Our company develops siRNA and antisense oligonucleotide therapies delivered to the liver. We are expanding into rare metabolic liver diseases and alpha-1 antitrypsin deficiency and are seeking investigators with patient cohorts, natural history data and disease models.

Requested meeting: 30 minutes, Tuesday or Wednesday.`,
  },
  {
    label: "Diagnostics company: liquid biopsy for early cancer detection",
    purposes: INDUSTRY,
    text: `Dear colleagues,

We develop blood-based tests that detect cancer from circulating tumor DNA and cell-free DNA methylation patterns. We are interested in collaborations on early detection of pancreatic and colorectal cancer, including access to well-annotated biobanked plasma, and on minimal residual disease monitoring after surgery.

Please let us know if there are investigators we should speak with.`,
  },
  {
    label: "Pharma call for proposals: obesity and metabolic disease",
    purposes: INDUSTRY,
    text: `RFP SUMMARY

Therapeutic area: Cardiometabolic
Scope: Novel mechanisms in obesity beyond GLP-1 receptor agonists, including energy expenditure, adipose tissue biology, appetite regulation in the hypothalamus, and preservation of lean mass during weight loss. Human genetics and translational studies preferred.
Award: up to $250K per year for two years.
Deadline: January 31`,
  },
  {
    label: "AI company: pathology foundation models",
    purposes: INDUSTRY,
    text: `Hi there,

We build foundation models for computational pathology. We are looking for academic collaborators with expertise in digital pathology and deep learning on whole-slide images, ideally with cancer cohorts that have outcome data, to co-develop models that predict treatment response and molecular subtypes from H&E slides.

Best,
Partnerships team`,
  },
  {
    label: "Biotech: microbiome therapeutics for C. difficile",
    purposes: INDUSTRY,
    text: `Hello,

Our company is developing defined bacterial consortia as live biotherapeutics. Our lead program targets recurrent Clostridioides difficile infection, with a second program in ulcerative colitis. We are looking for investigators studying colonization resistance, bile acid metabolism and the gut microbiome in infection to collaborate on mechanism-of-action studies.

Thanks for any introductions.`,
  },
  {
    label: "Gene therapy company: inherited retinal disease",
    purposes: INDUSTRY,
    text: `Dear Technology Licensing team,

We are a gene therapy company with AAV vectors for inherited retinal degenerations, including retinitis pigmentosa. We would like to connect with ophthalmology investigators who study retinal degeneration, photoreceptor biology and gene therapy, both for preclinical collaboration and possible future trials.

Kind regards,
VP, Research`,
  },

  // Donor interest
  {
    label: "Gift officer note: pancreatic cancer early detection",
    purposes: DONOR,
    text: `Contact report

Met with the prospect and her husband over lunch. Her father died of pancreatic cancer two years ago, diagnosed late. She wants any gift to go toward finding pancreatic cancer earlier, and asked whether we have anyone working on screening high-risk families or on blood tests. Capacity rated $1M+. Next step: propose a visit with a faculty member.`,
  },
  {
    label: "Donor letter: research on autism",
    purposes: DONOR,
    text: `Dear friends at Weill Cornell,

Our grandson was diagnosed with autism when he was three. He is a joy, and we have learned so much from his therapists. We would like to support research that helps children like him, especially work on early diagnosis and on understanding the brain differences in autism. Could someone tell us about the work being done there?

Warmly,
Ruth and Alan`,
  },
  {
    label: "Prospect profile: women's heart health",
    purposes: DONOR,
    text: `PROSPECT SUMMARY

Family foundation, two trustees. Giving history centers on women's health. Trustees have expressed strong interest in heart disease in women: under-diagnosis of heart attacks, pregnancy-related heart conditions, and heart disease after menopause. They would like to fund a named research effort and meet the physicians leading it.`,
  },
  {
    label: "Donor email after a Parkinson's diagnosis",
    purposes: DONOR,
    text: `Hi Jen,

Thanks again for the dinner. As I mentioned, I was diagnosed with Parkinson's last year. I'm doing well, but I want to put my resources behind research. I'm curious about anything that might slow the disease down, and about deep brain stimulation. Who should I talk to?

Best,
Mark`,
  },
  {
    label: "Event follow-up: childhood leukemia",
    purposes: DONOR,
    text: `Follow-up from the spring gala

The couple at table 12 were very moved by the talk on childhood cancer. Their niece was treated for acute lymphoblastic leukemia as a child. They asked about research on pediatric leukemia, especially making treatment less toxic and CAR-T cell therapy for children whose leukemia comes back. They would like a tour and to meet researchers.`,
  },
  {
    label: "Family foundation: youth mental health",
    purposes: DONOR,
    text: `Hello,

Our family foundation would like to make a multi-year commitment to mental health in teenagers and young adults. We care about depression, anxiety and suicide prevention, and about getting young people into care early. We would love to learn which researchers at Weill Cornell work in this area before we put together a proposal.

All the best,
Executive Director`,
  },
  {
    label: "Planned giving conversation: macular degeneration",
    purposes: DONOR,
    text: `Notes from planned giving visit

Donor (late 80s) has age-related macular degeneration and is losing central vision. She is including Weill Cornell in her estate plans and would like the bequest to support research on vision loss, particularly macular degeneration and retinal disease. She asked for a letter from a researcher describing current work.`,
  },
  {
    label: "Board member's interest: ALS",
    purposes: DONOR,
    text: `From a board member:

A close friend of mine has ALS and it has been devastating to watch. I'd like to see what we are doing on ALS and motor neuron disease and whether a gift could make a real difference. Can you set up a conversation with the people leading that work?`,
  },

  // Press comment
  {
    label: "Reporter on deadline: measles and vaccine hesitancy",
    purposes: PRESS,
    text: `Hi, I'm a health reporter at a national outlet working on a story about the rise in measles cases and declining childhood vaccination rates. I'm looking for a physician or researcher who can speak to measles complications, herd immunity and vaccine hesitancy among parents. Deadline is 3pm tomorrow. Phone or Zoom is fine.`,
  },
  {
    label: "Podcast producer: weight-loss drugs",
    purposes: PRESS,
    text: `Hello! I produce a weekly health podcast and we're doing an episode on GLP-1 drugs like semaglutide and tirzepatide: how they work, what happens when people stop taking them, and effects beyond weight loss such as on heart disease. Is there an obesity or diabetes researcher who could join us for a 40-minute taped conversation next week?`,
  },
  {
    label: "TV segment: breast cancer screening at 40",
    purposes: PRESS,
    text: `URGENT – morning show segment

We're booking a guest for a live segment Thursday on the new recommendation that women start mammograms at 40: why the age changed, what women with dense breasts should know about extra imaging such as ultrasound or MRI, and how breast cancer risk is assessed. Looking for a breast imaging doctor or breast cancer researcher. Please reply ASAP.`,
  },
  {
    label: "Health reporter: Alzheimer's blood test",
    purposes: PRESS,
    text: `Hi there,

I'm writing about the new blood tests for Alzheimer's disease that measure p-tau and amyloid. I'd like to talk with a neurologist or researcher about how accurate they are, who should get tested, and what a positive result means now that anti-amyloid drugs are available. My deadline is end of week.

Thanks,
Science desk`,
  },
  {
    label: "Journalist: RSV vaccines for infants and older adults",
    purposes: PRESS,
    text: `Media inquiry

Reporter is writing about respiratory syncytial virus (RSV) ahead of the winter season: the new RSV vaccines for older adults and in pregnancy, the monoclonal antibody given to infants, and how much they have reduced hospitalizations. Wants an infectious disease physician or vaccine researcher for a phone interview today.`,
  },
  {
    label: "Magazine writer: teens, screens and sleep",
    purposes: PRESS,
    text: `Hi,

I'm a freelance writer working on a feature for a parenting magazine about teenagers and sleep: how smartphones and social media at night affect sleep, mood and school performance, and what parents can actually do. I'd love to interview a sleep researcher or adolescent psychiatrist. Flexible on timing over the next two weeks.`,
  },
  {
    label: "Wire service: colorectal cancer in young adults",
    purposes: PRESS,
    text: `Request from a wire service reporter:

Story on why colorectal cancer is rising among adults under 50. Looking for a gastroenterologist or cancer researcher to explain possible causes (diet, obesity, the microbiome), warning signs younger people miss, and the move to start screening at 45. Interview by phone, deadline Monday.`,
  },
  {
    label: "Newspaper: teen vaping",
    purposes: PRESS,
    text: `Good afternoon,

I cover education and health for a metro newspaper. I'm reporting on vaping among high school students, including nicotine addiction, flavored e-cigarettes and effects on the lungs. Could you connect me with a pediatrician or researcher who studies adolescent tobacco and e-cigarette use?

Regards`,
  },

  // Technical expertise
  {
    label: "Lab needs help: single-cell RNA-seq of tumors",
    purposes: TECHNICAL,
    text: `Hi,

My lab has generated single-cell RNA sequencing data from about 30 tumor biopsies (10x Genomics) and we are struggling with batch correction, cell type annotation of the immune compartment, and trajectory analysis. Is there anyone at WCM with deep experience in single-cell transcriptomics analysis who might consult or collaborate?

Thanks,
Postdoc, Medicine`,
  },
  {
    label: "Structural biology ask: cryo-EM of a membrane protein",
    purposes: TECHNICAL,
    text: `Dear colleagues,

We have purified a multi-pass membrane transporter in detergent and nanodiscs and want to determine its structure by cryo-electron microscopy. We need help with grid optimization, data collection and processing. Who here does single-particle cryo-EM of membrane proteins?`,
  },
  {
    label: "Spatial transcriptomics in brain tissue",
    purposes: TECHNICAL,
    text: `Hello,

We are planning a spatial transcriptomics study of human postmortem brain tissue from people with neurodegenerative disease. We'd like to talk to anyone who has run spatial transcriptomic or in situ sequencing platforms on brain sections, and to people who analyze spatial gene expression data.`,
  },
  {
    label: "CRISPR screens in primary T cells",
    purposes: TECHNICAL,
    text: `Quick question for the group:

We want to run pooled CRISPR knockout screens in primary human T cells to find regulators of T cell exhaustion. Is anyone at WCM doing genome-wide or targeted CRISPR screens in primary immune cells who might share protocols or collaborate on library design and analysis?`,
  },
  {
    label: "Plasma proteomics by mass spectrometry",
    purposes: TECHNICAL,
    text: `Hi all,

We have plasma samples from 400 patients in a cardiovascular cohort and want to do untargeted proteomics by mass spectrometry to find biomarkers of disease progression. Looking for expertise in plasma proteomics, sample preparation and depletion, and proteomic data analysis.`,
  },
  {
    label: "Patient-derived intestinal organoids",
    purposes: TECHNICAL,
    text: `Hello,

Our group would like to establish organoid cultures from patient intestinal biopsies and use them to study epithelial barrier function and responses to inflammatory cytokines. Who at Weill Cornell has experience growing and differentiating intestinal organoids?`,
  },
  {
    label: "High-parameter flow cytometry",
    purposes: TECHNICAL,
    text: `Dear colleagues,

We are profiling immune cells in blood and tumor samples from a clinical trial and want to move from 8-color flow cytometry to high-parameter spectral flow cytometry or mass cytometry (CyTOF). We need advice on panel design and on analysis of high-dimensional cytometry data. Who at WCM does this?`,
  },
  {
    label: "Two-photon imaging of neural activity",
    purposes: TECHNICAL,
    text: `Hi,

We study cortical circuits in mice and want to add in vivo two-photon calcium imaging of neuronal activity in awake, behaving animals. We are looking for people with experience in two-photon microscopy, cranial window surgery and analysis of calcium imaging data.`,
  },

  // Clinical expertise
  {
    label: "Sponsor seeking trial sites: ulcerative colitis",
    purposes: CLINICAL,
    text: `Site feasibility request

Protocol: Phase 3, randomized, placebo-controlled study of an oral small molecule in adults with moderately to severely active ulcerative colitis.
We are identifying US sites with gastroenterologists experienced in inflammatory bowel disease trials and access to UC patients who have failed biologic therapy. Please indicate interest by completing the attached questionnaire.`,
  },
  {
    label: "Advisory board invitation: heart failure",
    purposes: CLINICAL,
    text: `Dear Doctor,

We are convening a clinical advisory board for an implantable device in heart failure with preserved ejection fraction. We seek cardiologists who treat heart failure and have led device or drug trials in HFpEF. The board will meet twice a year.

Sincerely,
Medical Affairs`,
  },
  {
    label: "CRO feasibility: prostate cancer",
    purposes: CLINICAL,
    text: `Hello,

On behalf of a sponsor, our CRO is assessing sites for a phase 3 trial of a PSMA-targeted radioligand therapy in men with metastatic prostate cancer. Sites need urologic oncologists or medical oncologists who treat advanced prostate cancer, access to PSMA PET imaging, and experience with prostate cancer trials. Can you suggest investigators?`,
  },
  {
    label: "Patient group forming an advisory board: sickle cell disease",
    purposes: CLINICAL,
    text: `Hi,

Our patient advocacy organization is forming a medical advisory board for sickle cell disease. We are looking for hematologists who care for adults and children with sickle cell disease, ideally with research on pain crises, gene therapy or transition from pediatric to adult care.

Thank you!`,
  },
  {
    label: "Advisory board: migraine prevention",
    purposes: CLINICAL,
    text: `Invitation to advise

A pharmaceutical company is assembling a scientific advisory board on migraine prevention, including CGRP-targeted therapies and treatment of chronic migraine. They are looking for headache specialists and neurologists who see migraine patients and have published or run trials in this area.`,
  },
  {
    label: "Advisory board: multiple sclerosis",
    purposes: CLINICAL,
    text: `Dear Doctor,

We are forming a medical advisory board for a new treatment for relapsing and progressive multiple sclerosis. We are looking for neurologists who care for patients with MS, ideally with experience running MS clinical trials and with research on disease progression and MRI outcomes.

Sincerely,
Medical Affairs`,
  },
  {
    label: "Device company: transcatheter valve advisory panel",
    purposes: CLINICAL,
    text: `Hi,

We're a structural heart company developing a new transcatheter aortic valve for patients with aortic stenosis. We'd like to recruit interventional cardiologists and cardiac surgeons with TAVR experience for a clinical advisory panel and as potential investigators in our pivotal trial.

Regards,
Clinical Affairs`,
  },
  {
    label: "Trial sites: children with type 1 diabetes",
    purposes: CLINICAL,
    text: `Study recruitment of sites

A multicenter trial of an automated insulin delivery (closed-loop) system in children aged 2 to 6 with type 1 diabetes is seeking pediatric endocrinologists who care for young children with diabetes and have experience with insulin pumps and continuous glucose monitoring.`,
  },
];

/** The "Try an example" menu: `examplesFor` grouped by the purpose each opens, the current
 *  purpose first, then the others in `available` order. Each label splits at its first ": " into
 *  who is asking and the topic; a label with no colon is all topic. */
export function exampleGroups(
  available: readonly MatchaPurpose[],
  current: MatchaPurpose,
): {
  purpose: MatchaPurpose;
  items: { example: MatchaExample; topic: string; role: string; preview: string }[];
}[] {
  const all = examplesFor(available, current);
  const order = [current, ...available.filter((p) => p !== current)];
  return order
    .map((purpose) => ({
      purpose,
      items: all
        .filter((e) => e.purpose === purpose)
        .map(({ example }) => {
          const at = example.label.indexOf(": ");
          const topic = at < 0 ? example.label : example.label.slice(at + 2);
          const flat = example.text.replace(/\s+/g, " ").trim();
          return {
            example,
            topic: topic.charAt(0).toUpperCase() + topic.slice(1),
            role: at < 0 ? "" : example.label.slice(0, at),
            preview: flat.length > 110 ? `${flat.slice(0, 110).trimEnd()}…` : flat,
          };
        }),
    }))
    .filter((g) => g.items.length > 0);
}
