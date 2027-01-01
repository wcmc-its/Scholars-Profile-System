import { describe, expect, it } from "vitest";
import {
  aggregatePreferred,
  dropRuledOut,
  resolveByNameFallback,
  resolveByPiNameQuery,
  resolveProjectGrantJoin,
  ruledOutLinks,
  selectNihScholarPool,
  type GrantRowForResolution,
  type PoolGrantRow,
  type ResolvedObservation,
} from "@/etl/nih-profile/resolver";
import { namesMatch } from "@/lib/names/name-tokens";
import type { ReporterPI, ReporterProject } from "@/etl/nih-profile/fetcher";

function pi(opts: Partial<ReporterPI> & { profile_id: number }): ReporterPI {
  return {
    profile_id: opts.profile_id,
    first_name: opts.first_name ?? null,
    middle_name: opts.middle_name ?? null,
    last_name: opts.last_name ?? null,
    full_name: opts.full_name ?? null,
    is_contact_pi: opts.is_contact_pi ?? false,
    title: opts.title ?? null,
  };
}

function project(opts: Partial<ReporterProject> & { core_project_num: string }): ReporterProject {
  return {
    appl_id: opts.appl_id ?? 999,
    core_project_num: opts.core_project_num,
    project_end_date: opts.project_end_date ?? "2027-01-01",
    principal_investigators: opts.principal_investigators ?? [],
  };
}

function grant(opts: Partial<GrantRowForResolution> & { cwid: string; fullName: string }): GrantRowForResolution {
  return {
    cwid: opts.cwid,
    role: opts.role ?? "PI",
    fullName: opts.fullName,
  };
}

describe("namesMatch", () => {
  it("matches identical names", () => {
    expect(namesMatch("Jane Doe", "Jane Doe")).toBe(true);
  });

  it("matches an initial against a first name", () => {
    expect(namesMatch("J Doe", "Jane Doe")).toBe(true);
    expect(namesMatch("Jane Doe", "J A Doe")).toBe(true);
  });

  it("matches across middle-name presence/absence", () => {
    expect(namesMatch("Jane Adam Doe", "Jane Doe")).toBe(true);
  });

  it("rejects different last names", () => {
    expect(namesMatch("Jane Doe", "Jane Smith")).toBe(false);
  });

  it("rejects same last name + different first name", () => {
    expect(namesMatch("Jane Doe", "John Doe")).toBe(false);
  });

  it("ignores postnominals after the comma", () => {
    expect(namesMatch("Curtis Cole, MD", "Curtis Cole")).toBe(true);
  });

  it("preserves hyphenated last names", () => {
    expect(namesMatch("Maria T Diaz-Meco", "Maria Diaz-Meco")).toBe(true);
    expect(namesMatch("Maria Meco", "Maria Diaz-Meco")).toBe(false);
  });

  // #3071: a middle initial matched the other person's first name, so a
  // spouse's NIH profile passed as the scholar's.
  it("does not let a middle initial stand for the other side's first name", () => {
    expect(namesMatch("Arthur M Doe", "Mary E Doe")).toBe(false);
    expect(namesMatch("Mary E Doe", "Arthur M Doe")).toBe(false);
  });

  it("matches a full given name in any position (going by a middle name)", () => {
    expect(namesMatch("R Brad Doe", "Brad Doe")).toBe(true);
    expect(namesMatch("Ana Lucia Doe", "Lucia Doe")).toBe(true);
    expect(namesMatch("Lucia Doe", "Ana Lucia Doe")).toBe(true);
  });

  it("matches an initial against the first name, either side", () => {
    expect(namesMatch("J Doe", "John Doe")).toBe(true);
    expect(namesMatch("John Q Doe", "J Doe")).toBe(true);
    expect(namesMatch("J Q Doe", "J R Doe")).toBe(true);
  });

  it("matches a short form that starts the other first name (3+ letters)", () => {
    expect(namesMatch("Ben S Doe", "Benjamin S Doe")).toBe(true);
    expect(namesMatch("Sarah Doe", "Sara Doe")).toBe(true);
    expect(namesMatch("Su Doe", "Susan Doe")).toBe(false);
  });

  it("trade-off: an initial no longer reaches a middle-name goer", () => {
    expect(namesMatch("J M Doe", "Michael Doe")).toBe(false);
  });
});

