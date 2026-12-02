#!/usr/bin/env node
// ONE-OFF backfill (issue #3): rewrite R2 photo objects without metadata (EXIF/GPS, comments, XMP...).
// Photos uploaded by the old client were stored as the user's original files; new uploads are already clean.
//
//   node scripts/strip-legacy-metadata.mjs                 # DRY RUN against LOCAL wrangler state (default)
//   node scripts/strip-legacy-metadata.mjs --apply         # rewrite objects in LOCAL state
//   node scripts/strip-legacy-metadata.mjs --remote        # DRY RUN against production Cloudflare
//   node scripts/strip-legacy-metadata.mjs --remote --apply
//   Options: --backup-dir DIR  (default ./photo-backup-<timestamp>; pass an existing one to RESUME a half-finished run)
//            --db NAME --bucket NAME
//
// Safety (applies with --apply): before any object is overwritten its ORIGINAL is saved under the backup folder, which is
// created first (no folder, no --apply). The stripped result is then validated: stripping it again must change nothing,
// and the image dimensions (JPEG/PNG/GIF), frame count (GIF) or image chunks (WebP) must be unchanged. If anything does not
// match, the object is reported FAILED and left untouched. Every outcome is appended to <backup>/results.jsonl
// ({key, action, before, after}); re-running with the same --backup-dir skips keys already cleaned.
//
// Per format (what it can and cannot do):
//   JPEG  Uses the SAME function as the upload route (src/lib/jpeg.ts, imported via Node's type stripping): removes
//         APP1-APP13 and APP15 (EXIF/GPS, XMP, ICC profile, Photoshop/IPTC), COM comments and trailing bytes after EOI;
//         keeps APP0/JFIF and APP14 (Adobe, colour transform, no personal data). Pixels are not re-encoded (lossless).
//         Dropping the ICC profile means wide-gamut photos render as sRGB. If the original had an EXIF Orientation other
//         than "upright", a minimal EXIF block holding only that one tag is kept so the photo does not turn sideways.
//   PNG   Removes eXIf, tEXt, iTXt, zTXt, tIME, iCCP and other ancillary chunks except tRNS/gAMA/cHRM/sRGB/sBIT/pHYs/acTL/fcTL/fdAT.
//   WebP  Removes EXIF, XMP and ICCP chunks and clears their VP8X flags.
//   GIF   Removes comment, plain-text and XMP application extensions. (GIF has no EXIF/GPS field anyway.)
//   Other (HEIC, TIFF...) cannot be handled safely here: reported as UNSUPPORTED and left untouched. Delete or re-upload them.
// Limits: it cannot recall copies already downloaded, or cached in browsers/CDNs (objects are served 'private, immutable'
// for a year). It does not change D1 rows. Re-running is safe (clean objects are reported as already clean).
//
// Requires Node >= 22.18 (runs TypeScript natively).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, appendFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripJpegMetadata, jpegSize } from '../src/lib/jpeg.ts'

const cat = (parts) => {
  const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let k = 0
  for (const p of parts) {
    o.set(p, k)
    k += p.length
  }
  return o
}
const eq = (b, off, s) => [...s].every((ch, j) => b[off + j] === ch.charCodeAt(0))

// Insert a minimal EXIF APP1 holding only the Orientation tag right after SOI/APP0.
function withOrientation(j, o) {
  const app1 = new Uint8Array([
    0xff,
    0xe1,
    0,
    34,
    0x45,
    0x78,
    0x69,
    0x66,
    0,
    0,
    0x4d,
    0x4d,
    0,
    0x2a,
    0,
    0,
    0,
    8,
    0,
    1,
    0x01,
    0x12,
    0,
    3,
    0,
    0,
    0,
    1,
    0,
    o,
    0,
    0,
    0,
    0,
    0,
    0,
  ])
  const at = j[2] === 0xff && j[3] === 0xe0 ? 4 + ((j[4] << 8) | j[5]) : 2
  return cat([j.subarray(0, at), app1, j.subarray(at)])
}

// EXIF orientation (1 = upright) of a JPEG, or 1 when absent.
function jpegOrientation(b) {
  try {
    return jpegOrientation1(b)
  } catch {
    return 1
  }
}
function jpegOrientation1(b) {
  let i = 2
  while (i + 4 < b.length && b[i] === 0xff) {
    const m = b[i + 1],
      len = (b[i + 2] << 8) | b[i + 3]
    if (m === 0xe1 && eq(b, i + 4, 'Exif\0\0')) {
      const t = i + 10,
        le = b[t] === 0x49
      const dv = new DataView(b.buffer, b.byteOffset)
      const u16 = (o) => dv.getUint16(o, le),
        u32 = (o) => dv.getUint32(o, le)
      const ifd = t + u32(t + 4)
      for (let k = 0, c = u16(ifd); k < c; k++)
        if (u16(ifd + 2 + k * 12) === 0x0112) {
          const o = u16(ifd + 2 + k * 12 + 8)
          return o >= 2 && o <= 8 ? o : 1
        }
      return 1
    }
    if (m === 0xda || m === 0xd9) break
    i += 2 + len
  }
  return 1
}

