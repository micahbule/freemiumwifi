import 'dotenv/config'
import { serve } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { Hono } from 'hono'
import { createSql, migrate, recordSignIn, saveRequest, type CapturedRequest } from './db.js'
import { guestSignedInSchema } from './events.js'
import { verifyUnifiSignature } from './webhook.js'

const PORT = Number(process.env.PORT ?? 3000)
const DATABASE_URL = process.env.DATABASE_URL
const WEBHOOK_SECRET = process.env.UNIFI_WEBHOOK_SECRET
for (const [name, value] of Object.entries({ DATABASE_URL, UNIFI_WEBHOOK_SECRET: WEBHOOK_SECRET })) {
  if (!value) {
    console.error(`${name} is required`)
    process.exit(1)
  }
}

const sql = createSql(DATABASE_URL!)
await migrate(sql)

const app = new Hono()

app.get('/health', (c) => c.json({ ok: true }))

// Catch everything: verify the UniFi signature, then log and store the full request.
app.all('*', async (c) => {
  const rawBody = await c.req.text()

  const check = verifyUnifiSignature(c.req.header('x-unifi-signature'), rawBody, WEBHOOK_SECRET!)
  if (!check.ok) {
    const from = c.req.header('x-forwarded-for') ?? 'unknown'
    console.warn(`rejected ${c.req.method} ${c.req.path} from ${from}: ${check.reason}`)
    return c.json({ ok: false, error: 'invalid signature' }, 401)
  }
  const contentType = c.req.header('content-type') ?? null

  let body: unknown = undefined
  if (rawBody) {
    if (contentType?.includes('application/json')) {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = undefined
      }
    } else if (contentType?.includes('application/x-www-form-urlencoded')) {
      body = Object.fromEntries(new URLSearchParams(rawBody))
    }
  }

  let ip: string | null = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? null
  if (!ip) try {
    ip = getConnInfo(c).remote.address?.replace(/^::ffff:/, '') ?? null
  } catch {}

  const captured: CapturedRequest = {
    method: c.req.method,
    path: c.req.path,
    query: c.req.queries() as Record<string, string[]>,
    headers: c.req.header(),
    contentType,
    body,
    rawBody,
    ip,
  }

  const id = await saveRequest(sql, captured)
  console.info(`\n=== request #${id} ${new Date().toISOString()} ===\n` + JSON.stringify(captured, null, 2))

  const event = (body as { event?: unknown } | undefined)?.event
  if (event === 'guest.signed_in') {
    const parsed = guestSignedInSchema.safeParse(body)
    if (!parsed.success) {
      // Keep the raw request and acknowledge, so a payload change doesn't cause endless redeliveries.
      console.warn(`request #${id}: unexpected guest.signed_in payload, stored raw only:\n${parsed.error.message}`)
    } else {
      const r = await recordSignIn(sql, parsed.data, id)
      console.info(
        r.sessionId
          ? `request #${id}: guest #${r.guestId} ${parsed.data.guest.email} signed in (session #${r.sessionId})`
          : `request #${id}: duplicate sign-in for ${parsed.data.guest.email}, ignored`,
      )
    }
  }

  return c.json({ ok: true, id })
})

app.onError((err, c) => {
  console.error(err)
  return c.json({ ok: false }, 500)
})

const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.info(`Listening on :${info.port}`)
})

async function shutdown() {
  server.close()
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
