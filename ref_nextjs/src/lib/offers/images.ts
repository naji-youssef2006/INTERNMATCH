/** Photos d'offres (bucket public offer-images) : validation pure + téléversement avec la clé service. */
import type { SupabaseClient } from "@supabase/supabase-js";

export const OFFER_IMAGE_BUCKET = "offer-images";
export const OFFER_IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const OFFER_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
const EXT: Record<(typeof OFFER_IMAGE_TYPES)[number], string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** Type réel d'après les premiers octets (le type déclaré par le navigateur n'est pas fiable). */
export function sniffImageType(b: Uint8Array): (typeof OFFER_IMAGE_TYPES)[number] | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export function validateOfferImage(size: number, bytes: Uint8Array): { ok: true; type: (typeof OFFER_IMAGE_TYPES)[number]; ext: string } | { ok: false; error: string } {
  if (!size) return { ok: false, error: "Fichier vide." };
  if (size > OFFER_IMAGE_MAX_BYTES) return { ok: false, error: "Image trop lourde (3 Mo maximum)." };
  const type = sniffImageType(bytes);
  if (!type) return { ok: false, error: "Format non pris en charge : PNG, JPEG ou WebP." };
  return { ok: true, type, ext: EXT[type] };
}

/** URL publique d'une image du bucket, et chemin interne (dossier = entreprise propriétaire). */
export const isOfferImageUrl = (url: string, supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "") =>
  Boolean(supabaseUrl) && url.startsWith(`${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/public/${OFFER_IMAGE_BUCKET}/`);
export const offerImagePath = (url: string) => decodeURIComponent(url.split(`/public/${OFFER_IMAGE_BUCKET}/`)[1] ?? "");

/** Crée le bucket public s'il manque (idempotent ; équivalent de la migration 0012). */
export async function ensureOfferImageBucket(admin: SupabaseClient) {
  const { data } = await admin.storage.getBucket(OFFER_IMAGE_BUCKET);
  if (data) return;
  const { error } = await admin.storage.createBucket(OFFER_IMAGE_BUCKET, { public: true, fileSizeLimit: OFFER_IMAGE_MAX_BYTES, allowedMimeTypes: [...OFFER_IMAGE_TYPES] });
  if (error && !/already exists/i.test(error.message)) throw error;
}

/** Colonne image_url absente (migration 0012 non appliquée) : l'appelant enregistre sans la photo. */
export const isMissingImageColumn = (e: { code?: string; message?: string } | null | undefined) =>
  Boolean(e && (e.code === "42703" || e.code === "PGRST204" || /image_url/.test(e.message ?? "")));
