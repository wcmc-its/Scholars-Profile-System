/** `/edit/institution/[code]` — an institution's console page (`FlatUnitEditPage`). */
import { FlatUnitEditPage } from "@/components/edit/flat-unit-edit-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Institution access",
  robots: { index: false, follow: false },
};

export default async function EditInstitutionPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  return <FlatUnitEditPage kind="institution" rawCode={(await params).code} />;
}
