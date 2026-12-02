// SQL fragments and row -> JSON serializers shared by the cats and photos routes.
import { FEATURED_WINDOW } from '../config'
import type { CatRow, PostRow } from '../types'

// One feed post. Bind the viewer's user id for `my_reaction`.
export const POST_SELECT = `
  SELECT p.id, p.created_at, p.user_id, u.username, c.id AS cat_id, c.name AS cat_name, c.kind,
    (SELECT json_group_array(id) FROM (SELECT id FROM photo_images WHERE photo_id = p.id ORDER BY position)) AS images,
    (SELECT json_group_object(emoji, n) FROM (SELECT emoji, COUNT(*) AS n FROM reactions WHERE photo_id = p.id GROUP BY emoji)) AS reactions,
    (SELECT COUNT(*) FROM reactions WHERE photo_id = p.id) AS total,
    (SELECT emoji FROM reactions WHERE photo_id = p.id AND user_id = ?) AS my_reaction
  FROM photos p JOIN users u ON u.id = p.user_id JOIN cats c ON c.id = p.cat_id`

// Cat of the week: the best-reacted post inside the window (bind the viewer's user id).
export const FEATURED_SQL = `SELECT * FROM (${POST_SELECT} WHERE p.created_at >= datetime('now', '${FEATURED_WINDOW}'))
     WHERE total > 0 ORDER BY total DESC, created_at DESC, id DESC LIMIT 1`

export function serializePost(p: PostRow, meId: number) {
  return {
    id: p.id,
    createdAt: p.created_at,
    owner: p.username,
    mine: p.user_id === meId,
    cat: { id: p.cat_id, name: p.cat_name, kind: p.kind },
    images: JSON.parse(p.images) as number[],
    reactions: JSON.parse(p.reactions) as Record<string, number>,
    total: p.total,
    myReaction: p.my_reaction,
  }
}

// Cats that still have at least one photo, with their cover image.
export const CAT_SELECT = `
  SELECT * FROM (
    SELECT c.id, c.name, c.kind, c.user_id, u.username AS owner,
      (SELECT COUNT(*) FROM photos WHERE cat_id = c.id) AS photos,
      (SELECT MAX(created_at) FROM photos WHERE cat_id = c.id) AS last_at,
      (SELECT pi.id FROM photo_images pi JOIN photos p ON p.id = pi.photo_id WHERE p.cat_id = c.id
         ORDER BY p.created_at DESC, p.id DESC, pi.position LIMIT 1) AS cover
    FROM cats c JOIN users u ON u.id = c.user_id
  ) WHERE photos > 0`

export const serializeCat = (r: CatRow, meId: number) => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  owner: r.owner,
  mine: r.user_id === meId,
  photos: r.photos,
  cover: r.cover,
})
