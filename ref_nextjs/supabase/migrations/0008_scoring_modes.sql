-- Phase 8 : stratégie de profil recherchée par offre (la table des offres est public.pfe_offers).
-- 'standard' par défaut : comportement et scores existants strictement inchangés.
alter table public.pfe_offers
  add column if not exists profile_mode text not null default 'standard';
alter table public.pfe_offers drop constraint if exists pfe_offers_profile_mode_check;
alter table public.pfe_offers
  add constraint pfe_offers_profile_mode_check check (profile_mode in ('standard', 'balanced', 'specialist'));