describe("resolveProjectGrantJoin", () => {
  it("pairs the contact PI with the PI grant row's cwid", () => {
    const proj = project({
      core_project_num: "R01CA111",
      principal_investigators: [pi({ profile_id: 100, full_name: "Jane Doe", is_contact_pi: true })],
    });
    const grants = [grant({ cwid: "jad2001", role: "PI", fullName: "Jane A Doe" })];
    const { observations, unresolved } = resolveProjectGrantJoin(proj, grants);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      profileId: 100,
      cwid: "jad2001",
      resolutionSource: "grant_join_contact",
    });
    expect(unresolved).toHaveLength(0);
  });

  it("name-matches multi-PI co-PIs against other PI-level grant rows", () => {
    const proj = project({
      core_project_num: "U01HL222",
      principal_investigators: [
        pi({ profile_id: 100, full_name: "Jane Doe", is_contact_pi: true }),
        pi({ profile_id: 200, full_name: "John Smith", is_contact_pi: false }),
      ],
    });
    const grants = [
      grant({ cwid: "jad2001", role: "PI", fullName: "Jane Doe" }),
      grant({ cwid: "jos1234", role: "Co-PI", fullName: "John Smith" }),
    ];
    const { observations, unresolved } = resolveProjectGrantJoin(proj, grants);
    expect(observations).toHaveLength(2);
    expect(observations.find((o) => o.profileId === 200)).toMatchObject({
      cwid: "jos1234",
      resolutionSource: "grant_join_pi",
    });
    expect(unresolved).toHaveLength(0);
  });

  it("returns PIs as unresolved when no PI-level grant row exists for the project", () => {
    const proj = project({
      core_project_num: "K99X",
      principal_investigators: [pi({ profile_id: 300, full_name: "Carol Singer", is_contact_pi: true })],
    });
    const { observations, unresolved } = resolveProjectGrantJoin(proj, []);
    expect(observations).toHaveLength(0);
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]!.profile_id).toBe(300);
  });

  // #766 — the contact-PI shortcut must not stamp the contact PI's
  // profile_id onto a scholar whose name doesn't match. On an MPI grant
  // we hold a co-PI's row for, RePORTER's contact PI is a different person.
  it("does not attribute a non-matching contact PI to our lone grant row (#766)", () => {
    // We hold the WCM grant row for Carl Nathan (co-PI on a TB grant whose
    // RePORTER contact PI is Sabine Ehrt). Ehrt's profile must NOT map to him.
    const proj = project({
      core_project_num: "R01AI111",
      principal_investigators: [
        pi({ profile_id: 6786880, full_name: "Sabine Ehrt", is_contact_pi: true }),
        pi({ profile_id: 1860967, full_name: "Carl F Nathan", is_contact_pi: false }),
      ],
    });
    const grants = [grant({ cwid: "cnathan", role: "PI", fullName: "Carl Nathan" })];
    const { observations, unresolved } = resolveProjectGrantJoin(proj, grants);
    // Nathan still resolves — via name-match against the grant row (grant_join_pi),
    // not the contact shortcut. Ehrt is left unresolved, never mapped to cnathan.
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      profileId: 1860967,
      cwid: "cnathan",
      resolutionSource: "grant_join_pi",
    });
    expect(observations.some((o) => o.profileId === 6786880)).toBe(false);
    expect(unresolved.map((u) => u.profile_id)).toEqual([6786880]);
  });

  it("leaves the contact PI unresolved when no listed PI name-matches our row (#766)", () => {
    // Single-PI grant: RePORTER lists only the contact PI (Ehrt); we hold a
    // row for cnathan (a co-I not surfaced in principal_investigators[]).
    // Nothing should resolve here — his profile comes from his own grants.
    const proj = project({
      core_project_num: "R01AI222",
      principal_investigators: [pi({ profile_id: 6786880, full_name: "Sabine Ehrt", is_contact_pi: true })],
    });
    const grants = [grant({ cwid: "cnathan", role: "PI", fullName: "Carl Nathan" })];
    const { observations, unresolved } = resolveProjectGrantJoin(proj, grants);
    expect(observations).toHaveLength(0);
    expect(unresolved.map((u) => u.profile_id)).toEqual([6786880]);
  });

  it("does not map a prime grant's contact PI to our subaward-holder row (#766)", () => {
    // We hold a PI-Subaward row on a prime grant; RePORTER's prime contact PI
    // is the prime institution's investigator, not our sub-PI.
    const proj = project({
      core_project_num: "R01CA333",
      principal_investigators: [pi({ profile_id: 700, full_name: "Prime Investigator", is_contact_pi: true })],
    });
    const grants = [grant({ cwid: "sub1234", role: "PI-Subaward", fullName: "Sub Awardee" })];
    const { observations, unresolved } = resolveProjectGrantJoin(proj, grants);
    expect(observations).toHaveLength(0);
    expect(unresolved.map((u) => u.profile_id)).toEqual([700]);
  });
});

