import { Hono } from 'hono'
import { requireAuth } from '../auth'
import type { AppEnv } from '../types'

export const members = new Hono<AppEnv>()
members.use('*', requireAuth)

members.get('/', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT username FROM users ORDER BY username').all<{ username: string }>()
  return c.json(results.map((r) => r.username))
})
