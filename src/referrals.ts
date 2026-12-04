/**
 * The paid referral programme: who gets what when a referred visitor pays for a door.
 *
 * A waitlist site (@profullstack/waitlist, the `affiliate` plugin) gives every
 * signup a personal link. A door bought by a visitor who came through one
 * carries `ref=<code>.<site>`: the referrer's code, a dot, the waitlist site's
 * host. That is a personal ref. A bare `ref=<site>` credits the site on the
 * leaderboard only and carries no money.
 *
 * For a paid door with a personal ref:
 *   - the buyer pays the A/B list price less REFERRAL_DISCOUNT_PCT (default 10);
 *   - the referrer earns REFERRAL_COMMISSION_PCT (default 20) of what the buyer
 *     actually paid.
 * Free badge doors carry no discount and no commission.
 *
 * All money here is integer cents. Both roundings go down:
 *   discount   = floor(list * discountPct / 100)
 *   paid       = list - discount
 *   commission = floor(paid * commissionPct / 100)
 * so the buyer never pays more than (100 - discountPct)% of the list price
 * rounded up to a cent, and the referrer never earns a fraction we did not take.
 *
 * What holi.days cannot check on its own: that a code exists, or who owns it.
 * Codes live in the waitlist API (moshcoding). `Referrer` below is the seam for
 * that lookup; see README "Referral programme" for what is open without it.
 */

export const DEFAULT_COMMISSION_PCT = 20
export const DEFAULT_DISCOUNT_PCT = 10
/** Neither percentage may pass this, whatever the environment says. */
export const MAX_PCT = 50

/** An integer percentage from an env value: the fallback when unset or not an integer, clamped to 0..MAX_PCT. */
export function clampPct(raw: unknown, fallback: number, max = MAX_PCT): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n)) return fallback
  return Math.min(Math.max(n, 0), max)
}

/**
 * Hosts a personal ref may name, from REFERRAL_SITES (comma-separated). An
 * entry is an exact host ("comp.lang.pit.world") or, with a leading dot, a
 * suffix (".pit.world"). Null: any host.
 */
