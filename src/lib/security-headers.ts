import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

// The non-CSP security headers also set for the static page by public/_headers (static assets bypass the Worker, so the
// same list lives there; keep the two in sync). Added only when a route has not set the header itself, so Cache-Control,
// ETag and the image's own X-Content-Type-Options are untouched, and 304 / error responses get them too.
const HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

export const securityHeaders = createMiddleware<AppEnv>(async (c, next) => {
  await next()
  for (const [name, value] of Object.entries(HEADERS)) if (!c.res.headers.has(name)) c.res.headers.set(name, value)
})
