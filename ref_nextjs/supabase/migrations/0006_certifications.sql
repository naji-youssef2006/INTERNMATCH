-- Phase 3 : certifications.
-- proposal : sortie validée du LLM (classifyCertification) ou null si « à classer par un humain ».
alter table public.student_certifications add column if not exists proposal jsonb;
alter table public.student_certifications add column if not exists normalized_name text;
create index if not exists idx_student_certs_pending on public.student_certifications (review_status, normalized_name);

create index if not exists idx_cert_catalog_name on public.certification_catalog (lower(name));
create index if not exists idx_cert_catalog_code on public.certification_catalog (lower(code));
create index if not exists idx_cert_aliases_alias on public.certification_aliases (lower(alias));
create index if not exists idx_cert_issuers_name on public.certification_issuers (lower(name));

-- L'étudiant saisit ; le serveur classe (cert_id, statut de revue, vérification, proposition).
-- proposed_category_id reste modifiable : le candidat confirme ou corrige la catégorie proposée.
revoke insert, update on public.student_certifications from authenticated;
grant insert (student_id, raw_name, raw_issuer, obtained_at, expires_at, verification_url, proposed_category_id)
  on public.student_certifications to authenticated;
grant update (raw_name, raw_issuer, obtained_at, expires_at, verification_url, proposed_category_id)
  on public.student_certifications to authenticated;
