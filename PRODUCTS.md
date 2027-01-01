# Fish videos and the product catalogue

This workflow is for the Alibaba site in `alibaba/index.html`. Root `index.html` is the first site version and is not part of this catalogue.

The storefront reads `public.products` through `/api/products`. If that table is empty or the API cannot be reached, the page keeps the hard-coded gallery listings so it never goes blank. Sold fish are not shown. `BK-WT-006` is Sold and stays off the public storefront.

Product clips, posters, and photos live in the public Supabase bucket `product-media`. Chat videos stay in the private `chat-attachments` bucket.

## Inventory sheet

Staff upload fish videos and photos to Google Drive, in tail-type folders. File names start with the fish code, for example `HM-012.mp4`, `HM-012_2.jpg`, or `BK-HM-012_3.mov`.

The Google Sheet **Betta Kaii Inventory** uses these columns:

`Code | Tail type | Name | Status | Listing month | Size | Gender | Price (USD) | Media files | Media folder link | On website | Notes | Added by bot (date) | Last synced`

- Codes look like `BK-<PREFIX>-###`. Prefixes: `PK`, `HM`, `DTH`, `RT`, `VT`, `DTV`, `FT`, `CT`, `KC`, `RE`, `DEP`, `DE`, `WT`, `AL`. The legacy Plakat code `BK-GH-003` stays valid.
- Status values: `Available`, `Reserved`, `Sold`. `Available` is stored as `Live`.
- Size values: `S`, `M`, `L`, `XL`, or blank.
- Gender values: `Male`, `Female`, `Pair`, or blank.
- A blank name is stored as `<Tail type> <code>`.
- A blank price stays `null`. The storefront then shows **Price on request**.

A scheduled job on a separate Linux machine reads Drive and the sheet, downloads new files, then runs `scripts/sync-media.js`. When staff set Status to Sold, the job calls the status endpoint and the fish leaves the website.

## Display rules

- Sold and Hidden fish are omitted from `/api/products` and from the storefront, including the hard-coded fallback.
- Reserved fish stay visible with a **Reserved** badge. Chat stays available. Cart, checkout, and PayPal paths refuse them.
- Live fish keep the current lazy video and poster behaviour. The card uses the first media item.
- The detail view can switch among videos and photos. Photos render as images.
- Gender and Size appear wherever the card or detail view already shows fish attributes.

## One-time setup

Use only the existing Supabase project **Betta Kaii** (`lrbsplkulgjveozzsarp`). Do not create another project.

In the SQL editor, run these files in order:

1. `supabase/schema.sql` (already applied for chat)
2. `supabase/storage.sql` (already applied for chat pictures and PDFs)
3. `supabase/password.sql` (already applied for the inbox password hash)
4. `supabase/products.sql`
5. `supabase/media.sql`
6. `supabase/inventory.sql`
7. `supabase/chat-video.sql`

`products.sql`, `media.sql`, `inventory.sql`, and `chat-video.sql` are safe to run more than once. Re-running `products.sql` inserts a seed fish only when that code is missing. It does not reset a Sold fish back to Live. `inventory.sql` adds columns, migrates the existing single clip into `media`, and does not reset existing rows.

The Vercel project already has `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DASHBOARD_PASSWORD`. Add **`SYNC_TOKEN`**: a long random secret used only by the scheduled job. If `SYNC_TOKEN` is unset, every `/api/sync/*` route returns 503. The service role key is never sent to the job or the browser.

Buyer email accounts and Umami analytics are described in `ACCOUNTS.md`. Add **`SUPABASE_ANON_KEY`** on Vercel so `/api/config` can give the storefront the public anon key. Put the Umami website ID in `alibaba/umami.js`. No extra SQL is required for accounts.

## Older CSV import

The previous CSV import remains available:

```bash
node scripts/import-products.js --dir ./videos --csv ./products.csv --dry-run
node scripts/import-products.js --dir ./videos --csv ./products.csv
```

That script still writes with the Supabase service role key. Prefer the scheduled job and `scripts/sync-media.js` for the Drive workflow.

## Admin sync API

All routes require:

```http
Authorization: Bearer <SYNC_TOKEN>
```

The compare is constant-time. Missing or wrong tokens return 401. Unset `SYNC_TOKEN` returns 503. JSON bodies are limited to 256 KB. Each client IP is limited to 60 requests per minute. Upload URLs accept compressed files only: `.mp4` up to 10 MB, `.jpg` / `.jpeg` / `.webp` up to 5 MB. Object paths stay under the fish code.

### `POST /api/sync/upload-url`

Create a signed upload URL in `product-media`.

```json
{ "code": "BK-HM-012", "fileName": "BK-HM-012-01.mp4", "size": 1234567 }
```

Response:

