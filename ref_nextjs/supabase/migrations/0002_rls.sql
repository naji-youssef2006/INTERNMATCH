-- PFE Match : Row Level Security (section 15.1)
-- Principe : tout est fermé par défaut, chaque accès est ouvert explicitement.
-- Le rôle service (SUPABASE_SERVICE_ROLE_KEY, serveur uniquement) contourne la RLS.

-- ---------------------------------------------------------------------------
-- Fonctions d'aide (security definer pour éviter la récursion des politiques)
-- ---------------------------------------------------------------------------
create or replace function public.app_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select role = 'admin' from public.profiles where id = auth.uid()), false)
$$;

create or replace function public.is_company_member(p_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = p_company and m.profile_id = auth.uid()
  )
$$;

create or replace function public.is_offer_member(p_offer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.pfe_offers o
    join public.company_members m on m.company_id = o.company_id
    where o.id = p_offer and m.profile_id = auth.uid()
  )
$$;

create or replace function public.is_offer_published(p_offer uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pfe_offers o where o.id = p_offer and o.status = 'published')
$$;

-- Une entreprise ne voit un étudiant que s'il a postulé à une de ses offres.
create or replace function public.company_can_view_student(p_student uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.applications a
    join public.pfe_offers o on o.id = a.offer_id
    join public.company_members m on m.company_id = o.company_id
    where a.student_id = p_student and m.profile_id = auth.uid()
  )
$$;

create or replace function public.is_application_member(p_application uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.applications a
    join public.pfe_offers o on o.id = a.offer_id
    join public.company_members m on m.company_id = o.company_id
    where a.id = p_application and m.profile_id = auth.uid()
  )
$$;

create or replace function public.owns_project(p_project uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.student_projects p where p.id = p_project and p.student_id = auth.uid())
$$;

