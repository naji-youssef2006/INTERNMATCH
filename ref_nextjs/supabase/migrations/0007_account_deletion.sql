-- Phase 7 : droit à l'effacement (section 15.2).
-- Supprimer un compte efface le profil et toutes les données liées (cascade).
-- Les références « auteur » des offres, décisions et entreprises ne doivent pas bloquer la suppression :
-- elles passent à null (les offres et décisions de l'entreprise restent, sans lien vers la personne).
alter table public.pfe_offers alter column created_by drop not null;
alter table public.pfe_offers drop constraint if exists pfe_offers_created_by_fkey;
alter table public.pfe_offers add constraint pfe_offers_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete set null;

alter table public.human_decisions alter column decided_by drop not null;
alter table public.human_decisions drop constraint if exists human_decisions_decided_by_fkey;
alter table public.human_decisions add constraint human_decisions_decided_by_fkey
  foreign key (decided_by) references public.profiles(id) on delete set null;

alter table public.companies drop constraint if exists companies_claimed_by_fkey;
alter table public.companies add constraint companies_claimed_by_fkey
  foreign key (claimed_by) references public.profiles(id) on delete set null;
