-- Chat inbox password storage for project Betta Kaii (lrbsplkulgjveozzsarp).
-- Safe to run more than once. Does not insert a password.
-- The API stores only a hash, never the plain password.

create table if not exists public.chat_settings (
  id text primary key,
  password_hash text not null,
  updated_at timestamptz not null default now()
);

alter table public.chat_settings enable row level security;

-- No anon or authenticated policies. Only the server service role reads or writes this table.
revoke all on public.chat_settings from anon, authenticated;
grant all on public.chat_settings to service_role;
