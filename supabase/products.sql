-- Public product catalogue for the Alibaba storefront.
-- Project: Betta Kaii (lrbsplkulgjveozzsarp)
-- Run after schema.sql, storage.sql, and password.sql. Safe to run more than once.
-- Seed values match the six listings currently hard-coded in alibaba/index.html.
-- Storefront cards still show the USD $2.50–$7.00 range; the price column keeps
-- the existing catalogue numbers from that file.

create table if not exists public.products (
  code text primary key,
  sku text not null,
  name text not null,
  price numeric(10, 2) not null,
  status text not null check (status in ('Live', 'Sold')),
  category text,
  stock integer not null default 0,
  grade text,
  description text,
  sex text,
  age numeric(4, 1),
  size text,
  img_key text,
  video_path text,
  poster_path text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.products add column if not exists sku text;
alter table public.products add column if not exists category text;
alter table public.products add column if not exists stock integer not null default 0;
alter table public.products add column if not exists grade text;
alter table public.products add column if not exists description text;
alter table public.products add column if not exists sex text;
alter table public.products add column if not exists age numeric(4, 1);
alter table public.products add column if not exists size text;
alter table public.products add column if not exists img_key text;
alter table public.products add column if not exists video_path text;
alter table public.products add column if not exists poster_path text;
alter table public.products add column if not exists sort_order integer not null default 0;
alter table public.products add column if not exists created_at timestamptz not null default now();
alter table public.products add column if not exists updated_at timestamptz not null default now();

create unique index if not exists products_sku_idx on public.products (sku);
create index if not exists products_status_sort_idx on public.products (status, sort_order, code);

create or replace function public.products_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists products_touch_updated_at on public.products;
create trigger products_touch_updated_at
before update on public.products
for each row
execute procedure public.products_touch_updated_at();

alter table public.products enable row level security;

-- Storefront reads go through the Vercel API with the service role.
-- No anon or authenticated write access. No public table grant.
revoke all on public.products from anon, authenticated;
grant all on public.products to service_role;

drop policy if exists "products public read" on public.products;
drop policy if exists "products anon write" on public.products;

-- Seed the current six gallery listings. Reruns refresh catalogue fields and
-- keep any video or poster paths already uploaded for that code.
insert into public.products (
  code, sku, name, price, status, category, stock, grade, description,
  sex, age, size, img_key, video_path, poster_path, sort_order
) values
  ('BK-CT-001', 'BK-CT-001', 'Crowntail Royal Blue', 45.00, 'Live', 'Crowntail', 4, 'Show Grade',
   'Deep royal blue crowntail with extended fin rays that give the tail its crown shape.',
   'Male', 5.0, 'M', 'crowntail', null, null, 0),
  ('BK-DE-002', 'BK-DE-002', 'Dumbo Ear Lavender Pink', 55.00, 'Live', 'Dumbo Ear Halfmoon', 3, 'Show Grade',
   'Soft lavender and pink dumbo ear with large, pale pectoral fins and a full halfmoon-style tail.',
   'Female', 4.5, 'M', 'dumbo', null, null, 1),
  ('BK-GH-003', 'BK-GH-003', 'Giant Copper Candy HMPK', 85.00, 'Live', 'Plakat', 2, 'Show Grade',
   'Copper-bodied giant halfmoon plakat with candy patterning and warm orange fins.',
   'Male', 6.5, 'XL', 'giant', null, null, 2),
  ('BK-HM-004', 'BK-HM-004', 'Halfmoon Red Teal', 60.00, 'Live', 'Halfmoon', 5, 'Show Grade',
   'Red and teal halfmoon with a broad, rounded tail spread.',
   'Male', 5.5, 'L', 'halfmoon', null, null, 3),
  ('BK-PK-005', 'BK-PK-005', 'Plakat Koi Galaxy', 50.00, 'Live', 'Plakat', 1, 'Show Grade',
   'Short-finned plakat with a koi-style red, white and blue pattern.',
   'Male', 4.0, 'M', 'plakat', null, null, 4),
  ('BK-WT-006', 'BK-WT-006', 'Wild Type Betta Mahachaiensis', 40.00, 'Sold', 'Wild Betta', 0, 'Wild',
   'Wild-type Betta mahachaiensis with iridescent blue-green scaling and dark fins edged in colour.',
   'Female', 6.0, 'S', 'wild', null, null, 5)
on conflict (code) do update set
  sku = excluded.sku,
  name = excluded.name,
  price = excluded.price,
  status = excluded.status,
  category = excluded.category,
  stock = excluded.stock,
  grade = excluded.grade,
  description = excluded.description,
  sex = excluded.sex,
  age = excluded.age,
  size = excluded.size,
  img_key = excluded.img_key,
  sort_order = excluded.sort_order,
  video_path = coalesce(public.products.video_path, excluded.video_path),
  poster_path = coalesce(public.products.poster_path, excluded.poster_path);
