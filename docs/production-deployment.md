# Production deployment

## Vercel API project

Create a separate Vercel project from `apps/api`:

- Framework: `Other`
- Root directory: `apps/api`
- Build command: `pnpm --filter @ftms/api build`
- The build runs `prisma generate` before compiling NestJS.
- Runtime entry: `apps/api/api/index.js`, backed by the cached `src/vercel.ts` handler.
- Vercel config: `apps/api/vercel.json`
- `maxDuration`: `30`

Do not call `app.listen()` for Vercel. Local development remains
`pnpm --filter @ftms/api dev`.

## Supabase database

- `DATABASE_URL`: transaction pooler, port `6543`. Use one Prisma/adapter connection
  per warm instance and include `pgbouncer=true&connection_limit=1` where supported.
- `DIRECT_URL`: direct or session connection, port `5432`, for
  `pnpm db:deploy` and `pnpm --filter @ftms/api cron:install` only.
- Never run migrations from the function request path.

Supabase Storage is used for uploads. Upstash Redis supplies shared rate-limit state.
The API fails limited actions closed with `503` when Redis is unavailable; there is no
serverless fallback to memory rate limits.

## Cron

Automatic absence processing is Supabase `pg_cron` calling
`POST /internal/attendance/process-absences` every five minutes. Install it with:

```bash
pnpm --filter @ftms/api cron:install -- --api-url=https://<api-host>
```

The route checks `CRON_SECRET` with constant-time comparison and the secret is stored
in Supabase Vault, not in the cron schedule.

## WebAuthn

Set `WEBAUTHN_ORIGIN=https://<web-host>` and `WEBAUTHN_RP_ID=<web-host>` on the API.
Set `WEB_APP_URL` to the same HTTPS origin. The origin and RP ID must remain stable:
changing them invalidates existing passkeys.

## Android release

CI builds only a universal `.apk`, never an `.aab`, and requires these GitHub secrets:

- `ANDROID_KEYSTORE_BASE64`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
- `ANDROID_STORE_PASSWORD`

Set the build-only `ANDROID_VERSION_CODE` from a monotonically increasing integer.
The version name is sourced from `apps/mobile/src-tauri/tauri.conf.json`. Configure
`FTMS_WEB_URL` as the production HTTPS web origin.
The release script runs `zipalign`, `apksigner`, and
`aapt dump badging`; it fails without package `eg.edu.asu.agr.ftms`, the requested
version, minSdk `24`, or a valid signature.
