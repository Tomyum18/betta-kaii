# Fish videos and the product catalogue

This workflow is for the Alibaba site in `alibaba/index.html`. Root `index.html` is the first site version and is not part of this catalogue.

The storefront reads `public.products` through `/api/products`. If that table is empty or the API cannot be reached, the page keeps the six hard-coded gallery listings so it never goes blank.

Product clips and posters live in the public Supabase bucket `product-media`. Chat videos stay in the private `chat-attachments` bucket.

## Sheet columns

David drops new videos into a Google Drive folder and keeps a simple sheet next to them. Export that sheet as CSV before asking the assistant to import.

| Column | Required | Meaning |
| --- | --- | --- |
| `code` | Yes | Fish code, for example `BK-CT-001`. This is the same value as the SKU on the current cards. |
| `name` | Yes | Display name. |
| `price` | Yes | Catalogue price number already used for that fish. Do not invent a new price. The storefront cards still show USD $2.50–$7.00 by quotation. |
| `status` | Yes | `Live` or `Sold`. |
| `video` | Yes for a clip | File name in the Drive folder, for example `BK-CT-001.mp4`. `video_file_name` is also accepted. |
| `trim_start` | No | Seconds to skip at the start of the source clip. Default `0`. |
| `category` | No | Tail type, for example `Crowntail`. |
| `stock` | No | Count used by the current cards. Sold fish are stored as `0`. |
| `grade` | No | Grade label already shown on the card. |
| `description` | No | Card description. |
| `sex` | No | `Male` or `Female`. |
| `age` | No | Age in months. |
| `size` | No | `S`, `M`, `L`, or `XL`. |
| `sort_order` | No | Display order. Lower numbers appear first. |

A starter CSV is in `scripts/product-sheet-template.csv`. Copy it, keep the header row, and replace the sample line with the current fish.

Target clip after import:

- 5 to 10 seconds when the source is long enough
- 720p or smaller
- muted
- H.264 MP4, `yuv420p`, `+faststart`
- about 1 to 2 MB
- a JPEG poster from the first kept frame

## One-time setup

Use only the existing Supabase project **Betta Kaii** (`lrbsplkulgjveozzsarp`). Do not create another project.

In the SQL editor, run these files in order:

1. `supabase/schema.sql` (already applied for chat)
2. `supabase/storage.sql` (already applied for chat pictures and PDFs)
3. `supabase/password.sql` (already applied for the inbox password hash)
4. `supabase/products.sql`
5. `supabase/media.sql`
6. `supabase/chat-video.sql`

`products.sql`, `media.sql`, and `chat-video.sql` are safe to run more than once. Re-running `products.sql` inserts a seed fish only when that code is missing. It does not reset a Sold fish back to Live.

The Vercel project already has `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DASHBOARD_PASSWORD`. The import script uses the same two Supabase variables. No new paid service is required.

## How David adds new fish videos

1. Put the new clips in the Google Drive folder. Use a clear file name, preferably the fish code.
2. Update the sheet: one row per fish that should stay on the site. Fill `code`, `name`, `price`, `status`, and `video`. Add `trim_start` if the useful part of the clip starts later.
3. Download the Drive folder to the assistant computer, and export the sheet as CSV.
4. Ask the assistant to import. The assistant runs:

```bash
# See the plan first. Nothing is uploaded.
node scripts/import-products.js --dir ./videos --csv ./products.csv --dry-run

# Compress, upload, and upsert the fish in the sheet.
node scripts/import-products.js --dir ./videos --csv ./products.csv
```

The import updates only the columns present in the sheet, plus the video and poster paths when a clip is uploaded. A simple sheet does not wipe category, grade, description, sex, age, size, image key, or stock. Stock changes only when the sheet has a `stock` column. A new code is inserted only when that fish is not already in the table.

5. If a fish is no longer for sale, either set its sheet `status` to `Sold`, or leave it out of the sheet and ask the assistant to run:

```bash
node scripts/import-products.js --dir ./videos --csv ./products.csv --remove-missing
```

Without `--remove-missing`, fish that are absent from the sheet stay as they are.

6. Open `https://betta-kaii.vercel.app/alibaba/` and check the cards. A fish with a clip shows the poster first, then a muted looping video while the card is on screen. A fish with no clip keeps its current photo.

Sold fish stay on the page and show **Sold**, matching the current Sold out cards.

## Local import check

```bash
cp .env.example .env
# fill SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
node scripts/import-products.js --dir ./videos --csv ./scripts/product-sheet-template.csv --dry-run
```

`ffmpeg` must be on the PATH, or `ffmpeg-static` must be installed with `npm install`.

## Limits that matter

- Supabase Free: 1 GB file storage, 5 GB egress plus 5 GB cached egress, 50 MB max file. Product clips are small, but chat originals can be up to 50 MB. A busy week of chat video can use the free egress.
- Supabase Pro, if David later needs it: 100 GB storage and 250 GB egress, then usage charges. This change does not require Pro.
- Vercel function request bodies stay at 4.5 MB, which is why chat files upload straight to Supabase with a signed URL.
- Chat transcoding uses a Node function with `maxDuration` 300 seconds and the `ffmpeg-static` binary. Hobby and Pro both allow 300 seconds with Fluid compute. `/tmp` is 500 MB, enough for a 50 MB original plus the compressed MP4.
