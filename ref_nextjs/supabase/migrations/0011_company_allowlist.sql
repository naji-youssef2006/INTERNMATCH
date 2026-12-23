-- PFE Match 0011 : espace entreprise réservé aux emails autorisés ; suppression du rôle admin.
-- Règle (identique à src/lib/access.ts) :
--   * à l'inscription, le rôle « company » n'est attribué qu'à un email de public.company_allowlist ;
--     tout autre compte (email, lien magique, GitHub) devient « student » ;
--   * raw_app_meta_data.role reste honoré : il n'est modifiable qu'avec la clé service (opérateur de confiance) ;
--   * les comptes « company » ou « admin » existants hors liste deviennent « student ».
-- RLS : app_role() lit profiles.role, désormais « company » seulement pour ces comptes.

create table if not exists public.company_allowlist (
  email text primary key check (email = lower(trim(email)))
);
alter table public.company_allowlist enable row level security;
-- Aucune policy : table lisible uniquement par les fonctions security definer ci-dessous.
revoke all on public.company_allowlist from anon, authenticated;
insert into public.company_allowlist (email) values ('naji.youssef2006@gmail.com') on conflict do nothing;

create or replace function public.is_company_email(p_email text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.company_allowlist where email = lower(trim(coalesce(p_email, ''))))
$$;
revoke all on function public.is_company_email(text) from public, anon, authenticated;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role text;
  v_name text;
begin
  v_role := new.raw_app_meta_data->>'role';
  if v_role is null or v_role not in ('student', 'company') then
    v_role := case when public.is_company_email(new.email) then 'company' else 'student' end;
  end if;
  v_name := coalesce(
    nullif(new.raw_user_meta_data->>'full_name', ''),
    nullif(new.raw_user_meta_data->>'name', ''),
    nullif(new.raw_user_meta_data->>'user_name', ''),
    split_part(coalesce(new.email, ''), '@', 1),
    'Utilisateur'
  );
  insert into public.profiles (id, role, full_name, email)
  values (new.id, v_role, v_name, coalesce(new.email, ''))
  on conflict (id) do nothing;
  if v_role = 'student' then
    insert into public.student_profiles (profile_id, github_username)
    values (new.id, nullif(new.raw_user_meta_data->>'user_name', ''))
    on conflict (profile_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Rattrapage : comptes entreprise / admin hors liste => candidats (métadonnées puis profils).
update auth.users u
   set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || '{"role": "student"}'::jsonb
 where coalesce(u.raw_app_meta_data->>'role', '') in ('company', 'admin')
   and not public.is_company_email(u.email);
update public.profiles p
   set role = 'student'
 where p.role in ('company', 'admin')
   and not public.is_company_email(p.email);
insert into public.student_profiles (profile_id)
select id from public.profiles where role = 'student'
on conflict (profile_id) do nothing;