describe("resolveByNameFallback", () => {
  const pool: GrantRowForResolution[] = [
    grant({ cwid: "abc1001", role: "PI", fullName: "Alice Aaron" }),
    grant({ cwid: "bbb2002", role: "PI", fullName: "Bob Baker" }),
    grant({ cwid: "ccc3003", role: "Co-I", fullName: "Carol Singer" }),
  ];

  it("returns a cwid when exactly one scholar matches", () => {
    expect(resolveByNameFallback(pi({ profile_id: 1, full_name: "Bob Baker" }), pool)).toBe("bbb2002");
  });

  it("returns null when zero scholars match", () => {
    expect(resolveByNameFallback(pi({ profile_id: 1, full_name: "Daniel Davis" }), pool)).toBeNull();
  });

  it("returns null on ambiguity (multiple matches)", () => {
    const ambiguousPool = [
      ...pool,
      grant({ cwid: "abc9999", role: "PI", fullName: "Alex Aaron" }),
    ];
    expect(resolveByNameFallback(pi({ profile_id: 1, full_name: "A Aaron" }), ambiguousPool)).toBeNull();
  });
});

describe("aggregatePreferred", () => {
  it("marks the latest-end-date profile_id as preferred when a scholar has multiple", () => {
    const obs: ResolvedObservation[] = [
      {
        profileId: 100,
        cwid: "jad2001",
        fullName: "Jane Doe",
        projectEndDate: "2020-01-01",
        resolutionSource: "grant_join_contact",
      },
      {
        profileId: 200,
        cwid: "jad2001",
        fullName: "Jane Doe",
        projectEndDate: "2027-01-01",
        resolutionSource: "grant_join_contact",
      },
    ];
    const out = aggregatePreferred(obs);
    expect(out).toHaveLength(2);
    const preferred = out.find((r) => r.isPreferred);
    expect(preferred?.profileId).toBe(200);
    const nonPreferred = out.find((r) => !r.isPreferred);
    expect(nonPreferred?.profileId).toBe(100);
  });

  it("keeps the strongest resolution_source per (cwid, profile_id) pair", () => {
    const obs: ResolvedObservation[] = [
      {
        profileId: 100,
        cwid: "jad2001",
        fullName: "Jane Doe",
        projectEndDate: "2025-01-01",
        resolutionSource: "name_match",
      },
      {
        profileId: 100,
        cwid: "jad2001",
        fullName: "Jane Doe",
        projectEndDate: "2025-01-01",
        resolutionSource: "grant_join_contact",
      },
    ];
    const out = aggregatePreferred(obs);
    expect(out).toHaveLength(1);
    expect(out[0]!.resolutionSource).toBe("grant_join_contact");
  });

  it("trivially marks is_preferred when only one profile_id maps to the cwid", () => {
    const obs: ResolvedObservation[] = [
      {
        profileId: 100,
        cwid: "jad2001",
        fullName: "Jane Doe",
        projectEndDate: "2025-01-01",
        resolutionSource: "grant_join_contact",
      },
    ];
    const out = aggregatePreferred(obs);
    expect(out).toEqual([
      {
        cwid: "jad2001",
        profileId: 100,
        isPreferred: true,
        resolutionSource: "grant_join_contact",
      },
    ]);
  });
});

