import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, upload } from './env.mjs'
import { makeJpeg } from '../scripts/jpeg-fixtures.mjs'

const jpg = () => makeJpeg()

test('auth: register, session, me, logout', async () => {
  const app = await makeApp()
  assert.equal((await app.call('/api/me')).status, 401)
  const { res, cookie } = await app.register('alice')
  assert.equal(res.status, 200)
  assert.equal((await (await app.call('/api/me', {}, cookie)).json()).username, 'alice')
  assert.equal((await app.json('POST', '/api/logout', undefined, cookie)).status, 200)
  assert.equal((await app.call('/api/me', {}, cookie)).status, 401)
})

test('register validation, duplicates and member cap', async () => {
  const app = await makeApp({ MAX_USERS: '2' })
  const bad = (b) => app.json('POST', '/api/register', { invite: 'let-me-in', password: 'password123', ...b })
  assert.equal((await bad({ username: 'a' })).status, 400)
  assert.equal((await bad({ username: 'has space' })).status, 400)
  assert.equal((await bad({ username: 'bob', password: 'short' })).status, 400)
  assert.equal((await bad({ username: 'bob', invite: 'nope' })).status, 403)
  assert.equal((await bad({ username: 'bob' })).status, 200)
  assert.equal((await bad({ username: 'BOB' })).status, 409)
  assert.equal((await bad({ username: 'carl' })).status, 200)
  assert.equal((await bad({ username: 'dave' })).status, 403)
  assert.equal((await app.call('/api/register', { method: 'POST', body: 'not json' })).status, 403)
})

test('register without INVITE_CODE configured is a 500', async () => {
  const app = await makeApp({ INVITE_CODE: '' })
  const r = await app.json('POST', '/api/register', { username: 'bob', password: 'password123', invite: '' })
  assert.equal(r.status, 500)
})

test('login: success, wrong password, unknown user, throttle', async () => {
  const app = await makeApp()
  await app.register('alice')
  const ok = await app.json('POST', '/api/login', { username: 'alice', password: 'password123' })
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('set-cookie'), /session=/)
  assert.equal((await app.json('POST', '/api/login', { username: 'nobody', password: 'x' })).status, 401)
  for (let i = 0; i < 5; i++) assert.equal((await app.json("POST", "/api/login", { username: "alice", password: "wrong" })).status, 401)
  const locked = await app.json('POST', '/api/login', { username: 'alice', password: 'password123' })
  assert.equal(locked.status, 429)
  assert.ok(Number(locked.headers.get('retry-after')) > 0)
})

test('register throttles repeated wrong invite codes', async () => {
  const app = await makeApp()
  for (let i = 0; i < 5; i++) await app.json('POST', '/api/register', { username: 'bob', password: 'password123', invite: 'bad' })
  const r = await app.json('POST', '/api/register', { username: 'bob', password: 'password123', invite: 'let-me-in' })
  assert.equal(r.status, 429)
})

