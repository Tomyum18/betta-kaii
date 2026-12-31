-- Public bucket for compressed product clips and poster JPEGs.
-- Project: Betta Kaii (lrbsplkulgjveozzsarp)
-- Run after products.sql. Safe to run more than once.
-- Files are public so product cards can load posters and muted clips directly.
-- Chat attachments stay in the private chat-attachments bucket.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'product-media',
  'product-media',
  true,
  10485760,
  array['video/mp4', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public product media read" on storage.objects;
create policy "Public product media read"
on storage.objects
for select
to public
using (bucket_id = 'product-media');

-- No anon or authenticated insert, update, or delete policies.
-- The import script writes with the service role key.
