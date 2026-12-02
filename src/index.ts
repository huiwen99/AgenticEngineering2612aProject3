import { Hono, type Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'

type Env = {
  DB: D1Database
  PHOTOS: R2Bucket
  ASSETS: Fetcher
  MAX_USERS: string
  INVITE_CODE: string
  ADMIN_TOKEN?: string
}
type User = { id: number; username: string }
type Vars = { user: User }

const app = new Hono<{ Bindings: Env; Variables: Vars }>()

const ALLOWED_EMOJI = ['❤️', '😻', '😹', '🐾', '😿']
// Every uploaded photo must be a square JPEG of exactly IMG_SIZE px. The browser
// resizes/crops before upload; the server verifies so the rule can't be bypassed.
const IMG_SIZE = 1080
const MAX_IMAGES = 5
const MAX_BYTES = 1_500_000
const SESSION_DAYS = 30

// ---------- crypto helpers ----------
const hex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

async function hashPassword(password: string, saltHex: string) {
  const salt = new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16)))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256)
  return hex(bits)
}
async function sha256(s: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
}
function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

async function startSession(c: any, userId: number) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)))
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString()
  await c.env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, expires).run()
  setCookie(c, 'session', token, {
    httpOnly: true, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86400,
    secure: new URL(c.req.url).protocol === 'https:',
  })
}

async function pruneSessions(db: D1Database) {
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(new Date().toISOString()).run()
}

