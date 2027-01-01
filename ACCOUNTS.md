# Buyer accounts and Umami analytics (Alibaba site only)

This applies to `alibaba/index.html` and the other public Alibaba pages. Root `index.html` is the first site version and is unchanged.

## Email accounts

Email and password sign-up now uses Supabase Auth on project **Betta Kaii** (`lrbsplkulgjveozzsarp`). A new account must confirm its email before it can sign in. The site uses Supabase **Confirm email** and the default Supabase mail sender. Do not add a custom SMTP provider unless David later asks for one. The free sender only allows a few emails per hour, which is enough for this B2B storefront.

Google sign-in is unchanged. While `GOOGLE_CLIENT_ID` is empty, the Google button stays disabled and email/password still works.

Saved checkout details and the buyer's own transhippers stay in the browser, keyed to the signed-in user. Orders still store `accountEmail`. No new SQL file is required.

Older accounts that lived only in this browser cannot be verified. The sign-in page asks those buyers to sign up again with the same email. If the email matches, the saved local details are kept.

### What the buyer sees

1. Sign up with name, email, and password.
2. The site shows **Check your email to confirm your account**, with a resend button.
3. If Supabase rate-limits mail, the page asks the buyer to wait. It does not retry in a loop.
4. The confirmation link returns to `/alibaba/` on Vercel or GitHub Pages. The buyer is signed in when the link can finish in that browser. Otherwise the site opens Sign in with a success or retry message.
5. An unconfirmed user who tries to sign in sees a clear message and a resend link.
6. **Forgot password?** sends a Supabase reset email. The reset link returns to `/alibaba/?flow=recovery` and then opens the reset form.

### Environment variable

Add this on the Vercel project **betta-kaii** for Production, Preview, and Development:

| Name | Where it is used | Notes |
| --- | --- | --- |
| `SUPABASE_ANON_KEY` | `/api/config`, then the browser | Public anon or publishable key from Supabase → Project Settings → API. Safe to expose. Never put `SUPABASE_SERVICE_ROLE_KEY` here. |

`SUPABASE_URL` is already set. `/api/config` returns only the URL and the anon key. It refuses a service role key, a key starting with `sb_secret_`, and any JWT whose role is not `anon`. A public `sb_publishable_` key is allowed.

The storefront reads the anon key in this order:

1. `SUPABASE_ANON_KEY` in `window.BETTA_KAII_CONNECT` in `alibaba/index.html`
2. `/api/config` on the current site, or on `https://betta-kaii.vercel.app` when the page is opened from GitHub Pages

GitHub Pages can also work if you paste the public anon key into `window.BETTA_KAII_CONNECT.SUPABASE_ANON_KEY`. Leave that field empty when Vercel `/api/config` is available.

Copy `.env.example` to `.env` for local development. Put the anon key in `SUPABASE_ANON_KEY`.

### Supabase dashboard settings

In project `lrbsplkulgjveozzsarp`:

1. **Authentication → Providers → Email**: keep Email enabled. Turn **Confirm email** on.
2. Do **not** add custom SMTP. Leave the default Supabase mail sender.
3. **Authentication → URL Configuration → Site URL**:
   `https://betta-kaii.vercel.app/alibaba/`
4. **Redirect URLs** allow list, add all of these:
   - `https://betta-kaii.vercel.app/alibaba/`
   - `https://betta-kaii.vercel.app/alibaba/**`
   - `https://tomyum18.github.io/betta-kaii/alibaba/`
   - `https://tomyum18.github.io/betta-kaii/alibaba/**`
   - `http://127.0.0.1:3000/alibaba/`
   - `http://127.0.0.1:3000/alibaba/**`
   - `http://localhost:3000/alibaba/`
   - `http://localhost:3000/alibaba/**`
5. If Vercel preview URLs should confirm email too, also add `https://*-*.vercel.app/alibaba/**` or the exact preview origin.

The reset link uses `redirect_to=/alibaba/?flow=recovery`. No extra allow-list entries are required while the existing `/alibaba/**` wildcards stay in place. Those wildcards already match the query string. The exact `/alibaba/` entries do not match a URL that includes `?flow=recovery`, so keep the `/**` entries.

The default Confirm signup and Reset password templates can stay as they are. The site sends `redirect_to` for the page the buyer used.

## Umami analytics

Public Alibaba pages load `alibaba/umami.js`. That file is the only place for the Umami Cloud website ID.

1. Create the website in Umami Cloud.
2. Open `alibaba/umami.js`.
3. Replace the placeholder `UMAMI_WEBSITE_ID` with the real website ID.

While the placeholder is unchanged, the tracking script is not loaded.

The script is **not** added to root `index.html`. `alibaba/umami.js` also skips the internal dashboard hash (`#dashboard`) and any staff inbox/dashboard path.

Optional events, with no email or other personal data:

- `add_to_cart` with the fish SKU
- `checkout_started`
- `chat_opened`
- `signup_completed` after the confirmation link succeeds

The repository does not set Content-Security-Policy headers, so no CSP change was required. If a CSP is added later, allow `https://cloud.umami.is`.

## Local check

```bash
cp .env.example .env
# set SUPABASE_ANON_KEY to the public anon key
node scripts/dev-server.js
```

Then open `http://127.0.0.1:3000/alibaba/#signup`.
