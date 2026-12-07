"use client";

/**
 * `ORCID_IDENTITY_DRAWER`: who the scholar is, beside the compare card. From
 * the card as loaded (`identity` and `facts`); each fact names where it came
 * from, and a missing fact says so in place.
 */
import { X } from "lucide-react";

import { CARD, dateTime, EYEBROW, Kbd, MONO, plural } from "@/components/edit/orcid-queue/shared";
import type { OrcidQueueCard } from "@/lib/edit/orcid-queue";
import { cn } from "@/lib/utils";

const years = (a: number | null, b: number | null, open = false) =>
  a === null && b === null ? null : `${a ?? "?"}–${b ?? (open ? "present" : "?")}`;

function Section({
  title,
  source,
  children,
}: {
  title: string;
  source: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-apollo-border flex flex-col gap-1.5 border-t px-4 py-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className={cn(EYEBROW, "m-0")}>{title}</h3>
        <span className="text-muted-foreground text-[11px]">{source}</span>
      </div>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: React.ReactNode }) => (
  <p className="text-muted-foreground m-0 text-[13px]">{children}</p>
);

export function IdentityDrawer({ card, onClose }: { card: OrcidQueueCard; onClose: () => void }) {
  const id = card.identity;
  const facts = card.facts;
  if (!id || !facts) return null;
  return (
    <aside
      className={cn(CARD, "flex flex-col overflow-hidden text-[13.5px] lg:sticky lg:top-[72px]")}
      aria-label={`Identity of ${card.name}`}
      data-testid="orcid-identity-drawer"
    >
      <div className="flex items-start justify-between gap-2 px-4 pt-3.5 pb-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[15px] font-semibold">{card.name}</span>
          <span className="text-muted-foreground">
            <span className={MONO}>{card.cwid}</span>
            {id.roleLabel ? ` · ${id.roleLabel}` : null}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
          aria-label="Close identity"
          data-testid="orcid-identity-close"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <Section title="Names" source="WCM Identity">
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt className="text-muted-foreground">Preferred</dt>
          <dd className="m-0">{id.preferredName || "—"}</dd>
          <dt className="text-muted-foreground">Full name</dt>
          <dd className="m-0">{id.fullName || "—"}</dd>
        </dl>
      </Section>

      <Section title="Appointments" source="WCM Identity">
        {id.appointments.length === 0 ? (
          <Empty>No appointments on the profile.</Empty>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {id.appointments.map((a, i) => (
              <li key={i}>
                <span className="font-medium">{a.title}</span>
                {a.isPrimary ? <span className="text-muted-foreground"> · Primary</span> : null}
                <br />
                <span className="text-muted-foreground">
                  {a.organization}
                  {years(a.startYear, a.endYear, true)
                    ? `, ${years(a.startYear, a.endYear, true)}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Education and training" source="Scholars">
        {facts.degrees.length === 0 ? (
          <Empty>No degrees on the profile.</Empty>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {facts.degrees.map((d, i) => (
              <li key={i}>
                {d.degree}
                {d.year ? `, ${d.year}` : ""}
                <span className="text-muted-foreground">, {d.institution}</span>
              </li>
            ))}
          </ul>
        )}
        {id.training.length === 0 ? (
          <Empty>No residency or fellowship on file.</Empty>
        ) : (
          <ul
            className="m-0 flex list-none flex-col gap-1 p-0"
            data-testid="orcid-identity-training"
          >
            {id.training.map((t, i) => (
              <li key={i}>
                {t.type}
                {t.specialty ? `, ${t.specialty}` : ""}
                {years(t.yearFrom, t.yearTo) ? `, ${years(t.yearFrom, t.yearTo)}` : ""}
                <span className="text-muted-foreground">, {t.institution}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Email" source="WCM Identity">
        {id.email ? (
          <span className="break-all">{id.email}</span>
        ) : (
          <Empty>No email on file.</Empty>
        )}
      </Section>

      <Section title="Before WCM" source="Scholars">
        {facts.earlier.length === 0 ? (
          <Empty>No earlier institution on file.</Empty>
        ) : (
          <span>{facts.earlier.join(" · ")}</span>
        )}
      </Section>

      <Section title="Research" source="ReCiter">
        <span>
          {plural(card.reciterTotal, "accepted paper")}
          {facts.pubYears ? `, ${facts.pubYears[0]}–${facts.pubYears[1]}` : ""}
        </span>
        {id.topics.length > 0 ? (
          <span className="text-muted-foreground">{id.topics.join(" · ")}</span>
        ) : null}
        <span>{plural(id.activeGrants, "active grant")}</span>
      </Section>

      <p className="border-apollo-border text-muted-foreground m-0 border-t px-4 py-2.5 text-[12px]">
        {id.identityChangedAt
          ? `Appointments and education last changed ${dateTime(id.identityChangedAt)}.`
          : "No appointments or education on file."}{" "}
        <span className="whitespace-nowrap">
          <Kbd>I</Kbd> or <Kbd>Esc</Kbd>
        </span>
      </p>
    </aside>
  );
}