test('logout-all and account deletion', async () => {
  const app = await makeApp()
  const { cookie } = await app.register('alice')
  const second = (await app.json('POST', '/api/login', { username: 'alice', password: 'password123' })).headers.get('set-cookie').split(';')[0]
  await upload(app, cookie, { files: [jpg()] })
  assert.equal((await app.json('POST', '/api/account/delete', { password: 'wrong' }, cookie)).status, 403)
  assert.equal((await app.json('POST', '/api/logout-all', undefined, second)).status, 200)
  assert.equal((await app.call('/api/me', {}, cookie)).status, 401)
  const again = (await app.json('POST', '/api/login', { username: 'alice', password: 'password123' })).headers.get('set-cookie').split(';')[0]
  assert.equal((await app.json('POST', '/api/account/delete', { password: 'password123' }, again)).status, 200)
  assert.equal(app.env.PHOTOS.store.size, 0)
  assert.equal(app.env.DB.raw.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
  assert.equal((await app.call('/api/me', {}, again)).status, 401)
})

test('admin removal of a member', async () => {
  const token = 'a'.repeat(20)
  const app = await makeApp({ ADMIN_TOKEN: token })
  const { cookie } = await app.register('alice')
  await upload(app, cookie, { files: [jpg()] })
  const del = (t, name = 'alice') => app.call(`/api/admin/members/${name}`, { method: 'DELETE', headers: t ? { Authorization: `Bearer ${t}` } : {} })
  assert.equal((await del(null)).status, 403)
  assert.equal((await del('b'.repeat(20))).status, 403)
  assert.equal((await del(token, 'ghost')).status, 404)
  assert.equal((await del(token)).status, 200)
  assert.equal(app.env.PHOTOS.store.size, 0)
  const off = await makeApp()
  assert.equal((await off.call('/api/admin/members/x', { method: 'DELETE' })).status, 404)
})

test('photos: upload, list, filters, pagination, images, delete', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const { cookie: b } = await app.register('bob')
  assert.equal((await upload(app, a, { files: [] })).status, 400)
  assert.equal((await upload(app, a, { files: [jpg()], catName: ' ' })).status, 400)
  assert.equal((await upload(app, a, { files: new Array(6).fill(jpg()) })).status, 400)
  assert.equal((await upload(app, a, { files: [makeJpeg({ w: 10, h: 10 })] })).status, 400)
  assert.equal((await upload(app, a, { files: [new Uint8Array([1, 2, 3, 4, 5])] })).status, 400)
  const bad = new FormData(); bad.append('photo', new File(['x'], 'x.png', { type: 'image/png' })); bad.set('catName', 'T')
  assert.equal((await app.call('/api/photos', { method: 'POST', body: bad }, a)).status, 400)
  assert.equal((await app.call('/api/photos', { method: 'POST', body: 'junk' }, a)).status, 400)

  const r1 = await upload(app, a, { files: [jpg(), jpg()], catName: 'Tom', kind: 'stray' })
  assert.equal(r1.status, 201)
  const p1 = await r1.json()
  assert.equal(p1.kind, 'stray')
  const r2 = await upload(app, a, { files: [jpg()], catName: 'tom', kind: 'pet' }) // same cat, keeps kind
  assert.equal((await r2.json()).kind, 'stray')
  await upload(app, b, { files: [jpg()], catName: 'Kit' })

  const all = await (await app.call('/api/photos', {}, a)).json()
  assert.equal(all.length, 3)
  assert.equal(all.find((p) => p.id === p1.id).images.length, 2)
  assert.equal((await (await app.call('/api/photos?kind=pet', {}, a)).json()).length, 1)
  assert.equal((await (await app.call('/api/photos?owner=bob', {}, a)).json()).length, 1)
  assert.equal((await (await app.call(`/api/photos?cat=${p1.catId}`, {}, a)).json()).length, 2)
  const page = await app.call('/api/photos?limit=2', {}, a)
  assert.equal((await page.json()).length, 2)
  const next = page.headers.get('x-next-before')
  assert.ok(next)
  const rest = await (await app.call(`/api/photos?limit=2&before=${next}`, {}, a)).json()
  assert.equal(rest.length, 1)

  const imgId = all.find((p) => p.id === p1.id).images[0]
  const img = await app.call(`/api/images/${imgId}`, {}, a)
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/jpeg')
  assert.equal((await app.call(`/api/images/${imgId}`, { headers: { 'If-None-Match': `"etag-${[...app.env.PHOTOS.store.keys()][0]}"` } }, a)).status, 304)
  assert.equal((await app.call('/api/images/9999', {}, a)).status, 404)

  assert.equal((await app.call(`/api/photos/${p1.id}`, { method: 'DELETE' }, b)).status, 404)
  assert.equal((await app.call(`/api/photos/${p1.id}`, { method: 'DELETE' }, a)).status, 200)
  assert.equal(app.env.PHOTOS.store.size, 2)
})

test('cats: list, get, rename, kind', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const { cookie: b } = await app.register('bob')
  const p = await (await upload(app, a, { files: [jpg()], catName: 'Tom', kind: 'stray' })).json()
  await upload(app, a, { files: [jpg()], catName: 'Mia' })
  const cats = await (await app.call('/api/cats', {}, a)).json()
  assert.equal(cats.length, 2)
  assert.equal(cats[0].mine, true)
  assert.equal((await (await app.call(`/api/cats/${p.catId}`, {}, b)).json()).mine, false)
  assert.equal((await app.call('/api/cats/999', {}, a)).status, 404)
  assert.equal((await app.json('PATCH', `/api/cats/${p.catId}`, { name: '' }, a)).status, 400)
  assert.equal((await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'Mia' }, a)).status, 409)
  assert.equal((await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'X' }, b)).status, 404)
  assert.equal((await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'Tommy', kind: 'stray' }, a)).status, 200)
  const got = await (await app.call(`/api/cats/${p.catId}`, {}, a)).json()
  assert.deepEqual([got.name, got.kind], ['Tommy', 'stray'])
  assert.equal((await app.json('GET', '/api/members', undefined, a).then((r) => r.json())).length, 2)
})

