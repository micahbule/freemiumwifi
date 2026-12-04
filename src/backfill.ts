// Re-processes stored guest.signed_in requests into guests/guest_sessions. Safe to re-run (idempotent).
// Docker: docker compose exec portal node dist/backfill.js
import 'dotenv/config'
import { createSql, migrate, recordSignIn } from './db.js'
import { guestSignedInSchema } from './events.js'

const sql = createSql(process.env.DATABASE_URL ?? '')
await migrate(sql)

const rows = await sql<{ id: string; body: unknown }[]>`
  select id, body from requests where body->>'event' = 'guest.signed_in' order by id
`
let added = 0
for (const row of rows) {
  const parsed = guestSignedInSchema.safeParse(row.body)
  if (!parsed.success) {
    console.warn(`request #${row.id}: invalid payload, skipped`)
    continue
  }
  if ((await recordSignIn(sql, parsed.data, row.id)).sessionId) added++
}
console.info(`processed ${rows.length} sign-in request(s), ${added} new session(s)`)
await sql.end()
