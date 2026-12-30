-- clothing-images: nobody can list other people's photo files.
-- Applied to production 2026-12-30 (a visitor's listing: 6 folders before, 0 after).
--
-- "public read images" let anyone SELECT every row of the bucket. The app
-- shows photos by their public address, which a public bucket serves
-- without asking this policy, so all the policy added was the right to LIST:
-- a visitor with no account, holding only the public key every browser gets
-- from linette.app, could read all the folders and file names, then open
-- every photo (checked on production 2026-12-22: 6 folders, 331 files). The
-- addresses were called unguessable; nobody had to guess them.
--
-- Now a signed-in person reads their own folder only, like the insert,
-- update and delete policies beside it. The app still needs that much:
-- reading a photo back (src/lib/owned-photo.ts), overwriting an upload with
-- its cutout, and removing files all check SELECT on the caller's own files.
-- Server code that uses the secret key is not concerned.
--
-- What this does not change: whoever has a photo's exact address can still
-- open it. Closing that is the private bucket with signed addresses
-- (PRE-LAUNCH.md, audit A7).

begin;

drop policy if exists "read own images" on storage.objects;
create policy "read own images" on storage.objects for select
  using (bucket_id = 'clothing-images' and auth.uid()::text = (storage.foldername(name))[1]);

drop policy if exists "public read images" on storage.objects;

commit;