create or replace function public.project_owner(p_project uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select student_id from public.student_projects where id = p_project
$$;

revoke all on function public.app_role(), public.is_admin(), public.is_company_member(uuid),
  public.is_offer_member(uuid), public.is_offer_published(uuid), public.company_can_view_student(uuid),
  public.is_application_member(uuid), public.owns_project(uuid), public.project_owner(uuid) from public;
grant execute on function public.app_role(), public.is_admin(), public.is_company_member(uuid),
  public.is_offer_member(uuid), public.is_offer_published(uuid), public.company_can_view_student(uuid),
  public.is_application_member(uuid), public.owns_project(uuid), public.project_owner(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privilèges de base des rôles de l'API (la RLS filtre ensuite les lignes).
-- Explicites car certains projets Supabase n'exposent plus automatiquement les nouvelles tables.
-- Les restrictions de colonnes et d'écriture sont appliquées plus bas (revoke / grant ciblés).
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on all tables in schema public to anon;

-- ---------------------------------------------------------------------------
-- Activer la RLS sur toutes les tables
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','consents','institutions','categories','skills','skill_aliases','skill_evidence_rules',
    'certification_issuers','certification_catalog','certification_aliases','certification_skills',
    'student_profiles','student_certifications','student_projects','project_evidence',
    'mission_taxonomy','task_taxonomy','student_experiences','companies','company_members',
    'pfe_offers','offer_weights','offer_cert_settings','offer_cert_rules','offer_experience_rules',
    'offer_project_rules','applications','score_results','human_decisions','audit_log','llm_cache','app_config'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Tables de référence : lecture publique, écriture admin
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'institutions','categories','skills','skill_aliases','skill_evidence_rules',
    'certification_issuers','certification_catalog','certification_aliases','certification_skills',
    'mission_taxonomy','task_taxonomy','app_config'
  ] loop
    execute format('drop policy if exists ref_read on public.%I', t);
    execute format('create policy ref_read on public.%I for select to anon, authenticated using (true)', t);
    execute format('drop policy if exists ref_admin_write on public.%I', t);
    execute format('create policy ref_admin_write on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- profiles : créés uniquement par le déclencheur d'inscription (0003)
-- ---------------------------------------------------------------------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.is_admin() or public.company_can_view_student(id));
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
-- Le rôle et l'email ne sont pas modifiables par l'utilisateur.
revoke insert, update, delete on public.profiles from anon, authenticated;
grant update (full_name, phone, city) on public.profiles to authenticated;

-- consents
drop policy if exists consents_select on public.consents;
create policy consents_select on public.consents for select to authenticated
  using (profile_id = (select auth.uid()) or public.is_admin());
drop policy if exists consents_insert_own on public.consents;
create policy consents_insert_own on public.consents for insert to authenticated
  with check (profile_id = (select auth.uid()));
revoke update, delete on public.consents from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Données étudiantes : propriétaire en écriture ; entreprise si candidature ; admin en lecture
-- ---------------------------------------------------------------------------
drop policy if exists sp_select on public.student_profiles;
create policy sp_select on public.student_profiles for select to authenticated
  using (profile_id = (select auth.uid()) or public.is_admin() or public.company_can_view_student(profile_id));
drop policy if exists sp_insert on public.student_profiles;
create policy sp_insert on public.student_profiles for insert to authenticated
  with check (profile_id = (select auth.uid()) and public.app_role() = 'student');
drop policy if exists sp_update on public.student_profiles;
create policy sp_update on public.student_profiles for update to authenticated
  using (profile_id = (select auth.uid())) with check (profile_id = (select auth.uid()));
drop policy if exists sp_delete on public.student_profiles;
create policy sp_delete on public.student_profiles for delete to authenticated
  using (profile_id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['student_certifications','student_projects','student_experiences'] loop
    execute format('drop policy if exists own_select on public.%I', t);
    execute format('create policy own_select on public.%I for select to authenticated using (student_id = (select auth.uid()) or public.is_admin() or public.company_can_view_student(student_id))', t);
    execute format('drop policy if exists own_insert on public.%I', t);
    execute format('create policy own_insert on public.%I for insert to authenticated with check (student_id = (select auth.uid()) and public.app_role() = ''student'')', t);
    execute format('drop policy if exists own_update on public.%I', t);
    execute format('create policy own_update on public.%I for update to authenticated using (student_id = (select auth.uid())) with check (student_id = (select auth.uid()))', t);
    execute format('drop policy if exists own_delete on public.%I', t);
    execute format('create policy own_delete on public.%I for delete to authenticated using (student_id = (select auth.uid()))', t);
  end loop;
end $$;

-- project_evidence : écrit uniquement par le serveur (analyse GitHub)
drop policy if exists pe_select on public.project_evidence;
create policy pe_select on public.project_evidence for select to authenticated
  using (public.owns_project(project_id) or public.is_admin()
         or public.company_can_view_student(public.project_owner(project_id)));
revoke insert, update, delete on public.project_evidence from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Entreprises (le téléphone n'est jamais exposé côté client)
-- ---------------------------------------------------------------------------
drop policy if exists companies_select on public.companies;
create policy companies_select on public.companies for select to authenticated using (true);
drop policy if exists companies_insert on public.companies;
create policy companies_insert on public.companies for insert to authenticated
  with check (public.app_role() = 'company' and claimed_by = (select auth.uid()) and verified_by_admin = false);
drop policy if exists companies_admin on public.companies;
create policy companies_admin on public.companies for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke select on public.companies from anon, authenticated;
grant select (id, name, city, sector, raw_domain, website, it_probable, source, claimed_by, verified_by_admin)
  on public.companies to authenticated;

drop policy if exists cm_select on public.company_members;
create policy cm_select on public.company_members for select to authenticated
  using (profile_id = (select auth.uid()) or public.is_admin() or public.is_company_member(company_id));
drop policy if exists cm_admin on public.company_members;
create policy cm_admin on public.company_members for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Offres
drop policy if exists offers_select on public.pfe_offers;
create policy offers_select on public.pfe_offers for select to anon, authenticated
  using (status = 'published' or public.is_company_member(company_id) or public.is_admin());
drop policy if exists offers_insert on public.pfe_offers;
create policy offers_insert on public.pfe_offers for insert to authenticated
  with check (public.app_role() = 'company' and public.is_company_member(company_id) and created_by = (select auth.uid()));
drop policy if exists offers_update on public.pfe_offers;
create policy offers_update on public.pfe_offers for update to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
drop policy if exists offers_delete on public.pfe_offers;
create policy offers_delete on public.pfe_offers for delete to authenticated
  using (public.is_company_member(company_id));

do $$
declare t text;
begin
  foreach t in array array['offer_weights','offer_cert_settings','offer_cert_rules','offer_experience_rules','offer_project_rules'] loop
    execute format('drop policy if exists rules_select on public.%I', t);
    execute format('create policy rules_select on public.%I for select to anon, authenticated using (public.is_offer_published(offer_id) or public.is_offer_member(offer_id) or public.is_admin())', t);
    execute format('drop policy if exists rules_write on public.%I', t);
    execute format('create policy rules_write on public.%I for all to authenticated using (public.is_offer_member(offer_id)) with check (public.is_offer_member(offer_id))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Candidatures, scores, décisions (aucun rejet automatique : seul un humain change le statut)
-- ---------------------------------------------------------------------------
drop policy if exists app_select on public.applications;
create policy app_select on public.applications for select to authenticated
  using (student_id = (select auth.uid()) or public.is_offer_member(offer_id) or public.is_admin());
drop policy if exists app_insert on public.applications;
create policy app_insert on public.applications for insert to authenticated
  with check (student_id = (select auth.uid()) and public.app_role() = 'student'
              and public.is_offer_published(offer_id) and status = 'submitted');
drop policy if exists app_update on public.applications;
create policy app_update on public.applications for update to authenticated
  using (public.is_offer_member(offer_id)) with check (public.is_offer_member(offer_id));
revoke update on public.applications from anon, authenticated;
grant update (status) on public.applications to authenticated;

drop policy if exists scores_select on public.score_results;
create policy scores_select on public.score_results for select to authenticated
  using (student_id = (select auth.uid()) or public.is_offer_member(offer_id) or public.is_admin());
revoke insert, update, delete on public.score_results from anon, authenticated;

drop policy if exists hd_select on public.human_decisions;
create policy hd_select on public.human_decisions for select to authenticated
  using (public.is_application_member(application_id) or public.is_admin());
drop policy if exists hd_insert on public.human_decisions;
create policy hd_insert on public.human_decisions for insert to authenticated
  with check (decided_by = (select auth.uid()) and public.is_application_member(application_id));
revoke update, delete on public.human_decisions from anon, authenticated;

-- Technique
drop policy if exists audit_admin_read on public.audit_log;
create policy audit_admin_read on public.audit_log for select to authenticated using (public.is_admin());
revoke insert, update, delete on public.audit_log from anon, authenticated;
-- llm_cache : aucune politique => accessible uniquement par le rôle service.
revoke all on public.llm_cache from anon, authenticated;
