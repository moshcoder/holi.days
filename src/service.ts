/**
 * holi.days: what the site, the API, the MCP server and the CLI all do.
 *
 * Doors open at 00:00 UTC on their date. Behind an open door is the product
 * that booked it, or a house pick (src/house.ts) when nobody did. A future
 * door shows only whether it is taken: who booked it is a surprise until it
 * opens.
 *
 * Booking: pick a calendar, a year and a door, describe the product. Free
 * with the holi.days badge on your site (src/badge.ts: verified on booking,
 * rechecked daily until the door opens), or paid on CoinPay's hosted checkout
 * at a price A/B tested per visitor (src/pricing.ts). The door is held for
 * HOLD_MS meanwhile. An admin can hide a door that breaks the rules
 * (src/server.ts /api/v1/admin).
 */
import { randomBytes } from 'node:crypto'
import { CoinPay, CoinPayError, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard'
import { badgeSnippet, type BadgeResult, type Net, normalizeHost, realNet, type Snippet, verifyBadge } from './badge.ts'
import { CALENDARS, type Calendar, calendar, currentEdition, doorState, doorsOn, edition, type Edition, todayUtc } from './calendars.ts'
import type { Booking, BookingPath, LeaderRow, Store } from './db.ts'
import { housePick, type HousePick } from './house.ts'
import { type AbEvents, armFor, armPrice, CONTROL_ARM, emailUnit, noAb } from './pricing.ts'
import { clampPct, DEFAULT_COMMISSION_PCT, DEFAULT_DISCOUNT_PCT, parseReferral, type PersonalRef, publicTerms, quote, referralPrice, type ReferralPrice, type ReferralRefusal, type ReferralTerms, type ReferralVerifier, refusalText, usd } from './referrals.ts'

export const HOLD_MS = 60 * 60_000
/** A free door whose badge goes missing is released this long after the first miss. */
export const BADGE_GRACE_MS = 48 * 3_600_000
/** The daily recheck looks at a door again once this much time has passed. */
export const RECHECK_EVERY_MS = 23 * 3_600_000
/** Doors can be booked up to this far ahead. */
export const MAX_AHEAD_DAYS = 400

export class InputError extends Error {
  constructor(message: string, readonly field?: string) {
    super(message)
  }
}

export type Mailer = (to: string, subject: string, html: string, text: string) => Promise<void>
export const consoleMailer: Mailer = async (to, subject, _html, text) => console.log(`[mail] to=${to} subject=${subject}\n${text}`)
export function resendMailer(key: string, from: string): Mailer {
  return async (to, subject, html, text) => {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`)
  }
}

export type Config = {
  origin: string
  coinpay?: { apiKey: string; baseUrl?: string; webhookSecret?: string; fetch?: typeof fetch } | null
  mailer?: Mailer
  now?: () => number
  /** Price A/B events (src/pricing.ts); default: none sent. */
  ab?: AbEvents
  /** DNS + fetch for the badge check (tests swap it). */
  net?: Net
  /** The paid referral programme (src/referrals.ts). Unset: 20% commission, 10% discount, any site. */
  referral?: Partial<ReferralTerms> & {
    /**
     * The waitlist lookup (REFERRAL_LOOKUP_URL): a personal ref carries money only for a code
     * that exists, and never for its owner. Fails closed. Unset: nothing is checked.
     */
    verify?: ReferralVerifier
  }
}

/** A price to show: the list price, and the referral price when a personal referral link applies. */
export type Pricing = { price: number; referralPrice?: ReferralPrice | null }
const pricing = (p: number | Pricing | undefined): Pricing => (typeof p === 'number' ? { price: p } : (p ?? { price: armPrice(CONTROL_ARM) }))
const withReferral = (p: { referralPrice?: ReferralPrice | null }) => (p.referralPrice ? { referralPrice: p.referralPrice } : {})

export type BookResult = {
  bookingId: string
  path: BookingPath
  status: 'pending'
  /** USD due. 0 for a badge booking; after the referral discount for a referred paid one. */
  priceUsd: number
  /** paid: the A/B list price before any discount. */
  listPriceUsd?: number
  /** paid with a personal referral link: the percentage and the USD taken off. */
  discountPct?: number
  discountUsd?: number
  /**
   * paid, with a personal referral link that carries no money: the buyer's own code (`self`), a
   * code the waitlist does not know (`unknown`), or a lookup that could not answer (`unavailable`).
   * The price is the list price; `referralNote` says so in a sentence.
   */
  referralRefused?: ReferralRefusal
  referralNote?: string
  holdMinutes: number
  door: string
  /** Where the booker follows the booking (badge snippet, Verify badge, status). */
  bookingUrl: string
  /** paid: the CoinPay checkout. */
  checkoutUrl?: string
  sessionId?: string
  /** badge: what to put on the site, and the endpoint that checks it. */
  badge?: Snippet & { verifyUrl: string }
  next: string
}

export type DoorView = {
  n: number
  date: string
  state: 'open' | 'today' | 'locked'
  /** Future door: someone booked it (who stays a surprise). */
  taken: boolean
  /** Free with a verified badge (always true); `price` is the price without one. */
  freeWithBadge: true
  /** Open door: the product behind it. */
  product: PublicProduct | null
  /** Open door nobody booked: a house pick. */
  house: HousePick | null
  /** USD without the badge: the A/B list price. */
  price: number
  /** Present when the caller came through a personal referral link: what a paid door costs them. */
  referralPrice?: ReferralPrice
  page: string
}

export type PublicProduct = { name: string; url: string; tagline: string; description: string; logoUrl: string | null; highlights: string[] }

export type CalendarSummary = {
  slug: string
  name: string
  emoji: string
  category: string
  blurb: string
  /** USD per door without the badge (A/B tested per visitor): the list price. */
  price: number
  /** Present when the caller came through a personal referral link: what a paid door costs them. */
  referralPrice?: ReferralPrice
  /** A door is free with a verified holi.days badge on your site. */
  freeWithBadge: true
  doors: number
  year: number
  start: string
  end: string
  running: boolean
  lunar: boolean
  page: string
}

export const validEmail = (s: unknown) => {
  const e = String(s ?? '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200 ? e : null
}

function httpUrl(s: unknown, field: string, required = true): string | null {
  const v = String(s ?? '').trim()
  if (!v) {
    if (required) throw new InputError('Enter the URL', field)
    return null
  }
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`)
  } catch {
    throw new InputError('That is not a URL', field)
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw new InputError('That is not a public URL', field)
  return u.toString()
}

const clip = (s: unknown, max: number) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, max)

