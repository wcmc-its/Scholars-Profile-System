/**
 * Whose people someone with an org unit role sees on Funding Opportunities (decision 2026-12-31:
 * any role counts): administrators of a department, division, center or institution, plus everyone
 * `loadLedUnitRefs` calls a leader of one, who mostly hold no administrator grant. A center's
 * program leaders see the whole center. A core has no people, so its roles open nothing. Leading a
 * unit opens this page only, never Activity or ORCID coverage.
 */
import { loadScopeMemberCwids } from "@/lib/api/data-quality";
import { loadLedUnitRefs } from "@/lib/edit/unit-leader-access";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { institutionDisplayName } from "@/lib/institutions";

const KINDS = ["department", "division", "center", "institution"] as const;
type Kind = (typeof KINDS)[number];
export type FundingUnit = { kind: Kind; code: string };

const isKind = (k: string): k is Kind => (KINDS as readonly string[]).includes(k);

/** The units `cwid` runs. Empty while no grant has been compared with the faculty at all, so the
 *  page stays closed where it would be blank. */
export async function loadFundingUnits(cwid: string, client: PrismaClient): Promise<FundingUnit[]> {
  const [matched, grants, led] = await Promise.all([
    client.opportunityMatch.findFirst({ select: { cwid: true } }),
    client.unitAdmin.findMany({
      where: { cwid, entityType: { in: [...KINDS] } },
      select: { entityType: true, entityId: true },
    }),
    loadLedUnitRefs(cwid, client),
  ]);
  if (!matched) return [];
  const units = [
    ...grants.map((g) => ({ kind: g.entityType as string, code: g.entityId })),
    ...led,
  ];
  const seen = new Map<string, FundingUnit>();
  for (const { kind, code } of units) if (isKind(kind)) seen.set(`${kind}|${code}`, { kind, code });
  return [...seen.values()];
}

export type FundingScope = { name: string; cwids: string[] }[];

/** Each unit with its people, by name. A department includes its divisions. No units, no people. */
export async function loadFundingScope(cwid: string, client: PrismaClient): Promise<FundingScope> {
  const units = await loadFundingUnits(cwid, client);
  if (units.length === 0) return [];
  const codes = (k: Kind) => units.filter((u) => u.kind === k).map((u) => u.code);
  const [departments, divisions, centers] = await Promise.all([
    client.department.findMany({ where: { code: { in: codes("department") } }, select: { code: true, name: true } }),
    client.division.findMany({
      where: { OR: [{ code: { in: codes("division") } }, { deptCode: { in: codes("department") } }] },
      select: { code: true, name: true, deptCode: true },
    }),
    client.center.findMany({ where: { code: { in: codes("center") } }, select: { code: true, name: true } }),
  ]);
  const scoped = await Promise.all(
    units.map(async ({ kind, code }) => {
      const name =
        kind === "institution"
          ? institutionDisplayName(code)
          : { department: departments, division: divisions, center: centers }[kind].find((r) => r.code === code)?.name;
      // The unit is gone.
      if (!name) return [];
      const unitCodes =
        kind === "center" || kind === "institution"
          ? []
          : [code, ...(kind === "department" ? divisions.filter((d) => d.deptCode === code).map((d) => d.code) : [])];
      const cwids = await loadScopeMemberCwids(
        {
          all: false,
          unitCodes,
          centerCodes: kind === "center" ? [code] : [],
          institutionCodes: kind === "institution" ? [code] : [],
        },
        client,
      );
      return [{ name, cwids: cwids ?? [] }];
    }),
  );
  return scoped.flat().sort((a, b) => a.name.localeCompare(b.name));
}
