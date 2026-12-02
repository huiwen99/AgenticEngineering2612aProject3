// Security smoke test against a running local server: CSRF (Origin / Sec-Fetch-Site), strict JSON bodies, security headers.
// Run:  npm run dev  (other terminal), then  npm run test:security   (BASE_URL, default http://localhost:8787)
// Needs Node >= 22 (global fetch, which lets scripts set Origin); no dependencies and no secrets: it only sends requests that
// are refused or answered 401 by the handlers, so it creates nothing. It makes 4 wrong-password logins (throttle limit is 5 per user, 20 per IP).
const BASE = (process.env.BASE_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const EVIL = 'http://evil.example'
const J = { 'content-type': 'application/json' }
let fails = 0
const check = (name, good, detail = '') => {
  console.log(`${good ? 'PASS' : 'FAIL'} ${name}${detail ? ' ' + detail : ''}`)
  if (!good) fails++
}
const call = async (method, path, { headers = {}, body } = {}) => {
  const res = await fetch(BASE + path, { method, headers, body })
  return { status: res.status, headers: res.headers, text: await res.text() }
}
const status = async (name, want, method, path, opts) => {
  const r = await call(method, path, opts)
  check(name, r.status === want, `-> ${r.status} (want ${want})`)
  return r
}
const wrong = (n) => JSON.stringify({ username: `nobody${n}`, password: 'x' })

// --- 415: JSON endpoints refuse anything but application/json (this is what a cross-site <form> can send)
await status('login, text/plain body -> 415', 415, 'POST', '/api/login', {
  headers: { 'content-type': 'text/plain' },
  body: '{"username":"a","password":"b","x":"="}\r\n',
})
await status('login, form body -> 415', 415, 'POST', '/api/login', {
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: 'username=a&password=b',
})
await status('register, no content type -> 415', 415, 'POST', '/api/register', { body: '{}' })
await status('login, JSON array -> 400', 400, 'POST', '/api/login', { headers: J, body: '[]' })
await status('login, malformed JSON -> 400', 400, 'POST', '/api/login', { headers: J, body: '{nope' })
await status('login, application/json; charset=utf-8 accepted -> 401', 401, 'POST', '/api/login', {
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: wrong(0),
})

// --- 403: cross-origin state-changing requests are refused, whatever the body
for (const [m, p] of [
  ['POST', '/api/login'],
  ['POST', '/api/register'],
  ['POST', '/api/logout'],
  ['POST', '/api/logout-all'],
  ['POST', '/api/account/delete'],
  ['PUT', '/api/photos/1/reaction'],
  ['DELETE', '/api/photos/1/reaction'],
  ['PATCH', '/api/cats/1'],
  ['DELETE', '/api/photos/1'],
  ['POST', '/api/photos'],
  ['DELETE', '/api/admin/members/x'],
]) {
  await status(`${m} ${p}, forged Origin -> 403`, 403, m, p, {
    headers: { ...J, Origin: EVIL },
    body: m === 'POST' || m === 'PUT' || m === 'PATCH' ? '{}' : undefined,
  })
}
await status('login, Origin null (sandboxed iframe) -> 403', 403, 'POST', '/api/login', {
  headers: { ...J, Origin: 'null' },
  body: wrong(1),
})
await status('login, Origin same host other port -> 403', 403, 'POST', '/api/login', {
  headers: { ...J, Origin: new URL(BASE).origin.replace(/:\d+$/, '') + ':1' },
  body: wrong(1),
})
await status('login, Sec-Fetch-Site: cross-site -> 403', 403, 'POST', '/api/login', {
  headers: { ...J, 'Sec-Fetch-Site': 'cross-site' },
  body: wrong(1),
})
await status('login, Sec-Fetch-Site: same-site -> 403', 403, 'POST', '/api/login', {
  headers: { ...J, 'Sec-Fetch-Site': 'same-site' },
  body: wrong(1),
})
await status('logout, text/plain from another origin -> 403', 403, 'POST', '/api/logout', {
  headers: { 'content-type': 'text/plain', Origin: EVIL, 'Sec-Fetch-Site': 'cross-site' },
  body: '{"x":"="}',
})

// --- allowed: same-origin browser requests, and clients that send neither header (curl, scripts)
const own = new URL(BASE).origin
await status('login, same Origin reaches the handler -> 401', 401, 'POST', '/api/login', {
  headers: { ...J, Origin: own, 'Sec-Fetch-Site': 'same-origin' },
  body: wrong(2),
})
await status('login, no Origin (curl) reaches the handler -> 401', 401, 'POST', '/api/login', {
  headers: J,
  body: wrong(3),
})
await status('login, Sec-Fetch-Site: none reaches the handler -> 401', 401, 'POST', '/api/login', {
  headers: { ...J, 'Sec-Fetch-Site': 'none' },
  body: wrong(4),
})
await status('logout, same Origin -> 200', 200, 'POST', '/api/logout', { headers: { Origin: own } })
await status('logout, no Origin -> 200', 200, 'POST', '/api/logout')
await status('logout-all, no Origin, logged out -> 401', 401, 'POST', '/api/logout-all')
{
  const r = await call('DELETE', '/api/admin/members/nobody')
  check('admin DELETE, no Origin, no token -> 403 or 404', [403, 404].includes(r.status), `-> ${r.status}`)
}
await status('GET with a foreign Origin is not blocked (read-only) -> 401', 401, 'GET', '/api/me', {
  headers: { Origin: EVIL },
})

// --- headers: page (served by _headers) and an /api response (Worker middleware)
const need = {
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=()',
}
for (const path of ['/', '/app.js', '/api/me', '/api/logout-all']) {
  const r = await call('GET', path)
  for (const [h, v] of Object.entries(need))
    check(`${path} has ${h}`, (r.headers.get(h) ?? '').includes(v), `(${r.headers.get(h)})`)
}
for (const path of ['/', '/app.js', '/app.css', '/theme-init.js']) {
  const csp = (await call('GET', path)).headers.get('content-security-policy') ?? ''
  check(
    `${path} CSP: frame-ancestors 'none', no unsafe-inline`,
    csp.includes("frame-ancestors 'none'") && csp.includes("default-src 'self'") && !csp.includes('unsafe-'),
    `(${csp.slice(0, 60)}...)`,
  )
}

console.log(fails ? `FAILED (${fails})` : 'ALL PASSED')
process.exit(fails ? 1 : 0)