export class Service {
  constructor(readonly store: Store, readonly config: Config) {}

  now = () => (this.config.now ? this.config.now() : Date.now())
  today = () => todayUtc(new Date(this.now()))
  ab = () => this.config.ab ?? noAb

  link(path: string) {
    return `${this.config.origin}${path}`
  }

  /** The price without the badge for a unit (visitor cookie or email hash); control when unknown. */
  priceFor(unit?: string | null): { arm: string; price: number } {
    const arm = unit ? armFor(unit) : CONTROL_ARM
    return { arm, price: armPrice(arm) }
  }

  /** The programme's numbers in force: config, else the defaults, clamped. */
  terms(): ReferralTerms {
    const r = this.config.referral
    return { commissionPct: clampPct(r?.commissionPct, DEFAULT_COMMISSION_PCT), discountPct: clampPct(r?.discountPct, DEFAULT_DISCOUNT_PCT), sites: r?.sites?.length ? r.sites : null }
  }

  /** What anyone may read about the programme (GET /api/v1/referral-terms). */
  referralTerms() {
    return publicTerms(this.terms(), { paidBookingOpen: !!this.config.coinpay })
  }

  /** The code and site of a personal referral ref (`<code>.<site>`), or null: a bare site ref, our own host, or the programme off. */
  personalRef(ref: string | null | undefined): PersonalRef | null {
    const t = this.terms()
    if (!t.commissionPct && !t.discountPct) return null
    const p = parseReferral(cleanRef(ref), t.sites)
    return p && p.site !== new URL(this.config.origin).hostname ? p : null
  }

  /**
   * Whether a ref carries money (the discount and a ledger row), and why not when it is a personal
   * ref that does not. Without a lookup configured every personal ref does. With one: the code must
   * exist, and once the buyer's `email` is known the buyer must not be its owner. A lookup that
   * cannot answer means no money. Never throws.
   */
  async referralFor(ref: string | null | undefined, email?: string | null): Promise<{ personal: PersonalRef | null; refused?: ReferralRefusal }> {
    const personal = this.personalRef(ref)
    const verify = this.config.referral?.verify
    if (!personal || !verify) return { personal }
    if (!email) {
      const exists = await verify.exists(personal).catch(() => null)
      return exists ? { personal } : { personal: null, refused: exists === null ? 'unavailable' : 'unknown' }
    }
    const check = await verify.check(personal, email).catch(() => null)
    if (!check) return { personal: null, refused: 'unavailable' }
    if (!check.exists) return { personal: null, refused: 'unknown' }
    return check.self ? { personal: null, refused: 'self' } : { personal }
  }

  /**
   * What a unit sees: its A/B list price, and the referral price when `ref` is a personal referral
   * link that carries money (as far as can be told before the buyer's email is known).
   */
  async pricingFor(unit?: string | null, ref?: string | null): Promise<Pricing & { arm: string }> {
    const { arm, price } = this.priceFor(unit)
    return { arm, price, referralPrice: (await this.referralFor(ref)).personal ? referralPrice(price, this.terms().discountPct) : null }
  }

