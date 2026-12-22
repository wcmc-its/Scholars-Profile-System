/**
 * #2182 — builds the `grant_publication` rows from two sources:
 *
 *   - NIH RePORTER, asked directly by core project number (`listed`). This
 *     decides `sourceReporter` on every row.
 *   - PubMed's grant tags, still read from `reciterdb.grant_provenance`
 *     (`pubmedLinks`). SPS has no other copy of them.
 *
 * `grant_provenance.source_reporter` is not used: ReCiterDB only loads projects
 * whose RePORTER organization is WCM, so an award held at another institution
 * always read as "not in RePORTER" and its papers showed "Lower confidence".
 */
export type LinkGrant = { id: string; cwid: string; core: string };

export type PubmedLink = {
  personIdentifier: string;
  pmid: number;
  core_project_num: string | null;
  reciterdb_first_seen: Date | null;
};

export type GrantPublicationRow = {
  grantId: string;
  pmid: string;
  sourceReporter: boolean;
  sourceReciterdb: boolean;
  reporterFirstSeen: Date | null;
  reciterdbFirstSeen: Date | null;
};

export function buildGrantPublicationRows(args: {
  grants: ReadonlyArray<LinkGrant>;
  /** PMIDs in our `publication` table (FK). */
  ourPmids: ReadonlySet<string>;
  /** cwid → PMIDs the scholar is a confirmed author of. */
  authored: ReadonlyMap<string, ReadonlySet<string>>;
  /** Core project number → PMIDs RePORTER lists under it. */
  listed: ReadonlyMap<string, ReadonlySet<string>>;
  pubmedLinks: ReadonlyArray<PubmedLink>;
  /** `grantId|pmid` → when an earlier run first saw the link in RePORTER. */
  firstSeen: ReadonlyMap<string, Date>;
  now: Date;
}): GrantPublicationRow[] {
  const { ourPmids, authored, listed, firstSeen, now } = args;
  const out = new Map<string, GrantPublicationRow>();
  const grantsByKey = new Map<string, LinkGrant[]>(); // "cwid|core"

  for (const g of args.grants) {
    const key = `${g.cwid}|${g.core}`;
    const same = grantsByKey.get(key);
    if (same) same.push(g);
    else grantsByKey.set(key, [g]);

    // RePORTER lists every paper of the award, whoever wrote it. Credit the
    // scholar only with the ones they are a confirmed author of.
    const mine = authored.get(g.cwid);
    if (!mine) continue;
    for (const pmid of listed.get(g.core) ?? []) {
      if (!mine.has(pmid) || !ourPmids.has(pmid)) continue;
      const id = `${g.id}|${pmid}`;
      out.set(id, {
        grantId: g.id,
        pmid,
        sourceReporter: true,
        sourceReciterdb: false,
        reporterFirstSeen: firstSeen.get(id) ?? now,
        reciterdbFirstSeen: null,
      });
    }
  }

  for (const l of args.pubmedLinks) {
    const pmid = String(l.pmid);
    if (!ourPmids.has(pmid)) continue;
    const core = (l.core_project_num ?? "").toUpperCase();
    // Several Grant rows can share (cwid, core), e.g. duplicate InfoEd entries.
    for (const g of grantsByKey.get(`${l.personIdentifier}|${core}`) ?? []) {
      const id = `${g.id}|${pmid}`;
      const inReporter = listed.get(core)?.has(pmid) ?? false;
      out.set(id, {
        grantId: g.id,
        pmid,
        sourceReporter: inReporter,
        sourceReciterdb: true,
        reporterFirstSeen: inReporter ? (firstSeen.get(id) ?? now) : null,
        reciterdbFirstSeen: l.reciterdb_first_seen,
      });
    }
  }
  return [...out.values()];
}
