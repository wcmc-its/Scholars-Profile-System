/**
 * Plain-language names and one-line descriptions for the imports listed on
 * `/edit/etl-status`.
 *
 * The keys are `etl_run.source` strings — the exact values the ETLs write, the
 * same keys `TRACKED` in `lib/etl/freshness-policy.ts` is keyed by. They read
 * like internal jargon because they ARE internal jargon (`COI-Gap`,
 * `ReCiterAI-projection`), and the audience for that page is a non-technical
 * superuser deciding whether anything on it is their problem. So the page shows
 * the label first and keeps the raw key beside it in small type, which is what
 * anyone reporting the problem onward to ITS has to quote.
 *
 * Copy only. This module imports NOTHING — same rule as freshness-policy, and
 * for the same reason: it has to stay safe to pull into any surface, including
 * one that ends up in the client bundle.
 *
 * A source with no entry here is NOT an error: `sourceLabel` falls back to the
 * raw key, so a newly tracked import renders as itself rather than as a blank
 * line on a status board. Adding the copy is a follow-up, not a prerequisite.
 */
export type EtlSourceOrigin = "external" | "internal";

export type EtlSourceSystem = "scholars" | "reciter" | "reciterai";

export const SYSTEM_LABELS: Readonly<Record<EtlSourceSystem, string>> = {
  scholars: "Scholars",
  reciter: "ReCiter",
  reciterai: "ReciterAI",
};

/** Insertion order is the order the subject filter lists them in. */
export const SUBJECT_LABELS = {
  people: "People & identity",
  orcid: "ORCID",
  publications: "Publications",
  funding: "Funding",
  clinical: "Clinical Research",
  inventions: "Inventions",
  areas: "Research areas",
  methods: "Methods & cores",
  mentoring: "Mentoring",
  compliance: "Compliance",
  cancer: "Cancer Center",
  news: "News & honors",
  site: "Site upkeep",
} as const;

export type EtlSourceSubject = keyof typeof SUBJECT_LABELS;

export type EtlSourceCopy = {
  /** What this import gives a reader, in their words. */
  readonly label: string;
  /** One sentence on what breaks on a profile when it stops. */
  readonly description: string;
  /**
   * `"external"` — this import's DATA comes from a system nobody on this repo
   * operates (NIH, NSF, Gates, PubMed, the WCM Enterprise Directory, ASMS,
   * Jenzabar, POPS, ReCiterDB, ReCiterAI's S3/DynamoDB artifacts, ...). A
   * failure here is frequently "wait for them" or "tell that team," not
   * "restart our container."
   * `"internal"` — this import only reads and recomputes data already sitting
   * in this app's own Aurora tables (a health check, a stats rollup, an
   * index/cache rebuild, a cross-reference between two tables we already
   * populated). A failure here is ours to fix.
   *
   * Deliberately NOT the `external` flag in `cdk/lib/etl-stack.ts` — that one
   * means "needs a Secrets Manager credential wired," a build/deploy concern
   * that disagrees with this in both directions: NSF/NIH RePORTER are public,
   * no-credential APIs (cdk marks some `external:false`) despite plainly being
   * outside data sources, and Headshot hits directory.weill.cornell.edu the
   * same way. This field is graded from what each entrypoint actually reads
   * at runtime (etl/<name>/index.ts and its one-hop imports), not from how
   * its ECS task is wired.
   */
  readonly origin: EtlSourceOrigin;
  /**
   * Which system RUNS the job. Omitted = this app's own ETL (`"scholars"`).
   * Set only on the rows mirrored from another system's run ledger: the
   * ReCiter cluster jobs and the ReciterAI jobs. Not the same as `origin`,
   * which says where the DATA comes from: `ReCiter` (Publications) reads
   * external data but is a Scholars-run import.
   */
  readonly system?: EtlSourceSystem;
  /** What the import feeds, for the subject filter. One per import: its main one. */
  readonly subject: EtlSourceSubject;
};