export function stripPng(b) {
  if (!eq(b, 1, 'PNG')) return null
  const keep = new Set([
    'IHDR',
    'PLTE',
    'IDAT',
    'IEND',
    'tRNS',
    'gAMA',
    'cHRM',
    'sRGB',
    'sBIT',
    'pHYs',
    'acTL',
    'fcTL',
    'fdAT',
  ])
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
    const size = dv.getUint32(i + 4, true),
      end = i + 8 + size + (size & 1)
    if (end > b.length) return null
    const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    if (id === 'VP8X') {
      const c = b.slice(i, end)
      c[8] &= ~(0x20 | 0x08 | 0x04)
      parts.push(c)
    } // clear ICC, EXIF, XMP flags
    else if (id !== 'EXIF' && id !== 'XMP ' && id !== 'ICCP') parts.push(b.subarray(i, end))
    i = end
  }
  const out = cat(parts)
  new DataView(out.buffer).setUint32(4, out.length - 8, true)
  return out
}

export function stripGif(b) {
  if (!eq(b, 0, 'GIF8')) return null
  const n = b.length,
    parts = []
  const skipBlocks = (i) => {
    while (i < n && b[i] !== 0) i += b[i] + 1
    return i + 1
  }
  let i = 13
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1))
  parts.push(b.subarray(0, i))
  while (i < n) {
    const t = b[i]
    if (t === 0x3b) {
      parts.push(b.subarray(i, i + 1))
      return cat(parts)
    }
    if (t === 0x21) {
      const label = b[i + 1],
        end = skipBlocks(i + 2)
      const xmp = label === 0xff && eq(b, i + 3, 'XMP DataXMP')
      if (label !== 0xfe && label !== 0x01 && !xmp) parts.push(b.subarray(i, end))
      i = end
    } else if (t === 0x2c) {
      let j = i + 10
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 7) + 1))
      const end = skipBlocks(j + 1)
      parts.push(b.subarray(i, end))
      i = end
    } else return null
  }
  return null
}

export const stripJpeg = (b) => stripJpegMetadata(b)

