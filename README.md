# 🐱 Cat Club

A private photo-sharing app for a group of up to 10 friends who love cats. Scroll a feed of cat photos and react with one tap, with no text replies. Photos can be a friend's pet or a stray.

**Stack:** Hono (TypeScript) on Cloudflare Workers · D1 (SQLite) · R2 (photo storage) · plain HTML/JS frontend.

## Features
- Login with sessions (PBKDF2-hashed passwords, httpOnly cookie)
- Joining requires a shared **invite code**; registration closes at **10 members** (enforced atomically in the database)
- **Uniform photos:** every upload becomes a 1080×1080 square JPEG, cropped in the browser before upload. Photos start centered and you can **drag each one to choose what part is kept**. The server rejects anything that isn't exactly 1080×1080 (this also keeps R2 storage small)
- **Multiple photos per post:** up to 5, shown as a swipeable carousel
- **Cat pages:** each cat has its own page with all its posts; posting under the same name adds to the same cat
- **Filters:** All / Pets / Strays, plus a per-friend filter, on both the Feed and the Cats grid
- **Cat of the week:** the post from the last 7 days with the most reactions is pinned at the top of the feed
- Create / read / update / delete: add posts, rename a cat or switch pet/stray, delete your own posts (a cat disappears with its last post)
- Reactions: ❤️ 😻 😹 🐾 😿, one per person per post (tap again to remove, tap another to change)

## Look and feel
A "cozy scrapbook": photos are prints taped onto sage dot-paper, with marker-pen captions and one tomato-red accent. A button in the header cycles the theme: Auto (follows your device, the default), Light or Dark. Each person's choice is remembered in their own browser. Motion is switched off for people who prefer reduced motion.
Fonts are self-hosted in `public/fonts/` (Shantell Sans for names and headings, Figtree for the interface). Both are open-source under the SIL Open Font License, and nothing is loaded from Google at runtime. Product context for design work lives in `PRODUCT.md`.

