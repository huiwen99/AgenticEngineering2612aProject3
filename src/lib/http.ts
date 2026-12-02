import { HTTPException } from 'hono/http-exception'
import type { Ctx, Kind } from '../types'

const reject = (status: 400 | 415, error: string) =>
  new HTTPException(status, { res: Response.json({ error }, { status }) })

// The JSON body of a request. Strict: the Content-Type must be application/json (415 otherwise: a cross-site <form> can only
// send form types, so it can never reach a handler) and the body must parse to an object (400 otherwise).
export async function readJson(c: Ctx): Promise<Record<string, unknown>> {
  const type = (c.req.header('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') throw reject(415, 'Content-Type must be application/json')
  const body: unknown = await c.req.json().catch(() => undefined)
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw reject(400, 'Request body must be a JSON object')
  return body as Record<string, unknown>
}

// A body field as a string ('' when absent), the way every handler reads its input.
export const field = (body: Record<string, unknown> | null, key: string) => {
  const v = body?.[key]
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''
}

export const isKind = (v: unknown): v is Kind => v === 'pet' || v === 'stray'

// Anything other than 'stray' means 'pet'.
export const parseKind = (v: unknown): Kind => (v === 'stray' ? 'stray' : 'pet')

// True for a SQLite UNIQUE-constraint error thrown by D1.
export const isUniqueViolation = (e: unknown) => String((e as { message?: unknown } | null)?.message).includes('UNIQUE')
