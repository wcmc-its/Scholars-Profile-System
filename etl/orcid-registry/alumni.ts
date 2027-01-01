/**
 * ORCID registry sweep, second half: keep every swept record, and name-match the
 * ones that fit no live scholar row against people we hold a CWID for but no
 * live row (alumni mentees, PhD program rows, hidden former scholars, and
 * everyone whose WCM appointments have ended, `wcm_appointment`). Those who left
 * before 2020 are matched second, and only to records that fit nobody else, so they
 * never turn an existing suggestion into a tie.
 *
 *   - `orcid_registry_record`  — one row per swept iD (names and institution names
 *                                as expanded-search returns them, and whether the
 *                                record shows an email publicly; the address itself
 *                                is never stored). Upserted per run, NEVER deleted.
 *   - `person_orcid_candidate` — (cwid, orcid) pairs, source `registry_name`. A
 *                                pair is kept only when the record's name matches
 *                                exactly ONE person, alumni and former people
 *                                alike; one full given name beats initials. Several
 *                                → `person_orcid_tie`, which no screen lists:
 *                                etl:orcid-evidence settles those from papers and
 *                                dates. Full replace per run for this
 *                                source; an empty set is refused when the table
 *                                holds rows from an earlier run. Alumni evidence
 *                                wins the row: a pair that is also an RPM proposal
 *                                (`rpm_proposal`, kind `reciter_person`, written by
 *                                etl/orcid-candidates) is taken over, kind and
 *                                source overwritten; the list still shows the RPM
 *                                line from `person_orcid_proposal`.
 *
 * Name matching is the sweep's own, unchanged: `fold`, `lastNameKey`,
 * `namesMatch`, and `givenNamesAgree` for full vs initial. Nothing here writes
 * `scholar.orcid` or `orcid_candidate`, and nothing is read by the queue yet.
 *
 * All of it runs only when ORCID_REGISTRY_KEEP is exactly "on". A dry run of the
 * sweep logs the counts and writes nothing.
 */
import { db } from "../../lib/db";
import { lastNameKey } from "@/lib/last-name-key";
import { RECENT_SINCE } from "@/lib/wcm-appointments";
import { namesMatch } from "@/lib/names/name-tokens";
import { candidateNames, fold, givenNamesAgree, type SourceRow } from "./index";
import type { ExpandedResult } from "@/lib/orcid/api-types";

const BATCH = 500;
const NAME_MAX = 255;
export const PERSON_SOURCE = "registry_name";
/** A name that fits more people than this says nothing: no tie is stored. */
export const MAX_TIE = 10;
/** etl/orcid-candidates' source on this table: alumni evidence takes its rows over. */
export const RPM_PROPOSAL_SOURCE = "rpm_proposal";
/** etl/orcid-evidence/former.ts: a tie settled in an earlier week, now this one person's. */
const TIE_SOURCE = "registry_tie";

/** Alumni kinds in the order one is chosen for a person who is in several tables. */
export const ALUMNI_KINDS = ["phd_alumnus", "postdoc_alumnus", "md_alumnus"] as const;
export type AlumniKind = (typeof ALUMNI_KINDS)[number];
export type PersonKind = AlumniKind | "former_scholar";

export const registryKeepEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.ORCID_REGISTRY_KEEP === "on";

export type RegistryRecordRow = {
  orcid: string;
  givenNames: string | null;
  familyNames: string | null;
  creditName: string | null;
  otherNames: string[];
  institutionNames: string[];
  hasPublicEmail: boolean;
};

const clip = (s: string | null | undefined): string | null => s?.trim().slice(0, NAME_MAX) || null;
const strings = (xs: Array<string | null> | null | undefined): string[] =>
  (xs ?? []).filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());

/** A swept record as stored. The email addresses are reduced to a boolean here and
 *  go no further. Pure. */
export function toRegistryRow(r: ExpandedResult): RegistryRecordRow {
  return {
    orcid: r["orcid-id"],
    givenNames: clip(r["given-names"]),
    familyNames: clip(r["family-names"]),
    creditName: clip(r["credit-name"]),
    otherNames: strings(r["other-name"]),
    institutionNames: strings(r["institution-name"]),
    hasPublicEmail: strings(r.email).length > 0,
  };
}

