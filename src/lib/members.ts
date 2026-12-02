import { R2_LIST_LIMIT } from '../config'
import type { Env } from '../types'

// R2 keys are `${userId}/<uuid>`, so a prefix listing finds all of a member's photos. Idempotent and retryable.
async function purgeMemberPhotos(env: Env, userId: number) {
  let cursor: string | undefined
  do {
    const page = await env.PHOTOS.list({ prefix: `${userId}/`, cursor, limit: R2_LIST_LIMIT })
    if (page.objects.length) await env.PHOTOS.delete(page.objects.map((o) => o.key))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
}

// Remove a member completely. Photos go first: if R2 fails we throw and the account stays intact, so the
// member/admin can simply retry. Then the DB rows go in one atomic batch (children first), then R2 is purged
// once more to catch an upload that raced with the deletion (after the batch, new uploads fail the user FK).
export async function deleteMember(env: Env, userId: number) {
  await purgeMemberPhotos(env, userId)
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM reactions WHERE user_id = ? OR photo_id IN (SELECT id FROM photos WHERE user_id = ?)',
    ).bind(userId, userId),
    env.DB.prepare('DELETE FROM photo_images WHERE photo_id IN (SELECT id FROM photos WHERE user_id = ?)').bind(userId),
    env.DB.prepare('DELETE FROM photos WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM cats WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ])
  await purgeMemberPhotos(env, userId).catch((e) => console.error('race cleanup of R2 failed for user', userId, e))
}
