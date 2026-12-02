import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// CSRF guard for every state-changing /api request (POST/PUT/PATCH/DELETE, including the public login/register/logout).
// A browser tells us where a request came from, in two headers a web page cannot forge:
//  - Sec-Fetch-Site: only "same-origin" (our own page) or "none" (typed URL / bookmark) is accepted. "same-site" is refused on
//    purpose: it covers sibling subdomains and other ports on the same host, which are not our origin.
//  - Origin: must equal this request's own origin (scheme + host + port); the literal "null" is refused.
// A request with neither header is not from a browser's cross-site machinery (curl, scripts, the e2e suites, the token-
// authenticated admin DELETE), so it is allowed: it cannot ride on a victim's cookies. Behind a proxy the Worker still sees
// the browser's real Origin and Host, so the comparison holds on workers.dev and on custom domains.
export const sameOriginOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) return next()
  const site = c.req.header('Sec-Fetch-Site')
  const origin = c.req.header('Origin')
  if (
    (site && site !== 'same-origin' && site !== 'none') ||
    (origin !== undefined && origin !== new URL(c.req.url).origin)
  ) {
    return c.json({ error: 'Cross-site request blocked' }, 403)
  }
  return next()
})
