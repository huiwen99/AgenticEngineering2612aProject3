#!/usr/bin/env node
// ONE-OFF backfill (issue #3): rewrite R2 photo objects without metadata (EXIF/GPS, comments, XMP...).
// Photos uploaded by the old client were stored as the user's original files; new uploads are already clean.
//
//   node scripts/strip-legacy-metadata.mjs                 # DRY RUN against LOCAL wrangler state (default)
//   node scripts/strip-legacy-metadata.mjs --apply         # rewrite objects in LOCAL state
//   node scripts/strip-legacy-metadata.mjs --remote        # DRY RUN against production Cloudflare
//   node scripts/strip-legacy-metadata.mjs --remote --apply
//
// Per format (what it can and cannot do):
//   JPEG  Removes APP1-APP15 (EXIF/GPS, XMP, ICC, Adobe...), COM comments and trailing bytes after EOI. Pixels are not
//         re-encoded (lossless). If the original had an EXIF Orientation other than "upright", a minimal EXIF block holding
//         only that one tag is kept so the photo does not turn sideways (it contains no location or camera data).
//   PNG   Removes eXIf, tEXt, iTXt, zTXt, tIME and other ancillary chunks except tRNS/gAMA/cHRM/sRGB/sBIT/pHYs/acTL/fcTL/fdAT.
//   WebP  Removes EXIF and XMP chunks and clears their VP8X flags. (ICCP is also removed.)
//   GIF   Removes comment, plain-text and XMP application extensions. (GIF has no EXIF/GPS field anyway.)
//   Other (HEIC, TIFF...) cannot be handled safely here: reported as UNSUPPORTED and left untouched. Delete or re-upload them.
// Limits: it cannot recall copies already downloaded, or cached in browsers/CDNs (objects are served 'private, immutable'
// for a year). It does not change D1 rows. Re-running is safe (clean objects are reported as already clean).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const flag = (f) => args.includes(f)
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d)
const APPLY = flag('--apply'), REMOTE = flag('--remote')
const DB = opt('--db', 'cat-club-db'), BUCKET = opt('--bucket', 'cat-club-photos')
const where = REMOTE ? '--remote' : '--local'

const cat = (parts) => { const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length } return o }
const eq = (b, off, s) => [...s].every((ch, j) => b[off + j] === ch.charCodeAt(0))

export function stripJpeg(b) {
  const n = b.length
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const parts = [b.subarray(0, 2)]
  let i = 2
  while (i + 1 < n) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }
    if (m === 0xd9) { parts.push(b.subarray(i, i + 2)); return cat(parts) }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { parts.push(b.subarray(i, i + 2)); i += 2; continue }
    if (i + 4 > n) return null
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (end > n || end < i + 4) return null
    if (m < 0xe1 || (m > 0xef && m !== 0xfe)) parts.push(b.subarray(i, end))
    i = end
    if (m === 0xda) {
      const s = i
      while (i + 1 < n && !(b[i] === 0xff && b[i + 1] !== 0 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      if (i + 1 >= n) return null
      parts.push(b.subarray(s, i))
    }
  }
  return null
}

// Insert a minimal EXIF APP1 holding only the Orientation tag right after SOI/APP0.
function withOrientation(j, o) {
  const app1 = new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8,
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0])
  const at = j[2] === 0xff && j[3] === 0xe0 ? 4 + ((j[4] << 8) | j[5]) : 2
  return cat([j.subarray(0, at), app1, j.subarray(at)])
}

// EXIF orientation (1 = upright) of a JPEG, or 1 when absent.
function jpegOrientation(b) { try { return jpegOrientation1(b) } catch { return 1 } }
function jpegOrientation1(b) {
  let i = 2
  while (i + 4 < b.length && b[i] === 0xff) {
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3]
    if (m === 0xe1 && eq(b, i + 4, 'Exif\0\0')) {
      const t = i + 10, le = b[t] === 0x49
      const dv = new DataView(b.buffer, b.byteOffset)
      const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le)
      const ifd = t + u32(t + 4)
      for (let k = 0, c = u16(ifd); k < c; k++) if (u16(ifd + 2 + k * 12) === 0x0112) { const o = u16(ifd + 2 + k * 12 + 8); return o >= 2 && o <= 8 ? o : 1 }
      return 1
    }
    if (m === 0xda || m === 0xd9) break
    i += 2 + len
  }
  return 1
}

export function stripPng(b) {
  if (!eq(b, 1, 'PNG')) return null
  const keep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'pHYs', 'acTL', 'fcTL', 'fdAT'])
  const dv = new DataView(b.buffer, b.byteOffset, b.length)
  const parts = [b.subarray(0, 8)]
  for (let i = 8; i + 12 <= b.length;) {
    const end = i + 12 + dv.getUint32(i)
    if (end > b.length) return null
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    if (keep.has(type)) parts.push(b.subarray(i, end))
    i = end
    if (type === 'IEND') return cat(parts) // also drops trailing bytes
  }
  return null
}