  /** The booking page was shown to this unit: the A/B denominator. */
  exposed(unit: string) {
    this.ab().exposure(unit, this.priceFor(unit).arm)
  }

  summary(c: Calendar, e: Edition, p?: number | Pricing): CalendarSummary {
    const today = this.today()
    const { price, ...rest } = pricing(p)
    return {
      slug: c.slug,
      name: c.name,
      emoji: c.emoji,
      category: c.category,
      blurb: c.blurb,
      price,
      ...withReferral(rest),
      freeWithBadge: true,
      doors: e.doors.length,
      year: e.year,
      start: e.start,
      end: e.end,
      running: e.start <= today && e.end >= today,
      lunar: !!c.lunar,
      page: this.link(`/c/${c.slug}`),
    }
  }

  /** Every calendar, at its current or next edition, soonest first. */
  calendars(price?: number | Pricing): CalendarSummary[] {
    const today = this.today()
    return CALENDARS.map((c) => {
      const e = currentEdition(c, today)
      return e ? this.summary(c, e, price) : null
    })
      .filter((x): x is CalendarSummary => !!x)
      .sort((a, b) => (a.running === b.running ? a.start.localeCompare(b.start) : a.running ? -1 : 1))
  }

  edition(slug: string, year?: number): Edition {
    const c = calendar(slug)
    if (!c) throw new InputError(`No calendar called ${slug}`)
    const e = year ? edition(c, year) : currentEdition(c, this.today())
    if (!e) throw new InputError(year ? `${c.name} ${year} is not on the calendar yet` : `${c.name} has no upcoming dates`)
    return e
  }

  private product(b: Booking): PublicProduct {
    return { name: b.name, url: b.url, tagline: b.tagline, description: b.description, logoUrl: b.logoUrl, highlights: b.highlights }
  }

  doors(e: Edition, p?: number | Pricing): DoorView[] {
    const today = this.today()
    const { price, ...rest } = pricing(p)
    const held = this.store.holders(e.calendar.slug, e.year, this.now())
    return e.doors.map((d) => {
      const state = doorState(d.date, today)
      const b = held.get(d.n)
      const live = b?.status === 'live' ? b : null
      const isOpen = state !== 'locked'
      return {
        n: d.n,
        date: d.date,
        state,
        taken: !!b,
        freeWithBadge: true,
        product: isOpen && live ? this.product(live) : null,
        house: isOpen && !live ? housePick(e.calendar.slug, e.year, d.n) : null,
        price,
        ...withReferral(rest),
        page: this.link(`/c/${e.calendar.slug}/${e.year}/${d.n}`),
      }
    })
  }

  door(slug: string, year: number, n: number, price?: number | Pricing): { calendar: CalendarSummary; door: DoorView } {
    const e = this.edition(slug, year)
    const door = this.doors(e, price).find((d) => d.n === n)
    if (!door) throw new InputError(`${e.calendar.name} ${year} has no door ${n}`)
    return { calendar: this.summary(e.calendar, e, price), door }
  }

  /** Every door opening on a day (default today), with what is behind it. */
  day(date = this.today()) {
    return doorsOn(date).map(({ calendar: c, year, door }) => {
      const e = edition(c, year)!
      return { calendar: this.summary(c, e), door: this.doors(e).find((d) => d.n === door.n)! }
    })
  }

