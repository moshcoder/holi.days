/**
 * What a door costs without the badge, as an A/B test on CrawlProof
 * (@profullstack/abtest, experiment `holidays-door-price`).
 *
 * With a verified holi.days badge on the booker's site a door is free. Without
 * one it costs the visitor's arm price: p9 ($9), p19 ($19) or p49 ($49, the
 * control), equal weights. The unit is a first-party visitor cookie (hd_vid) on
 * the web, or a hash of the email for API callers, so a unit sees one price.
 *
 * The arm is computed locally with assignArm (the same cyrb53 hash CrawlProof
 * uses), so a page never waits on the network. Events are fire-and-forget with
 * a short timeout: CrawlProof being down changes nothing for a booker.
 * DOOR_PRICE_ARM pins every unit to one arm (set it to the winner once the
 * experiment is stopped).
 */
import { createHash } from 'node:crypto'
import { assignArm, createClient } from '@profullstack/abtest'

export const PRICE_EXPERIMENT = 'holidays-door-price'
export const PRICE_ARMS = [
  { key: 'p9', price: 9 },
  { key: 'p19', price: 19 },
  { key: 'p49', price: 49 },
] as const
export const CONTROL_ARM = 'p49'
export type ArmKey = (typeof PRICE_ARMS)[number]['key']

export const armPrice = (arm: string): number => PRICE_ARMS.find((a) => a.key === arm)?.price ?? 49

/** The arm for a unit: deterministic, no network. */
export function armFor(unit: string, pinned = process.env.DOOR_PRICE_ARM): ArmKey {
  if (pinned && PRICE_ARMS.some((a) => a.key === pinned)) return pinned as ArmKey
  return assignArm(PRICE_EXPERIMENT, unit, PRICE_ARMS.map((a) => a.key)) as ArmKey
}

/** API callers have no cookie: the unit is a hash of their email (never the email itself). */
export const emailUnit = (email: string) => `e_${createHash('sha256').update(`holidays:${email.trim().toLowerCase()}`).digest('hex').slice(0, 24)}`

/** What the service sends to CrawlProof. Every method resolves; none throws. */
export type AbEvents = {
  exposure(unit: string, arm: string): void
  conversion(unit: string, arm: string, path: 'badge' | 'paid', bookingId: string): void
  revenue(unit: string, arm: string, amount: number, bookingId: string): void
  event(unit: string, arm: string, name: string, id: string): void
}

export const noAb: AbEvents = { exposure() {}, conversion() {}, revenue() {}, event() {} }

export function crawlproofAb(token: string, opts: { baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): AbEvents {
  const ab = createClient({ token, baseUrl: opts.baseUrl, fetch: opts.fetch, timeoutMs: opts.timeoutMs ?? 2500, failOpen: true })
  const fire = (p: Promise<{ ok: boolean; error?: string }>, what: string) =>
    void p.then(
      (r) => r.ok || console.error(`[holidays] abtest ${what}: ${r.error}`),
      (e) => console.error(`[holidays] abtest ${what}`, e),
    )
  return {
    exposure: (unit, arm) => fire(ab.exposure(PRICE_EXPERIMENT, unit, { arm, id: `exposure:${unit}` }), 'exposure'),
    conversion: (unit, arm, path, bookingId) => fire(ab.conversion(PRICE_EXPERIMENT, unit, { arm, name: path, id: `booked:${bookingId}` }), 'conversion'),
    revenue: (unit, arm, amount, bookingId) => fire(ab.revenue(PRICE_EXPERIMENT, unit, amount, { arm, id: `revenue:${bookingId}` }), 'revenue'),
    event: (unit, arm, name, id) => fire(ab.event(PRICE_EXPERIMENT, unit, name, { arm, id }), name),
  }
}

/** Create the experiment if missing (arms are frozen once it runs). Safe on every boot. */
export async function ensurePriceExperiment(token: string, opts: { baseUrl?: string } = {}) {
  const ab = createClient({ token, baseUrl: opts.baseUrl, timeoutMs: 8000, failOpen: true })
  return ab.experiment({
    key: PRICE_EXPERIMENT,
    name: 'holi.days door price without the badge',
    description: 'Price of a holi.days door when the booker does not show our badge: $9 vs $19 vs $49 (control). Conversion = a confirmed booking (name: badge or paid); revenue = paid settle; event badge_verified = badge uptake.',
    arms: PRICE_ARMS.map((a) => ({ key: a.key, label: `$${a.price}`, weight: 1 })),
    control: CONTROL_ARM,
    min_per_arm: 100,
  })
}