// ---- validation: returns null when `out` is a faithful metadata-only reduction of `orig`, else a reason string ----
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i])
function riffChunks(b) {
  // WebP: [id, bytes] of every chunk
  const dv = new DataView(b.buffer, b.byteOffset, b.length),
    r = []
  for (let i = 12; i + 8 <= b.length;) {
    const size = dv.getUint32(i + 4, true),
      end = i + 8 + size + (size & 1)
    r.push([String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]), b.slice(i, end)])
    i = end
  }
  return r
}
function gifInfo(b) {
  // logical screen size + frame count
  const skip = (i) => {
    while (i < b.length && b[i] !== 0) i += b[i] + 1
    return i + 1
  }
  let i = 13,
    frames = 0
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 7) + 1))
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x21) i = skip(i + 2)
    else if (b[i] === 0x2c) {
      frames++
      let j = i + 10
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 7) + 1))
      i = skip(j + 1)
    } else break
  }
  return `${b[6] | (b[7] << 8)}x${b[8] | (b[9] << 8)} frames=${frames}`
}
export function validate(fmt, fn, orig, out) {
  if (!out.length || out.length > orig.length) return 'output is empty or larger than the original'
  const again = fn(out)
  if (!again || !same(again, out)) return 'stripping the output again changes it (not idempotent)'
  if (fmt === 'JPEG') {
    const a = jpegSize(orig),
      b = jpegSize(out)
    if (!a || !b || a.w !== b.w || a.h !== b.h) return 'JPEG dimensions changed'
  } else if (fmt === 'PNG') {
    if (!same(orig.subarray(8, 33), out.subarray(8, 33))) return 'PNG IHDR (dimensions/format) changed'
  } else if (fmt === 'WebP') {
    const meta = new Set(['EXIF', 'XMP ', 'ICCP'])
    const a = riffChunks(orig).filter(([id]) => !meta.has(id)),
      b = riffChunks(out)
    if (a.length !== b.length) return 'WebP chunk list changed'
    for (let k = 0; k < a.length; k++) {
      const x = a[k][1].slice(),
        y = b[k][1].slice()
      if (a[k][0] === 'VP8X') {
        x[8] = 0
        y[8] = 0
      } // only the metadata flags may differ
      if (a[k][0] !== b[k][0] || !same(x, y)) return `WebP chunk ${a[k][0]} changed`
    }
  } else if (fmt === 'GIF') {
    if (gifInfo(orig) !== gifInfo(out)) return 'GIF size or frame count changed'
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

// ---- core loop; `io` = { list(): rows, get(key): Uint8Array, put(key, bytes, contentType) } so it can be tested without wrangler ----
export function runBackfill({ io, apply, backupDir, sniffFn = sniff, log = console.log }) {
  const resultsFile = backupDir && join(backupDir, 'results.jsonl')
  const done = new Set()
  if (apply) {
    try {
      mkdirSync(backupDir, { recursive: true })
      appendFileSync(resultsFile, '')
    } catch (e) {
      throw new Error(`cannot create backup folder ${backupDir}: ${e.message}; refusing to --apply`, { cause: e })
    }
    for (const line of readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line)
      if (r.action === 'stripped') done.add(r.key)
    }
  }
  const record = (r) => {
    if (apply) appendFileSync(resultsFile, JSON.stringify({ ...r, at: new Date().toISOString() }) + '\n')
  }
  const tally = { clean: 0, stripped: 0, resumed: 0, unsupported: 0, failed: 0 }
  for (const r of io.list()) {
    const tag = `image ${r.id} (${r.r2_key}, ${r.content_type})`
    if (done.has(r.r2_key)) {
      log(`resumed  ${tag}: already cleaned in an earlier run`)
      tally.resumed++
      continue
    }
    let b
    try {
      b = io.get(r.r2_key)
    } catch {
      log(`MISSING  ${tag}: no R2 object`)
      tally.failed++
      record({ key: r.r2_key, action: 'missing' })
      continue
    }
    const [fmt, fn] = sniffFn(b)
    if (!fn) {
      log(`UNSUPPORTED ${tag}: not JPEG/PNG/WebP/GIF, left untouched`)
      tally.unsupported++
      record({ key: r.r2_key, action: 'unsupported', before: b.length })
      continue
    }
    let out, bad
    try {
      out = fn(b)
      bad = out ? validate(fmt, fn, b, out) : `could not parse ${fmt}`
    } catch (e) {
      bad = `exception: ${e.message}`
    }
    let res = out
    if (!bad && fmt === 'JPEG') {
      const o = jpegOrientation(b)
      if (o > 1) {
        res = withOrientation(out, o)
        if (jpegOrientation(res) !== o || !same(stripJpeg(res), out)) bad = 'orientation re-insert check failed'
      }
    }
    if (bad) {
      log(`FAILED   ${tag}: ${bad}; left untouched`)
      tally.failed++
      record({ key: r.r2_key, action: 'failed', reason: bad, before: b.length })
      continue
    }
    if (same(res, b)) {
      log(`clean    ${tag}`)
      tally.clean++
      record({ key: r.r2_key, action: 'clean', before: b.length })
      continue
    }
    log(`${apply ? 'STRIPPED' : 'would strip'} ${tag}: ${fmt} ${b.length} -> ${res.length} bytes`)
    if (apply) {
      try {
        const bak = join(backupDir, r.r2_key)
        mkdirSync(dirname(bak), { recursive: true })
        writeFileSync(bak, b)
        if (statSync(bak).size !== b.length) throw new Error('backup size mismatch')
      } catch (e) {
        log(`FAILED   ${tag}: backup failed (${e.message}); left untouched`)
        tally.failed++
        record({ key: r.r2_key, action: 'failed', reason: 'backup failed' })
        continue
      }
      io.put(r.r2_key, res, r.content_type)
      record({ key: r.r2_key, action: 'stripped', before: b.length, after: res.length })
    }
    tally.stripped++
  }
  log(
    `done: ${JSON.stringify(tally)}${apply ? `  (originals + results.jsonl in ${backupDir})` : '  (dry run: nothing was written; pass --apply)'}`,
  )
  return tally
}

const wrangler = (a) => execFileSync('npx', ['wrangler', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const flag = (f) => args.includes(f)
  const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d)
  const APPLY = flag('--apply'),
    REMOTE = flag('--remote')
  const DB = opt('--db', 'cat-club-db'),
    BUCKET = opt('--bucket', 'cat-club-photos')
  const backupDir = resolve(opt('--backup-dir', `photo-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`))
  const where = REMOTE ? '--remote' : '--local'
  console.log(
    `${APPLY ? 'APPLY' : 'DRY RUN'} on ${REMOTE ? 'REMOTE (production)' : 'LOCAL'} state; db=${DB} bucket=${BUCKET}`,
  )
  const tmp = mkdtempSync(join(tmpdir(), 'strip-'))
  const f = join(tmp, 'obj')
  const io = {
    list: () =>
      JSON.parse(
        wrangler([
          'd1',
          'execute',
          DB,
          where,
          '--json',
          '--command',
          'SELECT id, r2_key, content_type FROM photo_images ORDER BY id',
        ]),
      )[0].results,
    get: (key) => {
      wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, where, '--file', f])
      return new Uint8Array(readFileSync(f))
    },
    put: (key, bytes, ct) => {
      writeFileSync(f, bytes)
      wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, where, '--file', f, '--content-type', ct])
    },
  }
  try {
    runBackfill({ io, apply: APPLY, backupDir })
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
