/**
 * The Institutions section of `/edit/units`, under `AllUnitsDirectory`, for the
 * same audience (superusers and comms stewards). An institution is an ED
 * primary-organization code (`lib/institutions.ts`), not an org unit: it has no
 * unit page, description or leader, so it is not a row of that table. Each row
 * opens the Profiles roster filtered to the institution, which is where its
 * administrator works (`unitEditHref`).
 *
 * Rows and counts are the Profiles roster's own Institution facet
 * (`loadDataQualityFacets`), so the number here is the number of rows the link
 * opens. The home institution is left out: it is not an affiliate.
 */
import Link from "next/link";

import type { DataQualityFacetOption } from "@/lib/api/data-quality";

const TH_CLASS =
  "text-muted-foreground px-3 py-3 text-xs font-medium tracking-[.08em] whitespace-nowrap uppercase first:pl-5 last:pr-5";

/** `inst:HMC` → `HMC`. */
const codeOf = (value: string) => value.slice(value.indexOf(":") + 1);

export function InstitutionsDirectory({ institutions }: { institutions: DataQualityFacetOption[] }) {
  if (institutions.length === 0) return null;
  return (
    <section className="mt-10" data-testid="units-institutions">
      <div className="mb-3 flex flex-col gap-1">
        <h2 className="m-0 text-[19px] leading-tight font-semibold">Institutions</h2>
        <p className="text-muted-foreground m-0 max-w-[80ch] text-[13.5px] leading-normal">
          Affiliated institutions with active scholars. An institution has no unit page; select one
          to open its scholars in Profiles.
        </p>
      </div>
      <div className="border-apollo-border-strong bg-apollo-surface overflow-hidden rounded-[13px] border">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead className="bg-apollo-surface-2">
              <tr className="border-apollo-border-strong border-b">
                <th scope="col" className={`${TH_CLASS} w-[60%]`}>
                  Institution
                </th>
                <th scope="col" className={TH_CLASS}>
                  Code
                </th>
                <th scope="col" className={`${TH_CLASS} text-right`}>
                  Scholars
                </th>
              </tr>
            </thead>
            <tbody>
              {institutions.map((i) => {
                const code = codeOf(i.value);
                return (
                  <tr
                    key={i.value}
                    className="border-apollo-border hover:bg-apollo-page focus-within:outline-apollo-maroon relative border-b last:border-b-0 focus-within:outline-2 focus-within:-outline-offset-2"
                    data-testid={`units-institution-${code}`}
                  >
                    <td className="py-3 pr-3 pl-5 align-middle">
                      <Link
                        href={`/edit/profiles?unit=${encodeURIComponent(i.value)}`}
                        className="text-foreground text-[14.5px] font-medium after:absolute after:inset-0 hover:underline"
                      >
                        {i.label}
                      </Link>
                    </td>
                    <td className="text-muted-foreground px-3 py-3 align-middle font-mono text-[12.5px] whitespace-nowrap">
                      {code}
                    </td>
                    <td className="text-foreground px-3 py-3 pr-5 text-right align-middle whitespace-nowrap tabular-nums">
                      {i.count.toLocaleString("en-US")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