describe("selectNihScholarPool", () => {
  function poolRow(opts: Partial<PoolGrantRow> & { cwid: string }): PoolGrantRow {
    return {
      cwid: opts.cwid,
      role: opts.role ?? "PI",
      awardNumber: opts.awardNumber ?? null,
      fullName: opts.fullName ?? "Unnamed Scholar",
    };
  }

  it("includes a scholar whose first row is non-NIH but a later row is NIH (the bug)", () => {
    // rak2007-style: representative row is a non-NIH (PCORI/PCRF) award, but a
    // subsequent row is a genuine NIH grant. The old distinct-then-filter
    // collapsed to the first row, saw a non-NIH awardNumber, and dropped them.
    const rows: PoolGrantRow[] = [
      poolRow({ cwid: "rak2007", awardNumber: "PCRF 182710-01", role: "PI", fullName: "Rainu Kaushal" }),
      poolRow({ cwid: "rak2007", awardNumber: "5 R03 AG046671-02", role: "Co-I", fullName: "Rainu Kaushal" }),
    ];
    const out = selectNihScholarPool(rows);
    expect(out).toHaveLength(1);
    expect(out[0]!.cwid).toBe("rak2007");
  });

  it("excludes a scholar with only non-NIH grants", () => {
    const rows: PoolGrantRow[] = [
      poolRow({ cwid: "noi1001", awardNumber: "HSD-1604-35187", fullName: "Non Nih" }),
      poolRow({ cwid: "noi1001", awardNumber: "PCRF 182710-01", fullName: "Non Nih" }),
    ];
    expect(selectNihScholarPool(rows)).toHaveLength(0);
  });

  it("dedupes a scholar with multiple NIH grants to exactly one pool row", () => {
    const rows: PoolGrantRow[] = [
      poolRow({ cwid: "abc1001", awardNumber: "5 R01 CA123456-03", fullName: "Alice Aaron" }),
      poolRow({ cwid: "abc1001", awardNumber: "1 U01 HL654321-01", fullName: "Alice Aaron" }),
      poolRow({ cwid: "abc1001", awardNumber: "2 P30 AG012345-26", fullName: "Alice Aaron" }),
    ];
    const out = selectNihScholarPool(rows);
    expect(out).toHaveLength(1);
    expect(out[0]!.cwid).toBe("abc1001");
  });

  it("returns fullName and role from the first NIH-parsing row", () => {
    // The leading non-NIH row's role/name must be ignored; the kept row is the
    // first one that actually parses as NIH.
    const rows: PoolGrantRow[] = [
      poolRow({ cwid: "rak2007", awardNumber: "PCRF 182710-01", role: "PI", fullName: "Wrong Name" }),
      poolRow({ cwid: "rak2007", awardNumber: "5 R03 AG046671-02", role: "Co-I", fullName: "Rainu Kaushal" }),
      poolRow({ cwid: "rak2007", awardNumber: "1 R01 HL999999-01", role: "PI", fullName: "Rainu Kaushal" }),
    ];
    const out = selectNihScholarPool(rows);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual<GrantRowForResolution>({
      cwid: "rak2007",
      role: "Co-I",
      fullName: "Rainu Kaushal",
    });
  });
});

