# SWGOD Store

A storefront and Cloudflare Worker for the SWGOD clothing shop. The site is served as static assets by the Worker. Product catalog, admin sessions, uploaded images, and checkout integrations are handled by the Worker and Cloudflare D1.

## Project layout

- `site/` storefront, admin UI, product images, and page content
- `worker/` API, D1 schema, seed SQL, and Stripe catalog sync migration
- `seed/products.json` imported product catalog data
- `wrangler.jsonc` Cloudflare Worker configuration template

## Local setup

1. Install Node.js and Wrangler: `npm install --global wrangler`.
2. Create a Cloudflare D1 database named `swgod-store` and put its ID in `wrangler.jsonc`.
3. Initialize the database with `worker/schema.sql`. For a new database, `worker/seed.sql` contains the initial catalog rows.
4. Set local secrets in `.dev.vars` (never commit this file):

   ```ini
   STRIPE_SECRET_KEY=your_test_secret_key
   STRIPE_ID_PREFIX=swgodtest_v
   ```

5. Run `wrangler dev` from the project root. Use Stripe test mode for local checkout work.

Before deploying, configure your own Worker name, D1 database, custom domain (if applicable), and production secrets with Wrangler. The checked-in config intentionally has no account or database identifiers.

## Secrets

Set `STRIPE_SECRET_KEY` as a Wrangler secret for production. The admin login is provisioned in D1; do not store production passwords or API keys in source files.
