-- Émetteur générique « Autres émetteurs » (tier 3 par défaut, section 6 étape 2). Idempotent.
insert into public.certification_issuers (issuer_id, name, issuer_type, top_for_categories)
values ('other', 'Autres émetteurs', 'other', '{}')
on conflict (issuer_id) do nothing;
