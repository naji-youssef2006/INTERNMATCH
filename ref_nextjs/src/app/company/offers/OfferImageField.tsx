"use client";

import { useRef, useState, useTransition } from "react";
import { uploadOfferImageAction } from "@/app/company/actions";
import { OFFER_IMAGE_MAX_BYTES, OFFER_IMAGE_TYPES } from "@/lib/offers/images";

/**
 * Photo de l'offre depuis le PC : aperçu immédiat, contrôle de taille et de format, téléversement dans le bucket
 * offer-images, puis URL publique dans le champ caché `image_url` (enregistrée avec l'étape 1).
 */
export function OfferImageField({ defaultUrl }: { defaultUrl?: string | null }) {
  const [url, setUrl] = useState(defaultUrl ?? "");
  const [preview, setPreview] = useState<string | null>(defaultUrl ?? null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  const pick = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (!(OFFER_IMAGE_TYPES as readonly string[]).includes(file.type)) return setError("Format non pris en charge : PNG, JPEG ou WebP.");
    if (file.size > OFFER_IMAGE_MAX_BYTES) return setError("Image trop lourde (3 Mo maximum).");
    const local = URL.createObjectURL(file);
    setPreview(local);
    start(async () => {
      const fd = new FormData();
      fd.set("file", file);
      if (url) fd.set("previous", url);
      const r = await uploadOfferImageAction(fd);
      if (r.ok) setUrl(r.url);
      else { setError(r.error); setPreview(url || null); }
      if (input.current) input.current.value = "";
    });
  };
  const remove = () => { setUrl(""); setPreview(null); setError(null); };

  return (
    <div className="space-y-2 text-sm" data-testid="offer-image">
      <span className="block font-medium">Photo de l&apos;offre</span>
      <input type="hidden" name="image_url" value={url} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-24 w-40 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          {preview
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={preview} alt="Aperçu de la photo de l'offre" className="h-full w-full object-cover" />
            : <span className="text-xs text-slate-400">Aucune photo</span>}
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="btn btn-secondary btn-sm cursor-pointer">
            {pending ? "Téléversement..." : preview ? "Changer la photo" : "Importer une photo"}
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={pending} onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          {preview && <button type="button" className="btn btn-ghost btn-sm" onClick={remove} disabled={pending}>Retirer</button>}
          <span className="text-xs text-slate-500">PNG, JPEG ou WebP · 3 Mo max</span>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
