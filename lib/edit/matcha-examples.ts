/**
 * Tested example requests per Matcha purpose, revealed under the request box by "Examples".
 * Picking one fills the box; it never runs the search. CLIENT-SAFE (the panel bundles this file);
 * never import `@/lib/db` or anything server-only here.
 */
import type { MatchaPurpose } from "@/lib/edit/matcha-purposes";

export const MATCHA_EXAMPLES: Record<MatchaPurpose, readonly string[]> = {
  general: [
    "The gut microbiome in inflammatory bowel disease",
    "Translational research in Crohn's disease and immune-mediated inflammatory diseases",
    "Researchers studying long COVID and post-acute sequelae of SARS-CoV-2 infection",
    "Machine learning and artificial intelligence applied to medical imaging",
    "Who works on the tumor microenvironment and resistance to cancer immunotherapy?",
    "Treatment of opioid use disorder and overdose prevention",
    "Antimicrobial resistance and the search for new antibiotics",
    "Kidney transplantation and organ rejection",
    "Stem cells and regenerative medicine",
    "Sepsis in the intensive care unit",
  ],
  technical: [
    "Cryo-electron microscopy of membrane proteins",
    "Patient-derived organoids for drug testing",
    "Mass spectrometry proteomics",
    "Pooled genome-wide CRISPR-Cas9 knockout screens",
    "Spatial transcriptomics",
    "Flow cytometry and immunophenotyping",
    "Whole-genome sequencing of tumors",
    "Functional MRI of the human brain",
    "Using electronic health record data for clinical research",
    "Metabolomics",
  ],
  industry: [
    "A biotech company developing antibody-drug conjugates for solid tumors wants academic partners in tumor antigen discovery and preclinical models.",
    "An AI startup wants clinical and research partners to validate deep learning models for digital pathology.",
    "A diagnostics company wants to partner on liquid biopsy and circulating tumor DNA for early cancer detection.",
    "A pharmaceutical company seeks partners in antibiotic discovery against drug-resistant bacteria.",
    "A biotech focused on personalized cancer vaccines and neoantigens seeks collaborators.",
    "A company developing gene therapies for inherited diseases of the eye wants research partners.",
    "A medical device company wants collaborators in transcatheter heart valve procedures.",
    "A biotech developing CAR-T cell therapies for blood cancers seeks academic collaborators.",
    "A biotech developing treatments for treatment-resistant depression seeks academic partners.",
    "A pharmaceutical company developing GLP-1 based therapies wants partners studying obesity and metabolic disease.",
  ],
  donor: [
    "Early detection and care in heart failure",
    "A donor whose family was affected by pancreatic cancer wants to support research toward earlier diagnosis.",
    "A donor who wants to fund research on healthy aging and preventing dementia.",
    "A grateful patient wants to support breast cancer research.",
    "A donor passionate about women's heart health.",
    "A donor who wants to support research on Parkinson's disease.",
    "A donor interested in stroke prevention and recovery.",
    "A donor focused on lung cancer screening and early detection.",
    "A donor interested in better care for premature babies.",
    "A family who lost a parent to ALS wants to fund research.",
  ],
  press: [
    "GLP-1 drugs like Ozempic and Wegovy for weight loss: benefits and risks",
    "Measles outbreaks and vaccine hesitancy",
    "Bird flu (H5N1) spreading in dairy cattle and the risk to people",
    "Rising rates of colorectal cancer in young adults",
    "New RSV vaccines for older adults and infants",
    "New Alzheimer's drugs like lecanemab and donanemab",
    "Fentanyl overdoses and access to naloxone",
    "Long-term brain effects of concussions in football players",
    "Cannabis use during pregnancy",
    "Alcohol and cancer risk: should drinks carry warning labels?",
  ],
};
