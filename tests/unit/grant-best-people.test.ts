/** Best people for a grant: who may see them, who is left out, and what stands behind each. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { granted, session, opportunity, matches, topics, authors, suppressions, profile } = vi.hoisted(() => ({
  granted: vi.fn(),
  session: vi.fn(),
  opportunity: vi.fn(),
  matches: vi.fn(),
  topics: vi.fn(),
  authors: vi.fn(),
  suppressions: vi.fn(),
  profile: vi.fn(),
}));
vi.mock("@/lib/auth/effective-identity", () => ({ getEffectiveEditSession: session }));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryAdmitsDashboard: granted }));
vi.mock("@/lib/api/profile", () => ({ getScholarFullProfileBySlug: profile }));
vi.mock("@/lib/api/matcha", () => ({ isMatchaEnabled: () => true }));
vi.mock("@/lib/edit/grant-recs", () => ({ isGrantMatchaEnabled: () => true }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      opportunity: { findUnique: opportunity },
      opportunityMatch: { findMany: matches },
      publicationTopic: { findMany: topics },
      publicationAuthor: { findMany: authors },
      suppression: { findMany: suppressions },
      subtopic: {
        findMany: async () => [
          { id: "s1", label: "depression", displayName: "Depression" },
          { id: "s2", label: "hidden", displayName: "Hidden work" },
        ],
      },
    },
  },
}));

import { GET } from "@/app/api/edit/grant-matcha/people/route";
import { evidenceFor, shownMark, workBehind } from "@/lib/grant-match/best-people";
import { closedToFaculty, openToAnyField, withNihCodes } from "@/lib/grant-match/eligibility";

const eligibility = {
  school: "yes", trainee: "?", aimed: "no", staff: "?", early: "?", senior: "?",
  phd: "?", md: "?", part: "?", member: "", window: "", quote: "",
};
const grant = (reading: object | null) => ({
  title: "Effectiveness Trials for Depression",
  mechanism: "R01",
  reading: reading && {
    about: "Depression care", who: "MDs", terms: ["ketamine"], anyField: false, eligibility, rosterHash: "h", ...reading,
  },
});
const match = (cwid: string, over: object = {}) => ({
  cwid, mark: 3, place: 1, closeMark: null, closeWhy: null, closeNote: null,
  opportunity: { title: "Trials", mechanism: null, reading: { eligibility } },
  scholar: {
    slug: cwid, preferredName: `Name ${cwid}`, primaryTitle: "Professor", primaryDepartment: "Psychiatry", appointments: [],
  },
  ...over,
});
const get = (qs = "opp=g1") => GET(new Request(`https://a.example/x?${qs}`) as never);

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({ cwid: "adm001", isSuperuser: true });
  opportunity.mockResolvedValue(grant({}));
  matches.mockResolvedValue([]);
  topics.mockResolvedValue([]);
  authors.mockResolvedValue([]);
  suppressions.mockResolvedValue([]);
});

describe("access", () => {
  it("refuses signed-out and ordinary users before reading anything", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    session.mockResolvedValueOnce(null);
    expect((await get()).status).toBe(401);
    session.mockResolvedValue({ cwid: "fac001", isSuperuser: false });
    expect((await get()).status).toBe(403);
    expect((await get("opp=g1&evidence=a")).status).toBe(403);
    expect(opportunity).not.toHaveBeenCalled();
    expect(matches).not.toHaveBeenCalled();
  });
  it.each([{ isDeveloper: true }, { isObserver: true }])("admits %o, never cached", async (role) => {
    session.mockResolvedValue({ cwid: "dev001", isSuperuser: false, ...role });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("admits someone given the Funding Opportunities dashboard", async () => {
    session.mockResolvedValue({ cwid: "rep001", isSuperuser: false });
    granted.mockResolvedValueOnce(true);
    expect((await get()).status).toBe(200);
    expect(granted).toHaveBeenCalledWith("rep001", "funding");
  });
  it("limits how many profiles one request loads", async () => {
    expect((await get("opp=g1&evidence=a,b,c,d,e,f")).status).toBe(400);
  });
});

describe("states", () => {
  it.each([
    ["no reading", null, { state: "unread" }],
    ["not read against the faculty", { rosterHash: null }, { state: "unread" }],
    ["any field, which never gets a roster read", { rosterHash: null, anyField: true }, { state: "anyField", who: "MDs" }],
    ["closed to our school", { rosterHash: null, eligibility: { ...eligibility, school: "no" } }, { state: "closed", why: "our school can't apply" }],
    ["read, nobody fits", {}, { state: "read", who: "MDs", people: [] }],
  ])("%s", async (_, reading, expected) => {
    opportunity.mockResolvedValue(grant(reading));
    expect(await (await get()).json()).toEqual(expected);
  });
  it.each([
    "Broad Pragmatic Studies Funding",
    "Improving Methods for Conducting Patient-Centered Comparative Clinical Effectiveness Research",
    "International Research Scientist Development Award (IRSDA)",
    "Multi-Site Investigator-Initiated Clinical Trials (Collaborative UG3/UH3)",
    "R3PEATS Grassroots Rigor Projects: Individual Metascience",
    "Bioengineering Partnerships with Industry (U01 Clinical Trial Optional)",
    "Integrated Data Systems &amp; Services (IDSS)",
    "Computational and Data-Enabled Science and Engineering",
    "Research Software Catalyst Fund",
  ])("%s is one kind of research, whatever the AI said", (title) => {
    expect(openToAnyField(true, title)).toBe(false);
  });
  it.each([
    "NIH Research Project Grant (Parent R01 Clinical Trial Not Allowed)",
    "Independent Scientist Award (Parent K02)",
    "Mentored Research Scientist Development Award (Parent K01)",
    "Early to Definitive Clinical Trials (R61/R33 Clinical Trial Required)",
  ])("%s stays open to any field, and the title never makes one so", (title) => {
    expect(openToAnyField(true, title)).toBe(true);
    expect(openToAnyField(false, title)).toBe(false);
  });
  it("shows Matcha for a wrongly marked grant until it is read against the faculty", async () => {
    opportunity.mockResolvedValue({ ...grant({ anyField: true, rosterHash: null }), title: "Broad Pragmatic Studies Funding" });
    expect(await (await get()).json()).toEqual({ state: "unread" });
  });
  it("keeps the F33 senior fellowship open to faculty", () => {
    const e = { ...eligibility, aimed: "yes" } as Parameters<typeof withNihCodes>[0];
    expect(closedToFaculty(withNihCodes(e, "Senior Fellowship (Parent F33)", null))).toBeNull();
    expect(closedToFaculty(withNihCodes(e, "Postdoctoral Fellowship (Parent F32)", null))).toBe("trainees only");
  });
});

describe("people", () => {
  it.each([
    [3, null, 3],
    [2, null, 2],
    [2, 3, 3], // the closer read wins
    [3, 0, null], // read and rejected
    [null, null, null], // a search find nobody has read
    [null, 2, 2],
  ])("mark %s, closer mark %s shows as %s", (mark, closeMark, shown) => {
    expect(shownMark({ mark, closeMark })).toBe(shown);
  });

  it("asks only for active full-time faculty, closer reads first, then by place", async () => {
    matches.mockResolvedValue([
      match("a", { place: 2 }),
      match("b", { place: 1 }),
      match("c", { mark: null, place: null, closeMark: 3, closeWhy: "Runs ketamine trials" }),
      match("d", { closeMark: 0 }),
    ]);
    const { people } = await (await get()).json();
    expect(people.map((p: { cwid: string }) => p.cwid)).toEqual(["c", "b", "a"]);
    expect(people[0].why).toBe("Runs ketamine trials");
    expect(matches.mock.calls[0][0].where.scholar).toEqual({
      deletedAt: null, status: "active", roleCategory: "full_time_faculty",
    });
  });

  it("leaves out people past the call's career stage", async () => {
    const early = { title: "Trials", mechanism: null, reading: { eligibility: { ...eligibility, senior: "no" } } };
    matches.mockResolvedValue([match("prof", { opportunity: early })]);
    expect((await (await get()).json()).people).toEqual([]);
  });

  it("takes research areas only from papers that show on the profile", async () => {
    matches.mockResolvedValue([match("a")]);
    const t = (pmid: string, primarySubtopicId: string) => ({ cwid: "a", pmid, primarySubtopicId, score: 1, authorPosition: "first" });
    topics.mockResolvedValue([t("1", "s1"), t("2", "s2"), t("3", "s2"), t("4", "s2")]);
    authors.mockResolvedValue(["1", "2", "3"].map((pmid) => ({ cwid: "a", pmid }))); // 4 was rejected
    suppressions.mockResolvedValue([
      { entityId: "2", contributorCwid: null },
      { entityId: "3", contributorCwid: "a" },
    ]);
    expect((await (await get()).json()).people[0].areas).toEqual(["Depression"]);
  });
});

describe("evidence", () => {
  const empty = { grants: [], clinicalTrials: [], publications: [] };
  const p = (over: object) => ({ ...empty, ...over }) as unknown as Parameters<typeof evidenceFor>[1];

  it("finds the work each part of a reason came from, the grant's subject first", () => {
    const mine = p({
      grants: [
        { title: "Narcolepsy Replication Center", role: "PI", endDate: "2099-01-01" },
        { title: "A patient preference framework", role: "Co-I", endDate: "2099-01-01" },
      ],
      publications: [
        { title: "Fair survival time prediction" },
        { title: "Correction to: Reinforcement learning assisted oxygen therapy" },
        { title: "Reinforcement learning assisted oxygen therapy" },
        { title: "Personalized risk predictions with deep learning methods" },
      ],
    });
    const why = "Reinforcement-learning oxygen therapy prescription, personalized risk prediction, and preference-based trial design for matching patients to interventions.";
    expect(workBehind(why, "narcolepsy", mine)).toEqual([
      { kind: "Leads grant", title: "Narcolepsy Replication Center" },
      { kind: "Paper", title: "Reinforcement learning assisted oxygen therapy" },
      { kind: "Paper", title: "Personalized risk predictions with deep learning methods" },
    ]);
    expect(workBehind("Survival in melanoma", null, mine)).toEqual([]);
  });
  it("picks what shares the most words, and says whether it is current", () => {
    const g = (title: string, role: string, endDate: string) => ({ title, role, endDate });
    const found = evidenceFor(
      "Depression ketamine",
      p({
        grants: [
          g("Depression now", "PI", "2099-01-01"),
          g("Depression, as a helper", "Co-I", "2099-01-01"),
        ],
        clinicalTrials: [{ title: "<i>Ketamine</i> for depressive episodes", role: "Principal Investigator", isActive: false }],
        publications: [{ title: "Unrelated kidney study" }, { title: "Depression later." }],
      }),
    );
    // "depressive" and "depression" share seven letters.
    expect(found).toEqual([
      { kind: "Led trial", title: "Ketamine for depressive episodes" },
      { kind: "Leads grant", title: "Depression now" },
    ]);
  });
  it("puts a matching grant ahead of papers that share more words", () => {
    const paper = (title: string) => ({ title });
    const found = evidenceFor(
      "Depression ketamine suicide",
      p({
        grants: [{ title: "Depression in Teens", role: "PI", endDate: "2099-01-01" }],
        publications: [paper("Ketamine, suicide and depression"), paper("Ketamine and suicide")],
      }),
    );
    expect(found.map((e) => e.kind)).toEqual(["Leads grant", "Paper"]);
    expect(found[1].title).toBe("Ketamine, suicide and depression");
  });
  it("ignores words nearly every grant has, in any form", () => {
    const old = { title: "Long Study of Cancer Patients in Trials Investigating Examplimab", role: "Principal Investigator", isActive: false };
    const mine = p({ clinicalTrials: [old], publications: [{ title: "Prostate cancer imaging" }] });
    const found = (grant: string) => evidenceFor(grant, mine).map((e) => e.title);
    expect(found("Young Investigator Award: prostate cancers and other tumors")).toEqual(["Prostate cancer imaging"]);
    expect(found("Examplimab for solid tumors")).toEqual([old.title]);
    expect(found("Oncology identification and developmental approaches")).toEqual([]);
  });
  it("gives each work its identifier, and a link only where there is a public record", () => {
    const grant = (o: object) => ({ title: "Ketamine", role: "PI", endDate: "2099-01-01", funder: "NIMH", awardNumber: "x", coreProjectNum: null, nihIc: null, applId: null, ...o });
    const trial = (o: object) => ({ title: "Ketamine", role: "Principal Investigator", isActive: true, protocolNumber: "19-01", nctNumber: null, ...o });
    const ref = (over: object) => evidenceFor("Ketamine", p(over)).map((e) => [e.ref, e.href])[0];
    expect(ref({ grants: [grant({ coreProjectNum: "R01MH000001", nihIc: "MH", applId: 7 })] })).toEqual([
      "NIH R01MH000001", "https://reporter.nih.gov/project-details/7",
    ]);
    expect(ref({ grants: [grant({ coreProjectNum: "NU58DP000001", funder: "CDC", awardNumber: "NU58" })] })).toEqual(["CDC, NU58", undefined]);
    expect(ref({ clinicalTrials: [trial({ nctNumber: "NCT00000001" })] })).toEqual(["NCT00000001", "https://clinicaltrials.gov/study/NCT00000001"]);
    expect(ref({ clinicalTrials: [trial({})] })).toEqual(["Protocol 19-01", undefined]);
    expect(ref({ publications: [{ title: "Ketamine", pmid: "12", doi: "10.1/a" }] })).toEqual(["PMID 12", "https://pubmed.ncbi.nlm.nih.gov/12/"]);
    expect(ref({ publications: [{ title: "Ketamine", pmid: "OPENALEX:W1", doi: "10.1/a" }] })).toEqual(["DOI 10.1/a", "https://doi.org/10.1/a"]);
  });
  it("is empty when no word matches", () => {
    expect(evidenceFor("Depression trials", p({ publications: [{ title: "Clinical trials of kidney disease" }] }))).toEqual([]);
  });
  it("loads only people shown for this grant", async () => {
    matches.mockResolvedValue([match("a"), match("z", { closeMark: 0 })]);
    profile.mockResolvedValue(p({ publications: [{ title: "Ketamine" }] }));
    expect(await (await get("opp=g1&evidence=a,z")).json()).toEqual({
      evidence: { a: [{ kind: "Paper", title: "Ketamine" }] },
    });
    expect(profile).toHaveBeenCalledTimes(1);
  });
});