export function stripWebp(b) {
  if (!eq(b, 0, 'RIFF') || !eq(b, 8, 'WEBP')) return null
  const dv = new DataView(b.buffer, b.byteOffset, b.length)
  const parts = [b.subarray(0, 12)]
  const limit = Math.min(b.length, 8 + dv.getUint32(4, true))
  for (let i = 12; i + 8 <= limit;) {
    const size = dv.getUint32(i + 4, true), end = i + 8 + size + (size & 1)
    if (end > b.length) return null
    const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    if (id === 'VP8X') { const c = b.slice(i, end); c[8] &= ~(0x20 | 0x08 | 0x04); parts.push(c) } // clear ICC, EXIF, XMP flags
    else if (id !== 'EXIF' && id !== 'XMP ' && id !== 'ICCP') parts.push(b.subarray(i, end))
    i = end
  }
  const out = cat(parts)
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  return out
}

export function stripGif(b) {
  if (!eq(b, 0, 'GIF8')) return null
  const n = b.length, parts = []
  const skipBlocks = (i) => { while (i < n && b[i] !== 0) i += b[i] + 1; return i + 1 }
  let i = 13
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1))
  parts.push(b.subarray(0, i))
  while (i < n) {
    const t = b[i]
    if (t === 0x3b) { parts.push(b.subarray(i, i + 1)); return cat(parts) }
    if (t === 0x21) {
      const label = b[i + 1], end = skipBlocks(i + 2)
      const xmp = label === 0xff && eq(b, i + 3, 'XMP DataXMP')
      if (label !== 0xfe && label !== 0x01 && !xmp) parts.push(b.subarray(i, end))
      i = end
    } else if (t === 0x2c) {
      let j = i + 10
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 7) + 1))
      const end = skipBlocks(j + 1)
      parts.push(b.subarray(i, end)); i = end
    } else return null
  }
  return null
}

function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return ['JPEG', stripJpeg]
  if (b[0] === 0x89 && eq(b, 1, 'PNG')) return ['PNG', stripPng]
  if (eq(b, 0, 'RIFF') && eq(b, 8, 'WEBP')) return ['WebP', stripWebp]
  if (eq(b, 0, 'GIF8')) return ['GIF', stripGif]
  return [null, null]
}

const wrangler = (a) => execFileSync('npx', ['wrangler', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} on ${REMOTE ? 'REMOTE (production)' : 'LOCAL'} state; db=${DB} bucket=${BUCKET}`)
  const rows = JSON.parse(wrangler(['d1', 'execute', DB, where, '--json', '--command',
    'SELECT id, r2_key, content_type FROM photo_images ORDER BY id']))[0].results
  const tmp = mkdtempSync(join(tmpdir(), 'strip-'))
  const tally = { clean: 0, stripped: 0, skipped: 0, unsupported: 0, failed: 0 }
  try {
    for (const r of rows) {
      const tag = `image ${r.id} (${r.r2_key}, ${r.content_type})`
      const f = join(tmp, 'obj')
      try {
        wrangler(['r2', 'object', 'get', `${BUCKET}/${r.r2_key}`, where, '--file', f])
      } catch { console.log(`MISSING  ${tag}: no R2 object`); tally.failed++; continue }
      const b = new Uint8Array(readFileSync(f))
      const [fmt, fn] = sniff(b)
      if (!fn) { console.log(`UNSUPPORTED ${tag}: not JPEG/PNG/WebP/GIF, left untouched`); tally.unsupported++; continue }
      const out = fn(b)
      if (!out) { console.log(`FAILED   ${tag}: could not parse ${fmt}, left untouched`); tally.failed++; continue }
      let res = out
      if (fmt === 'JPEG') { const o = jpegOrientation(b); if (o > 1) res = withOrientation(out, o) }
      if (res.length === b.length && res.every((v, k) => v === b[k])) { console.log(`clean    ${tag}`); tally.clean++; continue }
      console.log(`${APPLY ? 'STRIPPED' : 'would strip'} ${tag}: ${fmt} ${b.length} -> ${res.length} bytes`)
      if (APPLY) {
        writeFileSync(f, res)
        wrangler(['r2', 'object', 'put', `${BUCKET}/${r.r2_key}`, where, '--file', f, '--content-type', r.content_type])
      }
      tally.stripped++
    }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
  console.log(`done: ${JSON.stringify(tally)}${APPLY ? '' : '  (dry run: nothing was written; pass --apply)'}`)
}
