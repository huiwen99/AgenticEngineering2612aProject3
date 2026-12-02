import { Hono } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'

type Env = {
  DB: D1Database
  PHOTOS: R2Bucket
  ASSETS: Fetcher
  MAX_USERS: string
  INVITE_CODE: string
}
type User = { id: number; username: string }
type Vars = { user: User }

const app = new Hono<{ Bindings: Env; Variables: Vars }>()

const ALLOWED_EMOJI = ['❤️', '😻', '😹', '🐾', '😿']
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
const MAX_BYTES = 8 * 1024 * 1024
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

// ---------- auth ----------
app.post('/api/register', async (c) => {
  const body = await c.req.json().catch(() => null)
  const username = String(body?.username ?? '').trim()
  const password = String(body?.password ?? '')
  const invite = String(body?.invite ?? '')
  if (!c.env.INVITE_CODE || !timingSafeEqual(invite, c.env.INVITE_CODE)) return c.json({ error: 'Wrong invite code' }, 403)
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
  const row = await c.env.DB.prepare('SELECT id, username, password_hash, salt FROM users WHERE username = ?')
    .bind(username).first<{ id: number; username: string; password_hash: string; salt: string }>()
  // Always do the hash work so timing doesn't reveal whether a username exists.
  const hash = await hashPassword(password, row?.salt ?? '00'.repeat(16))
  if (!row || !timingSafeEqual(hash, row.password_hash)) return c.json({ error: 'Wrong username or password' }, 401)
  await startSession(c, row.id)
  return c.json({ id: row.id, username: row.username })
})

app.post('/api/logout', async (c) => {
  const token = getCookie(c, 'session')
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run()
  deleteCookie(c, 'session', { path: '/' })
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

// ---------- photos ----------
app.get('/api/photos', async (c) => {
  const me = c.get('user')
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.cat_name, p.kind, p.created_at, p.user_id, u.username,
            (SELECT emoji FROM reactions WHERE photo_id = p.id AND user_id = ?) AS my_reaction
     FROM photos p JOIN users u ON u.id = p.user_id
     ORDER BY p.created_at DESC, p.id DESC LIMIT 200`
  ).bind(me.id).all<any>()
  const { results: counts } = await c.env.DB.prepare(
    'SELECT photo_id, emoji, COUNT(*) AS n FROM reactions GROUP BY photo_id, emoji'
  ).all<any>()
  const byPhoto = new Map<number, Record<string, number>>()
  for (const r of counts) {
    if (!byPhoto.has(r.photo_id)) byPhoto.set(r.photo_id, {})
    byPhoto.get(r.photo_id)![r.emoji] = r.n
  }
  return c.json(results.map((p) => ({
    id: p.id, catName: p.cat_name, kind: p.kind, createdAt: p.created_at,
    owner: p.username, mine: p.user_id === me.id,
    reactions: byPhoto.get(p.id) ?? {}, myReaction: p.my_reaction,
  })))
})

app.post('/api/photos', async (c) => {
  const me = c.get('user')
  const form = await c.req.formData().catch(() => null)
  const file = form?.get('photo')
  if (!(file instanceof File)) return c.json({ error: 'Please choose a photo' }, 400)
  if (!ALLOWED_TYPES.includes(file.type)) return c.json({ error: 'Only JPEG, PNG, WebP or GIF photos' }, 400)
  if (file.size > MAX_BYTES) return c.json({ error: 'Photo is too large (max 8 MB)' }, 400)
  const catName = String(form!.get('catName') ?? '').trim().slice(0, 40)
  const kind = form!.get('kind') === 'stray' ? 'stray' : 'pet'
  const key = `${me.id}/${crypto.randomUUID()}`
  await c.env.PHOTOS.put(key, file.stream(), { httpMetadata: { contentType: file.type } })
  const res = await c.env.DB.prepare(
    'INSERT INTO photos (user_id, r2_key, content_type, cat_name, kind) VALUES (?, ?, ?, ?, ?)'
  ).bind(me.id, key, file.type, catName, kind).run()
  return c.json({ id: res.meta.last_row_id }, 201)
})

app.get('/api/photos/:id/image', async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key, content_type FROM photos WHERE id = ?')
    .bind(c.req.param('id')).first<{ r2_key: string; content_type: string }>()
  if (!row) return c.json({ error: 'Not found' }, 404)
  const obj = await c.env.PHOTOS.get(row.r2_key)
  if (!obj) return c.json({ error: 'Not found' }, 404)
  return new Response(obj.body, {
    headers: { 'Content-Type': row.content_type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  })
})

app.patch('/api/photos/:id', async (c) => {
  const me = c.get('user')
  const body = await c.req.json().catch(() => null)
  const catName = String(body?.catName ?? '').trim().slice(0, 40)
  const kind = body?.kind === 'stray' ? 'stray' : 'pet'
  const res = await c.env.DB.prepare('UPDATE photos SET cat_name = ?, kind = ? WHERE id = ? AND user_id = ?')
    .bind(catName, kind, c.req.param('id'), me.id).run()
  if (!res.meta.changes) return c.json({ error: 'Not found or not yours' }, 404)
  return c.json({ ok: true })
})

app.delete('/api/photos/:id', async (c) => {
  const me = c.get('user')
  const row = await c.env.DB.prepare('SELECT r2_key FROM photos WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), me.id).first<{ r2_key: string }>()
  if (!row) return c.json({ error: 'Not found or not yours' }, 404)
  await c.env.DB.prepare('DELETE FROM reactions WHERE photo_id = ?').bind(c.req.param('id')).run()
  await c.env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(c.req.param('id')).run()
  await c.env.PHOTOS.delete(row.r2_key)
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

export default app