type LiveScholar = { cwid: string; orcid: string | null; deletedAt: Date | null };

/** The records that belong to no live (not soft-deleted) scholar row: not settled
 *  to one by email, not name-matched to one, and not the iD one has on file. Pure. */
export function recordsWithoutLiveScholar(
  records: ExpandedResult[],
  emailRows: Array<Pick<SourceRow, "cwid" | "orcid">>,
  nameMatched: Map<string, Set<string>>,
  scholars: LiveScholar[],
): ExpandedResult[] {
  const live = new Set(scholars.filter((s) => !s.deletedAt).map((s) => s.cwid));
  const taken = new Set<string>();
  for (const s of scholars) if (!s.deletedAt && s.orcid) taken.add(s.orcid);
  for (const r of emailRows) if (live.has(r.cwid)) taken.add(r.orcid);
  for (const [orcid, cwids] of nameMatched) if ([...cwids].some((c) => live.has(c))) taken.add(orcid);
  return records.filter((r) => !taken.has(r["orcid-id"]));
}

export type PersonName = { first: string | null; last: string | null };
export type AlumniSources = Record<AlumniKind, Array<{ cwid: string } & PersonName>>;
export type Person = { cwid: string; kind: PersonKind; names: string[] };

const key = (cwid: string) => cwid.trim().toLowerCase();

/** One person per CWID from the alumni tables, minus anyone with a live scholar row.
 *  A person in several tables takes the first kind in ALUMNI_KINDS and every distinct
 *  name the tables give. A row with no surname is unmatchable and is counted, not
 *  kept. Pure. */
export function buildAlumni(
  sources: AlumniSources,
  liveCwids: Set<string>,
): { people: Person[]; nameless: number } {
  const live = new Set([...liveCwids].map(key));
  const byCwid = new Map<string, Person>();
  const seen = new Set<string>();
  for (const kind of ALUMNI_KINDS) {
    for (const row of sources[kind]) {
      const k = key(row.cwid);
      if (!k || live.has(k)) continue;
      seen.add(k);
      const last = row.last?.trim();
      if (!last) continue;
      const name = `${row.first?.trim() ?? ""} ${last}`.trim();
      const person = byCwid.get(k);
      if (!person) byCwid.set(k, { cwid: row.cwid.trim(), kind, names: [name] });
      else if (!person.names.includes(name)) person.names.push(name);
    }
  }
  return { people: [...byCwid.values()], nameless: seen.size - byCwid.size };
}

/** Soft-deleted WCM scholar rows as people to match. Pure. */
export function formerScholars(
  scholars: Array<{ cwid: string; fullName: string; preferredName: string; deletedAt: Date | null }>,
): Person[] {
  return scholars
    .filter((s) => s.deletedAt)
    .map((s) => ({
      cwid: s.cwid,
      kind: "former_scholar" as const,
      names: [...new Set([s.fullName, s.preferredName].filter((n) => n?.trim()))],
    }));
}

/** People whose every kept WCM appointment has ended, by the name the directory held.
 *  Pure. */
export function formerAppointees(
  rows: Array<{ cwid: string; givenName: string | null; surname: string | null; isCurrent: boolean }>,
): Person[] {
  const current = new Set(rows.filter((r) => r.isCurrent).map((r) => key(r.cwid)));
  const out = new Map<string, Person>();
  for (const r of rows) {
    const k = key(r.cwid);
    const last = r.surname?.trim();
    if (current.has(k) || !last) continue;
    const name = `${r.givenName?.trim() ?? ""} ${last}`.trim();
    const p = out.get(k);
    if (!p) out.set(k, { cwid: r.cwid.trim(), kind: "former_scholar", names: [name] });
    else if (!p.names.includes(name)) p.names.push(name);
  }
  return [...out.values()];
}

function indexPeople(people: Person[]): Map<string, Person[]> {
  const idx = new Map<string, Person[]>();
  for (const p of people) {
    for (const k of new Set(p.names.map((n) => lastNameKey(fold(n))))) {
      if (!k) continue;
      if (!idx.has(k)) idx.set(k, []);
      idx.get(k)!.push(p);
    }
  }
  return idx;
}

