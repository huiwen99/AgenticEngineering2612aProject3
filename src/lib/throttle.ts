// ---------- brute-force throttle ----------
// Failed attempts are counted in D1 per key. After `limit` failures inside ATTEMPT_WINDOW_MS the key is
// locked with doubling backoff (30s, 60s, ... capped at 15 min). Locks are always temporary. The
// per-username key includes the client IP, so an outsider can only lock out their own IP, never a
// member who logs in from elsewhere. A per-IP key (higher limit) catches password spraying.
import { ATTEMPT_WINDOW_MS, LOCK_BASE_S, LOCK_MAX_DOUBLINGS, MAX_CLIENT_IP_LENGTH, MAX_LOCK_S } from '../config'
import type { Ctx, LockRow } from '../types'

export const clientIp = (c: Ctx) => (c.req.header('CF-Connecting-IP') ?? 'local').slice(0, MAX_CLIENT_IP_LENGTH)

// Seconds left on the longest lock among `keys` (0 when none is locked).
export async function lockedFor(c: Ctx, keys: string[]): Promise<number> {
  const row = await c.env.DB.prepare(
    `SELECT MAX(locked_until) AS until FROM login_attempts WHERE key IN (${keys.map(() => '?').join(',')})`,
  )
    .bind(...keys)
    .first<LockRow>()
  const left = (row?.until ?? 0) - Date.now()
  return left > 0 ? Math.ceil(left / 1000) : 0
}

// One atomic upsert: bumps the counter (restarting it after a quiet window) and sets locked_until.
export function failureStmt(c: Ctx, key: string, limit: number) {
  const nf = 'CASE WHEN updated_at < ?3 THEN 1 ELSE failures + 1 END'
  const lock = (n: string) =>
    `CASE WHEN ${n} >= ?4 THEN ?2 + MIN(${LOCK_BASE_S} * (1 << MIN(${n} - ?4, ${LOCK_MAX_DOUBLINGS})), ${MAX_LOCK_S}) * 1000 ELSE 0 END`
  const now = Date.now()
  return c.env.DB.prepare(
    `INSERT INTO login_attempts (key, failures, updated_at, locked_until) VALUES (?1, 1, ?2, ${lock('1')})
     ON CONFLICT(key) DO UPDATE SET failures = ${nf}, locked_until = ${lock(`(${nf})`)}, updated_at = ?2`,
  ).bind(key, now, now - ATTEMPT_WINDOW_MS, limit)
}

// Opportunistic prune so the table can't grow forever.
export const pruneStmt = (c: Ctx) =>
  c.env.DB.prepare('DELETE FROM login_attempts WHERE updated_at < ? AND locked_until < ?').bind(
    Date.now() - ATTEMPT_WINDOW_MS,
    Date.now(),
  )

export const tooMany = (c: Ctx, secs: number) => {
  c.header('Retry-After', String(secs))
  return c.json({ error: 'Too many attempts. Please try again later.' }, 429)
}
