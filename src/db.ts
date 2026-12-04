import postgres from 'postgres'
import type { GuestSignedIn } from './events.js'

export type Sql = ReturnType<typeof postgres>

export interface CapturedRequest {
  method: string
  path: string
  query: Record<string, string | string[]>
  headers: Record<string, string>
  contentType: string | null
  body: unknown
  rawBody: string
  ip: string | null
}

export function createSql(url: string): Sql {
  return postgres(url, { max: 5, onnotice: () => {} })
}

export async function migrate(sql: Sql): Promise<void> {
  // Raw log of every verified webhook, whatever its type.
  await sql`
    create table if not exists requests (
      id           bigserial primary key,
      received_at  timestamptz not null default now(),
      method       text not null,
      path         text not null,
      query        jsonb not null,
      headers      jsonb not null,
      content_type text,
      body         jsonb,
      raw_body     text,
      ip           text
    )
  `

  // One row per person, keyed by email (MACs are often randomized per network).
  await sql`
    create table if not exists guests (
      id               bigserial primary key,
      email            text not null unique,
      marketing_opt_in boolean not null default false,
      first_seen_at    timestamptz not null,
      last_seen_at     timestamptz not null,
      sign_in_count    integer not null default 0
    )
  `

  // One row per guest.signed_in event.
  await sql`
    create table if not exists guest_sessions (
      id               bigserial primary key,
      guest_id         bigint not null references guests(id) on delete cascade,
      request_id       bigint references requests(id) on delete set null,
      site_id          text not null,
      mac              text not null,
      access_point_mac text,
      ssid             text,
      authorized_by    text,
      marketing_opt_in boolean not null,
      authorized_at    timestamptz not null,
      expires_at       timestamptz,
      created_at       timestamptz not null default now(),
      unique (site_id, mac, authorized_at)
    )
  `
  await sql`create index if not exists guest_sessions_guest_id_idx on guest_sessions (guest_id, authorized_at desc)`
  await sql`create index if not exists guest_sessions_mac_idx on guest_sessions (mac)`
}

export async function saveRequest(sql: Sql, r: CapturedRequest): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into requests (method, path, query, headers, content_type, body, raw_body, ip)
    values (${r.method}, ${r.path}, ${sql.json(r.query)}, ${sql.json(r.headers)}, ${r.contentType},
            ${r.body === undefined ? null : sql.json(r.body as never)}, ${r.rawBody}, ${r.ip})
    returning id
  `
  return row!.id
}

/**
 * Records a guest sign-in. Idempotent: a redelivered event (same site, MAC and authorized_at)
 * is ignored, so retries and backfills never double count.
 */
export async function recordSignIn(
  sql: Sql,
  e: GuestSignedIn,
  requestId: string | null,
): Promise<{ guestId: string; sessionId: string | null }> {
  return sql.begin(async (tx) => {
    const [guest] = await tx<{ id: string }[]>`
      insert into guests (email, marketing_opt_in, first_seen_at, last_seen_at)
      values (${e.guest.email}, ${e.guest.marketing_opt_in}, ${e.authorized_at}, ${e.authorized_at})
      on conflict (email) do update set
        first_seen_at = least(guests.first_seen_at, excluded.first_seen_at)
      returning id
    `
    const guestId = guest!.id

    const [session] = await tx<{ id: string }[]>`
      insert into guest_sessions
        (guest_id, request_id, site_id, mac, access_point_mac, ssid, authorized_by, marketing_opt_in, authorized_at, expires_at)
      values
        (${guestId}, ${requestId}, ${e.site_id}, ${e.guest.mac}, ${e.access_point_mac ?? null}, ${e.ssid ?? null},
         ${e.authorized_by ?? null}, ${e.guest.marketing_opt_in}, ${e.authorized_at}, ${e.expires_at ?? null})
      on conflict (site_id, mac, authorized_at) do nothing
      returning id
    `
    if (!session) return { guestId, sessionId: null }

    // Only count new sessions; the guest's opt-in follows their most recent sign-in.
    await tx`
      update guests set
        sign_in_count    = sign_in_count + 1,
        marketing_opt_in = case when ${e.authorized_at} >= last_seen_at then ${e.guest.marketing_opt_in} else marketing_opt_in end,
        last_seen_at     = greatest(last_seen_at, ${e.authorized_at})
      where id = ${guestId}
    `
    return { guestId, sessionId: session.id }
  })
}