export const SOURCE_COPY: Readonly<Record<string, EtlSourceCopy>> = {
  ED: {
    label: "People & Appointments",
    description: "Who has a profile, plus name, title, rank, department and division.",
    origin: "external", // WCM Enterprise Directory (LDAP)
    subject: "people",
  },
  "ED-Admins": {
    label: "Department Editor Access",
    description: "Sets which staff may edit the profiles in their department, division or center.",
    origin: "external", // WCM Enterprise Directory (LDAP)
    subject: "people",
  },
  "CTSC-Roster": {
    label: "CTSC Roster",
    description:
      "Clinical & Translational Science Center investigators and trainees; not used for publications.",
    origin: "external", // CTSC investigators-and-trainees feed
    subject: "people",
  },
  ReCiter: {
    label: "Publications",
    description: "Journal articles on each profile, with authors, journal, year and DOI.",
    origin: "external", // sibling ReCiterDB
    subject: "publications",
  },
  "ReCiter-COI-Statements": {
    label: "Competing Interest Statements",
    description: "The competing-interests note on each paper; feeds Conflict-of-Interest Gaps.",
    origin: "external", // sibling ReCiterDB
    subject: "compliance",
  },
  ASMS: {
    label: "Education & Training",
    description: "Degrees, schools and training years in the Education panel.",
    origin: "external", // ASMS (MSSQL)
    subject: "people",
  },
  InfoEd: {
    label: "Grants & Funding",
    description: "Grant awards and funding history: sponsor, title, role and dates.",
    origin: "external", // InfoEd (MSSQL)
    subject: "funding",
  },
  COI: {
    label: "Conflict-of-Interest Disclosures",
    description: "Outside organization ties in the profile's External relationships section.",
    origin: "external", // WCM COI + FRT SQL Server
    subject: "compliance",
  },
  "COI-Gap": {
    label: "Conflict-of-Interest Gaps",
    description: "Companies named in a scholar's papers that their disclosures don't list.",
    origin: "internal", // cross-references two tables this app already populated
    subject: "compliance",
  },
  Jenzabar: {
    label: "PhD Thesis Advisors",
    description: "PhD and MD-PhD thesis advisor and student pairs in the Mentoring list.",
    origin: "external", // Jenzabar (MSSQL)
    subject: "mentoring",
  },
  FRT: {
    label: "Faculty Review Tool Mentees",
    description: "Mentees faculty report in their annual review, offered as suggestions in Mentees.",
    origin: "external", // WCM COI + FRT SQL Server
    subject: "mentoring",
  },
  "ReCiterAI-projection": {
    label: "Research Topics & Scores",
    description: "Research topic pages, their ranked scholars, and per-paper impact scores.",
    origin: "external", // ReCiterAI-published DynamoDB records
    subject: "areas",
  },
  "Identity-orcid": {
    label: "ORCID Researcher IDs",
    description: "Each scholar's ORCID iD, used by search engines and shown in the editor.",
    origin: "external", // WCM Identity DynamoDB table
    subject: "orcid",
  },
  "Scholar-active-export": {
    label: "Active scholars for Publication Manager",
    description:
      "The list of active scholars Publication Manager reads to show their ORCID iD as read-only, with a link to change it in Scholars.",
    origin: "external", // WCM ReciterDB
    subject: "orcid",
  },
  "RPM-orcid-candidates": {
    label: "ORCID candidates from Publication Manager",
    description:
      "ORCID iDs the ReCiter Publication Manager has inferred from a scholar's accepted publications, or an administrator entered there. Feeds the ORCID coverage dashboard only.",
    origin: "external", // WCM ReciterDB
    subject: "orcid",
  },
  "ORCID-authorship-impact": {
    label: "Open authorship rows by ORCID iD",
    description:
      "How many publications awaiting review in Publication Manager carry each ORCID iD. Feeds the ORCID coverage dashboard only.",
    origin: "external", // WCM ReciterDB (authorship_review)
    subject: "orcid",
  },
  "ORCID-registry": {
    label: "ORCID registry sweep",
    description:
      "ORCID iDs from the public ORCID registry matched to scholars by WCM email or by name plus shared publications. Feeds the ORCID coverage dashboard only.",
    origin: "external", // pub.orcid.org public API
    subject: "orcid",
  },
  "ORCID-evidence": {
    label: "ORCID candidate evidence",
    description:
      "The evidence on each candidate ORCID iD (a verified email, the institution, shared papers, name agreement, competing scholars) read from its public ORCID record, with each work's PubMed ID (NCBI) and ReCiter status. Feeds the ORCID librarian queue.",
    origin: "external", // pub.orcid.org public API, NCBI E-utilities, ReciterDB
    subject: "orcid",
  },
  "ORCID-push": {
    label: "ORCID iDs pushed to Identity",
    description:
      "Copies each scholar's ORCID iD on file in SPS into the WCM Identity record so ReCiter and Publication Manager see it; nightly, compare-then-write.",
    origin: "external", // ReCiter engine API → WCM Identity (DynamoDB)
    subject: "orcid",
  },
  Tools: {
    label: "Methods & Tools",
    description: "Fills the Methods & tools list of techniques and models on profiles.",
    origin: "external", // ReCiterAI-published S3 artifacts
    subject: "methods",
  },
  FamilySensitivity: {
    label: "Sensitive Method Gating",
    description: "Hides animal-model methods from public profiles; owners and admins see them.",
    origin: "internal", // curated CSV checked into this repo, no live outside read
    subject: "methods",
  },
  FamilySuppression: {
    label: "Hidden Generic Methods",
    description: "Hides generic methods, like common statistical tests, from all profiles.",
    origin: "internal", // curated CSV checked into this repo, no live outside read
    subject: "methods",
  },
  MeshCoverage: {
    label: "Search Topic Weighting",
    description: "Measures how common each subject heading is in WCM papers, to rank search.",
    origin: "internal", // recomputed from this app's own publication/mesh tables
    subject: "site",
  },
  RosterProminence: {
    label: "Roster Ordering",
    description: "Ranks scholars by leadership and research activity for the /edit rosters.",
    origin: "internal", // recomputed from this app's own scholar/grant/role tables
    subject: "people",
  },
  MeshAnchor: {
    label: "Research Area Links",
    description: "Links paper subject headings to the research areas people browse by.",
    origin: "internal", // curated CSV + this app's own tables
    subject: "areas",
  },
  MeshAlias: {
    label: "Search Term Synonyms",
    description: "Maps WCM specialty names, like Cardiothoracic Surgery, to subject headings.",
    origin: "internal", // curated CSV checked into this repo, no live outside read
    subject: "site",
  },
  PubMedRetractions: {
    label: "Retracted Paper Removal",
    description: "Removes papers PubMed has retracted from profiles and search results.",
    origin: "external", // PubMed E-utilities
    subject: "publications",
  },
  SearchIndex: {
    label: "Site Search Refresh",
    description: "Refreshes search for people, publications, grants and funding opportunities.",
    origin: "internal", // rebuilds this app's own OpenSearch index from Aurora
    subject: "site",
  },
  Revalidate: {
    label: "Public Page Refresh",
    description: "Refreshes the home, topic, department and browse pages with new data.",
    origin: "internal", // this app's own /api/revalidate
    subject: "site",
  },
  Integrity: {
    label: "Nightly Data Health Check",
    description: "Checks each night's updates produced sensible data, and alerts if not.",
    origin: "internal", // checks this app's own OpenSearch count against its own Aurora rows
    subject: "site",
  },
  Completeness: {
    label: "Profile Completeness Stats",
    description: "Weekly tally of profiles that have an overview and a confirmed publication.",
    origin: "internal", // stats rollup over this app's own Aurora tables
    subject: "site",
  },
  Headshot: {
    label: "Profile Photo Check",
    description: "Checks which scholars are missing a photo in the campus directory.",
    origin: "external", // directory.weill.cornell.edu
    subject: "people",
  },
  HeadshotMissing: {
    label: "New Profile Photo Check",
    description: "Nightly re-check of scholars with no photo, so a newly added one appears.",
    origin: "external", // directory.weill.cornell.edu
    subject: "people",
  },
  CancerCenterCollabReport: {
    label: "Cancer Center Collaboration Report",
    description: "Weekly collaboration and cancer-relevance numbers behind a Cancer Center's Reports tab.",
    origin: "internal", // Aurora-only rollup
    subject: "cancer",
  },
  Reporter: {
    label: "NIH Award Details",
    description: "Adds NIH award summaries and the papers each award funded.",
    origin: "external", // NIH RePORTER + sibling ReCiterDB
    subject: "funding",
  },
  NSF: {
    label: "NSF Award Summaries",
    description: "Adds project summaries to National Science Foundation awards.",
    origin: "external", // NSF Awards API
    subject: "funding",
  },
  Gates: {
    label: "Gates Foundation Summaries",
    description: "Adds project summaries to Gates Foundation awards.",
    origin: "external", // Gates Foundation public CSV
    subject: "funding",
  },
  NihProfile: {
    label: "NIH Researcher Match",
    description: "Matches scholars to their NIH researcher ID for the NIH portfolio link.",
    origin: "external", // NIH RePORTER
    subject: "funding",
  },
  POPS: {
    label: "Clinical Specialties",
    description: "Adds board certifications and specialties so clinicians turn up in search.",
    origin: "external", // WCM POPS physician directory
    subject: "people",
  },
  ReporterGrants: {
    label: "NIH Awards From Elsewhere",
    description: "Adds NIH awards from prior institutions to a scholar's funding list.",
    origin: "external", // NIH RePORTER
    subject: "funding",
  },
  ClinicalTrials: {
    label: "Clinical Trials",
    description: "Adds the clinical trials each scholar leads as principal investigator.",
    origin: "external", // sibling ReCiterDB
    subject: "clinical",
  },
  MyNCBI: {
    label: "NIH Bibliographies",
    description: "Reads the public MyNCBI bibliography linked on a scholar's own NIH biosketch.",
    origin: "external", // ncbi.nlm.nih.gov
    subject: "publications",
  },
  "Identity-Links": {
    label: "Cross-Campus Duplicates",
    description: "Finds WCM scholars who probably also hold a Cornell Ithaca NetID, for a superuser report.",
    origin: "external", // sibling ReCiterDB (Cornell roster)
    subject: "people",
  },
  "Ithaca-Roster": {
    label: "Cornell Ithaca Roster",
    description: "Loads Cornell Ithaca faculty, postdocs and grad students as hidden records for ORCID curation.",
    origin: "external", // sibling ReCiterDB (Cornell roster)
    subject: "people",
  },
  "Research-Security": {
    label: "Research Security Screen",
    description: "Copies the watch-list co-publication screen for the research security dashboard.",
    origin: "external", // sibling ReCiterDB (watchlist_match, watchlist_funding_flag)
    subject: "compliance",
  },
  "InfoEd-Biosketch": {
    label: "NIH Biosketches",
    description: "Reads NIH biosketches from InfoEd grant applications for ORCID iDs and statement text.",
    origin: "external", // InfoEd proposal attachments
    subject: "orcid",
  },
  DataSharing: {
    label: "Dataset Deposits",
    description: "Adds a scholar's shared research datasets to their profile's Datasets section.",
    origin: "external", // sibling ReCiterDB
    subject: "publications",
  },
  // #3348 — the five ReCiterDB mentoring/cited-by bridge imports (weekly).
  "Mentee-Copubs-Import": {
    label: "Mentee Co-publications",
    description: "Counts the papers each mentor co-authored with their mentees, for the profile mentoring section.",
    origin: "external",
    subject: "mentoring",
  },
  "AOC-Mentee-Import": {
    label: "MD Scholarly-Project Mentees",
    description: "Loads Areas of Concentration mentor and student pairs from ReCiterDB.",
    origin: "external",
    subject: "mentoring",
  },
  "Mentee-Copub-List-Import": {
    label: "Mentee Co-publication Lists",
    description: "Lists the papers behind each mentor and mentee co-publication count, with their authors.",
    origin: "external",
    subject: "mentoring",
  },
  "Learner-Pubs-Import": {
    label: "MD Learner Publications",
    description: "Loads all publications by Areas of Concentration students, for the mentored-publications report.",
    origin: "external",
    subject: "mentoring",
  },
  "Publication-Citing-Import": {
    label: "Cited-by Lists",
    description: "Loads which papers cite each publication, for the publication detail view.",
    origin: "external",
    subject: "publications",
  },
  Technology: {
    label: "Available Technologies",
    description: "Adds a scholar's licensable inventions from the WCM technology portfolio.",
    origin: "external", // innovation.weill.cornell.edu
    subject: "inventions",
  },
  News: {
    label: "News Mentions",
    description: "Adds WCM Newsroom stories that mention a scholar to their profile.",
    origin: "external", // news.weill.cornell.edu
    subject: "news",
  },
  FundingDigest: {
    label: "Funding Digest",
    description: "Submits new opportunities from the Research Dean's weekly funding email to Matcha: Grants.",
    origin: "external", // Research Dean digest, via SES to S3, then ReciterAI
    subject: "funding",
  },
  "AreaSignal-inputs": {
    label: "Grants and Trials for Research Areas",
    description:
      "Sends the text of eligible grants and clinical trials to the ReciterAI system to be matched to research areas.",
    origin: "internal", // reads SPS-DB grants and trials; writes the ReciterAI queue
    subject: "areas",
  },
  HonorsLists: {
    label: "Honor Lists",
    description:
      "Checks public honor lists (academies, fellowships) for Weill Cornell scholars and queues each new match for curator approval.",
    origin: "external", // public roster pages of the conferring bodies
    subject: "news",
  },
  TranslationalPortfolio: {
    label: "Translational Portfolio Publications",
    description: "Copies the publications report 26 counts into one table each night, so the report loads quickly.",
    origin: "internal", // SPS-DB publication_author + publication only
    subject: "publications",
  },
  CenterPubRelevance: {
    label: "Cancer Relevance of Center Publications",
    description: "Scores center members' new papers for cancer relevance in center reports.",
    origin: "external", // PubMed EFetch affiliations + Bedrock scoring
    subject: "cancer",
  },
  Nci2aGrantDisease: {
    label: "NCI Table 2A Grant Disease Areas",
    description: "Suggests the disease areas each NCI Table 2A grant studies, from its own title and abstract.",
    origin: "external", // Bedrock classification
    subject: "cancer",
  },
  CancerCenterDiseaseAssignment: {
    label: "Cancer Center Disease Assignments",
    description: "Proposes disease-area assignments for Cancer Center members to curate.",
    origin: "internal", // SPS-DB taxonomy + person rollup only
    subject: "cancer",
  },
  CancerTaxonomy: {
    label: "Cancer Taxonomy",
    description: "Works out which MeSH headings count as cancer, and which disease area each belongs to.",
    origin: "internal", // checked-in ruleset + SPS-DB MeSH table only
    subject: "cancer",
  },
  JournalImpactFactor: {
    label: "Journal Impact Factors",
    description: "Journal impact factors used in publication reports.",
    origin: "external", // ReCiterDB JCR snapshot
    subject: "publications",
  },
  PolicyCitations: {
    label: "Guideline and Policy Citations",
    description:
      "Guidelines, systematic reviews, health-authority documents and registered clinical trials that cite our publications.",
    origin: "external", // PubMed + NCBI Bookshelf + ClinicalTrials.gov + ReCiterDB citation links
    subject: "publications",
  },
  ClinicalCitations: {
    label: "Clinical Citations",
    description: "Clinical trials, clinical studies and guidelines that cite our publications.",
    origin: "external", // ReCiterDB clinical citation links (iCite) + PubMed
    subject: "clinical",
  },
  PatentCitations: {
    label: "Patent Citations",
    description: "US patents that cite our publications, rebuilt every week from the latest Reliance on Science release.",
    origin: "external", // Reliance on Science (Zenodo) + USPTO PatentsView, extracted in the weekly ETL task
    subject: "publications",
  },
  CitationLinks: {
    label: "Citation Links",
    description: "Which of our publications cite which of our other publications.",
    origin: "external", // ReCiterDB citation links (iCite)
    subject: "publications",
  },
  PubMedSystematicReviews: {
    label: "Systematic Review Flags",
    description: "Records which of our publications PubMed classifies as systematic reviews.",
    origin: "external", // PubMed E-utilities
    subject: "publications",
  },
  FundableWork: {
    label: "Fundable Work",
    description: "Conference abstracts and preprints scored for private-funding potential.",
    origin: "external", // OpenAlex + ReCiterDB
    subject: "funding",
  },
  FeedbackDigest: {
    label: "Feedback Digest Email",
    description: "Emails the weekly summary of site feedback to the Scholars team.",
    origin: "internal", // SPS-DB feedback rows, sent via SES
    subject: "site",
  },
  OrcidCampaign: {
    label: "ORCID Invitation Emails",
    description: "Emails people who have not connected their ORCID iD: one invitation, then one reminder.",
    origin: "internal", // SPS-DB scholar rows, sent via SES
    subject: "orcid",
  },
  "ED-EmailVisibility-Import": {
    label: "Email Visibility",
    description: "Whether each scholar's email address is shown on their profile.",
    origin: "external", // WCM Enterprise Directory release codes, via S3
    subject: "people",
  },
  NewsClips: {
    label: "Media highlights",
    description: "Queues press clips from the daily \"WCM in the News\" email for comms review.",
    origin: "external", // External Affairs digest, via SES to S3
    subject: "news",
  },
  Spotlight: {
    label: "Homepage Spotlight",
    description: "Refreshes the Spotlight research cards on the home page.",
    origin: "external", // ReCiterAI-published S3 artifacts
    subject: "news",
  },
  Hierarchy: {
    label: "Research Subareas",
    description: "Refreshes the subarea names listed under each research area.",
    origin: "external", // ReCiterAI-published S3 artifacts
    subject: "areas",
  },
  SearchReconcile: {
    label: "Search Update Safety Net",
    description: "Retries a hide or suppression that didn't reach search results the first time.",
    origin: "internal", // reconciles this app's own OpenSearch state against Aurora
    subject: "site",
  },
  CdnReconcile: {
    label: "Cached Page Refresh Retries",
    description: "Retries clearing a page's cached copy after an edit, so visitors stop seeing the old version.",
    origin: "internal", // this app's own CloudFront invalidation
    subject: "site",
  },
  // The four below are NOT imports into this site. They are the scheduled jobs
  // in the ReciterAI system that PRODUCE the data several rows above depend
  // on. They are listed here because those rows can only report whether this
  // site's import ran -- if the ReciterAI job behind one stops, the import
  // keeps succeeding on the last data it published and stays green. Each
  // description says which of the rows above it stands behind, because that is
  // the question somebody has when one of these turns red.
  "ReciterAI-enrichment": {
    label: "ReciterAI: Daily Summaries",
    description:
      "The nightly ReciterAI job that writes each new publication's plain-language summary and impact score.",
    origin: "external", // ReCiterAI-run job, read from its own run ledger
    system: "reciterai",
    subject: "publications",
  },
  "ReciterAI-hot-path": {
    label: "ReciterAI: Weekly Scoring",
    description:
      "The weekly ReciterAI job that scores new publications and files them under research areas. Stands behind Research Topics & Scores.",
    origin: "external", // ReCiterAI-run job, read from its own run ledger
    system: "reciterai",
    subject: "publications",
  },
  "ReciterAI-tools": {
    label: "ReciterAI: Weekly Methods & Tools",
    description:
      "The weekly ReciterAI job that adds methods and tools from new publications. Stands behind Methods & Tools. Skipping a week with nothing new is normal; not running at all is not.",
    origin: "external", // ReCiterAI-run job, read from its own run ledger
    system: "reciterai",
    subject: "methods",
  },
  // The ReCiter-side cluster jobs, read from reciterdb's own run ledger.
  "ReCiter-batch": {
    label: "ReCiter: Nightly Publication Matching",
    description:
      "The nightly ReCiter job that finds and scores candidate publications for every scholar. When it stops, new publications stop reaching profiles and the review queue.",
    origin: "external",
    system: "reciter",
    subject: "publications",
  },
  "ReCiterDB-nightly": {
    label: "ReCiterDB: Nightly Rebuild",
    description:
      "The nightly job that rebuilds the publication database Scholars copies from. When it stops, Scholars reloads yesterday's publications. Finishing with a failed step still refreshes the core data; the step is named on this page.",
    origin: "external",
    system: "reciter",
    subject: "publications",
  },
  "ReCiterDB-identity": {
    label: "ReCiterDB: Identity Build",
    description:
      "The daily job that builds the list of people ReCiter matches publications to. When it stops, new people get no publication suggestions.",
    origin: "external",
    system: "reciter",
    subject: "people",
  },
  "ReCiterDB-web-seeds": {
    label: "ReCiterDB: Cornell Web Page Crawl",
    description:
      "The weekly crawl of Cornell Ithaca people pages for publications. When it stops, newly listed publications on those pages are not picked up.",
    origin: "external",
    system: "reciter",
    subject: "publications",
  },
  "ReCiterDB-cornell-sync": {
    label: "ReCiterDB: Cornell People Sync",
    description:
      "The monthly job that adds Cornell Ithaca people to ReCiter. When it stops, newly arrived Cornell people are not matched to publications.",
    origin: "external",
    system: "reciter",
    subject: "people",
  },
  "ReciterAI-spotlight-gate": {
    label: "ReciterAI: Spotlight Check",
    description:
      "The monthly ReciterAI check that decides whether the Homepage Spotlight cards need rebuilding. Skipping is normal; not running at all is not.",
    origin: "external", // ReCiterAI-run job, read from its own run ledger
    system: "reciterai",
    subject: "news",
  },
  // These two say "data arrived", not "the job ran" -- the descriptions have to
  // carry that, because it is the difference between the two kinds of row on
  // this page and nothing else on screen shows it.
  "ReciterAI-grants": {
    label: "ReciterAI: Funding Opportunities",
    description:
      "When the ReciterAI system last published a fresh set of funding opportunities. Measures the data, not the job.",
    origin: "external", // ReCiterAI-published S3 artifacts (manifest generated_at)
    system: "reciterai",
    subject: "funding",
  },
  "ReciterAI-area-signals": {
    label: "ReciterAI: Grants and Trials by Area",
    description:
      "When the ReciterAI system last matched queued grants and clinical trials to research areas.",
    origin: "external", // ReciterAI pipeline_area_signals stage ledger
    system: "reciterai",
    subject: "areas",
  },
  "ReciterAI-cores": {
    label: "ReciterAI: Core Facility Usage",
    description:
      "When core facility usage was last scored. Measures the data, not the job, so a quiet stretch with no new publications can look like a pause.",
    origin: "external", // derived from the ReCiterAI-published core rows
    system: "reciterai",
    subject: "methods",
  },
  "ReciterAI-drift": {
    label: "ReciterAI: Quality Drift Check",
    description:
      "The daily ReciterAI check for publications its scoring is losing confidence on. A red row means the check stopped running, not that quality slipped.",
    origin: "external", // ReCiterAI-run job, read from its daily findings row
    system: "reciterai",
    subject: "publications",
  },
  "ReciterAI-taxonomy-drift": {
    label: "ReciterAI: Research Area Drift Check",
    description:
      "The daily ReciterAI check that research areas still match the publications filed under them.",
    origin: "external", // ReCiterAI-run job, read from its daily findings row
    system: "reciterai",
    subject: "areas",
  },
  "ReciterAI-onboarding-detector": {
    label: "ReciterAI: New Faculty Scan",
    description: "The daily ReciterAI scan for faculty who have no research profile data yet.",
    origin: "external", // ReCiterAI-run job, read from its own run ledger
    system: "reciterai",
    subject: "people",
  },
};

