import { Hono } from 'hono'
import { requireAuth } from '../auth'
import { CAT_NAME_MAX, EMOJI, EMOJI_LABEL, IMG_SIZE, MAX_IMAGES } from '../../shared/constants'
import type { AppEnv } from '../types'

// The values the page shares with the Worker (see shared/constants.ts). Nothing secret; the login screen does
// not need it, so it sits behind the session like the rest of the API.
export const config = new Hono<AppEnv>()
config.use('*', requireAuth)

config.get('/', (c) =>
  c.json({ emoji: EMOJI, emojiLabel: EMOJI_LABEL, imgSize: IMG_SIZE, maxImages: MAX_IMAGES, catNameMax: CAT_NAME_MAX }),
)