## Code layout
- `src/index.ts` wires the routers together (and exports the Worker's `fetch` and daily `scheduled` handlers). `src/routes/*` hold the endpoints, `src/auth.ts` the session handling and the `requireAuth` middleware (each router mounts it; only register, login, logout and the token-gated admin route are public), `src/db/queries.ts` the SQL and serializers, `src/lib/*` helpers (crypto, HTTP parsing, login throttle, JPEG), `src/config.ts` the named server constants and `src/types.ts` the row types.
- `shared/constants.ts` is the one place for values the Worker and the page both use (reaction emoji, photo size, photos per post, cat-name length). The page reads them from `GET /api/config` after login.
- `npm run test:auth` (with `npm run dev` running; `BASE_URL` overrides http://localhost:8787) requests every route logged out and checks that only the public ones answer: guards the per-router `requireAuth` wiring. Update the table in `scripts/test-auth-routes.mjs` when adding a route. `npm run test:security` does the same for the CSRF and header checks (see Security).
- `public/index.html` is only markup; styles are in `public/app.css`, the script in `public/app.js`, and `public/theme-init.js` sets the saved theme before first paint. There is no inline script or style.

## Security
- **CSRF:** a cross-site page cannot make a member's browser log in, log out, register or change anything. Every state-changing `/api` request (POST/PUT/PATCH/DELETE, including login, register, logout and the photo upload) must come from the app's own origin: a browser's `Sec-Fetch-Site` must be `same-origin` or `none` and its `Origin`, if present, must equal the Worker's own origin, otherwise the answer is 403 (`src/lib/csrf.ts`). Requests with neither header (curl, scripts, the admin `DELETE` with its token) are not blocked because they cannot ride on a victim's cookies. On top of that, endpoints that read a body require `Content-Type: application/json` (415) and a JSON object (400), which a cross-site `<form>` cannot send (`readJson` in `src/lib/http.ts`). The cookie is also `SameSite=Lax`.
- **Headers:** the page and its assets get a strict Content-Security-Policy (no inline script or style, `frame-ancestors 'none'`, `form-action 'self'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, a `Permissions-Policy` that turns camera, microphone and geolocation off, and `Cross-Origin-Opener-Policy: same-origin`, from `public/_headers`. Static assets bypass the Worker, so every `/api` response gets the same non-CSP headers from `src/lib/security-headers.ts` (keep the two lists in sync). The CSP allows `img-src data: blob:` for the favicon and the crop previews. Code that sets an inline `style=""` attribute or inline script will be blocked: put styles in `public/app.css` or set them through the style object.
- **Check:** with `npm run dev` running, `curl -sI http://localhost:8787/ | grep -i -E 'content-security|frame|referrer|nosniff|permissions|opener'` (and the same for `/api/me`), or run `npm run test:security` (also asserts the 415 and 403 behaviour). After deploying, run the curl against your real URL.

## Run locally
```bash
npm install
cp .dev.vars.example .dev.vars   # local secrets (gitignored); sets the invite code
npm run db:migrate:local   # applies all migrations in /migrations
npm run dev            # http://localhost:8787
```
The local invite code is `INVITE_CODE` in `.dev.vars` (default `change-me`); change it to whatever you like. Without it, registration fails with a "server setup incomplete" error. Never commit `.dev.vars`.

## Development
Needs Node 22.18+ (`engines` in `package.json`).

| Command | What it does |
| --- | --- |
| `npm run check` | typecheck + lint + format check (what CI runs) |
| `npm run typecheck` | `tsc --noEmit` with TypeScript 7 |
| `npm run lint` / `lint:fix` | ESLint (`eslint.config.js`): typed rules for `src` and `shared`, browser rules for `public/*.js` |
| `npm run format` / `format:check` | Prettier (`.prettierrc`) write / verify |
| `npm run test:jpeg` | unit tests for the JPEG stripper and backfill (no server needed) |
| `npm run test:auth` | auth route checks against a running `npm run dev` |

CI (`.github/workflows/ci.yml`, on pushes to `main` and on pull requests) runs `npm ci`, `npm run check`, `npm run test:jpeg`, `npm run test:auth` and `npm run test:security` against a local `wrangler dev` (local D1/R2, no credentials), and `npx wrangler deploy --dry-run --outdir dist` (bundles the Worker, no Cloudflare credentials or deploy).

Two TypeScript versions are installed on purpose: `typescript` (5.9) exists only because typescript-eslint needs the TypeScript JS API, which TypeScript 7 does not have; the project is type-checked with TypeScript 7 (`typescript-7`). Do not run `npx tsc`, use `npm run typecheck`.

## Deploy to Cloudflare
```bash
npx wrangler login
npx wrangler d1 create cat-club-db          # copy the database_id into wrangler.toml
npx wrangler r2 bucket create cat-club-photos
npm run db:migrate:remote
npx wrangler secret put INVITE_CODE         # choose your group's secret code
npm run deploy
```
Then share the URL and the invite code with your friends.

## Leaving, removing members, sessions
- **Leave:** the header's **Account** dialog has **Delete my account** (needs your password). It removes your cats, posts, reactions (given and received), photos in R2 and sessions, and frees your seat. **Log out everywhere** ends all your sessions on every device.
- **Admin removal:** set the optional secret `ADMIN_TOKEN` (16+ characters; local: `.dev.vars`, production: `npx wrangler secret put ADMIN_TOKEN`). Then remove a member with
  `curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" https://<your-app>/api/admin/members/<username>`.
  Without the secret the endpoint is disabled. It is a token, not an in-app role, so nobody can claim admin by registering a particular username.
- **Caching:** photos are sent with `Cache-Control: private, no-cache` and an ETag, so browsers revalidate (cheap 304) and deleted photos stop showing.
- **Session cleanup:** a daily Workers cron (`[triggers]` in `wrangler.toml`) and every login delete expired sessions.

## Notes
- Max members: `MAX_USERS` in `wrangler.toml`.
- Photos: any common image format can be picked; the browser converts it to a 1080×1080 JPEG (animated GIFs become still images). They are served only to logged-in members.
- Paging: `GET /api/photos` returns the newest 20 posts (`?limit=` 1-50). When more exist, the response has an `X-Next-Before` header; pass it back as `?before=<id>` for the next page. The feed and cat pages show a "Load more" button.
- Brute-force protection: failed logins are throttled per client IP + username (5 failures) and per IP (20), and wrong invite codes per IP (5), using the `login_attempts` table (migration `0003`, so run `npm run db:migrate:remote` before deploying). Once over the limit, requests get HTTP 429 with a `Retry-After` header; the wait doubles from 30 s up to 15 min, and counters reset after an hour of quiet or a successful login.
- Privacy, photo metadata: the browser re-encodes photos, which drops EXIF/GPS, and the server enforces it too: before storing, `POST /api/photos` removes APP1-APP13, APP15 (EXIF/GPS, XMP, ICC profile, ...) and COM segments and any bytes after the JPEG end marker (APP0/JFIF and the Adobe APP14 colour tag are kept, the ICC profile is dropped), so a custom client (curl) cannot store location data. The image data itself is not re-encoded.
- Legacy photos: posts from before the canvas re-encoding were stored as the original files, possibly with GPS. Run the one-off backfill once after deploying (dry run by default, local state unless `--remote`):
  ```bash
  node scripts/strip-legacy-metadata.mjs                    # dry run, local state
  node scripts/strip-legacy-metadata.mjs --remote           # dry run against production (needs `wrangler login`)
  node scripts/strip-legacy-metadata.mjs --remote --apply   # rewrite the R2 objects
  ```
  Before each overwrite it saves the original to `./photo-backup-<timestamp>/` (these contain the GPS data you are removing: keep them private, delete them once you have checked the photos, never commit them), validates the result (idempotent, same dimensions) and otherwise leaves the object untouched and reports FAILED; `--backup-dir <existing folder>` resumes an interrupted run. A photo that cannot be parsed stays as it is (and still carries its metadata), so check the FAILED lines. It needs Node 22.18+ (it runs the TypeScript in `src/lib/jpeg.ts` natively; `engines` in package.json says so) and cleans JPEG, PNG, WebP and GIF losslessly (a JPEG keeps only its Orientation tag so it does not turn sideways) and reports anything else (e.g. HEIC) as unsupported and untouched. It cannot recall copies already downloaded or cached by browsers. See the header of the script for details. Tests for the stripper and the backfill safety logic: `npm run test:jpeg`.
- Not built (by design): comments, since the goal is to just look at cats.
