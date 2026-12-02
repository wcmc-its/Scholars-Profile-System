/**
 * `/edit/coi/company/[key]` — the read-only COI view of one company: scholars
 * who disclose it (WRG Self disclosures matched by the pipeline's rule)
 * beside scholars whose papers name it without disclosing it (open
 * suggestions, grouped per scholar with the papers as evidence).
 *
 * `[key]` is the company key, `COALESCE(canonical_entity, normalized_entity)`,
 * URL-encoded (`coiCompanyHref`).
 *
 * ITEM-LEVEL. Gates, all before any data loads, each a 404 so the route never
 * reveals itself:
 *  1. the `/edit/coi` dashboard gate (`canViewDashboard(session, "coi")`);
 *  2. `canViewCoiItemLevel` (superuser, or `coi_office` with
 *     `COI_OFFICE_ITEM_LEVEL` on);
 *  3. a well-formed key naming an in-scope suggestion or disclosure.
 *
 * Students and alumni are out of scope here, as on the Companies tab.
 * `force-dynamic` + `noindex`, mirroring the rest of `/edit/*`.
 */
import { notFound, redirect } from "next/navigation";

import { ConsoleShell } from "@/components/edit/console-shell";
import { CoiCompanyView } from "@/components/edit/coi-office/coi-company-view";
import { loadCoiSuggestions } from "@/lib/api/coi-office";
import {
  disclosuresFor,
  loadCoiCompanyDisclosures,
  loadCoiCompanyHeader,
} from "@/lib/api/coi-office-companies";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import {
  coiCompanyHref,
  decodeCoiCompanyKeySegment,
  DEFAULT_SUGGESTION_PARAMS,
} from "@/lib/edit/coi-office-params";
import { canViewCoiItemLevel, canViewDashboard } from "@/lib/edit/dashboard-access";
import { countPendingHonors, isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { countPendingSlugRequests, isSlugRequestEnabled } from "@/lib/edit/slug-request";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "COI company — Scholars Console",
  robots: { index: false, follow: false },
};

export default async function EditCoiCompanyPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { key: segment } = await params;
  const key = decodeCoiCompanyKeySegment(segment ?? "");
  const session = await getEffectiveEditSession();
  if (!session) {
    redirect(`/api/auth/saml/login?return=${key ? coiCompanyHref(key) : "/edit/coi"}`);
  }
  if (!(await canViewDashboard(session, "coi"))) notFound();
  // Item-level data: refused, not just hidden. Nothing below loads otherwise.
  if (!canViewCoiItemLevel(session)) notFound();
  if (!key) notFound();

  const allDisclosures = await loadCoiCompanyDisclosures(db.read);
  const company = await loadCoiCompanyHeader(db.read, key, allDisclosures);
  if (!company) notFound();

  const raw = (await searchParams) ?? {};
  const pageRaw = Array.isArray(raw.page) ? raw.page[0] : raw.page;
  const page = Math.max(1, Number.parseInt(pageRaw ?? "1", 10) || 1);

  const [named, pendingSlugRequests, pendingHonors] = await Promise.all([
    loadCoiSuggestions(db.read, {
      ...DEFAULT_SUGGESTION_PARAMS,
      companyKey: company.companyKey,
      tier: "all",
      status: "new",
      sort: "tier",
      dir: "desc",
      page,
    }),
    session.isSuperuser && isSlugRequestEnabled() ? countPendingSlugRequests(db.read) : null,
    isHonorsQueueTabVisible(session) ? countPendingHonors(db.read) : null,
  ]);

  return (
    <ConsoleShell
      active="coi"
      session={session}
      pendingSlugRequests={pendingSlugRequests}
      pendingHonors={pendingHonors}
    >
      <CoiCompanyView
        company={company}
        disclosures={disclosuresFor(allDisclosures, company.companyKey)}
        named={named}
      />
    </ConsoleShell>
  );
}
