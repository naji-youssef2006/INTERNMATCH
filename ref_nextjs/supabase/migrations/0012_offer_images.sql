-- PFE-MATCH 0012 : photo d'offre (image_url) et bucket public offer-images.
-- Lecture publique ; écriture réservée aux membres de l'entreprise, dans le dossier <company_id>/.
-- L'application téléverse via une action serveur (contrôle du type, de la taille et de l'appartenance) :
-- les politiques ci-dessous protègent aussi un accès direct à l'API Storage.

alter table public.pfe_offers add column if not exists image_url text;
alter table public.pfe_offers drop constraint if exists pfe_offers_image_url_https;
alter table public.pfe_offers add constraint pfe_offers_image_url_https check (image_url is null or image_url ~ '^https://');

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('offer-images', 'offer-images', true, 3145728, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists offer_images_read on storage.objects;
create policy offer_images_read on storage.objects for select to anon, authenticated
  using (bucket_id = 'offer-images');

drop policy if exists offer_images_write on storage.objects;
create policy offer_images_write on storage.objects for insert to authenticated
  with check (bucket_id = 'offer-images' and public.is_company_member(((storage.foldername(name))[1])::uuid));

drop policy if exists offer_images_update on storage.objects;
create policy offer_images_update on storage.objects for update to authenticated
  using (bucket_id = 'offer-images' and public.is_company_member(((storage.foldername(name))[1])::uuid))
  with check (bucket_id = 'offer-images' and public.is_company_member(((storage.foldername(name))[1])::uuid));

drop policy if exists offer_images_delete on storage.objects;
create policy offer_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'offer-images' and public.is_company_member(((storage.foldername(name))[1])::uuid));
