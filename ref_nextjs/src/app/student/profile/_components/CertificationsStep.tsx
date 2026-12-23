"use client";

import { DraftForm } from "@/components/DraftForm";
import { useActionState, useMemo, useState } from "react";
import { SearchableSelect } from "@/components/SearchableSelect";
import { confirmCertificationCategory, deleteCertification, saveCertification, type ActionState } from "../actions";
import { Field, inputCls, StateMessage, SubmitButton } from "@/components/FormBits";
import { CATEGORY_LABELS, LEVEL_LABELS, PENDING_TIER, type Level } from "@/lib/certifications/labels";
import type { CertificationRow } from "@/lib/profile/server";
import { ActionDrawer, useCloseOnSuccess } from "@/components/ui/ActionDrawer";
import { FormSteps } from "@/components/ui/FormSteps";
import { InfoPopover } from "@/components/ui/InfoPopover";
import { useDraftGaps } from "@/components/useDraftGaps";

const categoryOptions = Object.entries(CATEGORY_LABELS);

export type CatalogCert = { cert_id: string; name: string; issuer: string; category_id: string };

function CertificationForm({ verificationEnabled, catalog }: { verificationEnabled: boolean; catalog: CatalogCert[] }) {
  const [state, action] = useActionState<ActionState, FormData>(saveCertification, null);
  useCloseOnSuccess(state);
  const [picked, setPicked] = useState<CatalogCert | null>(null);
  const [issuer, setIssuer] = useState("");
  const err = state?.fieldErrors ?? {};
  const gap = useDraftGaps("profile:cert:new");
  const byName = useMemo(() => new Map(catalog.map((c) => [c.name, c])), [catalog]);
  const options = useMemo(
    () => catalog.map((c) => ({ value: c.name, label: c.name, hint: `${c.issuer} · ${CATEGORY_LABELS[c.category_id] ?? c.category_id}`, keywords: c.cert_id })),
    [catalog],
  );

  return (
    <DraftForm draftKey="profile:cert:new" action={action} state={state} className="space-y-3">
      <input type="hidden" name="cert_id" value={picked?.cert_id ?? ""} />
      <FormSteps
        errors={state?.fieldErrors}
        submit={<div className="flex items-center gap-3"><StateMessage state={state} /><SubmitButton>Ajouter la certification</SubmitButton></div>}
        steps={[
          {
            title: "Certification", fields: ["raw_name", "proposed_category_id", "raw_issuer"],
            content: (
              <>
                <Field label="Nom du certificat *" name="raw_name" error={err.raw_name}>
                  <SearchableSelect
                    id="raw_name" name="raw_name" options={options} allowFree draftKey="profile:cert:new" invalid={Boolean(err.raw_name)}
                    placeholder="ex. AWS Cloud Practitioner, AZ-900"
                    onChange={(v) => {
                      const c = byName.get(v) ?? null;
                      setPicked(c);
                      if (c) setIssuer(c.issuer);
                    }}
                  />
                </Field>
                {picked ? (
                  <p className="text-sm text-slate-600"><span className="badge badge-blue">{CATEGORY_LABELS[picked.category_id]}</span> · {picked.issuer}</p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Catégorie" name="proposed_category_id">
                      <select id="proposed_category_id" name="proposed_category_id" defaultValue="" className={inputCls}>
                        <option value="">Proposer automatiquement</option>
                        {categoryOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </Field>
                    <Field label="Émetteur" name="raw_issuer" incomplete={gap("raw_issuer")}>
                      <input id="raw_issuer" name="raw_issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} className={inputCls} />
                    </Field>
                  </div>
                )}
                {picked && <input type="hidden" name="raw_issuer" value={issuer} />}
              </>
            ),
          },
          {
            title: "Dates & preuve", fields: ["obtained_at", "expires_at", "verification_url"],
            content: (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Date d'obtention" name="obtained_at" error={err.obtained_at} incomplete={gap("obtained_at")}>
                    <input id="obtained_at" name="obtained_at" type="date" className={inputCls} />
                  </Field>
                  <Field label="Date d'expiration" name="expires_at" error={err.expires_at}>
                    <input id="expires_at" name="expires_at" type="date" className={inputCls} />
                  </Field>
                </div>
                <Field label={`Lien du badge ou identifiant${verificationEnabled ? " *" : " (facultatif en mode test)"}`} name="verification_url" error={err.verification_url} incomplete={gap("verification_url")}>
                  <input id="verification_url" name="verification_url" placeholder="https://www.credly.com/badges/..." required={verificationEnabled} className={inputCls} />
                </Field>
                <p className="flex items-center gap-2 text-xs text-slate-500">
                  Pourquoi ce lien ?
                  <InfoPopover title="Vérification">Le système interroge l&apos;émetteur et compare le nom du titulaire. Une certification hors catalogue est classée puis validée par l&apos;équipe.</InfoPopover>
                </p>
              </>
            ),
          },
        ]}
      />
    </DraftForm>
  );
}

function CertCard({ c }: { c: CertificationRow }) {
  const cat = c.certification_catalog;
  const expired = c.expires_at ? new Date(c.expires_at) < new Date() : false;
  const pending = c.review_status === "pending_review";
  return (
    <li className="card space-y-2 p-4" data-testid="certification">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate font-semibold text-slate-900">{cat?.name ?? c.raw_name}</h3>
          <p className="truncate text-xs text-slate-500">
            {cat?.certification_issuers?.name ?? c.raw_issuer ?? "Émetteur inconnu"}
            {cat ? ` · ${CATEGORY_LABELS[cat.category_id]}` : ""}
            {expired ? " · expirée" : ""}
          </p>
        </div>
        <span className={`badge shrink-0 ${c.review_status === "validated" ? "badge-green" : "badge-amber"}`} data-testid="review-status"
          title={pending ? `compte au niveau ${PENDING_TIER} en attendant la validation` : undefined}>
          {c.review_status === "validated" ? "classée" : "en attente"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <ActionDrawer label={pending ? "Confirmer la catégorie" : "Détails"} title={cat?.name ?? c.raw_name ?? "Certification"}
          triggerClassName={pending ? "btn btn-secondary btn-sm" : "btn btn-ghost btn-sm"}>
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-slate-700">
              {cat?.subcategory && <><dt className="text-slate-500">Sous-catégorie</dt><dd>{cat.subcategory}</dd></>}
              {cat?.level && <><dt className="text-slate-500">Niveau</dt><dd>{LEVEL_LABELS[cat.level as Level] ?? cat.level}</dd></>}
              {cat && <><dt className="text-slate-500">Palier de points</dt><dd>{cat.default_tier}</dd></>}
              {c.obtained_at && <><dt className="text-slate-500">Obtenue le</dt><dd>{new Date(c.obtained_at).toLocaleDateString("fr-MA")}</dd></>}
              {c.expires_at && <><dt className="text-slate-500">Expire le</dt><dd>{new Date(c.expires_at).toLocaleDateString("fr-MA")}</dd></>}
            </dl>
            {pending && (
              <form action={confirmCertificationCategory} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <input type="hidden" name="id" value={c.id} />
                <p className="text-xs text-amber-900">En attente : compte au niveau {PENDING_TIER} jusqu&apos;à validation.</p>
                <label htmlFor={`cat-${c.id}`} className="label">Catégorie proposée</label>
                <select id={`cat-${c.id}`} name="proposed_category_id" defaultValue={c.proposed_category_id ?? ""} className={inputCls}>
                  <option value="" disabled>à choisir</option>
                  {categoryOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <button className="btn btn-primary btn-sm">Confirmer</button>
              </form>
            )}
          </div>
        </ActionDrawer>
        <form action={deleteCertification} className="ml-auto">
          <input type="hidden" name="id" value={c.id} />
          <button className="btn btn-ghost btn-sm text-red-700 hover:bg-red-50 hover:text-red-800">Supprimer</button>
        </form>
      </div>
    </li>
  );
}

export function AddCertificationButton({ verificationEnabled, catalog, defaultOpen, className }: {
  verificationEnabled: boolean; catalog: CatalogCert[]; defaultOpen?: boolean; className?: string;
}) {
  return (
    <ActionDrawer label="+ Ajouter une certification" title="Ajouter une certification" description="Choisis dans le catalogue ou saisis le nom librement."
      defaultOpen={defaultOpen} clearParam="add" triggerClassName={className}>
      <CertificationForm verificationEnabled={verificationEnabled} catalog={catalog} />
    </ActionDrawer>
  );
}

export function CertificationsList({ certifications }: { certifications: CertificationRow[] }) {
  return <ul className="grid gap-3 md:grid-cols-2">{certifications.map((c) => <CertCard key={c.id} c={c} />)}</ul>;
}
