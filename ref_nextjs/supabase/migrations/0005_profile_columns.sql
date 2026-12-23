-- Phase 2 : privilèges de colonnes.
-- Les champs calculés par le serveur (analyse du dépôt, complétude) ne sont pas modifiables
-- par l'étudiant, sinon il pourrait se déclarer « prouvé » lui-même (principe 8).

grant update (email) on public.profiles to authenticated;

revoke insert, update on public.student_projects from authenticated;
grant insert (student_id, name, kind, description, role_text, is_team_project, source_url, source_type,
              declared_skills, declared_tasks) on public.student_projects to authenticated;
grant update (name, kind, description, role_text, is_team_project, source_url, source_type,
              declared_skills, declared_tasks) on public.student_projects to authenticated;

revoke insert, update on public.student_profiles from authenticated;
grant insert (profile_id, institution_id, institution_free_text, study_level, field, graduation_year,
              github_username, linkedin_url) on public.student_profiles to authenticated;
grant update (institution_id, institution_free_text, study_level, field, graduation_year,
              github_username, linkedin_url) on public.student_profiles to authenticated;

create index if not exists idx_skills_label on public.skills (lower(label));
