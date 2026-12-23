import { requireCompany } from "@/lib/company/server";
import { OfferStep1Form } from "../OfferStep1Form";
import { OfferSmartFill } from "../SmartFill";

export const dynamic = "force-dynamic";

export default async function NewOfferPage({ searchParams }: { searchParams: Promise<{ error?: string; field?: string }> }) {
  const { supabase, company } = await requireCompany("/company/offers/new");
  const { error, field } = await searchParams;
  const { data } = await supabase.from("app_config").select("value").eq("key", "cities").maybeSingle();
  return (
    <div className="space-y-4">
      <h1 className="page-title">Nouvelle offre · Étape 1 sur 5 : l&apos;offre</h1>
      {error && <p role="alert" className="alert alert-error">{error}</p>}
      <OfferSmartFill offerId={null} />
      <OfferStep1Form cities={(data?.value as string[]) ?? []} defaultCity={company!.city} errorField={field} errorMessage={error} />
    </div>
  );
}
