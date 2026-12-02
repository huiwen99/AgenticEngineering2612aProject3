import { Hono } from 'hono'
import { EMOJI } from '../../shared/constants'
import { field, readJson } from '../lib/http'
import type { AppEnv } from '../types'

// Mounted at /api/photos/:id/reaction inside the photos router, which already requires a session.
export const reactions = new Hono<AppEnv>()

reactions.put('/', async (c) => {
  const me = c.get('user')
  const body = await readJson(c)
  const emoji = field(body, 'emoji')
  if (!EMOJI.includes(emoji)) return c.json({ error: 'Unknown reaction' }, 400)
  const exists = await c.env.DB.prepare('SELECT 1 FROM photos WHERE id = ?').bind(c.req.param('id')).first()
  if (!exists) return c.json({ error: 'Not found' }, 404)
  await c.env.DB.prepare(
    `INSERT INTO reactions (photo_id, user_id, emoji) VALUES (?, ?, ?)
     ON CONFLICT(photo_id, user_id) DO UPDATE SET emoji = excluded.emoji`,
  )
    .bind(c.req.param('id'), me.id, emoji)
    .run()
  return c.json({ ok: true })
})

reactions.delete('/', async (c) => {
  await c.env.DB.prepare('DELETE FROM reactions WHERE photo_id = ? AND user_id = ?')
    .bind(c.req.param('id'), c.get('user').id)
    .run()
  return c.json({ ok: true })
})