  /**
   * Hold a door for 60 minutes.
   *
   * badge (the default): free. The door goes live once the booker has clicked
   * the link we email AND "Verify badge" has found a link to holi.days on their
   * site. One free door per email and per website domain, across all calendars.
   *
   * paid: a CoinPay checkout at the unit's A/B price; the webhook makes it live.
   * With a personal referral ref (`<code>.<site>`) the buyer pays the list price
   * less the referral discount, and a ledger row opens for the referrer's
   * commission (src/referrals.ts). A badge door is free either way: no discount,
   * no commission.
   */
  async book(input: {
    calendar: string
    year: number
    door: number
    name: string
    url: string
    tagline: string
    description?: string
    logoUrl?: string
    highlights?: string[] | string
    email: string
    /** The site whose widget or badge sent the buyer. */
    ref?: string
    path?: BookingPath | string
    /** The A/B unit (web: the visitor cookie). Default: a hash of the email. */
    unit?: string
  }): Promise<BookResult> {
    const path: BookingPath = input.path === 'paid' ? 'paid' : 'badge'
    const cp = this.config.coinpay
    if (path === 'paid' && !cp) throw new InputError('Paid booking is not open on this server yet. Book it free with the badge instead.', 'path')
    const e = this.edition(input.calendar, Number(input.year))
    const d = e.doors.find((x) => x.n === Number(input.door))
    if (!d) throw new InputError(`${e.calendar.name} ${e.year} has no door ${input.door}`, 'door')
    const today = this.today()
    if (d.date <= today) throw new InputError('That door has already opened. Pick a later one.', 'door')
    const ahead = (Date.parse(`${d.date}T00:00:00Z`) - this.now()) / 86_400_000
    if (ahead > MAX_AHEAD_DAYS) throw new InputError(`Doors open for booking ${MAX_AHEAD_DAYS} days ahead.`, 'door')
    const name = clip(input.name, 60)
    if (!name) throw new InputError('Name your product', 'name')
    const tagline = clip(input.tagline, 100)
    if (!tagline) throw new InputError('Give it a one-line tagline', 'tagline')
    const url = httpUrl(input.url, 'url')!
    const logoUrl = httpUrl(input.logoUrl, 'logoUrl', false)
    const email = validEmail(input.email)
    if (!email) throw new InputError('Enter your email: the confirmation goes there', 'email')
    const rawHighlights = Array.isArray(input.highlights) ? input.highlights : String(input.highlights ?? '').split('\n')
    const highlights = rawHighlights.map((h) => clip(h, 120)).filter(Boolean).slice(0, 3)
    const domain = normalizeHost(new URL(url).hostname)
    const unit = clip(input.unit, 80) || emailUnit(email)
    const { arm, price } = this.priceFor(unit)
    const label = `${e.calendar.name} ${e.year}, door ${d.n} (${d.date})`
    const ref = cleanRef(input.ref)
    const base = {
      calendar: e.calendar.slug,
      year: e.year,
      door: d.n,
      date: d.date,
      name,
      url,
      tagline,
      description: clip(input.description, 600),
      logoUrl,
      highlights,
      email,
      holdUntil: this.now() + HOLD_MS,
      ref: ref && ref !== domain ? ref : null,
      arm,
      unit,
      domain,
    }

    if (path === 'badge') {
      const token = randomBytes(18).toString('base64url')
      const held = this.store.hold({ ...base, priceUsd: 0, path, confirmToken: token }, this.now(), { email, domain })
      if (held === 'free-used')
        throw new InputError(`${email} or ${domain} already has a free door (one per email and per website). You can book this one without the badge for ${usd(quote(price * 100, (await this.referralFor(base.ref, email)).personal ? this.terms() : { discountPct: 0, commissionPct: 0 }).paidCents)}.`, 'email')
      if (!held) throw new InputError(`Door ${d.n} is taken. Pick another.`, 'door')
      const snippet = badgeSnippet(this.config.origin, { slug: e.calendar.slug, year: e.year, name: e.calendar.name }, domain)
      await this.mailConfirmBooking(held, label, token, snippet).catch((err) => console.error('[holidays] confirm mail', err))
      return {
        bookingId: held.id,
        path,
        status: 'pending',
        priceUsd: 0,
        holdMinutes: HOLD_MS / 60_000,
        door: label,
        bookingUrl: this.link(`/booked/${held.id}`),
        badge: { ...snippet, verifyUrl: this.link(`/api/v1/bookings/${held.id}/verify-badge`) },
        next: `Within ${HOLD_MS / 60_000} minutes: put the badge on ${domain} (home page or ${url}), then verify it (POST ${this.link(`/api/v1/bookings/${held.id}/verify-badge`)} or the button on ${this.link(`/booked/${held.id}`)}), and click the link we emailed to ${email}. The door goes live when both are done.`,
      }
    }

    // The referral split, in cents. With the lookup on, a self-referral, a code the waitlist does
    // not know and a lookup that cannot answer all pay the list price and open no ledger row.
    const terms = this.terms()
    const { personal, refused } = await this.referralFor(base.ref, email)
    const q = quote(price * 100, personal ? terms : { discountPct: 0, commissionPct: 0 })
    const note = refused ? refusalText(refused, q.listCents) : ''
    const due = q.paidCents / 100
    const held = this.store.hold({ ...base, priceUsd: due, path }, this.now(), undefined, personal ? { ...personal, ...q } : null)
    if (!held || held === 'free-used') throw new InputError(`Door ${d.n} is taken. Pick another.`, 'door')
    const client = new CoinPay({ token: cp!.apiKey, base: cp!.baseUrl, fetch: cp!.fetch ?? fetch })
    let session: any
    try {
      session = await client.createCheckoutSession({
        amount: due,
        currency: 'USD',
        description: `holi.days: ${name} behind ${label}`,
        customerEmail: email,
        accountId: email,
        property: new URL(this.config.origin).hostname,
        metadata: { booking_id: held.id, calendar: e.calendar.slug, year: e.year, door: d.n, product: 'door', arm, ...(held.ref ? { ref: held.ref } : {}), ...(personal ? { referral_code: personal.code, referral_site: personal.site, list_price: price, discount_pct: q.discountPct } : {}) },
        successUrl: this.link(`/booked/${held.id}`),
        cancelUrl: this.link(`/c/${e.calendar.slug}/${e.year}/${d.n}`),
        expiresInMinutes: HOLD_MS / 60_000,
      })
    } catch (err) {
      this.store.setStatus(held.id, 'expired', this.now())
      throw new Error(`CoinPay said ${err instanceof CoinPayError ? err.status : 'error'}: ${(err as Error).message.slice(0, 200)}`)
    }
    if (!session?.id || !session.url) {
      this.store.setStatus(held.id, 'expired', this.now())
      throw new Error('CoinPay returned no checkout session')
    }
    this.store.setSession(held.id, session.id)
    return {
      bookingId: held.id,
      path,
      status: 'pending',
      priceUsd: due,
      listPriceUsd: price,
      ...(q.discountCents ? { discountPct: q.discountPct, discountUsd: q.discountCents / 100 } : {}),
      ...(refused ? { referralRefused: refused, referralNote: note } : {}),
      holdMinutes: HOLD_MS / 60_000,
      door: label,
      bookingUrl: this.link(`/booked/${held.id}`),
      checkoutUrl: session.url,
      sessionId: session.id,
      next: `Pay ${usd(q.paidCents)}${q.discountCents ? ` (${usd(q.listCents)} less the ${q.discountPct}% referral discount of ${usd(q.discountCents)})` : ''} at ${session.url} within ${HOLD_MS / 60_000} minutes; the door goes live when the payment confirms.${note ? ` ${note}` : ''}`,
    }
  }

