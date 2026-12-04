import { z } from 'zod'

const mac = z
  .string()
  .regex(/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i)
  .transform((m) => m.toLowerCase().replace(/-/g, ':'))
const unixSeconds = z
  .number()
  .int()
  .nonnegative()
  .transform((s) => new Date(s * 1000))

/** Payload of the UniFi Network `guest.signed_in` webhook. Unknown fields are ignored (kept in the raw request). */
export const guestSignedInSchema = z.object({
  event: z.literal('guest.signed_in'),
  site_id: z.string().min(1),
  guest: z.object({
    mac,
    email: z.email().transform((e) => e.trim().toLowerCase()),
    marketing_opt_in: z.boolean().default(false),
  }),
  access_point_mac: mac.nullish(),
  ssid: z.string().nullish(),
  authorized_by: z.string().nullish(),
  authorized_at: unixSeconds,
  expires_at: unixSeconds.nullish(),
  sent_at: unixSeconds.nullish(),
})

export type GuestSignedIn = z.output<typeof guestSignedInSchema>