function matchesFor(recordNames: string[], idx: Map<string, Person[]>): Person[] {
  const hits = new Map<string, Person>();
  for (const name of recordNames) {
    for (const p of idx.get(lastNameKey(name)) ?? []) {
      if (p.names.some((n) => namesMatch(name, fold(n)))) hits.set(key(p.cwid), p);
    }
  }
  return [...hits.values()];
}

export type PersonMatch = {
  cwid: string;
  orcid: string;
  personKind: PersonKind;
  givenAgrees: "full" | "initial";
};

export type MatchCounts = {
  /** Kept pairs per kind. */
  kept: Record<PersonKind, number>;
  /** Kept pairs with a full given name in common. */
  fullGiven: number;
  /** Records whose name fits several people: stored as ties, not kept. */
  ties: number;
  /** Records whose name fits more than MAX_TIE people: dropped. */
  tooMany: number;
  /** Records that fit nobody. */
  nobody: number;
};

/** Each record → at most one person. When the name fits several, the only one sharing a
 *  full given name keeps the pair ("John Smith" is John, not J.); otherwise every fit is
 *  a tie. `givenAgrees` is `full` when a whole given name is shared, else `initial` (an
 *  initial, or a short form such as Ben / Benjamin). Pure. */
export function matchPeople(
  records: ExpandedResult[],
  people: Person[],
): {
  pairs: PersonMatch[];
  ties: PersonMatch[];
  counts: MatchCounts;
  /** The records behind `counts.nobody`. */
  unmatched: ExpandedResult[];
} {
  const idx = indexPeople(people);
  const counts: MatchCounts = {
    kept: { phd_alumnus: 0, postdoc_alumnus: 0, md_alumnus: 0, former_scholar: 0 },
    fullGiven: 0,
    ties: 0,
    tooMany: 0,
    nobody: 0,
  };
  const pairs: PersonMatch[] = [];
  const ties: PersonMatch[] = [];
  const unmatched: ExpandedResult[] = [];
  for (const r of records) {
    const names = candidateNames(r);
    const hits = matchesFor(names, idx).map((p): PersonMatch => ({
      cwid: p.cwid,
      orcid: r["orcid-id"],
      personKind: p.kind,
      givenAgrees: p.names.some((n) =>
        givenNamesAgree(names, { cwid: p.cwid, fullName: n, preferredName: n }),
      )
        ? "full"
        : "initial",
    }));
    const full = hits.filter((h) => h.givenAgrees === "full");
    const one = hits.length === 1 ? hits[0] : full.length === 1 ? full[0] : null;
    if (one) {
      counts.kept[one.personKind]++;
      if (one.givenAgrees === "full") counts.fullGiven++;
      pairs.push(one);
    } else if (hits.length === 0) {
      counts.nobody++;
      unmatched.push(r);
    } else {
      const tied = full.length > 0 ? full : hits;
      if (tied.length > MAX_TIE) counts.tooMany++;
      else {
        counts.ties++;
        ties.push(...tied);
      }
    }
  }
  return { pairs, ties, counts, unmatched };
}

/** mentee cwid → the largest co-publication count they have with any one mentor. Pure. */
export function maxCopubs(rows: Array<{ menteeCwid: string; count: number }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) out.set(key(r.menteeCwid), Math.max(out.get(key(r.menteeCwid)) ?? 0, r.count));
  return out;
}

/** Same convention as the sweep's own mirror: an empty match set is never written
 *  over a populated one. An empty set on an empty table is a first run with nothing
 *  to say, and passes. Pure (throws). */
export function assertNotEmptied(incoming: number, existing: number): void {
  if (incoming === 0 && existing > 0) {
    throw new Error(
      `0 person_orcid_candidate rows to write over ${existing} from the last run — refusing to mirror an empty match set`,
    );
  }
}

export type PersonCandidateRow = PersonMatch & { mentorCopubs: number };

