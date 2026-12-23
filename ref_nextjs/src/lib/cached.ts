import "server-only";

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { loadSearchData } from "@/lib/profile/server";
import { loadMarketOffers, loadOfferContexts } from "@/lib/recommendations";

/**
 * Mémoïsation par requête (React.cache) : un même rendu serveur ne recharge jamais deux fois les référentiels ni
 * les contextes d'offres. Durée de vie = une requête : après une mutation, la requête suivante relit des données
 * fraîches (les pages concernées sont dynamiques et les actions appellent revalidatePath).
 * Toutes les lectures passent par le client de l'utilisateur (RLS).
 */
export const userClient = cache(() => createClient());
export const cachedSearchData = cache(async () => loadSearchData(await userClient()));
export const cachedOfferContexts = cache(async (studentId: string, openOnly: boolean) =>
  loadOfferContexts(await userClient(), studentId, { openOnly }));
export const cachedMarketOffers = cache(async (openOnly: boolean, excludeOfferId?: string) =>
  loadMarketOffers(await userClient(), { openOnly, excludeOfferId }));
