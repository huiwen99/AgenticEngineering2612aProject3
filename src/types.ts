import type { Context } from 'hono'

export type Env = {
  DB: D1Database
  PHOTOS: R2Bucket
  ASSETS: Fetcher
  MAX_USERS: string
  INVITE_CODE: string
  ADMIN_TOKEN?: string
}
export type User = { id: number; username: string }
export type Vars = { user: User }
export type AppEnv = { Bindings: Env; Variables: Vars }
export type Ctx = Context<AppEnv>

export type Kind = 'pet' | 'stray'

// ---- D1 rows (shapes returned by the SELECTs in db/queries.ts and the routes) ----
export type LoginRow = { id: number; username: string; password_hash: string; salt: string }
export type CredentialRow = { password_hash: string; salt: string }
export type IdRow = { id: number }
export type LockRow = { until: number | null }
export type ImageRow = { r2_key: string; content_type: string }
export type PhotoKeyRow = { r2_key: string }
export type PostCatRow = { cat_id: number }
export type CatKindRow = { id: number; kind: Kind }
export type CreatedPostRow = { id: number; cat_id: number; kind: Kind }

export type PostRow = {
  id: number
  created_at: string
  user_id: number
  username: string
  cat_id: number
  cat_name: string
  kind: Kind
  images: string // JSON array of image ids
  reactions: string // JSON object emoji -> count
  total: number
  my_reaction: string | null
}
export type CatRow = {
  id: number
  name: string
  kind: Kind
  user_id: number
  owner: string
  photos: number
  last_at: string
  cover: number
}