```json
{
  "code": "BK-HM-012",
  "path": "BK-HM-012/BK-HM-012-01.mp4",
  "mime": "video/mp4",
  "kind": "video",
  "maxBytes": 10485760,
  "uploadUrl": "https://…",
  "method": "PUT",
  "token": "…",
  "headers": { "Content-Type": "video/mp4" }
}
```

Upload the file with `PUT` to `uploadUrl`.

### `POST /api/sync/upsert`

Create or patch a product by `code`. Only provided fields are written. Media is never wiped unless you pass `mediaMode: "replace"`. An empty replace is refused unless `allowEmptyMedia` is true.

```json
{
  "code": "BK-HM-012",
  "name": "",
  "status": "Available",
  "tailType": "Halfmoon",
  "listingMonth": "2026-12",
  "size": "M",
  "gender": "Pair",
  "price": null,
  "mediaMode": "append",
  "media": [
    {
      "type": "video",
      "path": "BK-HM-012/BK-HM-012-01.mp4",
      "poster": "BK-HM-012/BK-HM-012-01.jpg",
      "sourceFileId": "drive-file-id"
    }
  ]
}
```

`Available` is stored as `Live`. `mediaMode` may be `append` (default) or `replace`.

### `POST /api/sync/status`

```json
{ "code": "BK-WT-006", "status": "Sold" }
```

Accepted statuses: `Available`, `Live`, `Reserved`, `Sold`, `Hidden`.

### `POST /api/sync/remove-media`

Optional. Removes objects under that fish code. Omit `paths` to remove every current media object.

```json
{ "code": "BK-HM-012", "paths": ["BK-HM-012/BK-HM-012-01.mp4"] }
```

### `GET /api/sync/products`

Lists every product with all fields and statuses, including Sold and Hidden, plus `media` and `importedDriveIds`. The job uses this to skip Drive files that were already imported.

## Local CLI for the scheduled job

```bash
# See the plan first. Nothing is uploaded.
SYNC_TOKEN=… SYNC_API_BASE=http://127.0.0.1:3000 \
  node scripts/sync-media.js --manifest ./manifest.json --dry-run

# Compress, upload, and upsert.
SYNC_TOKEN=… node scripts/sync-media.js --manifest ./manifest.json
```

`SYNC_API_BASE` defaults to `https://betta-kaii.vercel.app`. `ffmpeg` must be on the PATH, or `ffmpeg-static` must be installed.

Manifest example:

```json
{
  "fish": [
    {
      "code": "BK-HM-012",
      "tailType": "Halfmoon",
      "name": "",
      "status": "Live",
      "listingMonth": "2026-12",
      "size": "",
      "gender": "",
      "price": null,
      "files": [
        { "path": "/local/HM-012.mp4", "driveFileId": "abc", "order": 1 },
        { "path": "/local/HM-012_2.jpg", "driveFileId": "def", "order": 2 }
      ]
    }
  ],
  "statusOnly": [
    { "code": "BK-WT-006", "status": "Sold" }
  ]
}
```

For each file the CLI:

- Accepts MP4, MOV/HEVC, 3GP, WebM, and MKV video, plus JPG, PNG, WebP, and HEIC when ffmpeg can decode it
- Compresses video to muted H.264 `yuv420p` MP4, `+faststart`, at most 720p, about 5–10 seconds, with a JPEG poster
- Resizes photos to at most 1600 px and writes JPEG
- Skips files whose `driveFileId` is already stored on the product
- Prints one JSON result per fish (`ok` or `error`, uploaded paths) so the job can write back to the sheet

The CLI is idempotent: a second run with the same Drive file ids does not import those files again.

Target clip after sync:

- 5 to 10 seconds when the source is long enough
- 720p or smaller
- muted
- H.264 MP4, `yuv420p`, `+faststart`
- about 1 to 2 MB
- a JPEG poster from the first kept frame

## Local import check

```bash
cp .env.example .env
# fill SYNC_TOKEN for the CLI, or SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the older CSV import
CHAT_LOCAL_STORE=1 SYNC_TOKEN=local-sync-token PORT=3000 node scripts/dev-server.js
```

## Limits that matter

- Supabase Free: 1 GB file storage, 5 GB egress plus 5 GB cached egress, 50 MB max file. Product clips are small, but chat originals can be up to 50 MB. A busy week of chat video can use the free egress.
- Supabase Pro, if David later needs it: 100 GB storage and 250 GB egress, then usage charges. This change does not require Pro.
- Vercel function request bodies stay at 4.5 MB, which is why product files and chat files upload straight to storage with a signed URL.
- Chat transcoding uses a Node function with `maxDuration` 300 seconds and the `ffmpeg-static` binary. Hobby and Pro both allow 300 seconds with Fluid compute. `/tmp` is 500 MB, enough for a 50 MB original plus the compressed MP4.
