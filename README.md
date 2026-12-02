# 🐱 Cat Club

A private photo-sharing app for a group of up to 10 friends who love cats. Scroll a feed of cat photos and react with one tap, with no text replies. Photos can be a friend's pet or a stray.

**Stack:** Hono (TypeScript) on Cloudflare Workers · D1 (SQLite) · R2 (photo storage) · plain HTML/JS frontend.

## Features
- Login with sessions (PBKDF2-hashed passwords, httpOnly cookie)
- Joining requires a shared **invite code**; registration closes at **10 members** (enforced atomically in the database)
- Create / read / update / delete photos (edit name and pet-or-stray, delete your own only)
- Reactions: ❤️ 😻 😹 🐾 😿, one per person per photo (tap again to remove, tap another to change)

## Run locally
```bash
npm install
npm run db:migrate:local
npm run dev            # http://localhost:8787
```
Local invite code is in `.dev.vars` (`INVITE_CODE`). Change it to whatever you like.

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

## Notes
- Max members: `MAX_USERS` in `wrangler.toml`.
- Photos: JPEG/PNG/WebP/GIF, up to 8 MB. They are served only to logged-in members.
- Not built (by design): comments, since the goal is to just look at cats.