describe("resolveByPiNameQuery", () => {
  it("returns the dominant profile_id from name-matched entries across results", () => {
    const results: ReporterProject[] = [
      project({
        core_project_num: "R01CA001",
        project_end_date: "2024-06-30",
        principal_investigators: [
          pi({ profile_id: 555, full_name: "Stephen M Kanne", is_contact_pi: true }),
        ],
      }),
      project({
        core_project_num: "P50HD002",
        project_end_date: "2027-06-30",
        principal_investigators: [
          pi({ profile_id: 555, full_name: "Stephen M Kanne", is_contact_pi: true }),
        ],
      }),
    ];
    const out = resolveByPiNameQuery("Stephen Kanne", results);
    expect(out).toEqual({ profileId: 555, latestEndDate: "2027-06-30" });
  });

  it("returns null when no PI in any result name-matches the scholar", () => {
    const results: ReporterProject[] = [
      project({
        core_project_num: "R01CA999",
        principal_investigators: [
          pi({ profile_id: 999, full_name: "Different Person", is_contact_pi: true }),
        ],
      }),
    ];
    expect(resolveByPiNameQuery("Stephen Kanne", results)).toBeNull();
  });

  it("returns null on a genuine tie between two distinct profile_ids", () => {
    // Two profile_ids each matching once with the same end_date — ambiguous.
    const results: ReporterProject[] = [
      project({
        core_project_num: "R01A",
        project_end_date: "2025-01-01",
        principal_investigators: [pi({ profile_id: 100, full_name: "John Smith", is_contact_pi: true })],
      }),
      project({
        core_project_num: "R01B",
        project_end_date: "2025-01-01",
        principal_investigators: [pi({ profile_id: 200, full_name: "John Smith", is_contact_pi: true })],
      }),
    ];
    expect(resolveByPiNameQuery("John Smith", results)).toBeNull();
  });

  it("breaks frequency ties using the most-recent project_end_date", () => {
    const results: ReporterProject[] = [
      project({
        core_project_num: "R01A",
        project_end_date: "2020-01-01",
        principal_investigators: [pi({ profile_id: 100, full_name: "Jane Doe", is_contact_pi: true })],
      }),
      project({
        core_project_num: "R01B",
        project_end_date: "2027-01-01",
        principal_investigators: [pi({ profile_id: 200, full_name: "Jane Doe", is_contact_pi: true })],
      }),
    ];
    const out = resolveByPiNameQuery("Jane Doe", results);
    expect(out?.profileId).toBe(200);
  });
});

describe("ruled-out links (#3071)", () => {
  const obs = (
    cwid: string,
    profileId: number,
    resolutionSource: ResolvedObservation["resolutionSource"],
  ) => ({
    cwid,
    profileId,
    fullName: "Pat Example",
    projectEndDate: null,
    resolutionSource,
  });

  it("drops a rejected or revoked pair from any source and keeps the rest", () => {
    const ruled = ruledOutLinks([
      { cwid: "aaa1", externalProfileId: 1, status: "rejected" },
      { cwid: "bbb2", externalProfileId: 2, status: "confirmed" },
    ]);
    const kept = dropRuledOut(
      [obs("aaa1", 1, "grant_join_pi"), obs("aaa1", 9, "name_query"), obs("bbb2", 2, "name_query")],
      ruled,
    );
    expect(kept.map((o) => `${o.cwid}:${o.profileId}`)).toEqual(["aaa1:9", "bbb2:2"]);
  });

  it("gives a scholar with a revoked link no name-only link, but keeps a grant join", () => {
    const ruled = ruledOutLinks([{ cwid: "aaa1", externalProfileId: 1, status: "revoked" }]);
    expect([...ruled.nameBlocked]).toEqual(["aaa1"]);
    const kept = dropRuledOut(
      [
        obs("aaa1", 1, "name_query"),
        obs("aaa1", 7, "name_query"),
        obs("aaa1", 8, "name_match"),
        obs("aaa1", 9, "grant_join_contact"),
      ],
      ruled,
    );
    expect(kept.map((o) => o.profileId)).toEqual([9]);
  });

  it("does not name-block on a rejected proposal alone", () => {
    const ruled = ruledOutLinks([{ cwid: "aaa1", externalProfileId: 1, status: "rejected" }]);
    expect(ruled.nameBlocked.size).toBe(0);
    expect(dropRuledOut([obs("aaa1", 7, "name_query")], ruled)).toHaveLength(1);
  });
});
