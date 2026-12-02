// Named constants for the Worker. Values shared with the browser live in ../shared/constants.ts.

// ---- sessions ----
export const SESSION_COOKIE = 'session'
export const SESSION_DAYS = 30
export const SECONDS_PER_DAY = 86400
export const SESSION_TOKEN_BYTES = 32

// ---- passwords ----
export const PBKDF2_ITERATIONS = 100000
export const PBKDF2_HASH_BITS = 256
export const SALT_BYTES = 16
export const MIN_PASSWORD_LENGTH = 8
export const USERNAME_PATTERN = /^[A-Za-z0-9_]{2,20}$/
export const DEFAULT_MAX_USERS = 10

// ---- brute-force throttle ----
// After `limit` failures inside ATTEMPT_WINDOW_MS a key locks with doubling backoff:
// LOCK_BASE_S, 2x, 4x ... (at most 2^LOCK_MAX_DOUBLINGS x) capped at MAX_LOCK_S.
export const ATTEMPT_WINDOW_MS = 3600_000
export const MAX_LOCK_S = 900
export const LOCK_BASE_S = 30
export const LOCK_MAX_DOUBLINGS = 10
export const MAX_CLIENT_IP_LENGTH = 64
export const MAX_THROTTLE_USERNAME_LENGTH = 64
export const REGISTER_IP_LIMIT = 5
export const LOGIN_USER_LIMIT = 5
// Higher than the per-user limit: several friends may share one IP.
export const LOGIN_IP_LIMIT = 20

// ---- admin ----
export const ADMIN_TOKEN_MIN_LENGTH = 16

// ---- photos and feed ----
export const JPEG_MIME = 'image/jpeg'
export const MAX_BYTES = 1_500_000
export const R2_LIST_LIMIT = 1000
export const FEED_PAGE_DEFAULT = 20
export const FEED_PAGE_MAX = 50
export const FEATURED_WINDOW = '-7 days' // Cat of the week: posts newer than this (SQLite datetime modifier)
