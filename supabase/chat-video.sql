-- Chat video uploads for project Betta Kaii (lrbsplkulgjveozzsarp).
-- Run after storage.sql. Safe to run more than once.
-- Raises the private chat-attachments bucket to 50 MB and allows phone video types.
-- The bucket stays private. Playback uses short-lived signed read URLs from the API.

alter table public.chat_messages add column if not exists attachment_status text;
alter table public.chat_messages add column if not exists attachment_original_path text;
alter table public.chat_messages add column if not exists attachment_original_mime text;
alter table public.chat_messages add column if not exists attachment_original_name text;
alter table public.chat_messages add column if not exists attachment_locked_at timestamptz;

create table if not exists public.chat_upload_tickets (
  jti text primary key,
  conversation_id uuid not null,
  object_path text not null,
  message_id uuid,
  used_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index if not exists chat_upload_tickets_object_path_uidx
  on public.chat_upload_tickets (object_path);

create unique index if not exists chat_messages_attachment_path_uidx
  on public.chat_messages (attachment_path)
  where attachment_path is not null;

alter table public.chat_upload_tickets enable row level security;
revoke all on public.chat_upload_tickets from anon, authenticated;
grant all on public.chat_upload_tickets to service_role;

update public.chat_messages
set attachment_status = 'ready'
where attachment_path is not null
  and (attachment_status is null or attachment_status = '');

alter table public.chat_messages drop constraint if exists chat_messages_attachment_status_check;
alter table public.chat_messages
  add constraint chat_messages_attachment_status_check
  check (
    attachment_status is null
    or attachment_status in ('pending', 'ready', 'processing', 'failed')
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-attachments',
  'chat-attachments',
  false,
  52428800,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'video/mp4',
    'video/quicktime',
    'video/3gpp',
    'video/3gpp2',
    'video/webm',
    'video/x-matroska',
    'video/matroska'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public chat attachments" on storage.objects;
drop policy if exists "chat attachments public read" on storage.objects;

-- No storage policies for anon or authenticated users.
-- The service role creates signed upload and signed read URLs on the server.
