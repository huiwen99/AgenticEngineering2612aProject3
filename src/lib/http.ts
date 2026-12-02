import type { Ctx, Kind } from '../types'

// Parsed JSON body, or null when the body is missing or not JSON.
export const readJson = (c: Ctx): Promise<Record<string, unknown> | null> => c.req.json().catch(() => null)

// A body field as a string ('' when absent), the way every handler reads its input.
export const field = (body: Record<string, unknown> | null, key: string) => String(body?.[key] ?? '')

export const isKind = (v: unknown): v is Kind => v === 'pet' || v === 'stray'

// Anything other than 'stray' means 'pet'.
export const parseKind = (v: unknown): Kind => (v === 'stray' ? 'stray' : 'pet')

// True for a SQLite UNIQUE-constraint error thrown by D1.
export const isUniqueViolation = (e: unknown) => String((e as { message?: unknown } | null)?.message).includes('UNIQUE')