test('reactions and featured', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const { cookie: b } = await app.register('bob')
  assert.equal(await (await app.call('/api/featured', {}, a)).json(), null)
  const p = await (await upload(app, a, { files: [jpg()] })).json()
  assert.equal(await (await app.call('/api/featured', {}, a)).json(), null)
  assert.equal((await app.json('PUT', `/api/photos/${p.id}/reaction`, { emoji: 'x' }, a)).status, 400)
  assert.equal((await app.json('PUT', '/api/photos/999/reaction', { emoji: '❤️' }, a)).status, 404)
  assert.equal((await app.json('PUT', `/api/photos/${p.id}/reaction`, { emoji: '❤️' }, a)).status, 200)
  assert.equal((await app.json('PUT', `/api/photos/${p.id}/reaction`, { emoji: '😻' }, b)).status, 200)
  assert.equal((await app.json('PUT', `/api/photos/${p.id}/reaction`, { emoji: '🐾' }, b)).status, 200)
  const f = await (await app.call('/api/featured', {}, a)).json()
  assert.equal(f.total, 2)
  assert.equal(f.myReaction, '❤️')
  assert.deepEqual(f.reactions, { '❤️': 1, '🐾': 1 })
  assert.equal((await app.call(`/api/photos/${p.id}/reaction`, { method: 'DELETE' }, a)).status, 200)
  assert.equal((await (await app.call('/api/featured', {}, a)).json()).total, 1)
})

test('unknown routes: api JSON 404, others fall through to assets; cron prunes sessions', async () => {
  const app = await makeApp()
  assert.equal((await app.call('/nope')).status, 200)
  const { cookie } = await app.register('alice')
  assert.equal((await app.call('/api/nope', {}, cookie)).status, 404)
  app.env.DB.raw.exec("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'")
  await app.worker.scheduled({}, app.env, { waitUntil: (p) => p })
  assert.equal(app.env.DB.raw.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0)
})

test('renaming a cat without a kind keeps its kind', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const p = await (await upload(app, a, { files: [jpg()], catName: 'Tom', kind: 'stray' })).json()
  assert.equal((await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'Tommy' }, a)).status, 200)
  let cat = await (await app.call(`/api/cats/${p.catId}`, {}, a)).json()
  assert.deepEqual([cat.name, cat.kind], ['Tommy', 'stray'])
  await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'Tommy', kind: 'pet' }, a)
  cat = await (await app.call(`/api/cats/${p.catId}`, {}, a)).json()
  assert.equal(cat.kind, 'pet')
  await app.json('PATCH', `/api/cats/${p.catId}`, { name: 'Tommy', kind: 'bogus' }, a) // invalid kind is ignored
  cat = await (await app.call(`/api/cats/${p.catId}`, {}, a)).json()
  assert.equal(cat.kind, 'pet')
})

test('deleting a post still succeeds when R2 cleanup fails after the DB commit', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const p = await (await upload(app, a, { files: [jpg()] })).json()
  app.env.PHOTOS.delete = async () => { throw new Error('r2 down') }
  const errors = console.error
  console.error = () => {}
  try {
    assert.equal((await app.call(`/api/photos/${p.id}`, { method: 'DELETE' }, a)).status, 200)
  } finally { console.error = errors }
  assert.equal(app.env.DB.raw.prepare('SELECT COUNT(*) n FROM photos').get().n, 0)
  assert.equal((await app.call(`/api/photos/${p.id}`, { method: 'DELETE' }, a)).status, 404)
})

test('failed R2 upload leaves no objects or rows behind', async () => {
  const app = await makeApp()
  const { cookie: a } = await app.register('alice')
  const put = app.env.PHOTOS.put
  let n = 0
  app.env.PHOTOS.put = async (...x) => { if (++n === 2) throw new Error('r2'); return put(...x) }
  const errors = console.error
  console.error = () => {}
  try { assert.equal((await upload(app, a, { files: [jpg(), jpg()] })).status, 500) } finally { console.error = errors }
  assert.equal(app.env.PHOTOS.store.size, 0)
  assert.equal(app.env.DB.raw.prepare('SELECT COUNT(*) n FROM cats').get().n, 0)
})
