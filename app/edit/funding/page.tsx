/**
 * `/edit/funding` — every open grant we hold, for anyone signed in. No matching and no staff
 * controls; those are on `/edit/grant-matcha`. Under `/edit` because the edge strips the
 * session cookie elsewhere. The read (`loadFundingList`) includes WCM's own limits and internal
 * deadlines, so the sign-in check here is what keeps them private.
 */
import { redirect } from "next/navigation";

import { ConsoleTopBar } from "@/components/edit/console-top-bar";
import { FundingList } from "@/components/edit/funding-list";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { loadFundingList } from "@/lib/funding/list";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Funding opportunities",
  robots: { index: false, follow: false },
};

export default async function FundingPage() {
  const session = await getEffectiveEditSession();
  if (!session) redirect("/api/auth/saml/login?return=/edit/funding");

  const now = new Date();
  const items = await loadFundingList(now);
  return (
    <div className="bg-apollo-page min-h-screen">
      <ConsoleTopBar variant="console" showAccountMenu />
      <main className="mx-auto w-full max-w-[var(--max-content)] px-4 py-8 sm:px-6">
        <h1 className="page-title">Funding opportunities</h1>
        <p className="text-muted-foreground mt-1 mb-5 max-w-[66ch] text-sm">
          Grants you can apply for now or soon, from foundations, societies and federal agencies.
          Always confirm dates and rules on the funder&rsquo;s page.
        </p>
        <FundingList
          items={items}
          today={now.toLocaleDateString("en-CA", { timeZone: "America/New_York" })}
        />
      </main>
    </div>
  );
}
