// Safety tests for the backfill loop with an in-memory R2 (no wrangler, nothing remote). Run: npm run test:jpeg
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runBackfill } from './strip-legacy-metadata.mjs'
import { stripJpegMetadata } from '../src/lib/jpeg.ts'
import { makeJpeg, SECRETS, has } from './jpeg-fixtures.mjs'

const fakeIo = (objects) => {
  const store = new Map(Object.entries(objects)),
    puts = []
  return {
    store,
    puts,
    list: () => [...store.keys()].map((k, i) => ({ id: i + 1, r2_key: k, content_type: 'image/jpeg' })),
    get: (k) => {
      if (!store.has(k)) throw new Error('missing')
      return store.get(k)
    },
    put: (k, b) => {
      puts.push(k)
      store.set(k, b)
    },
  }
}
const quiet = () => {}

test('good object is backed up, then rewritten without metadata; second run resumes', () => {
  const dirty = makeJpeg({ leaks: true }),
    dir = join(mkdtempSync(join(tmpdir(), 'bf-')), 'backup')
  const io = fakeIo({ 'u/good': dirty })
  const t = runBackfill({ io, apply: true, backupDir: dir, log: quiet })
  assert.equal(t.stripped, 1)
  assert.deepEqual([...readFileSync(join(dir, 'u/good'))], [...dirty], 'original backed up byte for byte')
  for (const s of SECRETS) assert.ok(!has(io.store.get('u/good'), s))
  const log = readFileSync(join(dir, 'results.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  assert.equal(log[0].action, 'stripped')
  assert.equal(log[0].before, dirty.length)
  assert.ok(log[0].after < log[0].before)
  assert.equal(runBackfill({ io, apply: true, backupDir: dir, log: quiet }).resumed, 1)
  assert.equal(io.puts.length, 1, 'no second write')
})

test('corrupt object is left untouched (not overwritten)', () => {
  const corrupt = makeJpeg({ leaks: true }).subarray(0, 70) // truncated, no EOI
  const dir = join(mkdtempSync(join(tmpdir(), 'bf-')), 'backup')
  const io = fakeIo({ 'u/corrupt': corrupt })
  const t = runBackfill({ io, apply: true, backupDir: dir, log: quiet })
  assert.equal(t.failed, 1)
  assert.equal(io.puts.length, 0)
  assert.deepEqual([...io.store.get('u/corrupt')], [...corrupt])
})

test('a broken stripper result is caught by validation: object untouched', () => {
  const dirty = makeJpeg({ leaks: true }),
    dir = join(mkdtempSync(join(tmpdir(), 'bf-')), 'backup')
  const brokenFns = {
    'drops image data': (b) => stripJpegMetadata(b).subarray(0, 60),
    'changes dimensions': (b) => {
      const o = stripJpegMetadata(b).slice()
      const i = o.indexOf(0xc0)
      o[i + 6] ^= 1
      return o
    },
    'not idempotent (eats a scan byte each pass)': (b) => {
      const o = stripJpegMetadata(b)
      return new Uint8Array([...o.subarray(0, o.length - 4), ...o.subarray(o.length - 2)])
    },
  }
  for (const [name, bad] of Object.entries(brokenFns)) {
    const io = fakeIo({ 'u/x': dirty })
    const t = runBackfill({ io, apply: true, backupDir: dir + name.length, sniffFn: () => ['JPEG', bad], log: quiet })
    assert.equal(t.failed, 1, name)
    assert.equal(io.puts.length, 0, name)
    assert.deepEqual([...io.store.get('u/x')], [...dirty], name)
  }
})

test('refuses --apply when the backup folder cannot be created', () => {
  // A path below a regular file always fails (ENOTDIR); a fixed path under /proc hung mkdir on the GitHub runner.
  const file = join(mkdtempSync(join(tmpdir(), 'bf-')), 'not-a-dir')
  writeFileSync(file, '')
  assert.throws(
    () => runBackfill({ io: fakeIo({}), apply: true, backupDir: join(file, 'backup'), log: quiet }),
    /refusing to --apply/,
  )
})

test('dry run writes nothing, not even a backup folder', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'bf-')), 'backup'),
    io = fakeIo({ 'u/a': makeJpeg({ leaks: true }) })
  const t = runBackfill({ io, apply: false, backupDir: dir, log: quiet })
  assert.equal(t.stripped, 1)
  assert.equal(io.puts.length, 0)
  assert.ok(!existsSync(dir))
})
