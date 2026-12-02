/**
 * holi.days: what the site, the API, the MCP server and the CLI all do.
 *
 * Doors open at 00:00 UTC on their date. Behind an open door is the product
 * that paid for it, or a house pick (src/house.ts) when nobody did. A future
 * door shows only whether it is taken: who booked it is a surprise until it
 * opens.
 *
 * Booking: pick a calendar, a year and a door, describe the product, pay on
 * CoinPay's hosted checkout. The door is held for HOLD_MS while the buyer
 * pays; the webhook makes it live. No human step: a paid door is live. An
 * admin can hide a door that breaks the rules (src/server.ts /api/v1/admin).
 */
import { CoinPay, CoinPayError, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard'
import { CALENDARS, type Calendar, calendar, currentEdition, doorState, doorsOn, edition, type Edition, todayUtc } from './calendars.ts'
import type { Booking, Store } from './db.ts'
import { housePick, type HousePick } from './house.ts'

export const HOLD_MS = 60 * 60_000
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
}

export type DoorView = {
  n: number
  date: string
  state: 'open' | 'today' | 'locked'
  /** Future door: someone booked it (who stays a surprise). */
  taken: boolean
  /** Open door: the product behind it. */
  product: PublicProduct | null
  /** Open door nobody booked: a house pick. */
  house: HousePick | null
  price: number
  page: string
}

export type PublicProduct = { name: string; url: string; tagline: string; description: string; logoUrl: string | null; highlights: string[] }

