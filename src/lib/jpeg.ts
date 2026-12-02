// Pure JPEG helpers shared by the Worker (src/routes/photos.ts) and the backfill script (scripts/strip-legacy-metadata.mjs,
// which imports this file directly via Node's built-in type stripping). Keep this file to erasable TypeScript syntax.

export function jpegSize(input: ArrayBuffer | Uint8Array): { w: number; h: number } | null {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input)
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const len = v.byteLength
  if (len < 4 || v.getUint16(0) !== 0xffd8) return null
  let i = 2
  while (i + 9 < len) {
    if (v.getUint8(i) !== 0xff) {
      i++
      continue
    }
    const m = v.getUint8(i + 1)
    if (m === 0xff) {
      i++
      continue
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2
      continue
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { h: v.getUint16(i + 5), w: v.getUint16(i + 7) }
    }
    i += 2 + v.getUint16(i + 2)
  }
  return null
}

// Privacy: copy a JPEG keeping only the image itself. Drops APP1-APP13 and APP15 (EXIF/GPS, XMP, ICC profile,
// Photoshop/IPTC...), COM comments and any bytes after EOI. Keeps APP0/JFIF, APP14 (Adobe: no personal data, and it
// controls the colour transform) and all structural segments. Dropping the ICC profile (APP2) means wide-gamut
// photos are shown as sRGB; canvas-re-encoded photos have none anyway. Returns null if the file is malformed.
export function stripJpegMetadata(input: ArrayBuffer | Uint8Array): Uint8Array | null {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input)
  const n = b.length
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const parts: Uint8Array[] = [b.subarray(0, 2)]
  let i = 2
  while (i + 1 < n) {
    if (b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) {
      i++
      continue
    } // fill byte
    if (m === 0xd9) {
      parts.push(b.subarray(i, i + 2))
      return concat(parts)
    } // EOI: drop the rest
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      parts.push(b.subarray(i, i + 2))
      i += 2
      continue
    }
    if (i + 4 > n) return null
    const segEnd = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (segEnd > n || segEnd < i + 4) return null
    const drop = (m >= 0xe1 && m <= 0xed) || m === 0xef || m === 0xfe // APP1-13, APP15, COM
    if (!drop) parts.push(b.subarray(i, segEnd))
    i = segEnd
    if (m === 0xda) {
      // SOS: entropy-coded data runs until the next real marker (not 0xFF00 or RSTn)
      const start = i
      while (i + 1 < n && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
      if (i + 1 >= n) return null
      parts.push(b.subarray(start, i))
    }
  }
  return null // no EOI
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