export function siteList(raw: unknown): string[] | null {
  const list = String(raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return list.length ? list : null
}

export type ReferralTerms = { commissionPct: number; discountPct: number; sites: string[] | null }

export function termsFromEnv(env: Record<string, string | undefined> = process.env): ReferralTerms {
  return {
    commissionPct: clampPct(env.REFERRAL_COMMISSION_PCT, DEFAULT_COMMISSION_PCT),
    discountPct: clampPct(env.REFERRAL_DISCOUNT_PCT, DEFAULT_DISCOUNT_PCT),
    sites: siteList(env.REFERRAL_SITES),
  }
}

export type PersonalRef = { code: string; site: string }

const siteAllowed = (site: string, sites: string[] | null) => !sites || sites.some((s) => (s.startsWith('.') ? site.endsWith(s) : site === s))

/**
 * Split a personal ref into its code and site, or null for a bare domain ref.
 *
 * The code follows the waitlist rule ([a-z0-9]{6,16}); the site must be a host
 * with a dot. The shape alone cannot tell `k3m9x2pq.comp.lang.pit.world` from a
 * site that simply lives on a subdomain (`status.example.com`): when the ref is
 * itself a listed site it is bare, and REFERRAL_SITES narrows what counts.
 */
export function parseReferral(ref: unknown, sites: string[] | null = null): PersonalRef | null {
  const v = String(ref ?? '').trim().toLowerCase()
  if (sites?.includes(v)) return null
  const m = /^([a-z0-9]{6,16})\.((?:[a-z0-9-]+\.)+[a-z0-9-]+)$/.exec(v)
  if (!m) return null
  const [, code, site] = m as unknown as [string, string, string]
  return siteAllowed(site, sites) ? { code, site } : null
}

export type Quote = {
  listCents: number
  discountPct: number
  discountCents: number
  /** What the buyer is charged. */
  paidCents: number
  commissionPct: number
  /** What the referrer earns once the payment confirms. */
  commissionCents: number
}

/** The whole split for one sale, in cents. See the rounding rule at the top of this file. */
export function quote(listCents: number, pcts: { discountPct: number; commissionPct: number }): Quote {
  const list = Math.max(0, Math.round(listCents))
  const discountPct = clampPct(pcts.discountPct, 0)
  const commissionPct = clampPct(pcts.commissionPct, 0)
  const discountCents = Math.floor((list * discountPct) / 100)
  const paidCents = list - discountCents
  const commissionCents = Math.floor((paidCents * commissionPct) / 100)
  return { listCents: list, discountPct, discountCents, paidCents, commissionPct, commissionCents }
}

/** 900 -> "$9", 810 -> "$8.10". */
export const usd = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`

/** A price as the buyer should read it wherever it is shown: the amount due, and how it got there. */
export type ReferralPrice = {
  /** The A/B list price, USD. */
  listPrice: number
  discountPct: number
  /** USD taken off. */
  discount: number
  /** USD due. */
  price: number
}

export function referralPrice(listUsd: number, discountPct: number): ReferralPrice | null {
  const q = quote(listUsd * 100, { discountPct, commissionPct: 0 })
  return q.discountCents > 0 ? { listPrice: listUsd, discountPct: q.discountPct, discount: q.discountCents / 100, price: q.paidCents / 100 } : null
}

/** "$9", or "$8.10 (10% off $9 with your referral link)". */
export const priceLabel = (p: { price: number; referralPrice?: ReferralPrice | null }) =>
  p.referralPrice ? `${usd(Math.round(p.referralPrice.price * 100))} (${p.referralPrice.discountPct}% off ${usd(Math.round(p.referralPrice.listPrice * 100))} with your referral link)` : usd(Math.round(p.price * 100))

/**
 * One person, one key, by the waitlist's rule (moshcoding lib/waitlist-referrals.ts):
 * lowercase, drop a +tag, and for Gmail drop dots and fold googlemail.com in.
 */
export function normalizeEmail(email: unknown): string {
  const e = String(email ?? '').trim().toLowerCase()
  const at = e.lastIndexOf('@')
  if (at < 1) return e
  let local = e.slice(0, at).replace(/\+.*$/, '')
  let domain = e.slice(at + 1)
  if (domain === 'googlemail.com') domain = 'gmail.com'
  if (domain === 'gmail.com') local = local.replace(/\./g, '')
  return `${local}@${domain}`
}

/**
 * Who owns a referral code on a waitlist site. Resolves to the owner's email,
 * or null when the site has no such code. A throw means "could not find out":
 * the booking goes ahead as referred. No implementation ships with holi.days.
 */
export type Referrer = (code: string, site: string) => Promise<{ email: string } | null>

export type CommissionStatus = 'pending' | 'owed' | 'paid' | 'void'
export const COMMISSION_STATUSES: CommissionStatus[] = ['pending', 'owed', 'paid', 'void']

/** One row of the ledger: one referred paid booking. */
export type Commission = {
  id: number
  bookingId: string
  code: string
  site: string
  listCents: number
  discountCents: number
  paidCents: number
  commissionCents: number
  commissionPct: number
  discountPct: number
  /** pending until the payment confirms, then owed; paid once we pay out; void if the sale is undone first. */
  status: CommissionStatus
  createdAt: number
  confirmedAt: number | null
  paidAt: number | null
  voidedAt: number | null
  voidReason: string | null
  payoutRef: string | null
}

/** What the public may know about the programme (GET /api/v1/referral-terms). */
export function publicTerms(t: ReferralTerms, opts: { paidBookingOpen: boolean }) {
  return {
    active: t.commissionPct > 0 || t.discountPct > 0,
    commissionPct: t.commissionPct,
    discountPct: t.discountPct,
    appliesTo: 'A paid door on any holi.days calendar, booked by a visitor who arrived through a personal waitlist referral link (ref=<code>.<site>).',
    commissionBase: 'The amount the buyer paid after the discount, rounded down to a cent.',
    excludes: ['Doors booked free with the holi.days badge', 'A bare site ref (ref=<site>) with no referral code', 'A door you book through your own link'],
    earned: 'When the payment confirms. Void if the door is refunded, released or hidden before the payout.',
    payout: 'USDC through CoinPay.',
    paidBookingOpen: opts.paidBookingOpen,
  }
}
