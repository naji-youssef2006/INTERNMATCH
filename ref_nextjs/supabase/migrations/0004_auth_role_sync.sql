-- Synchronise profiles.role avec auth.users.raw_app_meta_data.role (modifiable seulement avec la clé service).
-- GoTrue peut écrire app_metadata après l'insert : on se déclenche à l'insert ET à toute mise à jour,
-- et on compare au rôle actuel du profil (pas à l'ancienne valeur). Un admin n'est jamais modifié.
-- Le nom du déclencheur trie après on_auth_user_created (ordre alphabétique) : le profil existe déjà.
create or replace function public.handle_user_role_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role text := new.raw_app_meta_data->>'role';
begin
  if v_role in ('student', 'company') then
    update public.profiles set role = v_role
      where id = new.id and role <> 'admin' and role <> v_role;
    if v_role = 'student' then
      insert into public.student_profiles (profile_id, github_username)
      select new.id, nullif(new.raw_user_meta_data->>'user_name', '')
      where exists (select 1 from public.profiles where id = new.id)
      on conflict (profile_id) do nothing;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_role_updated on auth.users;
create trigger on_auth_user_role_updated
  after insert or update on auth.users
  for each row execute function public.handle_user_role_update();

revoke all on function public.handle_user_role_update() from public, anon, authenticated;

-- Rattrapage des comptes existants
update public.profiles p set role = u.raw_app_meta_data->>'role'
from auth.users u
where u.id = p.id and p.role <> 'admin'
  and u.raw_app_meta_data->>'role' in ('student', 'company')
  and p.role <> u.raw_app_meta_data->>'role';
insert into public.student_profiles (profile_id)
select id from public.profiles where role = 'student'
on conflict (profile_id) do nothing;
