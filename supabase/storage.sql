-- Private bucket for chat PDFs and pictures.
-- Run after schema.sql. Safe to run more than once.
-- Files are not public. The chat API issues short-lived access after it
-- checks the customer token or David's staff login.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-attachments',
  'chat-attachments',
  false,
  3145728,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Remove any public read policy if one was added by hand.
drop policy if exists "Public chat attachments" on storage.objects;
drop policy if exists "chat attachments public read" on storage.objects;

-- No storage policies for anon or authenticated users.
-- The service role bypasses storage policies and is used only on the server.
