-- Inventory fields, multi-media, and public read rules for the Alibaba catalogue.
-- Project: Betta Kaii (lrbsplkulgjveozzsarp)
-- Run after products.sql and media.sql. Safe to run more than once.
-- Does not reset existing product rows. Sold fish stay Sold.

alter table public.products add column if not exists tail_type text;
alter table public.products add column if not exists listing_month text;
alter table public.products add column if not exists gender text;
alter table public.products add column if not exists media jsonb not null default '[]'::jsonb;
alter table public.products add column if not exists imported_drive_ids jsonb not null default '[]'::jsonb;

-- Price may be unknown. The storefront then shows "Price on request".
alter table public.products alter column price drop not null;

-- Name may be blank in the sheet; the API fills "<Tail type> <code>" on write.
alter table public.products alter column name drop not null;

alter table public.products drop constraint if exists products_status_check;
alter table public.products
  add constraint products_status_check
  check (status in ('Live', 'Reserved', 'Sold', 'Hidden'));

alter table public.products drop constraint if exists products_gender_check;
alter table public.products
  add constraint products_gender_check
  check (gender is null or gender = '' or gender in ('Male', 'Female', 'Pair'));

alter table public.products drop constraint if exists products_size_check;
alter table public.products
  add constraint products_size_check
  check (size is null or size = '' or size in ('S', 'M', 'L', 'XL'));

alter table public.products drop constraint if exists products_listing_month_check;
alter table public.products
  add constraint products_listing_month_check
  check (listing_month is null or listing_month = '' or listing_month ~ '^[0-9]{4}-[0-9]{2}$');

-- Copy tail type from the existing category column when tail_type is empty.
update public.products
set tail_type = category
where (tail_type is null or tail_type = '')
  and category is not null
  and category <> '';

-- Copy sex into gender when gender is empty.
update public.products
set gender = sex
where (gender is null or gender = '')
  and sex in ('Male', 'Female', 'Pair');

-- Migrate the existing single clip and poster into media when media is still empty.
update public.products
set media = jsonb_build_array(
  jsonb_build_object(
    'type', 'video',
    'path', video_path,
    'poster', coalesce(poster_path, ''),
    'sourceFileId', ''
  )
)
where coalesce(jsonb_array_length(media), 0) = 0
  and video_path is not null
  and video_path <> '';

update public.products
set media = jsonb_build_array(
  jsonb_build_object(
    'type', 'photo',
    'path', poster_path,
    'poster', poster_path,
    'sourceFileId', ''
  )
)
where coalesce(jsonb_array_length(media), 0) = 0
  and (video_path is null or video_path = '')
  and poster_path is not null
  and poster_path <> '';

create index if not exists products_status_sort_idx on public.products (status, sort_order, code);
create index if not exists products_tail_type_idx on public.products (tail_type);

alter table public.products enable row level security;

-- Public visitors may read Live and Reserved rows only.
-- Sold and Hidden stay hidden. Writes stay with the service role.
grant select on public.products to anon, authenticated;
revoke insert, update, delete, truncate on public.products from anon, authenticated;
grant all on public.products to service_role;

drop policy if exists "products public read" on public.products;
create policy "products public read"
on public.products
for select
to anon, authenticated
using (status in ('Live', 'Reserved'));

drop policy if exists "products anon write" on public.products;

-- Allow WebP photos in the public product-media bucket. Clips stay MP4; posters stay JPEG.
update storage.buckets
set allowed_mime_types = array['video/mp4', 'image/jpeg', 'image/webp']
where id = 'product-media';
