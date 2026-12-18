/** `/edit/college/[code]` — a Cornell college's console page (`FlatUnitEditPage`). */
import { FlatUnitEditPage } from "@/components/edit/flat-unit-edit-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "College access",
  robots: { index: false, follow: false },
};

export default async function EditCollegePage({ params }: { params: Promise<{ code: string }> }) {
  return <FlatUnitEditPage kind="college" rawCode={(await params).code} />;
}
