import { Hono } from 'hono'
import { requireAuth } from '../auth'
import { CAT_NAME_MAX, IMG_SIZE, MAX_IMAGES } from '../../shared/constants'
import { FEED_PAGE_DEFAULT, FEED_PAGE_MAX, JPEG_MIME, MAX_BYTES } from '../config'
import { FEATURED_SQL, POST_SELECT, serializePost } from '../db/queries'
import { isKind, parseKind } from '../lib/http'
import { jpegSize, stripJpegMetadata } from '../lib/jpeg'
import { reactions } from './reactions'
import type { AppEnv, CatKindRow, CreatedPostRow, PhotoKeyRow, PostCatRow, PostRow } from '../types'

// ---------- /api/photos (posts) ----------
export const photos = new Hono<AppEnv>()
photos.use('*', requireAuth)

photos.get('/', async (c) => {
  const me = c.get('user')
  const where: string[] = []
  const params: unknown[] = [me.id]
  const kind = c.req.query('kind')
  if (isKind(kind)) {
    where.push('c.kind = ?')
    params.push(kind)
  }
  const owner = c.req.query('owner')
  if (owner) {
    where.push('u.username = ?')
    params.push(owner)
  }
  const cat = parseInt(c.req.query('cat') ?? '')
  if (Number.isInteger(cat)) {
    where.push('c.id = ?')
    params.push(cat)
  }
  // Cursor pagination: newest first; `before` is the id of the last post already seen (ids only grow, so id order = feed order).
  const before = parseInt(c.req.query('before') ?? '')
  if (Number.isInteger(before) && before > 0) {
    where.push('p.id < ?')
    params.push(before)
  }
  const limitQ = parseInt(c.req.query('limit') ?? '')
  const limit = Number.isInteger(limitQ) ? Math.min(Math.max(limitQ, 1), FEED_PAGE_MAX) : FEED_PAGE_DEFAULT
  const sql = `${POST_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id DESC LIMIT ?`
  const { results } = await c.env.DB.prepare(sql)
    .bind(...params, limit + 1)
    .all<PostRow>()
  // We fetched one extra row only to learn whether another page exists; X-Next-Before is the cursor for it.
  const page = results.slice(0, limit)
  if (results.length > limit) c.header('X-Next-Before', String(page[page.length - 1].id))
  return c.json(page.map((r) => serializePost(r, me.id)))
})

photos.post('/', async (c) => {
  const me = c.get('user')
  const form = await c.req.formData().catch(() => null)
  if (!form) return c.json({ error: 'Bad upload' }, 400)
  const files = form.getAll('photo').filter((f): f is File => typeof f !== 'string')
  if (!files.length) return c.json({ error: 'Please choose at least one photo' }, 400)
  if (files.length > MAX_IMAGES) return c.json({ error: `At most ${MAX_IMAGES} photos per post` }, 400)
  const rawCatName = form.get('catName')
  const catName = (typeof rawCatName === 'string' ? rawCatName : '').trim().slice(0, CAT_NAME_MAX)
  if (!catName) return c.json({ error: 'Please give the cat a name' }, 400)
  const kind = parseKind(form.get('kind'))

  const buffers: ArrayBuffer[] = []
  for (const f of files) {
    if (f.type !== JPEG_MIME) return c.json({ error: 'Photos must be JPEG' }, 400)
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
    const puts = await Promise.allSettled(
      buffers.map((b, i) => c.env.PHOTOS.put(keys[i], b, { httpMetadata: { contentType: JPEG_MIME } })),
    )
    const failed = puts.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed) throw failed.reason
    // One D1 batch = one transaction: cat (existing cat keeps its kind), post, images all land or none do,
    // so a failure can never leave a hidden zero-photo cat behind. Keys are unique per upload, so the
    // post and its images are located by key instead of needing the new row ids up front.
    const catSql = 'SELECT id, kind FROM cats WHERE user_id = ? AND name = ?'
    const res = await c.env.DB.batch([
      c.env.DB.prepare(
        'INSERT INTO cats (user_id, name, kind) VALUES (?, ?, ?) ON CONFLICT(user_id, name) DO NOTHING',
      ).bind(me.id, catName, kind),
      c.env.DB.prepare(
        `INSERT INTO photos (user_id, cat_id, r2_key, content_type) SELECT ?, id, ?, ? FROM cats WHERE user_id = ? AND name = ?`,
      ).bind(me.id, keys[0], JPEG_MIME, me.id, catName),
      ...keys.map((k, i) =>
        c.env.DB.prepare(
          'INSERT INTO photo_images (photo_id, r2_key, content_type, position) SELECT id, ?, ?, ? FROM photos WHERE r2_key = ?',
        ).bind(k, JPEG_MIME, i, keys[0]),
      ),
      c.env.DB.prepare(catSql).bind(me.id, catName),
    ])
    const photoId = res[1].meta.last_row_id
    const cat = (res[res.length - 1].results as CatKindRow[])[0]
    return c.json({ id: photoId, catId: cat.id, kind: cat.kind }, 201)
  } catch (e) {
    // D1 can throw after committing (timeout, dropped response). Only delete the R2 objects when the
    // post verifiably does not exist; if it does, the upload succeeded, so report success.
    let row: CreatedPostRow | null
    try {
      row = await c.env.DB.prepare(
        'SELECT p.id, p.cat_id, c.kind FROM photos p JOIN cats c ON c.id = p.cat_id WHERE p.r2_key = ?',
      )
        .bind(keys[0])
        .first<CreatedPostRow>()
    } catch {
      throw e // cannot tell: keep the files (a stray orphan is better than a post without images)
    }
    if (row) return c.json({ id: row.id, catId: row.cat_id, kind: row.kind }, 201)
    await c.env.PHOTOS.delete(keys).catch(() => {})
    throw e
  }
})

photos.delete('/:id', async (c) => {
  const me = c.get('user')
  const id = c.req.param('id')
  const post = await c.env.DB.prepare('SELECT cat_id FROM photos WHERE id = ? AND user_id = ?')
    .bind(id, me.id)
    .first<PostCatRow>()
  if (!post) return c.json({ error: 'Not found or not yours' }, 404)
  const { results } = await c.env.DB.prepare('SELECT r2_key FROM photo_images WHERE photo_id = ?')
    .bind(id)
    .all<PhotoKeyRow>()
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM reactions WHERE photo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM photo_images WHERE photo_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM photos WHERE id = ?').bind(id),
    // Remove the cat too once its last photo is gone.
    c.env.DB.prepare('DELETE FROM cats WHERE id = ? AND NOT EXISTS (SELECT 1 FROM photos WHERE cat_id = ?)').bind(
      post.cat_id,
      post.cat_id,
    ),
  ])
  await c.env.PHOTOS.delete(results.map((r) => r.r2_key))
  return c.json({ ok: true })
})

photos.route('/:id/reaction', reactions)

// ---------- /api/featured ----------
export const featured = new Hono<AppEnv>()
featured.use('*', requireAuth)

// Cat of the week: the post from the last 7 days with the most reactions.
featured.get('/', async (c) => {
  const me = c.get('user')
  const row = await c.env.DB.prepare(FEATURED_SQL).bind(me.id).first<PostRow>()
  return c.json(row ? serializePost(row, me.id) : null)
})