/** Everything the pass reads and writes, so the tests can stand in for the database. */
export type KeepStore = {
  loadAlumniSources(): Promise<AlumniSources>;
  loadAppointees(): Promise<Array<Parameters<typeof formerAppointees>[0][number] & { endDate: Date | null }>>;
  loadCopubs(cwids: string[]): Promise<Array<{ menteeCwid: string; count: number }>>;
  upsertRegistryRecords(rows: RegistryRecordRow[], now: Date): Promise<void>;
  countPersonCandidates(): Promise<number>;
  replacePersonCandidates(rows: PersonCandidateRow[], ties: PersonMatch[], now: Date): Promise<void>;
};

const chunk = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export const prismaStore: KeepStore = {
  async loadAlumniSources() {
    const [phd, programs, postdoc, aoc] = await Promise.all([
      db.write.phdMentorRelationship.findMany({
        select: { menteeCwid: true, menteeFirstName: true, menteeLastName: true },
      }),
      db.write.studentPhdProgram.findMany({ select: { cwid: true, firstName: true, lastName: true } }),
      db.write.postdocMentorRelationship.findMany({
        select: { menteeCwid: true, menteeFirstName: true, menteeLastName: true },
      }),
      db.write.aocMentee.findMany({ select: { menteeCwid: true, firstName: true, lastName: true } }),
    ]);
    const mentee = (r: { menteeCwid: string; menteeFirstName: string | null; menteeLastName: string | null }) => ({
      cwid: r.menteeCwid,
      first: r.menteeFirstName,
      last: r.menteeLastName,
    });
    return {
      phd_alumnus: [
        ...phd.map(mentee),
        ...programs.map((r) => ({ cwid: r.cwid, first: r.firstName, last: r.lastName })),
      ],
      postdoc_alumnus: postdoc.map(mentee),
      md_alumnus: aoc.map((r) => ({ cwid: r.menteeCwid, first: r.firstName, last: r.lastName })),
    };
  },

  loadAppointees() {
    return db.write.wcmAppointment.findMany({
      select: { cwid: true, givenName: true, surname: true, isCurrent: true, endDate: true },
    });
  },

  async loadCopubs(cwids) {
    const out: Array<{ menteeCwid: string; count: number }> = [];
    for (const part of chunk(cwids, BATCH)) {
      out.push(
        ...(await db.write.menteeCopublication.findMany({
          where: { menteeCwid: { in: part } },
          select: { menteeCwid: true, count: true },
        })),
      );
    }
    return out;
  },

  /** Upsert only. `first_seen_at` is set on create and never touched again; there is
   *  no delete pass, so a record the sweep no longer returns keeps its row. */
  async upsertRegistryRecords(rows, now) {
    for (const batch of chunk(rows, BATCH)) {
      await db.write.$transaction(
        batch.map(({ orcid, ...rest }) =>
          db.write.orcidRegistryRecord.upsert({
            where: { orcid },
            create: { orcid, ...rest, firstSeenAt: now, lastSeenAt: now },
            update: { ...rest, lastSeenAt: now },
          }),
        ),
      );
    }
  },

  countPersonCandidates() {
    return db.write.personOrcidCandidate.count({ where: { source: PERSON_SOURCE } });
  },

  async replacePersonCandidates(rows, ties, now) {
    await db.write.$transaction(
      async (tx) => {
        await tx.personOrcidCandidate.deleteMany({ where: { source: PERSON_SOURCE } });
        // Take over an RPM proposal's or a settled tie's row for the same pair (the key is the pair),
        // instead of skipping our row as a duplicate. Decisions are keyed on the
        // pair in their own tables, so they stand.
        for (const batch of chunk(rows, BATCH)) {
          await tx.personOrcidCandidate.deleteMany({
            where: {
              source: { in: [RPM_PROPOSAL_SOURCE, TIE_SOURCE] },
              OR: batch.map((r) => ({ cwid: r.cwid, orcid: r.orcid })),
            },
          });
        }
        for (const batch of chunk(rows, BATCH)) {
          await tx.personOrcidCandidate.createMany({
            data: batch.map((r) => ({ ...r, source: PERSON_SOURCE, computedAt: now })),
            skipDuplicates: true,
          });
        }
        await tx.personOrcidTie.deleteMany({});
        for (const batch of chunk(ties, BATCH)) {
          await tx.personOrcidTie.createMany({ data: batch.map((r) => ({ ...r, computedAt: now })) });
        }
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  },
};

export type KeepInput = {
  records: ExpandedResult[];
  emailRows: Array<Pick<SourceRow, "cwid" | "orcid">>;
  nameMatched: Map<string, Set<string>>;
  scholars: Array<LiveScholar & { fullName: string; preferredName: string }>;
  dryRun: boolean;
};

/** The whole pass. Returns null, having read and written nothing, unless
 *  ORCID_REGISTRY_KEEP is exactly "on". On a dry run it reads, logs and writes nothing. */
export async function runRegistryKeep(
  input: KeepInput,
  store: KeepStore = prismaStore,
  env: Record<string, string | undefined> = process.env,
): Promise<{ records: number; pairs: number } | null> {
  if (!registryKeepEnabled(env)) return null;
  const { records, scholars, dryRun } = input;
  const now = new Date();

  const unclaimed = recordsWithoutLiveScholar(records, input.emailRows, input.nameMatched, scholars);
  const live = new Set(scholars.filter((s) => !s.deletedAt).map((s) => key(s.cwid)));
  const { people: alumni, nameless } = buildAlumni(await store.loadAlumniSources(), live);
  // One person per CWID: the alumnus first, then the hidden scholar row, then the appointments.
  const byCwid = new Map(alumni.map((p) => [key(p.cwid), p]));
  const appointees = await store.loadAppointees();
  const recent = appointees.filter((a) => a.isCurrent || (a.endDate !== null && a.endDate >= RECENT_SINCE));
  for (const p of [...formerScholars(scholars), ...formerAppointees(recent)]) {
    const k = key(p.cwid);
    const held = byCwid.get(k);
    if (live.has(k)) continue;
    if (!held) byCwid.set(k, p);
    else for (const n of p.names) if (!held.names.includes(n)) held.names.push(n);
  }
  const former = byCwid.size - alumni.length;
  const first = matchPeople(unclaimed, [...byCwid.values()]);
  // Left before 2020, and in none of the above.
  const earlier = formerAppointees(appointees).filter((p) => !live.has(key(p.cwid)) && !byCwid.has(key(p.cwid)));
  const second = matchPeople(first.unmatched, earlier);
  const { counts } = first;
  const pairs = [...first.pairs, ...second.pairs];
  const ties = [...first.ties, ...second.ties];
  const copubs = maxCopubs(await store.loadCopubs([...new Set(pairs.map((p) => p.cwid))]));
  const rows: PersonCandidateRow[] = pairs.map((p) => ({ ...p, mentorCopubs: copubs.get(key(p.cwid)) ?? 0 }));

  console.log(
    `Registry keep: ${records.length} records, ${unclaimed.length} with no live scholar; ` +
      `${alumni.length} alumni to match (${nameless} more have no name), ${former} former people`,
  );
  console.log(
    `Registry keep: ${rows.length} pairs ${JSON.stringify(counts.kept)}, ${counts.fullGiven} on a full given name, ` +
      `${rows.filter((r) => r.mentorCopubs > 0).length} with mentor co-publications; ` +
      `${counts.ties} records fit several people (${ties.length} tied pairs), ${counts.tooMany} fit more than ${MAX_TIE}; ` +
      `${counts.nobody} fit nobody`,
  );
  console.log(
    `Registry keep: of those, ${earlier.length} people who left before 2020 took ${second.pairs.length} pairs ` +
      `(${second.counts.fullGiven} on a full given name), ${second.counts.ties} records fit several of them, ` +
      `${second.counts.tooMany} fit more than ${MAX_TIE}; ${second.counts.nobody} still fit nobody`,
  );
  if (dryRun) {
    console.log("--dry-run: orcid_registry_record and person_orcid_candidate not written.");
    return { records: records.length, pairs: rows.length };
  }

  await store.upsertRegistryRecords(records.map(toRegistryRow), now);
  console.log(`orcid_registry_record: ${records.length} records upserted.`);
  assertNotEmptied(rows.length, await store.countPersonCandidates());
  await store.replacePersonCandidates(rows, ties, now);
  console.log(`person_orcid_candidate (${PERSON_SOURCE}) replaced: ${rows.length} rows.`);
  return { records: records.length, pairs: rows.length };
}
