import { PBKDF2_HASH_BITS, PBKDF2_ITERATIONS, SALT_BYTES } from '../config'

export const hex = (buf: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')

export const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)))

// Used when a username does not exist, so the hashing work (and timing) is the same as for a real member.
export const DUMMY_SALT = '00'.repeat(SALT_BYTES)

export async function hashPassword(password: string, saltHex: string) {
  const salt = Uint8Array.from({ length: saltHex.length / 2 }, (_, i) => parseInt(saltHex.slice(2 * i, 2 * i + 2), 16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS },
    key,
    PBKDF2_HASH_BITS,
  )
  return hex(bits)
}

export async function sha256(s: string) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}
