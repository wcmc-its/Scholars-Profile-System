/**
 * InstitutionEditSections — an institution's console page. An institution is
 * an ED primary-organization code (`lib/institutions.ts`), not an org unit: it
 * has no description, leader or public page, so the page is its scholars (a
 * link into the Profiles roster, where its administrator works) and its Access
 * list. Plain props; the page does every read (as `CoreEditSections`).
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { UnitAccessCard, type UnitAccessCardProps } from "@/components/edit/unit-access-card";
import { SectionHeader } from "@/components/edit/unit-basics-section";
import { UnitEditSections, type UnitEditSection } from "@/components/edit/unit-edit-sections";
import type { UnitActorRole } from "@/lib/api/unit-edit-context";

export type InstitutionEditSectionsProps = {
  code: string;
  name: string;
  /** Scholars the Profiles roster lists for this institution. */
  scholarCount: number;
  /** Null when the viewer can't manage access — the section is omitted. */
  access: UnitAccessCardProps["access"];
  /** A content editor reads the access list but never grants or removes. */
  accessReadOnly?: boolean;
  actorCwid: string;
  actorRole: UnitActorRole;
  /** Whether "Org units" links back to `/edit/units`. */
  orgUnitsNavVisible: boolean;
  /** Whether the viewer may open `/edit/orcid-coverage`: links to it. */
  orcidCoverageVisible?: boolean;
};

export function InstitutionEditSections({
  code,
  name,
  scholarCount,
  access,
  accessReadOnly = false,
  actorCwid,
  actorRole,
  orgUnitsNavVisible,
  orcidCoverageVisible = false,
}: InstitutionEditSectionsProps) {
  const profilesHref = `/edit/profiles?unit=${encodeURIComponent(`inst:${code}`)}`;
  const sections: UnitEditSection[] = [
    {
      id: "scholars",
      label: "Scholars",
      stat: scholarCount.toLocaleString("en-US"),
      content: (
        <section className="flex flex-col gap-3" aria-labelledby="scholars-heading">
          <SectionHeader
            id="scholars-heading"
            title="Scholars"
            description="An Owner or Curator of this institution can edit the profiles of its scholars. An institution has no public page."
          />
          <Link
            href={profilesHref}
            className="text-apollo-slate inline-flex items-center gap-1 text-sm font-medium"
            data-testid="institution-profiles-link"
          >
            Open {scholarCount.toLocaleString("en-US")}{" "}
            {scholarCount === 1 ? "scholar" : "scholars"} in Profiles
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
          {orcidCoverageVisible && (
            <Link
              href={`/edit/orcid-coverage?unit=${encodeURIComponent(`inst:${code}`)}&nih=all`}
              prefetch={false}
              className="text-apollo-slate inline-flex items-center gap-1 text-sm font-medium"
              data-testid="institution-orcid-coverage-link"
            >
              ORCID coverage for these scholars
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          )}
        </section>
      ),
    },
  ];
  if (access !== null) {
    sections.push({
      id: "access",
      label: "Access",
      stat: String(access.length),
      content: (
        <UnitAccessCard
          entityType="institution"
          entityId={code}
          access={access}
          actorCwid={actorCwid}
          headingId="access-heading"
          readOnly={accessReadOnly}
        />
      ),
    });
  }

  return (
    <UnitEditSections
      name={name}
      kindLabel={`Institution · ${code}`}
      rootCrumb={{ label: "Institutions", href: "/edit/units?kind=institution" }}
      orgUnitsNavVisible={orgUnitsNavVisible}
      actorRole={actorRole}
      contentEditor={accessReadOnly}
      sections={sections}
    />
  );
}
