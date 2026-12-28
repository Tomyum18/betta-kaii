# Real domain checklist for the Betta Kaii Alibaba site

The live GitHub Pages site is not changed by this branch until the pull request is merged. Do not merge until David has reviewed the wording flagged in the pull request.

The repository root `index.html` is the first version of the site. Do not edit it when swapping the domain.

## Placeholder URL used now

The Alibaba storefront is prepared against this GitHub Pages base:

`https://tomyum18.github.io/betta-kaii/alibaba/`

Every canonical URL, Open Graph URL, sitemap entry, `llms.txt` link, and JSON-LD `@id` uses that base, or `https://tomyum18.github.io/betta-kaii` for repository-root files.

Search the repository for `tomyum18.github.io` and update every match. Do not change the root `index.html`.

Files that contain the placeholder:

- `alibaba/index.html` — canonical, `og:url`, `og:image`, Twitter image, JSON-LD, and the comment at the top of `<head>`
- `alibaba/facts.html` — canonical, Open Graph, Twitter, JSON-LD
- `alibaba/og-logo.png` — referenced by the Open Graph image URL
- `alibaba/llms.txt`
- `alibaba/robots.txt`
- `alibaba/sitemap.xml`
- `alibaba/DOMAIN.md` (this file)
- `llms.txt`
- `robots.txt`
- `sitemap.xml`

## Case A — the real domain serves this repository

The first version stays at `/` or `/index.html`. The Alibaba storefront stays at `/alibaba/`.

1. Replace `https://tomyum18.github.io/betta-kaii` with `https://YOUR-DOMAIN` in the files listed above.
2. Keep the `/alibaba/` path.
3. Publish repository-root `robots.txt`, `sitemap.xml`, and `llms.txt`.
4. Submit `https://YOUR-DOMAIN/sitemap.xml` later, when Search Console is set up. This task does not set up Search Console.

## Case B — the real domain serves only the `alibaba/` folder

1. Publish `alibaba/index.html`, `alibaba/facts.html`, `alibaba/og-logo.png`, `alibaba/llms.txt`, `alibaba/robots.txt`, and `alibaba/sitemap.xml` at the domain root.
2. Replace `https://tomyum18.github.io/betta-kaii/alibaba/` with `https://YOUR-DOMAIN/` in those Alibaba files, including the JSON-LD inside `index.html` and `facts.html`.
3. In `alibaba/robots.txt`, set the Sitemap line to `https://YOUR-DOMAIN/sitemap.xml`.
4. Do not publish the repository root `index.html` on that domain.
5. Do not use the repository-root `robots.txt`, `sitemap.xml`, or `llms.txt` for this case. Those files assume the `/alibaba/` path.

## What still depends on the real domain

- Canonical and Open Graph URLs currently point at the GitHub Pages placeholder.
- `robots.txt` is only honoured by Google at the host root. On `https://tomyum18.github.io/betta-kaii/` it is not the host robots file, because that host root is `https://tomyum18.github.io/`. A custom domain attached to this repository makes `/robots.txt` effective.
- No domain has been purchased and Search Console has not been set up.
- Open Graph uses the existing logo file `alibaba/og-logo.png` (780×400). A dedicated share image can replace it later. The URL of that image must be updated with the domain.
- JSON-LD has no street address. The page names Jakarta as the export origin, not as a published street address.

## Confirmed price and JBG wording

David confirmed these facts for the SEO and GEO copy:

- The range is USD $2.50–$7.00. Public SEO wording says USD, and JSON-LD keeps `priceCurrency` as `USD`.
- That range does not include transhipping cost, either the Indonesia-side domestic and export leg or the destination transhipper.
- JBG Transhipping is listed first because it has the most complete destination-transhipper network. Betta Kaii is not on an exclusive term with JBG.
