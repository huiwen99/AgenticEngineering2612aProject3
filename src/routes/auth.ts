import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import {
  DEFAULT_MAX_USERS,
  LOGIN_IP_LIMIT,
  LOGIN_USER_LIMIT,
  MAX_THROTTLE_USERNAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  REGISTER_IP_LIMIT,
  SALT_BYTES,
  SESSION_COOKIE,
  USERNAME_PATTERN,
} from '../config'
import { clearSessionCookie, pruneSessions, requireAuth, startSession } from '../auth'
import { DUMMY_SALT, hashPassword, randomHex, sha256, timingSafeEqual } from '../lib/crypto'
import { field, isUniqueViolation, readJson } from '../lib/http'
import { clientIp, failureStmt, lockedFor, pruneStmt, tooMany } from '../lib/throttle'
import type { AppEnv, LoginRow } from '../types'

// ---- public: no requireAuth here (only these three paths are reachable without a session) ----
export const publicAuth = new Hono<AppEnv>()

publicAuth.post('/register', async (c) => {
  const body = await readJson(c)
  const username = field(body, 'username').trim()
  const password = field(body, 'password')
  const invite = field(body, 'invite')
  if (!c.env.INVITE_CODE) {
    console.error(
      'INVITE_CODE is not configured: copy .dev.vars.example to .dev.vars (local) or run `wrangler secret put INVITE_CODE` (deployed)',
    )
    return c.json(
      { error: 'Server setup incomplete: the invite code is not configured. Ask the site owner to fix this.' },
      500,
    )
  }
  const ipKey = `register-ip:${clientIp(c)}`
  const wait = await lockedFor(c, [ipKey])
  if (wait) return tooMany(c, wait)
  // Compare fixed-length digests so neither timing nor early exit reveals the code's length.
  if (!timingSafeEqual(await sha256(invite), await sha256(c.env.INVITE_CODE))) {
    await c.env.DB.batch([failureStmt(c, ipKey, REGISTER_IP_LIMIT), pruneStmt(c)])
    return c.json({ error: 'Wrong invite code' }, 403)
  }
  if (!USERNAME_PATTERN.test(username)) return c.json({ error: 'Username: 2-20 letters, numbers or _' }, 400)
  if (password.length < MIN_PASSWORD_LENGTH) return c.json({ error: 'Password must be at least 8 characters' }, 400)

  const salt = randomHex(SALT_BYTES)
  const hash = await hashPassword(password, salt)
  const max = parseInt(c.env.MAX_USERS) || DEFAULT_MAX_USERS
  // Atomic cap: insert only if fewer than max users exist.
  try {
    const res = await c.env.DB.prepare(
      'INSERT INTO users (username, password_hash, salt) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < ?',
    )
      .bind(username, hash, salt, max)
      .run()
    if (!res.meta.changes) return c.json({ error: `The group is full (max ${max} members)` }, 403)
    await startSession(c, res.meta.last_row_id)
    return c.json({ id: res.meta.last_row_id, username })
  } catch (e) {
    if (isUniqueViolation(e)) return c.json({ error: 'Username already taken' }, 409)
    throw e
  }
})

publicAuth.post('/login', async (c) => {
  const body = await readJson(c)
  const username = field(body, 'username').trim()
  const password = field(body, 'password')
  const ipKey = `login-ip:${clientIp(c)}`
  const userKey = `login-user:${clientIp(c)}:${username.toLowerCase().slice(0, MAX_THROTTLE_USERNAME_LENGTH)}`
  const wait = await lockedFor(c, [ipKey, userKey])
  if (wait) return tooMany(c, wait)
  const row = await c.env.DB.prepare('SELECT id, username, password_hash, salt FROM users WHERE username = ?')
    .bind(username)
    .first<LoginRow>()
  // Always do the hash work so timing doesn't reveal whether a username exists.
  const hash = await hashPassword(password, row?.salt ?? DUMMY_SALT)
  if (!row || !timingSafeEqual(hash, row.password_hash)) {
    // IP limit is higher: several friends may share one IP.
    await c.env.DB.batch([
      failureStmt(c, userKey, LOGIN_USER_LIMIT),
      failureStmt(c, ipKey, LOGIN_IP_LIMIT),
      pruneStmt(c),
    ])
    return c.json({ error: 'Wrong username or password' }, 401)
  }
  // Success clears this username's counter and eases the IP's by one (typos on a shared Wi-Fi shouldn't add up).
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(userKey),
    c.env.DB.prepare('UPDATE login_attempts SET failures = MAX(failures - 1, 0) WHERE key = ?').bind(ipKey),
  ])
  await pruneSessions(c.env.DB) // opportunistic cleanup; the daily cron does the same
  await startSession(c, row.id)
  return c.json({ id: row.id, username: row.username })
})

publicAuth.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE)
  if (token)
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(await sha256(token))
      .run()
  clearSessionCookie(c)
  return c.json({ ok: true })
})

// Any other method on a public path is a plain 404 (not the 401 the /api/* fallback would give).
for (const path of ['/register', '/login', '/logout']) publicAuth.all(path, (c) => c.notFound())

// ---- signed-in session routes ----
export const session = new Hono<AppEnv>()

session.get('/me', requireAuth, (c) => c.json(c.get('user')))

// Sign out of every device (all of this member's sessions).
session.post('/logout-all', requireAuth, async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(c.get('user').id).run()
  clearSessionCookie(c)
  return c.json({ ok: true })
})
