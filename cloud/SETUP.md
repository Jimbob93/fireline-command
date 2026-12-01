# Fireline Command cloud accounts (optional)

The existing static deployment continues to support guest play and separate local profiles without any database. Do not replace the current deployment until the cloud staging tests pass.

## Cloudflare setup
1. Create a D1 database named fireline-players in your Cloudflare account (or run npx wrangler d1 create fireline-players).
2. From the repository root, copy cloud/wrangler.example.jsonc to cloud/wrangler.jsonc and replace REPLACE_WITH_D1_DATABASE_ID with the actual D1 database ID. Do not commit credentials or API tokens.
3. Build the asset directory: mkdir -p public; cp index.html public/index.html; copy favicon.png and apple-touch-icon.png into public if present. Repeat this step for each deployment.
4. Apply the schema: npx wrangler d1 execute fireline-players --remote --file cloud/schema.sql --config cloud/wrangler.jsonc
5. Deploy to a staging Worker first (change name in the config to fireline-command-staging): npx wrangler deploy --config cloud/wrangler.jsonc
6. Verify /api/leaderboard returns JSON, create two separate accounts, complete a level, save an operation, sign out, and confirm the other account cannot read the first account's save. Sign in on another device to test cloud resume. Verify guest and local profiles still work. After testing, deploy to the intended existing Worker name.
7. Configure Cloudflare edge rate limiting for /api/register and /api/login, and monitor usage. The Worker also applies an application-level login limit.

## Behavior and limits
- Local profiles are separate save namespaces, not password-protected.
- Online accounts use username/password (minimum 12 characters), salted PBKDF2 hashes and hashed session tokens in D1. No email is collected. Sign in again on another device; password reset and account deletion UI are not implemented.
- Career progress syncs after ranked completion or upgrades; operation syncs when Save is clicked. Revision conflicts reject overwrites. A local backup is retained when a server save replaces differing local data.
- Existing guest progress remains in its own namespace; optional import copies career progress into a new account.
- Leaderboard is self-reported, not cheat-proof. The browser simulation is not server-authoritative. Do not use it for prizes or competitive verification.
- Database and Worker are not provisioned by committing these files. Test authentication, storage limits, rate limiting and end-to-end saves before public rollout.
