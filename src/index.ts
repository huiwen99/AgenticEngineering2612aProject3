// Composition root: wires the routers together and exports the Worker's `fetch` and `scheduled` handlers.
import { Hono } from 'hono'
import { pruneSessions, requireAuth } from './auth'
import { account } from './routes/account'
import { admin } from './routes/admin'
import { publicAuth, session } from './routes/auth'
import { cats } from './routes/cats'
import { config } from './routes/config'
import { images } from './routes/images'
import { members } from './routes/members'
import { featured, photos } from './routes/photos'
import { sameOriginOnly } from './lib/csrf'
import { securityHeaders } from './lib/security-headers'
import type { AppEnv, Env } from './types'

const app = new Hono<AppEnv>()

// Every /api response gets the security headers; every state-changing /api request must be same-origin (CSRF).
app.use('/api/*', securityHeaders, sameOriginOnly)

// Public: /api/register, /api/login, /api/logout (session), and the token-gated admin removal.
app.route('/api', publicAuth)
app.route('/api/admin', admin)

// Signed in: each router mounts requireAuth itself.
app.route('/api', session)
app.route('/api/account', account)
app.route('/api/config', config)
app.route('/api/members', members)
app.route('/api/cats', cats)
app.route('/api/photos', photos)
app.route('/api/featured', featured)
app.route('/api/images', images)

// Anything else under /api (unknown paths, other methods) still answers 401 when logged out, 404 when logged in.
app.all('/api/*', requireAuth)

app.notFound((c) => c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.env.ASSETS.fetch(c.req.raw))

export default {
  fetch: app.fetch,
  // Daily cron (see wrangler.toml): drop expired sessions.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(pruneSessions(env.DB))
  },
}
