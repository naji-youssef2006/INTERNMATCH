-- Phase 9 : niveaux de preuve des projets (projets à code privé acceptés).
-- Niveau 1 : dépôt public vérifié, démo déployée ou attestation ; niveau 2 : vidéo + architecture ; 3/4 : déclaratif.
alter table public.student_projects add column if not exists demo_url text;
alter table public.student_projects add column if not exists video_url text;
alter table public.student_projects add column if not exists architecture text;
alter table public.student_projects add column if not exists attestation_ref text;
grant insert (demo_url, video_url, architecture, attestation_ref) on public.student_projects to authenticated;
grant update (demo_url, video_url, architecture, attestation_ref) on public.student_projects to authenticated;