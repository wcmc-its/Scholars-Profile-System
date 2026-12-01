/**
 * `/edit/coi` Data quality tab: three checks on the WRG disclosures
 * (`coi_activity`; definitions in `lib/api/coi-office-data-quality.ts`).
 * Open to every current `/edit/coi` viewer. Scholar names link to the
 * read-only COI scholar page only for item-level viewers (`itemLevel`);
 * everyone else sees plain text.
 *
 * A plain server component. The URL is the only state: each paged list pages
 * on its own parameter, the ungrouped activity types expand in place
 * (`<details>`), and each section's count links to that section.
 */
import Link from "next/link";
import type { ReactNode } from "react";

import type {
  CoiDataQuality,
  CoiDataQualityList,
  CoiDataQualityRow,
} from "@/lib/api/coi-office-data-quality";
import {
  coiScholarHref,
  dataQualityHref,
  type CoiDataQualityParams,
  type DataQualityList,
} from "@/lib/edit/coi-office-params";

const cardClass = "border-apollo-border-strong bg-apollo-surface rounded-[13px] border";
const thClass = "px-3 py-2.5 font-medium";
const tdClass = "px-3 py-2 align-top";

export type CoiDataQualityProps = {
  params: CoiDataQualityParams;
  data: CoiDataQuality;
  /** Link scholar names to `/edit/coi/scholar/[cwid]` (item-level viewers). */
  itemLevel: boolean;
};

type Column = { label: string; cell: (r: CoiDataQualityRow) => ReactNode };

function scholarColumn(itemLevel: boolean): Column {
  return {
    label: "Scholar",
    cell: (r) => (
      <>
        <div className="font-medium">
          {itemLevel ? (
            <Link href={coiScholarHref(r.cwid)} className="text-apollo-slate hover:underline">
              {r.scholarName}
            </Link>
          ) : (
            r.scholarName
          )}
        </div>
        <div className="text-muted-foreground font-mono text-xs">{r.cwid}</div>
        {r.deptName && <div className="text-muted-foreground text-xs">{r.deptName}</div>}
      </>
    ),
  };
}

const COMPANY: Column = { label: "Company", cell: (r) => r.entity ?? "—" };
const TYPE: Column = { label: "Activity type", cell: (r) => r.activityType ?? "—" };
const GROUP: Column = { label: "Activity group", cell: (r) => r.activityGroup ?? "—" };
const VALUE: Column = {
  label: "Value range",
  cell: (r) => <span className="whitespace-nowrap">{r.value ?? "—"}</span>,
};

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

function RowsTable({
  rows,
  cols,
  testId,
}: {
  rows: CoiDataQualityRow[];
  cols: Column[];
  testId: string;
}) {
  return (
    <div className={`${cardClass} overflow-x-auto`}>
      <table className="w-full min-w-[640px] text-sm">
        <thead className="bg-apollo-surface-2 text-muted-foreground text-left text-[11.5px] tracking-[.06em] uppercase">
          <tr>
            {cols.map((c) => (
              <th key={c.label} className={thClass}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-apollo-border border-t" data-testid={testId}>
              {cols.map((c) => (
                <td key={c.label} className={tdClass}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Heading({
  title,
  href,
  label,
  testId,
}: {
  title: string;
  href: string;
  label: string;
  testId: string;
}) {
  return (
    <h2 className="mb-1 text-base font-semibold">
      {title}{" "}
      <Link
        href={href}
        className="text-apollo-slate text-sm font-normal hover:underline"
        data-testid={testId}
      >
        ({label})
      </Link>
    </h2>
  );
}

function PagedSection({
  list,
  title,
  note,
  section,
  cols,
  params,
}: {
  list: DataQualityList;
  title: string;
  note: string;
  section: CoiDataQualityList;
  cols: Column[];
  params: CoiDataQualityParams;
}) {
  const hrefAt = (page: number) => dataQualityHref({ ...params.pages, [list]: page }, list);
  return (
    <section id={`coi-dq-${list}`} className="mb-8" data-testid={`coi-dq-${list}`}>
      <Heading
        title={title}
        href={hrefAt(1)}
        label={count(section.total, "disclosure", "disclosures")}
        testId={`coi-dq-${list}-count`}
      />
      <p className="text-muted-foreground mb-2 max-w-[86ch] text-[13px]">{note}</p>
      {section.rows.length === 0 ? (
        <p className={`${cardClass} text-muted-foreground p-4 text-sm`}>None.</p>
      ) : (
        <RowsTable rows={section.rows} cols={cols} testId={`coi-dq-${list}-row`} />
      )}
      {section.totalPages > 1 && (
        <div className="mt-3 flex items-center justify-between text-[13px]">
          {section.page > 1 ? (
            <Link href={hrefAt(section.page - 1)} className="text-apollo-slate hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {section.page} of {section.totalPages}
          </span>
          {section.page < section.totalPages ? (
            <Link href={hrefAt(section.page + 1)} className="text-apollo-slate hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </section>
  );
}

export function CoiDataQualityView({ params, data, itemLevel }: CoiDataQualityProps) {
  const scholar = scholarColumn(itemLevel);
  return (
    <div data-testid="coi-data-quality">
      <p className="text-muted-foreground mb-6 text-[13px]">
        {count(data.checked, "disclosure", "disclosures")} checked.
      </p>

      <section id="coi-dq-nogroup" className="mb-8" data-testid="coi-dq-nogroup">
        <Heading
          title="Activity types with no group"
          href={dataQualityHref(params.pages, "nogroup")}
          label={`${count(data.noGroup.types.length, "type", "types")}, ${count(data.noGroup.total, "disclosure", "disclosures")}`}
          testId="coi-dq-nogroup-count"
        />
        <p className="text-muted-foreground mb-2 max-w-[86ch] text-[13px]">
          Disclosures whose activity type has no activity group. Open a type to see its disclosures.
          Disclosures with no activity type at all are listed in the next section.
        </p>
        {data.noGroup.types.length === 0 ? (
          <p className={`${cardClass} text-muted-foreground p-4 text-sm`}>None.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {data.noGroup.types.map((t) => (
              <details key={t.activityType} className={cardClass} data-testid="coi-dq-nogroup-type">
                <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2 px-4 py-2.5 text-sm">
                  <span className="font-medium">{t.activityType}</span>
                  <span className="text-apollo-slate tabular-nums">
                    {count(t.rows.length, "disclosure", "disclosures")}
                  </span>
                </summary>
                <div className="px-2 pb-2">
                  <RowsTable
                    rows={t.rows}
                    cols={[scholar, COMPANY, VALUE]}
                    testId="coi-dq-nogroup-row"
                  />
                </div>
              </details>
            ))}
          </div>
        )}
      </section>

      <PagedSection
        list="blanktype"
        title="Disclosures with no activity type"
        note="Disclosures filed with a blank activity type."
        section={data.blanktype}
        cols={[scholar, COMPANY, GROUP, VALUE]}
        params={params}
      />

      <PagedSection
        list="lawfirm"
        title="Possible law-firm disclosures"
        note='Companies that look like law firms (LLP, PLLC, P.C., Law, Legal, Attorneys, Esq.) filed outside "Expert Witness/Medical Legal Consulting". Medical practices (MD, PhD, Medical, Health and similar in the name) are left out. A name-based guess: check each one before reclassifying.'
        section={data.lawfirm}
        cols={[scholar, TYPE, COMPANY, VALUE]}
        params={params}
      />
    </div>
  );
}
