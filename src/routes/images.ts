import { Hono } from 'hono'
import { requireAuth } from '../auth'
import type { AppEnv, ImageRow } from '../types'

export const images = new Hono<AppEnv>()
images.use('*', requireAuth)

images.get('/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key, content_type FROM photo_images WHERE id = ?')
    .bind(c.req.param('id'))
    .first<ImageRow>()
  if (!row) return c.json({ error: 'Not found' }, 404)
  // no-cache + strong ETag: browsers may keep the file but must revalidate, and the row lookup above
  // means a deleted image 404s on revalidation instead of being served from a stale cache.
  const obj = await c.env.PHOTOS.get(row.r2_key, { onlyIf: c.req.raw.headers })
  if (!obj) return c.json({ error: 'Not found' }, 404)
  const headers = { 'Cache-Control': 'private, no-cache', ETag: obj.httpEtag, 'X-Content-Type-Options': 'nosniff' }
  if (!('body' in obj)) return new Response(null, { status: 304, headers })
  return new Response(obj.body, { headers: { ...headers, 'Content-Type': row.content_type } })
})
