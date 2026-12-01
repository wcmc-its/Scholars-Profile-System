/**
 * `/edit/orcid-emails` — where the "don't email me about this again" link in
 * the ORCID invitation email lands. Signed-in (the `/edit` gate sends a
 * signed-out visitor through SSO and back), so only the person themself can
 * stop their emails and a mail scanner following the link changes nothing.
 */
import Link from "next/link";
import { redirect } from "next/navigation";

import { db } from "@/lib/db";
import { getSession } from "@/lib/auth/session-server";

import { OptOutButton } from "./opt-out-button";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "ORCID emails — Scholars",
  robots: { index: false, follow: false },
};

export default async function OrcidEmailsPage() {
  const session = await getSession();
  if (!session?.cwid) redirect("/edit");
  const row = await db.write.orcidCampaignOptout.findUnique({ where: { cwid: session.cwid }, select: { cwid: true } });

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-semibold">Emails about your ORCID iD</h1>
      <div className="mt-6 space-y-4">
        <OptOutButton initialOptedOut={row !== null} />
        <p className="text-sm">
          You can connect your ORCID iD any time from{" "}
          <Link className="underline" href="/edit?attr=identifiers-profiles">
            your profile editor
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