export type CalendarSummary = {
  slug: string
  name: string
  emoji: string
  category: string
  blurb: string
  price: number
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

  link(path: string) {
    return `${this.config.origin}${path}`
  }

  summary(c: Calendar, e: Edition): CalendarSummary {
    const today = this.today()
    return {
      slug: c.slug,
      name: c.name,
      emoji: c.emoji,
      category: c.category,
      blurb: c.blurb,
      price: c.price,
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
  calendars(): CalendarSummary[] {
    const today = this.today()
    return CALENDARS.map((c) => {
      const e = currentEdition(c, today)
      return e ? this.summary(c, e) : null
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

  doors(e: Edition): DoorView[] {
    const today = this.today()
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
        product: isOpen && live ? this.product(live) : null,
        house: isOpen && !live ? housePick(e.calendar.slug, e.year, d.n) : null,
        price: e.calendar.price,
        page: this.link(`/c/${e.calendar.slug}/${e.year}/${d.n}`),
      }
    })
  }

  door(slug: string, year: number, n: number): { calendar: CalendarSummary; door: DoorView } {
    const e = this.edition(slug, year)
    const door = this.doors(e).find((d) => d.n === n)
    if (!door) throw new InputError(`${e.calendar.name} ${year} has no door ${n}`)
    return { calendar: this.summary(e.calendar, e), door }
  }

  /** Every door opening on a day (default today), with what is behind it. */
  day(date = this.today()) {
    return doorsOn(date).map(({ calendar: c, year, door }) => {
      const e = edition(c, year)!
      return { calendar: this.summary(c, e), door: this.doors(e).find((d) => d.n === door.n)! }
    })
  }

  /**
   * Hold a door and open a CoinPay checkout for it. The buyer pays on CoinPay's
   * page in any coin (or PayPal); the webhook makes the door live.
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
    /** The site whose widget sent the buyer. */
    ref?: string
  }): Promise<{ bookingId: string; checkoutUrl: string; sessionId: string; priceUsd: number; holdMinutes: number; door: string }> {
    const cp = this.config.coinpay
    if (!cp) throw new InputError('Booking is not open on this server yet.')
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
    if (!email) throw new InputError('Enter your email: the receipt goes there', 'email')
    const rawHighlights = Array.isArray(input.highlights) ? input.highlights : String(input.highlights ?? '').split('\n')
    const highlights = rawHighlights.map((h) => clip(h, 120)).filter(Boolean).slice(0, 3)
    const held = this.store.hold(
      {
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
        priceUsd: e.calendar.price,
        holdUntil: this.now() + HOLD_MS,
        ref: cleanRef(input.ref),
      },
      this.now(),
    )
    if (!held) throw new InputError(`Door ${d.n} is taken. Pick another.`, 'door')
    const label = `${e.calendar.name} ${e.year}, door ${d.n} (${d.date})`
    const client = new CoinPay({ token: cp.apiKey, base: cp.baseUrl, fetch: cp.fetch ?? fetch })
    let session: any
    try {
      session = await client.createCheckoutSession({
        amount: e.calendar.price,
        currency: 'USD',
        description: `holi.days: ${name} behind ${label}`,
        customerEmail: email,
        accountId: email,
        property: new URL(this.config.origin).hostname,
        metadata: { booking_id: held.id, calendar: e.calendar.slug, year: e.year, door: d.n, product: 'door', ...(held.ref ? { ref: held.ref } : {}) },
        successUrl: this.link(`/booked/${held.id}`),
        cancelUrl: this.link(`/c/${e.calendar.slug}/${e.year}/${d.n}`),
        expiresInMinutes: HOLD_MS / 60_000,
      })
    } catch (err) {
      this.store.setStatus(held.id, 'expired')
      throw new Error(`CoinPay said ${err instanceof CoinPayError ? err.status : 'error'}: ${(err as Error).message.slice(0, 200)}`)
    }
    if (!session?.id || !session.url) {
      this.store.setStatus(held.id, 'expired')
      throw new Error('CoinPay returned no checkout session')
    }
    this.store.setSession(held.id, session.id)
    return { bookingId: held.id, checkoutUrl: session.url, sessionId: session.id, priceUsd: e.calendar.price, holdMinutes: HOLD_MS / 60_000, door: label }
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
          price: c.price,
          doorsLeft: free.length,
          bookUrl: this.link(`/book/${c.slug}/${e.year}/${next.n}${qs}`),
          calendarUrl: this.link(`/c/${c.slug}${qs}`),
        },
      })
    }
    scored.sort((a, b) => b.score - a.score || a.offer.date.localeCompare(b.offer.date))
    return scored.slice(0, Math.min(Math.max(1, limit), 12)).map((x) => x.offer)
  }

  /** Where a booking stands (the success page and `holidays status`). */
  booking(bookingId: string) {
    const b = this.store.get(bookingId)
    if (!b) return null
    const c = calendar(b.calendar)
    return {
      id: b.id,
      status: b.status === 'pending' && b.holdUntil < this.now() ? 'expired' : b.status,
      calendar: b.calendar,
      calendarName: c?.name ?? b.calendar,
      year: b.year,
      door: b.door,
      date: b.date,
      name: b.name,
      priceUsd: b.priceUsd,
      page: this.link(`/c/${b.calendar}/${b.year}/${b.door}`),
    }
  }

  /**
   * CoinPay's webhook (`X-CoinPay-Signature: t=..,v1=..` over the raw body). Paid
   * settles the booking once; a late payment for an expired hold still settles
   * when the door is free, else it is left for a refund.
   */
  webhook(raw: string, header: string | undefined): { ok: boolean; status?: number; settled?: boolean } {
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
    if (!b || !ev.paid) return { ok: true, settled: false }
    const other = this.store.holder(b.calendar, b.year, b.door, this.now())
    if (other && other.id !== b.id) {
      console.error(`[holidays] paid booking ${b.id} lost door ${b.calendar}/${b.year}/${b.door} to ${other.id}: refund ${ev.paymentId}`)
      return { ok: true, settled: false }
    }
    const settled = this.store.settle(b.id, ev.paymentId || null, this.now())
    if (settled) void this.mailBooked(b).catch((e) => console.error('[holidays] booked mail', e))
    return { ok: true, settled }
  }

  private async mailBooked(b: Booking) {
    const m = this.config.mailer
    if (!m) return
    const c = calendar(b.calendar)
    const page = this.link(`/c/${b.calendar}/${b.year}/${b.door}`)
    const text = `${b.name} is behind door ${b.door} of ${c?.name ?? b.calendar} ${b.year}.\n\nIt opens on ${b.date} at 00:00 UTC: ${page}\n\nTell your people to subscribe so they see it the morning it opens: ${this.link(`/c/${b.calendar}`)}\n\nholi.days`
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
  price: number
  doorsLeft: number
  bookUrl: string
  calendarUrl: string
}

/** A referring site, kept short and to host characters. */
export const cleanRef = (s: unknown): string | null => {
  const v = String(s ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/[^a-z0-9.-]/g, '').slice(0, 120)
  return v || null
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
