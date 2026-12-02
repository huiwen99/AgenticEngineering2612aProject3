// Minimal in-memory fakes of the Cloudflare bindings (D1 over node:sqlite, R2 over a Map) for route tests.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'

const root = new URL('../', import.meta.url)

class Stmt {
  constructor(db, sql, params = []) { this.db = db; this.sql = sql; this.params = params }
  bind(...p) { return new Stmt(this.db, this.sql, p) }
  _run() {
    const st = this.db.prepare(this.sql)
    // D1 binds `?N` by index; node:sqlite handles both ?N and ? positionally from a plain array.
    if (/^\s*(SELECT|WITH)/i.test(this.sql)) {
      const results = st.all(...this.params)
      return { results, success: true, meta: { changes: 0, last_row_id: 0 } }
    }
    const r = st.run(...this.params)
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }
  }
  async run() { return this._run() }
  async all() { return this._run() }
  async first() { return this._run().results[0] ?? null }
}

export function makeDB() {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  for (const f of readdirSync(new URL('migrations/', root)).sort()) raw.exec(readFileSync(new URL('migrations/' + f, root), 'utf8'))
  return {
    raw,
    prepare: (sql) => new Stmt(raw, sql),
    async batch(stmts) {
      raw.exec('BEGIN')
      try { const out = stmts.map((s) => s._run()); raw.exec('COMMIT'); return out }
      catch (e) { raw.exec('ROLLBACK'); throw e }
    },
  }
}

export function makeR2() {
  const store = new Map()
  return {
    store,
    async put(key, value) { store.set(key, new Uint8Array(value instanceof ArrayBuffer ? value : value.buffer ?? value)) },
    async get(key, opts) {
      const v = store.get(key)
      if (!v) return null
      const httpEtag = `"etag-${key}"`
      const inm = opts?.onlyIf?.get?.('If-None-Match')
      if (inm === httpEtag) return { httpEtag }
      return { httpEtag, body: v }
    },
    async delete(keys) { for (const k of [].concat(keys)) store.delete(k) },
    async list({ prefix = '' } = {}) {
      return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }
    },
  }
}

export async function makeApp(over = {}) {
  const { default: worker } = await import('../src/index.ts')
  const env = {
    DB: makeDB(), PHOTOS: makeR2(), MAX_USERS: '10', INVITE_CODE: 'let-me-in',
    ASSETS: { fetch: async () => new Response('asset') },
    ...over,
  }
  const call = (path, init = {}, cookie = '') =>
    worker.fetch(new Request('http://x' + path, { ...init, headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) } }), env, {})
  const json = (method, path, body, cookie) =>
    call(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } }, cookie)
  const register = async (username, password = 'password123') => {
    const r = await json('POST', '/api/register', { username, password, invite: env.INVITE_CODE })
    return { res: r, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }
  }
  return { env, worker, call, json, register }
}

// Upload helper: multipart POST /api/photos.
export function upload(app, cookie, { files, catName = 'Tom', kind } ) {
  const fd = new FormData()
  for (const f of files) fd.append('photo', new File([f], 'p.jpg', { type: 'image/jpeg' }))
  if (catName !== undefined) fd.set('catName', catName)
  if (kind) fd.set('kind', kind)
  return app.call('/api/photos', { method: 'POST', body: fd }, cookie)
}