/**
 * The name to show for a source. Falls back to the raw `etl_run.source` key: a
 * source this map has not caught up with yet must render as itself, never as a
 * blank name on a row that is otherwise telling somebody something is wrong.
 */
export function sourceLabel(source: string): string {
  return SOURCE_COPY[source]?.label ?? source;
}

/** The one-line description, or null when there is none to show yet. */
export function sourceDescription(source: string): string | null {
  return SOURCE_COPY[source]?.description ?? null;
}

/** @see EtlSourceCopy.origin. Null for a source this map hasn't caught up with. */
export function sourceOrigin(source: string): EtlSourceOrigin | null {
  return SOURCE_COPY[source]?.origin ?? null;
}

/** @see EtlSourceCopy.system. A source this map hasn't caught up with is Scholars-run. */
export function sourceSystem(source: string): EtlSourceSystem {
  return SOURCE_COPY[source]?.system ?? "scholars";
}

/** @see EtlSourceCopy.subject. Null for a source this map hasn't caught up with. */
export function sourceSubject(source: string): EtlSourceSubject | null {
  return SOURCE_COPY[source]?.subject ?? null;
}

/**
 * What each step of the ReCiterDB nightly (`run_all.py` in ReCiterDB) does, for
 * the hover on its name under Running now. Keys are the `job_run.step` values.
 * A step with no entry shows its name and no hover.
 */