// R2 keys are `${userId}/<uuid>`, so a prefix listing finds all of a member's photos. Idempotent and retryable.
async function purgeMemberPhotos(env: Env, userId: number) {
  let cursor: string | undefined
  do {
    const page = await env.PHOTOS.list({ prefix: `${userId}/`, cursor, limit: 1000 })
    if (page.objects.length) await env.PHOTOS.delete(page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}

// Remove a member completely. Photos go first: if R2 fails we throw and the account stays intact, so the
// member/admin can simply retry. Then the DB rows go in one atomic batch (children first), then R2 is purged
// once more to catch an upload that raced with the deletion (after the batch, new uploads fail the user FK).
async function deleteMember(env: Env, userId: number) {
  await purgeMemberPhotos(env, userId)
  await env.DB.batch([
    env.DB.prepare('DELETE FROM reactions WHERE user_id = ? OR photo_id IN (SELECT id FROM photos WHERE user_id = ?)').bind(userId, userId),
    env.DB.prepare('DELETE FROM photo_images WHERE photo_id IN (SELECT id FROM photos WHERE user_id = ?)').bind(userId),
    env.DB.prepare('DELETE FROM photos WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM cats WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ])
  await purgeMemberPhotos(env, userId).catch((e) => console.error('race cleanup of R2 failed for user', userId, e))
}

// ---------- brute-force throttle ----------
// Failed attempts are counted in D1 per key. After `limit` failures inside ATTEMPT_WINDOW_MS the key is
// locked with doubling backoff (30s, 60s, ... capped at 15 min). Locks are always temporary. The
// per-username key includes the client IP, so an outsider can only lock out their own IP, never a
// member who logs in from elsewhere. A per-IP key (higher limit) catches password spraying.
const ATTEMPT_WINDOW_MS = 3600_000
const MAX_LOCK_S = 900
type Ctx = Context<{ Bindings: Env; Variables: Vars }>
const clientIp = (c: Ctx) => (c.req.header('CF-Connecting-IP') ?? 'local').slice(0, 64)

async function lockedFor(c: Ctx, keys: string[]): Promise<number> {
  const row = await c.env.DB.prepare(
    `SELECT MAX(locked_until) AS until FROM login_attempts WHERE key IN (${keys.map(() => '?').join(',')})`
  ).bind(...keys).first<{ until: number | null }>()
  const left = (row?.until ?? 0) - Date.now()
  return left > 0 ? Math.ceil(left / 1000) : 0
}
// One atomic upsert: bumps the counter (restarting it after a quiet window) and sets locked_until.
function failureStmt(c: Ctx, key: string, limit: number) {
  const nf = 'CASE WHEN updated_at < ?3 THEN 1 ELSE failures + 1 END'
  const lock = (n: string) =>
    `CASE WHEN ${n} >= ?4 THEN ?2 + MIN(30 * (1 << MIN(${n} - ?4, 10)), ${MAX_LOCK_S}) * 1000 ELSE 0 END`
  const now = Date.now()
  return c.env.DB.prepare(
    `INSERT INTO login_attempts (key, failures, updated_at, locked_until) VALUES (?1, 1, ?2, ${lock('1')})
     ON CONFLICT(key) DO UPDATE SET failures = ${nf}, locked_until = ${lock(`(${nf})`)}, updated_at = ?2`
  ).bind(key, now, now - ATTEMPT_WINDOW_MS, limit)
}
// Opportunistic prune so the table can't grow forever.
const pruneStmt = (c: Ctx) =>
  c.env.DB.prepare('DELETE FROM login_attempts WHERE updated_at < ? AND locked_until < ?')
    .bind(Date.now() - ATTEMPT_WINDOW_MS, Date.now())
const tooMany = (c: Ctx, secs: number) => {
  c.header('Retry-After', String(secs))
  return c.json({ error: 'Too many attempts. Please try again later.' }, 429)
}

// ---------- auth ----------
app.post('/api/register', async (c) => {
  const body = await c.req.json().catch(() => null)
  const username = String(body?.username ?? '').trim()
  const password = String(body?.password ?? '')
  const invite = String(body?.invite ?? '')
  if (!c.env.INVITE_CODE) {
    console.error('INVITE_CODE is not configured: copy .dev.vars.example to .dev.vars (local) or run `wrangler secret put INVITE_CODE` (deployed)')
    return c.json({ error: 'Server setup incomplete: the invite code is not configured. Ask the site owner to fix this.' }, 500)
  }
  const ipKey = `register-ip:${clientIp(c)}`
  const wait = await lockedFor(c, [ipKey])
  if (wait) return tooMany(c, wait)
  // Compare fixed-length digests so neither timing nor early exit reveals the code's length.
  if (!timingSafeEqual(await sha256(invite), await sha256(c.env.INVITE_CODE))) {
    await c.env.DB.batch([failureStmt(c, ipKey, 5), pruneStmt(c)])
    return c.json({ error: 'Wrong invite code' }, 403)
  }
  if (!/^[A-Za-z0-9_]{2,20}$/.test(username)) return c.json({ error: 'Username: 2-20 letters, numbers or _' }, 400)
  if (password.length < 8) return c.json({ error: 'Password must be at least 8 characters' }, 400)

  const salt = hex(crypto.getRandomValues(new Uint8Array(16)))
  const hash = await hashPassword(password, salt)
  const max = parseInt(c.env.MAX_USERS) || 10
  // Atomic cap: insert only if fewer than max users exist.
  try {
    const res = await c.env.DB.prepare(
      'INSERT INTO users (username, password_hash, salt) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < ?'
    ).bind(username, hash, salt, max).run()
    if (!res.meta.changes) return c.json({ error: `The group is full (max ${max} members)` }, 403)
    await startSession(c, res.meta.last_row_id as number)
    return c.json({ id: res.meta.last_row_id, username })
  } catch (e: any) {
    if (String(e?.message).includes('UNIQUE')) return c.json({ error: 'Username already taken' }, 409)
    throw e
  }
})

app.post('/api/login', async (c) => {
  const body = await c.req.json().catch(() => null)
  const username = String(body?.username ?? '').trim()
  const password = String(body?.password ?? '')
  const ipKey = `login-ip:${clientIp(c)}`
  const userKey = `login-user:${clientIp(c)}:${username.toLowerCase().slice(0, 64)}`
  const wait = await lockedFor(c, [ipKey, userKey])
  if (wait) return tooMany(c, wait)
  const row = await c.env.DB.prepare('SELECT id, username, password_hash, salt FROM users WHERE username = ?')
    .bind(username).first<{ id: number; username: string; password_hash: string; salt: string }>()
  // Always do the hash work so timing doesn't reveal whether a username exists.
  const hash = await hashPassword(password, row?.salt ?? '00'.repeat(16))
  if (!row || !timingSafeEqual(hash, row.password_hash)) {
    // IP limit is higher: several friends may share one IP.
    await c.env.DB.batch([failureStmt(c, userKey, 5), failureStmt(c, ipKey, 20), pruneStmt(c)])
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

app.post('/api/logout', async (c) => {
  const token = getCookie(c, 'session')
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run()
  deleteCookie(c, 'session', { path: '/' })
  return c.json({ ok: true })
})

// Admin removal of a member. Not session based: gated by the ADMIN_TOKEN secret (disabled when unset).
// Registered BEFORE the session middleware below and never calls next(), so it is the only route that skips it;
// the middleware's allow-list stays an exact-path list.
// usage: curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" https://<host>/api/admin/members/<username>
app.delete('/api/admin/members/:username', async (c) => {
  const expected = c.env.ADMIN_TOKEN
  if (!expected || expected.length < 16) return c.json({ error: 'Not found' }, 404)
  const given = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '')
  if (!timingSafeEqual(await sha256(given), await sha256(expected))) return c.json({ error: 'Forbidden' }, 403)
  const row = await c.env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(c.req.param('username')).first<{ id: number }>()
  if (!row) return c.json({ error: 'No such member' }, 404)
  await deleteMember(c.env, row.id)
  console.log(`AUDIT admin removed member id=${row.id} username=${c.req.param('username')}`)
  return c.json({ ok: true })
})

app.use('/api/*', async (c, next) => {
  if (['/api/register', '/api/login', '/api/logout'].includes(c.req.path)) return next()
  const token = getCookie(c, 'session')
  const user = token
    ? await c.env.DB.prepare(
        `SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`
      ).bind(await sha256(token), new Date().toISOString()).first<User>()
    : null
  if (!user) return c.json({ error: 'Not logged in' }, 401)
  c.set('user', user)
  return next()
})

app.get('/api/me', (c) => c.json(c.get('user')))

// Sign out of every device (all of this member's sessions).
app.post('/api/logout-all', async (c) => {
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(c.get('user').id).run()
  deleteCookie(c, 'session', { path: '/' })
  return c.json({ ok: true })
})

// Leave the group: needs the current password; frees the seat.
app.post('/api/account/delete', async (c) => {
  const me = c.get('user')
  const body = await c.req.json().catch(() => null)
  const row = await c.env.DB.prepare('SELECT password_hash, salt FROM users WHERE id = ?').bind(me.id).first<{ password_hash: string; salt: string }>()
  const hash = await hashPassword(String(body?.password ?? ''), row?.salt ?? '00'.repeat(16))
  if (!row || !timingSafeEqual(hash, row.password_hash)) return c.json({ error: 'Wrong password' }, 403)
  await deleteMember(c.env, me.id)
  deleteCookie(c, 'session', { path: '/' })
  return c.json({ ok: true })
})

// ---------- helpers ----------
function jpegSize(buf: ArrayBuffer): { w: number; h: number } | null {
  const v = new DataView(buf)
  const len = v.byteLength
  if (len < 4 || v.getUint16(0) !== 0xffd8) return null
  let i = 2
  while (i + 9 < len) {
    if (v.getUint8(i) !== 0xff) { i++; continue }
    const m = v.getUint8(i + 1)
    if (m === 0xff) { i++; continue }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: v.getUint16(i + 5), w: v.getUint16(i + 7) }
    }
    i += 2 + v.getUint16(i + 2)
  }
  return null
}

// Privacy: copy a JPEG keeping only the image itself. Drops APP1-APP15 (EXIF/GPS, XMP, ICC, ...), COM
// comments and any bytes after EOI; keeps APP0/JFIF and all structural segments. Returns null if malformed.
function stripJpegMetadata(buf: ArrayBuffer): Uint8Array | null {
  const b = new Uint8Array(buf)
  const n = b.length
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const parts: Uint8Array[] = [b.subarray(0, 2)]
  let i = 2
  while (i + 1 < n) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) { i++; continue } // fill byte
    if (m === 0xd9) { parts.push(b.subarray(i, i + 2)); return concat(parts) } // EOI: drop the rest
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { parts.push(b.subarray(i, i + 2)); i += 2; continue }
    if (i + 4 > n) return null
    const segEnd = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (segEnd > n || segEnd < i + 4) return null
    if (m < 0xe1 || (m > 0xef && m !== 0xfe)) parts.push(b.subarray(i, segEnd)) // keep all but APP1-15 and COM
    i = segEnd
    if (m === 0xda) { // SOS: entropy-coded data runs until the next real marker (not 0xFF00 or RSTn)
      const start = i
      while (i + 1 < n && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      if (i + 1 >= n) return null
      parts.push(b.subarray(start, i))
    }
  }
  return null // no EOI
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

const POST_SELECT = `
  SELECT p.id, p.created_at, p.user_id, u.username, c.id AS cat_id, c.name AS cat_name, c.kind,
    (SELECT json_group_array(id) FROM (SELECT id FROM photo_images WHERE photo_id = p.id ORDER BY position)) AS images,
    (SELECT json_group_object(emoji, n) FROM (SELECT emoji, COUNT(*) AS n FROM reactions WHERE photo_id = p.id GROUP BY emoji)) AS reactions,
    (SELECT COUNT(*) FROM reactions WHERE photo_id = p.id) AS total,
    (SELECT emoji FROM reactions WHERE photo_id = p.id AND user_id = ?) AS my_reaction
  FROM photos p JOIN users u ON u.id = p.user_id JOIN cats c ON c.id = p.cat_id`

function serializePost(p: any, meId: number) {
  return {
    id: p.id, createdAt: p.created_at, owner: p.username, mine: p.user_id === meId,
    cat: { id: p.cat_id, name: p.cat_name, kind: p.kind },
    images: JSON.parse(p.images) as number[],
    reactions: JSON.parse(p.reactions) as Record<string, number>,
    total: p.total, myReaction: p.my_reaction,
  }
}

// ---------- members ----------
app.get('/api/members', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT username FROM users ORDER BY username').all<{ username: string }>()
  return c.json(results.map((r) => r.username))
})

// ---------- cats ----------
const CAT_SELECT = `
  SELECT * FROM (
    SELECT c.id, c.name, c.kind, c.user_id, u.username AS owner,
      (SELECT COUNT(*) FROM photos WHERE cat_id = c.id) AS photos,
      (SELECT MAX(created_at) FROM photos WHERE cat_id = c.id) AS last_at,
      (SELECT pi.id FROM photo_images pi JOIN photos p ON p.id = pi.photo_id WHERE p.cat_id = c.id
         ORDER BY p.created_at DESC, p.id DESC, pi.position LIMIT 1) AS cover
    FROM cats c JOIN users u ON u.id = c.user_id
  ) WHERE photos > 0`

const serializeCat = (r: any, meId: number) => ({
  id: r.id, name: r.name, kind: r.kind, owner: r.owner, mine: r.user_id === meId, photos: r.photos, cover: r.cover,
})

app.get('/api/cats', async (c) => {
  const me = c.get('user')
  const { results } = await c.env.DB.prepare(`${CAT_SELECT} ORDER BY last_at DESC`).all<any>()
  return c.json(results.map((r) => serializeCat(r, me.id)))
})

app.get('/api/cats/:id', async (c) => {
  const row = await c.env.DB.prepare(`${CAT_SELECT} AND id = ?`).bind(c.req.param('id')).first<any>()
  if (!row) return c.json({ error: 'Cat not found' }, 404)
  return c.json(serializeCat(row, c.get('user').id))
})

app.patch('/api/cats/:id', async (c) => {
  const me = c.get('user')
  const body = await c.req.json().catch(() => null)
  const name = String(body?.name ?? '').trim().slice(0, 40)
  const kind = body?.kind === 'stray' ? 'stray' : 'pet'
  if (!name) return c.json({ error: "Please give the cat a name" }, 400)
  try {
    const res = await c.env.DB.prepare('UPDATE cats SET name = ?, kind = ? WHERE id = ? AND user_id = ?')
      .bind(name, kind, c.req.param('id'), me.id).run()
    if (!res.meta.changes) return c.json({ error: 'Not found or not yours' }, 404)
    return c.json({ ok: true })
  } catch (e: any) {
    if (String(e?.message).includes('UNIQUE')) return c.json({ error: 'You already have a cat with that name' }, 409)
    throw e
  }
})

// ---------- photos (posts) ----------
app.get('/api/photos', async (c) => {
  const me = c.get('user')
  const where: string[] = []
  const params: unknown[] = [me.id]
  const kind = c.req.query('kind')
  if (kind === 'pet' || kind === 'stray') { where.push('c.kind = ?'); params.push(kind) }
  const owner = c.req.query('owner')
  if (owner) { where.push('u.username = ?'); params.push(owner) }
  const cat = parseInt(c.req.query('cat') ?? '')
  if (Number.isInteger(cat)) { where.push('c.id = ?'); params.push(cat) }
  // Cursor pagination: newest first; `before` is the id of the last post already seen (ids only grow, so id order = feed order).
  const before = parseInt(c.req.query('before') ?? '')
  if (Number.isInteger(before) && before > 0) { where.push('p.id < ?'); params.push(before) }
  const limitQ = parseInt(c.req.query('limit') ?? '')
  const limit = Number.isInteger(limitQ) ? Math.min(Math.max(limitQ, 1), 50) : 20
  const sql = `${POST_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`
  const { results } = await c.env.DB.prepare(sql).bind(...params, limit + 1).all<any>()
  // We fetched one extra row only to learn whether another page exists; X-Next-Before is the cursor for it.
  const page = results.slice(0, limit)
  if (results.length > limit) c.header('X-Next-Before', String(page[page.length - 1].id))
  return c.json(page.map((r) => serializePost(r, me.id)))
})

// Cat of the week: the post from the last 7 days with the most reactions.
app.get('/api/featured', async (c) => {
  const me = c.get('user')
  const row = await c.env.DB.prepare(
    `SELECT * FROM (${POST_SELECT} WHERE p.created_at >= datetime('now', '-7 days'))
     WHERE total > 0 ORDER BY total DESC, created_at DESC, id DESC LIMIT 1`
  ).bind(me.id).first<any>()
  return c.json(row ? serializePost(row, me.id) : null)
})

app.post('/api/photos', async (c) => {
  const me = c.get('user')
  const form = await c.req.formData().catch(() => null)
  if (!form) return c.json({ error: 'Bad upload' }, 400)
  const files = form.getAll('photo').filter((f): f is File => typeof f !== 'string')
  if (!files.length) return c.json({ error: 'Please choose at least one photo' }, 400)
  if (files.length > MAX_IMAGES) return c.json({ error: `At most ${MAX_IMAGES} photos per post` }, 400)
  const catName = String(form.get('catName') ?? '').trim().slice(0, 40)
  if (!catName) return c.json({ error: "Please give the cat a name" }, 400)
  const kind = form.get('kind') === 'stray' ? 'stray' : 'pet'

  const buffers: ArrayBuffer[] = []
  for (const f of files) {
    if (f.type !== 'image/jpeg') return c.json({ error: 'Photos must be JPEG' }, 400)
    if (f.size > MAX_BYTES) return c.json({ error: 'Photo is too large' }, 400)
    const clean = stripJpegMetadata(await f.arrayBuffer())
    if (!clean) return c.json({ error: 'Photos must be valid JPEG files' }, 400)
    const buf = clean.buffer as ArrayBuffer
    const dim = jpegSize(buf)
    if (!dim || dim.w !== IMG_SIZE || dim.h !== IMG_SIZE) {
      return c.json({ error: `Photos must be exactly ${IMG_SIZE}×${IMG_SIZE}px` }, 400)
    }
    buffers.push(buf)
  }

  const keys = buffers.map(() => `${me.id}/${crypto.randomUUID()}`)
  try {
    // allSettled so no put is still in flight when we clean up after a failure.
    const puts = await Promise.allSettled(buffers.map((b, i) => c.env.PHOTOS.put(keys[i], b, { httpMetadata: { contentType: 'image/jpeg' } })))
    const failed = puts.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed) throw failed.reason
    // One D1 batch = one transaction: cat (existing cat keeps its kind), post, images all land or none do,
    // so a failure can never leave a hidden zero-photo cat behind. Keys are unique per upload, so the
    // post and its images are located by key instead of needing the new row ids up front.
    const catSql = 'SELECT id, kind FROM cats WHERE user_id = ? AND name = ?'
    const res = await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO cats (user_id, name, kind) VALUES (?, ?, ?) ON CONFLICT(user_id, name) DO NOTHING')
        .bind(me.id, catName, kind),
      c.env.DB.prepare(`INSERT INTO photos (user_id, cat_id, r2_key, content_type) SELECT ?, id, ?, ? FROM cats WHERE user_id = ? AND name = ?`)
        .bind(me.id, keys[0], 'image/jpeg', me.id, catName),
      ...keys.map((k, i) =>
        c.env.DB.prepare('INSERT INTO photo_images (photo_id, r2_key, content_type, position) SELECT id, ?, ?, ? FROM photos WHERE r2_key = ?')
          .bind(k, 'image/jpeg', i, keys[0])),
      c.env.DB.prepare(catSql).bind(me.id, catName),
    ])
    const photoId = res[1].meta.last_row_id as number
    const cat = (res[res.length - 1].results as { id: number; kind: string }[])[0]
    return c.json({ id: photoId, catId: cat.id, kind: cat.kind }, 201)
  } catch (e) {
    // D1 can throw after committing (timeout, dropped response). Only delete the R2 objects when the
    // post verifiably does not exist; if it does, the upload succeeded, so report success.
    let row: { id: number; cat_id: number; kind: string } | null
    try {
      row = await c.env.DB.prepare('SELECT p.id, p.cat_id, c.kind FROM photos p JOIN cats c ON c.id = p.cat_id WHERE p.r2_key = ?')
        .bind(keys[0]).first()
    } catch {
      throw e // cannot tell: keep the files (a stray orphan is better than a post without images)
    }
    if (row) return c.json({ id: row.id, catId: row.cat_id, kind: row.kind }, 201)
    await c.env.PHOTOS.delete(keys).catch(() => {})
    throw e
  }
})

app.get('/api/images/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key, content_type FROM photo_images WHERE id = ?')
    .bind(c.req.param('id')).first<{ r2_key: string; content_type: string }>()
  if (!row) return c.json({ error: 'Not found' }, 404)
  // no-cache + strong ETag: browsers may keep the file but must revalidate, and the row lookup above
  // means a deleted image 404s on revalidation instead of being served from a stale cache.
  const obj = await c.env.PHOTOS.get(row.r2_key, { onlyIf: c.req.raw.headers })
  if (!obj) return c.json({ error: 'Not found' }, 404)
  const headers = { 'Cache-Control': 'private, no-cache', ETag: obj.httpEtag, 'X-Content-Type-Options': 'nosniff' }
  if (!('body' in obj)) return new Response(null, { status: 304, headers })
  return new Response(obj.body, { headers: { ...headers, 'Content-Type': row.content_type } })
})

