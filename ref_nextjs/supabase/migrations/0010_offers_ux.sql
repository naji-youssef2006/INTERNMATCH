-- Phase 11 : logos, date limite, sélection et emails, performance.

-- Logos (entreprise, et logo spécifique facultatif par offre) ; date limite de candidature.
alter table public.companies add column if not exists logo_url text;
alter table public.pfe_offers add column if not exists logo_url text;
alter table public.pfe_offers add column if not exists deadline_at timestamptz;

-- Les membres d'une entreprise modifient sa fiche (jamais verified_by_admin, claimed_by ni source).
grant select (logo_url) on public.companies to authenticated;
revoke update on public.companies from authenticated;
grant update (name, city, sector, website, logo_url) on public.companies to authenticated;
drop policy if exists companies_member_update on public.companies;
create policy companies_member_update on public.companies for update to authenticated
  using (public.is_company_member(id)) with check (public.is_company_member(id));

-- Candidature possible seulement sur une offre publiée et non expirée (contrôle aussi côté serveur).
create or replace function public.is_offer_open(p_offer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.pfe_offers o
    where o.id = p_offer and o.status = 'published' and (o.deadline_at is null or o.deadline_at > now())
  )
$$;
revoke all on function public.is_offer_open(uuid) from public;
grant execute on function public.is_offer_open(uuid) to anon, authenticated;
drop policy if exists app_insert on public.applications;
create policy app_insert on public.applications for insert to authenticated
  with check (student_id = (select auth.uid()) and public.app_role() = 'student'
              and public.is_offer_open(offer_id) and status = 'submitted');

-- Journal des emails envoyés aux candidats (ou simplement enregistrés si aucun fournisseur n'est configuré).
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  offer_id uuid not null references public.pfe_offers(id) on delete cascade,
  application_id uuid references public.applications(id) on delete set null,
  to_email text not null,
  subject text not null,
  body text not null,
  status text not null check (status in ('logged', 'sent', 'failed')),
  provider text not null,
  error text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;
grant select on public.email_outbox to authenticated;
grant all on public.email_outbox to service_role;
drop policy if exists outbox_select on public.email_outbox;
create policy outbox_select on public.email_outbox for select to authenticated
  using (public.is_offer_member(offer_id) or public.is_admin());

-- Performance.
create index if not exists idx_applications_offer_status on public.applications (offer_id, status);
create index if not exists idx_score_results_app_time on public.score_results (application_id, computed_at desc);
create index if not exists idx_score_results_offer_time on public.score_results (offer_id, computed_at desc);
create index if not exists idx_offers_status_published on public.pfe_offers (status, published_at desc);
create index if not exists idx_offers_deadline on public.pfe_offers (deadline_at);
create index if not exists idx_outbox_offer_time on public.email_outbox (offer_id, created_at desc);
create index if not exists idx_student_projects_student_time on public.student_projects (student_id, created_at);

-- Classement en direct : diffusion des nouveaux scores (Supabase Realtime, filtré par la RLS).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'score_results') then
    alter publication supabase_realtime add table public.score_results;
  end if;
end $$;