  /** The booker clicked the emailed link. Returns the booking (null for an unknown token). */
  confirmBookingEmail(token: string): Booking | null {
    const b = this.store.byConfirmToken(token)
    if (!b) return null
    if (b.status === 'pending' && b.holdUntil > this.now()) {
      this.store.markEmailConfirmed(b.id, this.now())
      this.tryGoLive(b.id)
    }
    return this.store.get(b.id)
  }

  /**
   * "Verify badge": look for a link to holi.days on the booker's site. A held
   * booking that passes (and has its email confirmed) goes live; a live one
   * whose daily recheck was failing is restored.
   */
  async verifyBadge(bookingId: string): Promise<BadgeResult & { status: string; emailConfirmed: boolean }> {
    const b = this.store.get(bookingId)
    if (!b || b.path !== 'badge') throw new InputError('No such badge booking')
    const lapsed = b.status === 'pending' && b.holdUntil <= this.now()
    if (lapsed || (b.status !== 'pending' && b.status !== 'live')) throw new InputError(`This booking is ${lapsed ? 'expired' : b.status}. Book the door again.`)
    const r = await verifyBadge(b.url, this.config.net ?? realNet, new URL(this.config.origin).hostname)
    this.store.recordBadgeCheck({ bookingId: b.id, at: this.now(), kind: 'verify', ok: r.ok, detail: r.detail })
    if (r.ok) {
      const first = !b.badgeVerifiedAt
      this.store.markBadgeVerified(b.id, this.now())
      if (first && b.unit && b.arm) this.ab().event(b.unit, b.arm, 'badge_verified', `badge_verified:${b.id}`)
      this.tryGoLive(b.id)
    }
    const now = this.store.get(b.id)!
    return { ...r, status: now.status, emailConfirmed: !!now.emailConfirmedAt }
  }

  private tryGoLive(bookingId: string) {
    if (!this.store.goLiveFree(bookingId, this.now())) return
    const b = this.store.get(bookingId)!
    if (b.unit && b.arm) this.ab().conversion(b.unit, b.arm, 'badge', b.id)
    void this.mailBooked(b).catch((e) => console.error('[holidays] booked mail', e))
  }

  /**
   * Keep free doors honest: each live badge door is checked about once a day
   * until it opens, and once on its open date. A miss emails the booker and
   * starts a 48 hour clock; still missing after that, the door is released.
   */
  async recheckBadges(): Promise<{ checked: number; failing: number; released: number }> {
    const today = this.today()
    const dayStart = Date.parse(`${today}T00:00:00Z`)
    let checked = 0
    let failing = 0
    let released = 0
    for (const b of this.store.liveBadgeDoors(today)) {
      const last = b.badgeCheckedAt ?? 0
      const due = this.now() - last >= RECHECK_EVERY_MS || (b.date === today && last < dayStart)
      if (!due) continue
      checked++
      const r = await verifyBadge(b.url, this.config.net ?? realNet, new URL(this.config.origin).hostname)
      this.store.recordBadgeCheck({ bookingId: b.id, at: this.now(), kind: 'recheck', ok: r.ok, detail: r.detail })
      this.store.setBadgeRecheck(b.id, r.ok, this.now())
      if (r.ok) continue
      if (b.badgeFailingSince && this.now() - b.badgeFailingSince >= BADGE_GRACE_MS) {
        this.store.setStatus(b.id, 'released', this.now())
        this.store.recordBadgeCheck({ bookingId: b.id, at: this.now(), kind: 'recheck', ok: false, detail: 'released: badge missing for 48 hours' })
        console.log(`[holidays] released ${b.id} (${b.calendar}/${b.year}/${b.door}, ${b.domain}): badge missing 48 h`)
        released++
        await this.mailBadge(b, 'released', r.detail).catch((e) => console.error('[holidays] badge mail', e))
      } else {
        failing++
        if (!b.badgeFailingSince) await this.mailBadge(b, 'missing', r.detail).catch((e) => console.error('[holidays] badge mail', e))
      }
    }
    return { checked, failing, released }
  }

