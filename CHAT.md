# Built-in customer chat (Alibaba site only)

This chat lives on the Alibaba page, `alibaba/index.html`. The first site, root `index.html`, is unchanged.

Customers chat on the website. Messages are stored in the existing Supabase project **Betta Kaii** (`lrbsplkulgjveozzsarp`, `https://lrbsplkulgjveozzsarp.supabase.co`). The browser never receives the Supabase service role key. The Vercel API routes in `api/chat/` are the only place that key is used.

Buyer email verification and Umami tracking are described in `ACCOUNTS.md`. GitHub Pages can publish the static pages, but it cannot run the chat API or keep the service role key. The built-in chat works after the Vercel project `betta-kaii` is deployed with the environment variables below. Until that API answers, the Alibaba page keeps the existing email and WhatsApp handoff and does not say a message was delivered.

## What customers and David get

1. **Chat with Betta Kaii** on a product card opens the on-site chat and attaches that fish: photo, name, SKU, and category.
2. The customer sends messages from the website. They are stored on the server, not only in the browser.
3. Before the first message, the chat asks for a name and an email or WhatsApp number. The same browser keeps the same conversation.
4. The internal dashboard has a **Chat inbox**. David signs in, sees unread conversations, the attached fish, and can reply. He can change the inbox password from that inbox.
5. Customers and David can attach a picture, a PDF, or a video. Videos upload straight to private Supabase Storage, then the server compresses them to a web MP4. The chat shows **Processing video** until that MP4 is ready. If compression fails, the original file stays downloadable.
6. A new customer message marks the conversation unread. The site does not send email.
7. Customers can read only their own conversation. The inbox requires David's password.
8. If the database or API is not configured, Email and WhatsApp stay available, and the page does not claim delivery.

Quotations, invoices, and PayPal are not part of this chat.

## Environment variables

Set these on the Vercel project **betta-kaii**. Do not commit them.

| Name | Where it is used | Notes |
| --- | --- | --- |
| `SUPABASE_URL` | Server | `https://lrbsplkulgjveozzsarp.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Supabase → Project Settings → API → `service_role`. Never put this in `alibaba/index.html`. |
| `SUPABASE_ANON_KEY` | `/api/config` and the browser | Public anon or publishable key. Needed for buyer email sign-up. Safe to expose. Never use the service role key here. See `ACCOUNTS.md`. |
| `DASHBOARD_PASSWORD` | Server only | Optional. Used only as the initial inbox password when no stored password exists yet. If it is empty, the temporary initial password is `123456`. After David changes the password, the stored hash wins and this value is ignored. |
| `CHAT_SESSION_SECRET` | Server only | Optional long random string used to sign staff login tokens. If empty, the server derives a secret from `DASHBOARD_PASSWORD` or the service role key. |
| `CHAT_ALLOWED_ORIGINS` | Server | Optional extra browser origins, comma-separated. GitHub Pages (`https://tomyum18.github.io`) and localhost are already allowed. |

Copy `.env.example` to `.env` for local development. `.env` is gitignored.

`CHAT_LOCAL_STORE=1` is for local testing only, when the service role key is not available. Leave it unset on Vercel. Production chat stores messages in Supabase.

## One-time Supabase setup

The project already exists. Do not create another one. Chat pictures and PDFs still work after the video SQL. Chat videos are limited to about 50 MB and never pass through the Vercel function body.

1. Open the Supabase SQL editor for project `lrbsplkulgjveozzsarp`.
2. Run `supabase/schema.sql`.
3. Run `supabase/storage.sql`. This creates the private bucket `chat-attachments` for PDFs and pictures. The bucket is not public.
4. Run `supabase/password.sql`. This creates `chat_settings`, which stores only the inbox password hash. It does not insert a password.
5. Run `supabase/products.sql`, then `supabase/media.sql`, then `supabase/inventory.sql`, then `supabase/chat-video.sql`. Those files add the product catalogue, the public product-media bucket, inventory fields, and chat video support. Details are in `PRODUCTS.md`.

Until David changes the password, the inbox opens with `DASHBOARD_PASSWORD` if that variable is set, otherwise with the temporary password `123456`. Changing the password requires the current password. The new password is saved as a hash in Supabase, not in the browser. After that change, the old password stops working.

Row level security is on, and there are no policies for anonymous visitors. Customers and the dashboard reach chat data only through the API.

## Vercel setup

The Vercel project **betta-kaii** is already connected to `Tomyum18/betta-kaii`. It has no deployment yet because Vercel asked for David's authenticator code.

1. Finish the Vercel login and deploy.
2. Add the environment variables above for Production, Preview, and Development.
3. Deploy again so the API can read them.
4. Open the Vercel URL for `/alibaba/` and send a test message.

If the Alibaba page stays on GitHub Pages, set `CHAT_API_BASE` in `window.BETTA_KAII_CONNECT` inside `alibaba/index.html` to the Vercel origin, for example `https://betta-kaii.vercel.app`. Leave it empty when the page is served from the same Vercel deployment as the API. An empty value makes the page call `/api/chat` on the current site. GitHub Pages has no such API, so the page then uses email and WhatsApp.

## Local check

```bash
# Fallback, with no database:
node scripts/dev-server.js

# Local chat store, no Supabase key required:
CHAT_LOCAL_STORE=1 node scripts/dev-server.js
# Initial inbox password is 123456 unless DASHBOARD_PASSWORD is set.
```

Then open `http://127.0.0.1:3000/alibaba/`.

With Supabase configured locally, set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `.env` and run `node scripts/dev-server.js`. `DASHBOARD_PASSWORD` is optional and is only the initial password.
