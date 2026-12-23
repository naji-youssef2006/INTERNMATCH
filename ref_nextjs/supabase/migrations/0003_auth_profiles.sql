-- PFE Match : création automatique du profil à l'inscription (section 4)
-- Rôle attribué côté serveur, jamais à partir de données modifiables par l'utilisateur :
--   1. raw_app_meta_data.role ('student' | 'company'), modifiable seulement avec la clé service ;
--   2. sinon fournisseur GitHub => 'student', email => 'company'.
-- Les administrateurs sont créés à la main (update profiles set role = 'admin' ...).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role text;
  v_provider text := coalesce(new.raw_app_meta_data->>'provider', 'email');
  v_name text;
begin
  v_role := new.raw_app_meta_data->>'role';
  if v_role is null or v_role not in ('student', 'company') then
    v_role := case when v_provider = 'github' then 'student' else 'company' end;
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

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

revoke all on function public.handle_new_user() from public, anon, authenticated;
