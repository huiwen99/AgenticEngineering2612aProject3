import { Hono } from 'hono'
import { clearSessionCookie, requireAuth } from '../auth'
import { DUMMY_SALT, hashPassword, timingSafeEqual } from '../lib/crypto'
import { field, readJson } from '../lib/http'
import { deleteMember } from '../lib/members'
import type { AppEnv, CredentialRow } from '../types'

export const account = new Hono<AppEnv>()
account.use('*', requireAuth)

// Leave the group: needs the current password; frees the seat.
account.post('/delete', async (c) => {
  const me = c.get('user')
  const body = await readJson(c)
  const row = await c.env.DB.prepare('SELECT password_hash, salt FROM users WHERE id = ?')
    .bind(me.id)
    .first<CredentialRow>()
  const hash = await hashPassword(field(body, 'password'), row?.salt ?? DUMMY_SALT)
  if (!row || !timingSafeEqual(hash, row.password_hash)) return c.json({ error: 'Wrong password' }, 403)
  await deleteMember(c.env, me.id)
  clearSessionCookie(c)
  return c.json({ ok: true })
})