app.delete('/api/photos/:id', async (c) => {
  const me = c.get('user')
  const id = c.req.param('id')
  const post = await c.env.DB.prepare('SELECT cat_id FROM photos WHERE id = ? AND user_id = ?').bind(id, me.id).first<{ cat_id: number }>()
  if (!post) return c.json({ error: 'Not found or not yours' }, 404)
  const { results } = await c.env.DB.prepare('SELECT r2_key FROM photo_images WHERE photo_id = ?').bind(id).all<{ r2_key: string }>()
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM reactions WHERE photo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM photo_images WHERE photo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(id),
    // Remove the cat too once its last photo is gone.
    c.env.DB.prepare('DELETE FROM cats WHERE id = ? AND NOT EXISTS (SELECT 1 FROM photos WHERE cat_id = ?)').bind(post.cat_id, post.cat_id),
  ])
  await c.env.PHOTOS.delete(results.map((r) => r.r2_key))
  return c.json({ ok: true })
})

// ---------- reactions ----------
app.put('/api/photos/:id/reaction', async (c) => {
  const me = c.get('user')
  const body = await c.req.json().catch(() => null)
  const emoji = String(body?.emoji ?? '')
  if (!ALLOWED_EMOJI.includes(emoji)) return c.json({ error: 'Unknown reaction' }, 400)
  const exists = await c.env.DB.prepare('SELECT 1 FROM photos WHERE id = ?').bind(c.req.param('id')).first()
  if (!exists) return c.json({ error: 'Not found' }, 404)
  await c.env.DB.prepare(
    `INSERT INTO reactions (photo_id, user_id, emoji) VALUES (?, ?, ?)
     ON CONFLICT(photo_id, user_id) DO UPDATE SET emoji = excluded.emoji`
  ).bind(c.req.param('id'), me.id, emoji).run()
  return c.json({ ok: true })
})

app.delete('/api/photos/:id/reaction', async (c) => {
  await c.env.DB.prepare('DELETE FROM reactions WHERE photo_id = ? AND user_id = ?')
    .bind(c.req.param('id'), c.get('user').id).run()
  return c.json({ ok: true })
})

app.notFound((c) => c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.env.ASSETS.fetch(c.req.raw))

export default {
  fetch: app.fetch,
  // Daily cron (see wrangler.toml): drop expired sessions.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(pruneSessions(env.DB))
  },
}
