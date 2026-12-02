// Auth smoke test: every route of the Worker requested while LOGGED OUT. Guards the per-router requireAuth wiring.
// Run against a local server:  npm run dev  (other terminal), then  npm run test:auth   (BASE_URL, default http://localhost:8787)
// Keep the table in sync with src/routes/* when adding a route. Needs Node >= 22 (global fetch); no dependencies.
// Note: the two public POSTs below count as one failed attempt each in the login/register throttle (limit 5 per hour).
const BASE = (process.env.BASE_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const J = { 'content-type': 'application/json' }

// [method, path, body, expected statuses]
const PROTECTED = [
  ['GET', '/api/me'],
  ['POST', '/api/logout-all'],
  ['POST', '/api/account/delete'],
  ['GET', '/api/config'],
  ['GET', '/api/members'],
  ['GET', '/api/cats'],
  ['GET', '/api/cats/1'],
  ['PATCH', '/api/cats/1'],
  ['GET', '/api/photos'],
  ['POST', '/api/photos'],
  ['DELETE', '/api/photos/1'],
  ['PUT', '/api/photos/1/reaction'],
  ['DELETE', '/api/photos/1/reaction'],
  ['GET', '/api/featured'],
  ['GET', '/api/images/1'],
  ['GET', '/api/does-not-exist'],
  ['GET', '/api/admin/members/x'], // unknown paths / non-DELETE admin: still behind the session
].map(([m, p]) => [m, p, undefined, [401]])

const PUBLIC = [
  ['POST', '/api/login', '{}', [401]], // wrong credentials (the login handler ran: not the session middleware)
  ['POST', '/api/register', '{}', [403, 500]], // wrong invite (500 only if INVITE_CODE is unset)
  ['POST', '/api/logout', undefined, [200]],
  ['DELETE', '/api/admin/members/nobody', undefined, [403, 404]], // no token: 404 when ADMIN_TOKEN unset, else 403
  ['GET', '/api/login', undefined, [404]],
  ['GET', '/api/register', undefined, [404]],
  ['GET', '/api/logout', undefined, [404]],
]

let fails = 0
for (const [method, path, body, want] of [...PROTECTED, ...PUBLIC]) {
  const res = await fetch(BASE + path, { method, headers: body ? J : {}, body })
  const text = await res.text()
  let good = want.includes(res.status)
  // a protected route must answer exactly the session error, not just any 401
  if (good && PROTECTED.some((r) => r[0] === method && r[1] === path)) good = text.includes('Not logged in')
  console.log(`${good ? 'PASS' : 'FAIL'} ${method} ${path} -> ${res.status} (want ${want.join('/')})`)
  if (!good) fails++
}
console.log(fails ? `FAILED (${fails})` : 'ALL PASSED')
process.exit(fails ? 1 : 0)
