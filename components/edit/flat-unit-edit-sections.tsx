/**
 * FlatUnitEditSections — the console page of a grant-only unit with no unit
 * row: an institution (an ED primary-organization code) or a Cornell college
 * (a `CORNELL_COLLEGES` code), both in `lib/institutions.ts`. Neither has a
 * description, leader or public page, so the page is its people (a link into
 * the Profiles roster, where its administrator works) and its Access list.
 * Plain props; the page does every read (as `CoreEditSections`).
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { UnitAccessCard, type UnitAccessCardProps } from "@/components/edit/unit-access-card";
import { SectionHeader } from "@/components/edit/unit-basics-section";
import { UnitEditSections, type UnitEditSection } from "@/components/edit/unit-edit-sections";
import type { UnitActorRole } from "@/lib/api/unit-edit-context";

export type FlatUnitKind = "institution" | "college";

const COPY: Record<
  FlatUnitKind,
  { prefix: string; kind: string; crumb: string; description: string }
> = {
  institution: {
    prefix: "inst",
    kind: "Institution",
    crumb: "Institutions",
    description:
      "An Owner or Curator of this institution can edit the profiles of its scholars. An institution has no public page.",
  },
  college: {
    prefix: "college",
    kind: "College",
    crumb: "Colleges",
    description:
      "An Owner or Curator of this college sees its people in Profiles, ORCID coverage and the ORCID queue, and confirms their ORCID iDs one at a time. A college has no public page.",
  },
};

export type FlatUnitEditSectionsProps = {
  kind: FlatUnitKind;
  code: string;
  name: string;
  /** People the Profiles roster lists for this unit. */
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
  /** The Grant row offers a Cornell NetID (superuser / comms steward, ITHACA_LOGIN on). */
  cornellGrantable?: boolean;
};

export function FlatUnitEditSections({
  kind,
  code,
  name,
  scholarCount,
  access,
  accessReadOnly = false,
  actorCwid,
  actorRole,
  orgUnitsNavVisible,
  orcidCoverageVisible = false,
  cornellGrantable = false,
}: FlatUnitEditSectionsProps) {
  const copy = COPY[kind];
  const unit = encodeURIComponent(`${copy.prefix}:${code}`);
  const sections: UnitEditSection[] = [
    {
      id: "scholars",
      label: "Scholars",
      stat: scholarCount.toLocaleString("en-US"),
      content: (
        <section className="flex flex-col gap-3" aria-labelledby="scholars-heading">
          <SectionHeader id="scholars-heading" title="Scholars" description={copy.description} />
          <Link
            href={`/edit/profiles?unit=${unit}`}
            className="text-apollo-slate inline-flex items-center gap-1 text-sm font-medium"
            data-testid={`${kind}-profiles-link`}
          >
            Open {scholarCount.toLocaleString("en-US")}{" "}
            {scholarCount === 1 ? "scholar" : "scholars"} in Profiles
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
          {orcidCoverageVisible && (
            <Link
              href={`/edit/orcid-coverage?unit=${unit}&nih=all`}
              prefetch={false}
              className="text-apollo-slate inline-flex items-center gap-1 text-sm font-medium"
              data-testid={`${kind}-orcid-coverage-link`}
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
          entityType={kind}
          entityId={code}
          access={access}
          actorCwid={actorCwid}
          headingId="access-heading"
          readOnly={accessReadOnly}
          cornellGrantable={cornellGrantable}
        />
      ),
    });
  }

  return (
    <UnitEditSections
      name={name}
      kindLabel={`${copy.kind} · ${code}`}
      rootCrumb={{ label: copy.crumb, href: `/edit/units?kind=${kind}` }}
      orgUnitsNavVisible={orgUnitsNavVisible}
      actorRole={actorRole}
      contentEditor={accessReadOnly}
      sections={sections}
    />
  );
}
