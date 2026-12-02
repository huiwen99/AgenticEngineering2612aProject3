import { Hono } from 'hono'
import { ADMIN_TOKEN_MIN_LENGTH } from '../config'
import { sha256, timingSafeEqual } from '../lib/crypto'
import { deleteMember } from '../lib/members'
import type { AppEnv, IdRow } from '../types'

// Admin removal of a member. Not session based: gated by the ADMIN_TOKEN secret (disabled when unset).
// It deliberately does not mount requireAuth. Only the exact DELETE below is public; any other method or
// path under /api/admin falls through to the /api/* session check in index.ts.
// usage: curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" https://<host>/api/admin/members/<username>
export const admin = new Hono<AppEnv>()

admin.delete('/members/:username', async (c) => {
  const expected = c.env.ADMIN_TOKEN
  if (!expected || expected.length < ADMIN_TOKEN_MIN_LENGTH) return c.json({ error: 'Not found' }, 404)
  const given = (c.req.header('Authorization') ?? '').replace(/^Bearer /, '')
  if (!timingSafeEqual(await sha256(given), await sha256(expected))) return c.json({ error: 'Forbidden' }, 403)
  const row = await c.env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(c.req.param('username'))
    .first<IdRow>()
  if (!row) return c.json({ error: 'No such member' }, 404)
  await deleteMember(c.env, row.id)
  console.log(`AUDIT admin removed member id=${row.id} username=${c.req.param('username')}`)
  return c.json({ ok: true })
})
