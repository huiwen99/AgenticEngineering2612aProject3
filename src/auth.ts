import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'
import { SECONDS_PER_DAY, SESSION_COOKIE, SESSION_DAYS, SESSION_TOKEN_BYTES } from './config'
import { randomHex, sha256 } from './lib/crypto'
import type { AppEnv, Ctx, User } from './types'

export async function startSession(c: Ctx, userId: number) {
  const token = randomHex(SESSION_TOKEN_BYTES)
  const expires = new Date(Date.now() + SESSION_DAYS * SECONDS_PER_DAY * 1000).toISOString()
  await c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, expires)
    .run()
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * SECONDS_PER_DAY,
    secure: new URL(c.req.url).protocol === 'https:',
  })
}

export const clearSessionCookie = (c: Ctx) => deleteCookie(c, SESSION_COOKIE, { path: '/' })

export async function pruneSessions(db: D1Database) {
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(new Date().toISOString()).run()
}

// Mounted on each router that needs a signed-in member (and on the /api/* fallback in index.ts), so there is
// no list of public paths to keep in sync: a route is public only if its router does not mount this.
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE)
  const user = token
    ? await c.env.DB.prepare(
        `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
        .bind(await sha256(token), new Date().toISOString())
        .first<User>()
    : null
  if (!user) return c.json({ error: 'Not logged in' }, 401)
  c.set('user', user)
  return next()
})
