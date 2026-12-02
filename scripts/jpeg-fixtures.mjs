// Structurally valid (not necessarily decodable) JPEG byte builders for the tests. No dependencies.
const u16 = (n) => [(n >> 8) & 255, n & 255]
export const seg = (marker, payload) => [0xff, marker, ...u16(payload.length + 2), ...payload]
const ascii = (s) => [...s].map((c) => c.charCodeAt(0))

export const SECRETS = [
  'SECRET_GPS',
  'SECRET_XMP',
  'SECRET_ICC',
  'SECRET_IPTC',
  'SECRET_COMMENT',
  'SECRET_APP15',
  'SECRET_TRAILER',
]
export const leakSegments = () => [
  ...seg(0xe1, [...ascii('Exif\0\0MM\0*'), 0, 0, 0, 8, ...ascii('SECRET_GPS')]),
  ...seg(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0SECRET_XMP')),
  ...seg(0xe2, ascii('ICC_PROFILE\0SECRET_ICC')),
  ...seg(0xed, ascii('Photoshop 3.0\0SECRET_IPTC')),
  ...seg(0xef, ascii('SECRET_APP15')),
  ...seg(0xfe, ascii('SECRET_COMMENT')),
]
// scan data containing 0xFF00 stuffing and (when restart) RSTn markers
const scan = (restart) =>
  restart
    ? [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0xff, 0x00, 0xff, 0x00, 0x56, 0xff, 0xd1, 0x78, 0xff, 0x00]
    : [0x12, 0xff, 0x00, 0x34, 0xff, 0x00, 0xff, 0x00, 0x56, 0x78]
const sof = (marker, w, h) => seg(marker, [8, ...u16(h), ...u16(w), 1, 1, 0x11, 0])
const sosHeader = seg(0xda, [1, 1, 0, 0, 63, 0])

// kind: 'baseline' | 'progressive' | 'restart'; leaks: insert metadata after APP0 and trailing bytes after EOI
export function makeJpeg({ kind = 'baseline', leaks = false, w = 1080, h = 1080 } = {}) {
  const body = [
    0xff,
    0xd8,
    ...seg(0xe0, [...ascii('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...(leaks ? leakSegments() : []),
    ...seg(0xee, [...ascii('Adobe'), 0, 100, 0, 0, 0, 0, 1]), // APP14: must survive
    ...seg(0xdb, [0, ...new Array(64).fill(8)]),
    ...(kind === 'restart' ? seg(0xdd, u16(1)) : []),
    ...sof(kind === 'progressive' ? 0xc2 : 0xc0, w, h),
    ...seg(0xc4, [0x00, 1, ...new Array(15).fill(0), 0]),
    ...sosHeader,
    ...scan(kind === 'restart'),
    ...(kind === 'progressive' ? [...sosHeader, ...scan(false)] : []),
    0xff,
    0xd9,
    ...(leaks ? ascii('SECRET_TRAILER') : []),
  ]
  return new Uint8Array(body)
}
export const has = (bytes, s) => Buffer.from(bytes).includes(Buffer.from(s))
