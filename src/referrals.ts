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
 * Codes live in the waitlist API (moshcoding). With REFERRAL_LOOKUP_URL set,
 * `httpLookup` asks it and `referralVerifier` decides: a ref carries money only
 * when the code exists and the buyer is not its owner, and a lookup that fails
 * means no money (fail closed). Unset, nothing is checked. See README
 * "Referral programme".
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

/** What the waitlist API says about a code on a site, and about the buyer when an email was sent. */
export type ReferralCheck = { exists: boolean; self: boolean }

/**
 * Ask whoever issues the codes. `exists`: the code belongs to a confirmed signup
 * on that site's list. `self`: `email` is that signup's own address. A throw
 * means "could not find out".
 */
export type ReferralLookup = (code: string, site: string, email?: string) => Promise<ReferralCheck>

export const LOOKUP_TIMEOUT_MS = 3000

/**
 * The moshcoding lookup: POST {code, site, email?} with a bearer key, answered
 * by exactly {exists, self}. Anything else (a status other than 200, a body of
 * another shape, no answer inside `timeoutMs`) throws.
 */
export function httpLookup(opts: { url: string; key: string; fetch?: typeof fetch; timeoutMs?: number }): ReferralLookup {
  const timeoutMs = opts.timeoutMs ?? LOOKUP_TIMEOUT_MS
  return async (code, site, email) => {
    if (!opts.key) throw new Error('REFERRAL_LOOKUP_KEY is not set')
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    // The race, not only the abort signal: a fetch that ignores the signal must not hold a booking.
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new Error(`no answer in ${timeoutMs} ms`))
      }, timeoutMs)
    })
    const ask = (async () => {
      const r = await (opts.fetch ?? fetch)(opts.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ code, site, ...(email ? { email } : {}) }),
        signal: abort.signal,
        redirect: 'error',
      })
      if (r.status !== 200) throw new Error(`status ${r.status}`)
      const b = (await r.json()) as { exists?: unknown; self?: unknown } | null
      if (!b || typeof b !== 'object' || typeof b.exists !== 'boolean' || typeof b.self !== 'boolean' || (b.self && !b.exists)) throw new Error('unexpected answer')
      return { exists: b.exists, self: b.self }
    })()
    ask.catch(() => {}) // when the timer wins, the late rejection is nobody's
    try {
      return await Promise.race([ask, late])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** How long an existence answer is reused, and how long a failed lookup is not retried for price pages. */
export const EXISTS_TTL_MS = 5 * 60_000
export const FAIL_TTL_MS = 30_000

/** Why a personal ref carries no money: the buyer owns the code, the code is not known, or the lookup could not answer. */
export type ReferralRefusal = 'self' | 'unknown' | 'unavailable'

export type ReferralVerifier = {
  /** For a price shown before the email is known: true, false, or null when the lookup could not answer. Cached. */
  exists(ref: PersonalRef): Promise<boolean | null>
  /** At booking, with the buyer's email: always asked fresh. Null when the lookup could not answer. */
  check(ref: PersonalRef, email: string): Promise<ReferralCheck | null>
}

/**
 * Fail-closed checks over a lookup, with a small in-memory cache of existence
 * (yes and no alike) so price pages do not call out on every view. A failed
 * lookup is remembered for FAIL_TTL_MS, for price pages only. The `self` answer
 * is never cached: it belongs to one email.
 */
export function referralVerifier(lookup: ReferralLookup, opts: { ttlMs?: number; failTtlMs?: number; max?: number; now?: () => number; log?: (msg: string) => void } = {}): ReferralVerifier {
  const ttlMs = opts.ttlMs ?? EXISTS_TTL_MS
  const failTtlMs = opts.failTtlMs ?? FAIL_TTL_MS
  const max = opts.max ?? 5000
  const now = opts.now ?? Date.now
  const log = opts.log ?? ((m: string) => console.error(m))
  const cache = new Map<string, { exists: boolean | null; until: number }>()
  const pending = new Map<string, Promise<boolean | null>>()
  const keyOf = (ref: PersonalRef) => `${ref.code}.${ref.site}`
  const remember = (key: string, exists: boolean | null) => {
    if (cache.size >= max) {
      for (const [k, v] of cache) if (v.until <= now()) cache.delete(k)
      if (cache.size >= max) cache.clear()
    }
    cache.set(key, { exists, until: now() + (exists === null ? failTtlMs : ttlMs) })
  }
  // The code and site are public (they are in the link). The buyer's email is never logged.
  const failed = (key: string, err: unknown) => log(`[holidays] referral lookup ${key} failed: ${err instanceof Error ? err.message : 'error'}. No discount or commission on it.`)
  return {
    async exists(ref) {
      const key = keyOf(ref)
      const hit = cache.get(key)
      if (hit && hit.until > now()) return hit.exists
      const running = pending.get(key)
      if (running) return running
      const p = lookup(ref.code, ref.site)
        .then(
          (r) => r.exists,
          (err) => {
            failed(key, err)
            return null
          },
        )
        .then((exists) => {
          remember(key, exists)
          pending.delete(key)
          return exists
        })
      pending.set(key, p)
      return p
    },
    async check(ref, email) {
      const key = keyOf(ref)
      try {
        const r = await lookup(ref.code, ref.site, email)
        remember(key, r.exists)
        return { exists: r.exists, self: r.exists && r.self }
      } catch (err) {
        failed(key, err)
        return null
      }
    },
  }
}

/** The verifier the environment asks for: none without REFERRAL_LOOKUP_URL (nothing is checked, as before 0.6.0). */
export function verifierFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl?: typeof fetch): ReferralVerifier | undefined {
  const url = (env.REFERRAL_LOOKUP_URL ?? '').trim()
  if (!url) return undefined
  return referralVerifier(httpLookup({ url, key: (env.REFERRAL_LOOKUP_KEY ?? '').trim(), fetch: fetchImpl }))
}

/** What to tell a buyer whose personal ref carries no money, in one plain sentence. */
export function refusalText(why: ReferralRefusal, listCents: number): string {
  const full = usd(listCents)
  if (why === 'self') return `That referral link is your own, so it carries no discount and no commission: this door is the full ${full}.`
  if (why === 'unknown') return `The referral code in your link is not one the waitlist knows (a signup has to be confirmed first), so no referral discount applies: this door is the full ${full}.`
  return `We could not check your referral link just now, so no referral discount applies to this booking: this door is the full ${full}. To try the link again, let this hold expire and book again later.`
}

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
