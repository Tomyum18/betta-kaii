-- Betta Kaii built-in chat schema
-- Project: Betta Kaii (lrbsplkulgjveozzsarp), region ap-northeast-1
-- Run this in the Supabase SQL editor. Safe to run more than once.

create extension if not exists pgcrypto;

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  customer_token_hash text not null unique,
  customer_name text not null,
  contact text not null,
  contact_kind text not null check (contact_kind in ('email', 'whatsapp')),
  fish_id text,
  fish_name text,
  fish_sku text,
  fish_category text,
  unread_for_staff boolean not null default false,
  last_message_at timestamptz,
  last_message_preview text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  sender text not null check (sender in ('customer', 'staff')),
  body text,
  attachment_path text,
  attachment_name text,
  attachment_mime text,
  attachment_size integer,
  created_at timestamptz not null default now(),
  constraint chat_messages_has_content check (
    (body is not null and length(trim(body)) > 0)
    or attachment_path is not null
  )
);

create index if not exists chat_conversations_last_message_idx
  on public.chat_conversations (last_message_at desc nulls last);

create index if not exists chat_conversations_unread_idx
  on public.chat_conversations (unread_for_staff)
  where unread_for_staff = true;

create index if not exists chat_messages_conversation_idx
  on public.chat_messages (conversation_id, created_at);

alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;

-- No anon or authenticated policies. The website talks to the Vercel API,
-- and only the server uses the service role key.

revoke all on public.chat_conversations from anon, authenticated;
revoke all on public.chat_messages from anon, authenticated;

grant all on public.chat_conversations to service_role;
grant all on public.chat_messages to service_role;
