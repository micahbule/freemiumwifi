import { createHmac, timingSafeEqual } from 'node:crypto'

export type VerifyResult = { ok: true } | { ok: false; reason: string }

/**
 * Verifies a UniFi Network webhook signature.
 * Header format: `x-unifi-signature: t=<unix seconds>,v1=<hex>`
 * where v1 = HMAC-SHA256(secret, `${t}.${rawBody}`) and secret is the full `whsec_...` string.
 */
export function verifyUnifiSignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  toleranceSeconds = 300,
  now = Math.floor(Date.now() / 1000),
): VerifyResult {
  if (!header) return { ok: false, reason: 'missing x-unifi-signature header' }

  const parts = new Map<string, string[]>()
  for (const piece of header.split(',')) {
    const i = piece.indexOf('=')
    if (i < 1) continue
    const k = piece.slice(0, i).trim()
    parts.set(k, [...(parts.get(k) ?? []), piece.slice(i + 1).trim()])
  }

  const t = parts.get('t')?.[0]
  const signatures = parts.get('v1') ?? []
  if (!t || !/^\d+$/.test(t)) return { ok: false, reason: 'missing or invalid timestamp' }
  if (signatures.length === 0) return { ok: false, reason: 'missing v1 signature' }
  if (Math.abs(now - Number(t)) > toleranceSeconds) return { ok: false, reason: 'timestamp outside tolerance' }

  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest()
  const match = signatures.some((sig) => {
    if (!/^[0-9a-f]{64}$/i.test(sig)) return false
    return timingSafeEqual(expected, Buffer.from(sig, 'hex'))
  })
  return match ? { ok: true } : { ok: false, reason: 'signature mismatch' }
}