  /**
   * Doors to sell on someone else's site (@profullstack/marketing-widgets): the
   * first free door of each calendar starting within `withinDays`, calendars that
   * match the host site's keywords first, then soonest. Each carries a book URL
   * that tags the sale with `ref`.
   */
  offers({ limit = 3, keywords = [], ref = null, withinDays = 120 }: { limit?: number; keywords?: string[]; ref?: string | null; withinDays?: number } = {}): Offer[] {
    const today = this.today()
    const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + withinDays * 86_400_000).toISOString().slice(0, 10)
    const words = keywords.map((k) => k.toLowerCase().trim()).filter((k) => k.length > 2)
    const tag = cleanRef(ref)
    const qs = tag ? `?ref=${encodeURIComponent(tag)}` : ''
    const scored: { score: number; offer: Offer }[] = []
    for (const c of CALENDARS) {
      const e = currentEdition(c, today)
      if (!e) continue
      const doors = this.doors(e)
      const free = doors.filter((d) => d.state === 'locked' && !d.taken)
      const hay = `${c.slug} ${c.name} ${c.blurb}`.toLowerCase()
      const score = words.filter((w) => hay.includes(w)).length
      // A calendar the site matches is worth showing months ahead; the rest only when close.
      const next = score ? free[0] : free.find((d) => d.date <= horizon)
      if (!next) continue
      scored.push({
        score,
        offer: {
          calendar: c.slug,
          name: c.name,
          emoji: c.emoji,
          year: e.year,
          door: next.n,
          date: next.date,
          price: 0,
          freeWithBadge: true,
          doorsLeft: free.length,
          bookUrl: this.link(`/book/${c.slug}/${e.year}/${next.n}${qs}`),
          calendarUrl: this.link(`/c/${c.slug}${qs}`),
        },
      })
    }
    scored.sort((a, b) => b.score - a.score || a.offer.date.localeCompare(b.offer.date))
    return scored.slice(0, Math.min(Math.max(1, limit), 12)).map((x) => x.offer)
  }

  /** Where a booking stands (the booking page, the API and `holidays status`). */
  booking(bookingId: string) {
    const b = this.store.get(bookingId)
    if (!b) return null
    const c = calendar(b.calendar)
    const com = b.path === 'paid' ? this.store.commissionFor(b.id) : null
    const status = b.status === 'pending' && b.holdUntil < this.now() ? 'expired' : b.status
    return {
      id: b.id,
      status,
      path: b.path,
      calendar: b.calendar,
      calendarName: c?.name ?? b.calendar,
      year: b.year,
      door: b.door,
      date: b.date,
      name: b.name,
      url: b.url,
      domain: b.domain,
      priceUsd: b.priceUsd,
      ...(com && com.discountCents ? { listPriceUsd: com.listCents / 100, discountPct: com.discountPct, discountUsd: com.discountCents / 100 } : {}),
      holdUntil: new Date(b.holdUntil).toISOString(),
      emailConfirmed: !!b.emailConfirmedAt,
      badgeVerified: !!b.badgeVerifiedAt,
      badgeFailingSince: b.badgeFailingSince ? new Date(b.badgeFailingSince).toISOString() : null,
      badge: b.path === 'badge' && c ? badgeSnippet(this.config.origin, { slug: b.calendar, year: b.year, name: c.name }, b.domain) : null,
      referrals: b.domain ? { ...this.store.referralStats(b.domain), leaderboard: this.link(`/leaderboard?ref=${encodeURIComponent(b.domain)}`) } : null,
      page: this.link(`/c/${b.calendar}/${b.year}/${b.door}`),
    }
  }

  /** Top referrers this season (the current UTC year) and all time. Only sites with a booked door. */
  leaderboard(limit = 50): { season: { label: string; since: string; rows: LeaderRow[] }; allTime: LeaderRow[]; about: string } {
    const year = this.today().slice(0, 4)
    const since = `${year}-01-01`
    return {
      season: { label: `${year} season`, since, rows: this.store.leaderboard(since, limit) },
      allTime: this.store.leaderboard(null, limit),
      about: 'Referred visits are unique visitors per day arriving with ?ref=<site> (the holi.days badge link). Referred bookings are confirmed doors whose booker first arrived from that site within 30 days. Only sites with a booked door are listed.',
    }
  }

  /**
   * CoinPay's webhook (`X-CoinPay-Signature: t=..,v1=..` over the raw body). Paid
   * settles the booking once; a late payment for an expired hold still settles
   * when the door is free, else it is left for a refund.
   *
   * Referral commission: the settle that makes the door live also moves its
   * ledger row from pending to owed, in one transaction, so a second delivery
   * does nothing. A refund event, or a payment that lost its door, voids it.
   */
  webhook(raw: string, header: string | undefined): { ok: boolean; status?: number; settled?: boolean; voided?: boolean } {
    const cp = this.config.coinpay
    if (!cp?.webhookSecret || !header) return { ok: false, status: 401 }
    if (!verifyWebhook(raw, header, cp.webhookSecret, this.now())) return { ok: false, status: 401 }
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch {
      return { ok: false, status: 400 }
    }
    const ev = readWebhook(payload)
    const b =
      (ev.checkoutSessionId && this.store.bySession(ev.checkoutSessionId)) ||
      (typeof ev.metadata.booking_id === 'string' && this.store.get(ev.metadata.booking_id)) ||
      null
    if (b && b.path === 'paid' && isRefund(ev)) {
      const voided = this.store.voidCommission(b.id, 'refunded', this.now())
      if (!voided && this.store.commissionFor(b.id)?.status === 'paid') console.error(`[holidays] booking ${b.id} was refunded after its referral commission was paid out: recover it by hand`)
      return { ok: true, settled: false, voided }
    }
    if (!b || !ev.paid || b.path !== 'paid') return { ok: true, settled: false }
    const other = this.store.holder(b.calendar, b.year, b.door, this.now())
    if (other && other.id !== b.id) {
      console.error(`[holidays] paid booking ${b.id} lost door ${b.calendar}/${b.year}/${b.door} to ${other.id}: refund ${ev.paymentId}`)
      this.store.voidCommission(b.id, 'lost-door', this.now())
      return { ok: true, settled: false }
    }
    const settled = this.store.settle(b.id, ev.paymentId || null, this.now())
    if (settled) {
      if (b.unit && b.arm) {
        this.ab().conversion(b.unit, b.arm, 'paid', b.id)
        this.ab().revenue(b.unit, b.arm, b.priceUsd, b.id)
      }
      void this.mailBooked(b).catch((e) => console.error('[holidays] booked mail', e))
    }
    return { ok: true, settled }
  }

  private async mailConfirmBooking(b: Booking, label: string, token: string, snippet: Snippet) {
    const m = this.config.mailer
    if (!m) return
    const confirm = this.link(`/confirm-booking/${token}`)
    const page = this.link(`/booked/${b.id}`)
    const text = `Confirm your email to book ${b.name} behind ${label} on holi.days, free with our badge:\n\n${confirm}\n\nThen put the badge on ${b.domain} and click "Verify badge" on ${page}\n\nThe badge HTML:\n${snippet.html}\n\nThe door is held for ${HOLD_MS / 60_000} minutes. It goes live when your email is confirmed and the badge is found. If you did not ask for this, ignore it and the hold lapses.\n\nholi.days`
    const html = `<p>Confirm your email to book <b>${esc(b.name)}</b> behind ${esc(label)} on holi.days, free with our badge:</p><p><a href="${esc(confirm)}"><b>Confirm my email</b></a></p><p>Then put the badge on ${esc(b.domain)} and click "Verify badge" on <a href="${esc(page)}">your booking page</a>.</p><pre style="white-space:pre-wrap;font-size:12px">${esc(snippet.html)}</pre><p>The door is held for ${HOLD_MS / 60_000} minutes. It goes live when your email is confirmed and the badge is found. If you did not ask for this, ignore it and the hold lapses.</p>`
    await m(b.email, `Confirm your holi.days door: ${b.name}, ${label}`, html, text)
  }

  private async mailBadge(b: Booking, kind: 'missing' | 'released', detail: string) {
    const m = this.config.mailer
    if (!m) return
    const c = calendar(b.calendar)
    const label = `${c?.name ?? b.calendar} ${b.year}, door ${b.door} (${b.date})`
    const page = this.link(`/booked/${b.id}`)
    const text =
      kind === 'missing'
        ? `Our daily check could not find the holi.days badge link on ${b.domain}, which keeps ${b.name} behind ${label} free.\n\nWhat we saw: ${detail}\n\nPut the badge back within 48 hours and click "Verify badge" on ${page} (or wait for the next daily check). If it is still missing after 48 hours, the door is released.\n\nholi.days`
        : `The holi.days badge link has been missing from ${b.domain} for 48 hours, so ${label} has been released and ${b.name} is no longer behind it.\n\nYou can book another door any time: ${this.link('/book')}\n\nholi.days`
    await m(b.email, kind === 'missing' ? `Action needed: holi.days badge missing on ${b.domain}` : `Released: ${label}`, `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, text)
  }

  private async mailBooked(b: Booking) {
    const m = this.config.mailer
    if (!m) return
    const c = calendar(b.calendar)
    const page = this.link(`/c/${b.calendar}/${b.year}/${b.door}`)
    const keep = b.path === 'badge' ? `\n\nThis door is free because of the holi.days badge on ${b.domain}. Keep it up until the door opens: we check daily, and a badge missing for 48 hours releases the door.` : ''
    const board = b.domain ? `\n\nEvery visit and booking your badge sends us counts on the referral leaderboard: ${this.link(`/leaderboard?ref=${encodeURIComponent(b.domain)}`)}` : ''
    const text = `${b.name} is behind door ${b.door} of ${c?.name ?? b.calendar} ${b.year}.\n\nIt opens on ${b.date} at 00:00 UTC: ${page}${keep}\n\nTell your people to subscribe so they see it the morning it opens: ${this.link(`/c/${b.calendar}`)}${board}\n\nholi.days`
    await m(b.email, `Booked: ${b.name} on ${c?.name ?? b.calendar}, door ${b.door}`, `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, text)
  }

  // ------------------------------------------------------------ email

  async subscribe(emailRaw: string, slug: string): Promise<{ status: 'confirm-sent' | 'already' }> {
    const email = validEmail(emailRaw)
    if (!email) throw new InputError('Enter your email', 'email')
    const c = calendar(slug)
    if (!c) throw new InputError(`No calendar called ${slug}`)
    const s = this.store.subscribe(email, c.slug, this.now())
    if (s.confirmed) return { status: 'already' }
    const link = this.link(`/confirm/${s.token}`)
    const text = `Confirm and you get one email each morning ${c.name} has a door open, with what is behind it.\n\n${link}\n\nIf you did not ask for this, ignore it: nothing is sent unless you confirm.`
    await this.config.mailer?.(email, `Confirm: ${c.emoji} ${c.name} on holi.days`, `<p>${esc(text).replace(/\n/g, '<br>').replace(esc(link), `<a href="${esc(link)}">${esc(link)}</a>`)}</p>`, text)
    return { status: 'confirm-sent' }
  }

  /**
   * The morning email: once per calendar per day, to its confirmed
   * subscribers, with every door that opened today.
   */
  async dailySend(date = this.today()): Promise<{ calendar: string; sent: number }[]> {
    const m = this.config.mailer
    if (!m) return []
    const out: { calendar: string; sent: number }[] = []
    for (const { calendar: cal, door } of this.day(date)) {
      const subs = this.store.confirmedFor(cal.slug)
      if (!subs.length || !this.store.claimSend(cal.slug, date, this.now())) continue
      const p = door.product ?? door.house!
      let sent = 0
      for (const s of subs) {
        const stop = this.link(`/unsubscribe/${s.token}`)
        const text = `${cal.emoji} ${cal.name}, door ${door.n} of ${cal.doors}\n\n${p.name}: ${p.tagline}\n${p.url}\n\nOpen the door: ${door.page}\n\nStop these emails: ${stop}`
        const html = `<p>${esc(cal.emoji)} <b>${esc(cal.name)}</b>, door ${door.n} of ${cal.doors}</p><p><a href="${esc(p.url)}"><b>${esc(p.name)}</b></a>: ${esc(p.tagline)}</p><p><a href="${esc(door.page)}">Open the door</a></p><p style="color:#888;font-size:12px"><a href="${esc(stop)}">Stop these emails</a></p>`
        try {
          await m(s.email, `${cal.emoji} ${cal.name} door ${door.n}: ${p.name}`, html, text)
          sent++
        } catch (e) {
          console.error('[holidays] daily mail', e)
        }
      }
      this.store.recordSend(cal.slug, date, sent)
      out.push({ calendar: cal.slug, sent })
    }
    return out
  }
}

export type Offer = {
  calendar: string
  name: string
  emoji: string
  year: number
  door: number
  date: string
  /** 0: free with the holi.days badge. */
  price: number
  freeWithBadge: true
  doorsLeft: number
  bookUrl: string
  calendarUrl: string
}

/**
 * A CoinPay event that takes a payment back. The installed
 * @profullstack/coinpay-onboard names no refund event, so this reads the type
 * and status loosely ("payment.refunded", "refund.completed", status "refunded").
 */
export const isRefund = (ev: { type: string; status: string }) => /refund/i.test(ev.type) || /^refund/i.test(ev.status)

/** A referring site, kept short and to host characters. */
export const cleanRef = (s: unknown): string | null => {
  const v = String(s ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/[^a-z0-9.-]/g, '').slice(0, 120)
  return v || null
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
