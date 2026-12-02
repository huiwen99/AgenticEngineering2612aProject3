// Unit tests for the pure JPEG stripper (src/lib/jpeg.ts). Run: npm run test:jpeg   (no dependencies; Node >= 22.18)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripJpegMetadata, jpegSize } from '../src/lib/jpeg.ts'
import { makeJpeg, SECRETS, has } from './jpeg-fixtures.mjs'

for (const kind of ['baseline', 'progressive', 'restart']) {
  test(`${kind}: metadata and trailing bytes removed, image data and APP14 untouched`, () => {
    const dirty = makeJpeg({ kind, leaks: true }),
      clean = makeJpeg({ kind })
    for (const s of SECRETS) assert.ok(has(dirty, s), `fixture has ${s}`)
    const out = stripJpegMetadata(dirty)
    assert.ok(out)
    for (const s of SECRETS) assert.ok(!has(out, s), `${s} must be gone`)
    assert.deepEqual([...out], [...clean], 'identical to the same file without metadata')
    assert.deepEqual(jpegSize(out), { w: 1080, h: 1080 })
    assert.ok(has(out, 'Adobe'), 'APP14 kept')
    assert.deepEqual([...out.subarray(-2)], [0xff, 0xd9])
  })
  test(`${kind}: idempotent, clean input returned unchanged`, () => {
    const clean = makeJpeg({ kind })
    assert.deepEqual([...stripJpegMetadata(clean)], [...clean])
  })
}

test('0xFF00 stuffing and RSTn inside scan data are not mistaken for markers', () => {
  const out = stripJpegMetadata(makeJpeg({ kind: 'restart', leaks: true }))
  const hex = Buffer.from(out).toString('hex')
  assert.ok(hex.includes('12ff0034ffd0ff00ff00'), 'stuffed bytes and RST0 preserved')
  assert.ok(hex.includes('ffd1'), 'RST1 preserved')
})

test('malformed input is rejected', () => {
  assert.equal(stripJpegMetadata(new Uint8Array([1, 2, 3, 4, 5])), null)
  const good = makeJpeg({ leaks: true })
  assert.equal(stripJpegMetadata(good.subarray(0, 60)), null, 'truncated')
  assert.equal(
    stripJpegMetadata(good.subarray(0, good.length - 14)) !== null,
    true,
    'only trailing bytes cut: still ends at EOI',
  )
})
