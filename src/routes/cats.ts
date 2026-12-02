import { Hono } from 'hono'
import { requireAuth } from '../auth'
import { CAT_NAME_MAX } from '../../shared/constants'
import { CAT_SELECT, serializeCat } from '../db/queries'
import { field, isUniqueViolation, parseKind, readJson } from '../lib/http'
import type { AppEnv, CatRow } from '../types'

export const cats = new Hono<AppEnv>()
cats.use('*', requireAuth)

cats.get('/', async (c) => {
  const me = c.get('user')
  const { results } = await c.env.DB.prepare(`${CAT_SELECT} ORDER BY last_at DESC`).all<CatRow>()
  return c.json(results.map((r) => serializeCat(r, me.id)))
})

cats.get('/:id', async (c) => {
  const row = await c.env.DB.prepare(`${CAT_SELECT} AND id = ?`).bind(c.req.param('id')).first<CatRow>()
  if (!row) return c.json({ error: 'Cat not found' }, 404)
  return c.json(serializeCat(row, c.get('user').id))
})

cats.patch('/:id', async (c) => {
  const me = c.get('user')
  const body = await readJson(c)
  const name = field(body, 'name').trim().slice(0, CAT_NAME_MAX)
  const kind = parseKind(body?.kind)
  if (!name) return c.json({ error: 'Please give the cat a name' }, 400)
  try {
    const res = await c.env.DB.prepare('UPDATE cats SET name = ?, kind = ? WHERE id = ? AND user_id = ?')
      .bind(name, kind, c.req.param('id'), me.id)
      .run()
    if (!res.meta.changes) return c.json({ error: 'Not found or not yours' }, 404)
    return c.json({ ok: true })
  } catch (e) {
    if (isUniqueViolation(e)) return c.json({ error: 'You already have a cat with that name' }, 409)
    throw e
  }
})