export const STEP_COPY: Readonly<Record<string, string>> = {
  externalArticles:
    "Loads publications added from outside ReCiter (for example, ones entered by hand) so tonight's rebuild includes them.",
  externalAbstractImport: "Fetches abstracts for those outside publications.",
  articleEnrichment:
    "Fills in journal details, page numbers, PMCIDs and citation counts for publications added from outside ReCiter.",
  executeFeatureGenerator:
    "Asks ReCiter to look for new publications for people queued for an extra search.",
  retrieveArticles:
    "Copies every person's accepted and suggested publications out of ReCiter into the reporting database.",
  retrieveNIH:
    "Loads NIH citation metrics (iCite: Relative Citation Ratio, citation counts) for every publication. If it fails, yesterday's metrics stay.",
  retrieveReporter:
    "Loads WCM's NIH grants from NIH RePORTER and the publications each grant reports.",
  nightlyIndexing:
    "Rebuilds the reporting tables that Scholars, Publication Manager and reports read from.",
  abstractImport: "Fetches abstracts for publications that do not have one yet.",
  conflictsImport: "Loads the conflict-of-interest statements printed on publications.",
  conflictsRefresh:
    "Sundays: re-checks publications whose conflict-of-interest statement was empty, in case PubMed has since added one.",
  venueInfer: "Assigns a research field to journals and venues seen for the first time.",
  aarScopusLane:
    "Sundays: searches Scopus for WCM papers that ReCiter has not suggested to anyone, for authorship review.",
  aarScopusLaneIthaca: "Sundays: the same Scopus search for Cornell Ithaca papers.",
  aarOpenalexLane:
    "Sundays: searches OpenAlex for WCM conference abstracts and preprints, for authorship review.",
  aarPubmedLane:
    "Searches PubMed for WCM papers that ReCiter has not suggested to anyone, for authorship review.",
  articleOrcids: "Reads the ORCID iDs printed on each paper's author list (from Crossref).",
  orcidSuggestions: "Suggests ORCID iDs for people from the papers they have accepted.",
  authorIdSuggestions: "Suggests Scopus and OpenAlex author IDs for people.",
  importHarvest: "Measures how many publications each outside source would add. Statistics only.",
  orcidAutoAccept:
    "Accepts suggested papers that carry the person's confirmed ORCID iD and score highly.",
  aarEmitConfirmedOrcid:
    "Lists suggested papers that carry a person's confirmed ORCID iD but were not accepted automatically, for review.",
  aarReconcileOpenClassA:
    "Closes authorship-review items whose paper is already on the right person's profile.",
  aarDismissBylineOwner:
    "Closes authorship-review items whose paper the actual author already has.",
  aarReconcileDrift: "Refreshes open authorship-review items whose evidence has changed.",
  externalSupersedeSweep:
    "Retires an accepted publication added from outside ReCiter once the same person has the PubMed version.",
  externalRecordFlags:
    "Flags likely duplicates for Publication Manager's \"Manually added publications\" report.",
  researchSecurity:
    "Screens co-author affiliations and grant funders on WCM and Cornell papers against research-security watch lists.",
};
