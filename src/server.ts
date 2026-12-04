/**
 * holi.days: the web site, the API (/api/v1), the MCP server (/mcp), the feeds
 * and the CoinPay webhook, from one Hono app on Bun.
 *
 * Env: PORT (8840), PUBLIC_URL, DB_PATH, HOLIDAYS_ADMIN_KEY, RESEND_API_KEY,
 * MAIL_FROM, COINPAY_API_KEY, COINPAY_API_URL, COINPAY_WEBHOOK_SECRET,
 * CRAWLPROOF_SITE, CRAWLPROOF_TOKEN (price A/B events), DOOR_PRICE_ARM (pin
 * the winner), REFERRAL_COMMISSION_PCT (20), REFERRAL_DISCOUNT_PCT (10),
 * REFERRAL_SITES (hosts a personal referral link may name; unset: any),
 * REFERRAL_LOOKUP_URL + REFERRAL_LOOKUP_KEY (the waitlist lookup that checks a code exists and
 * is not the buyer's own; unset: not checked).
 * Secrets come from the vault profullstack/holi-days--prod.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { type Context, Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { badgeSvg, normalizeHost } from './badge.ts'
import { fetchSiteInfo } from './siteinfo.ts'
import { CALENDARS, calendar, edition } from './calendars.ts'
import type { Backend, BookInput } from './client.ts'
import { Store } from './db.ts'
import { ics, rss } from './feeds.ts'
import * as html from './html.ts'
import { createMcpServer } from './mcp.ts'
import { startPitFooterRefresh } from './pit-footer.ts'
import { crawlproofAb, ensurePriceExperiment, PRICE_EXPERIMENT } from './pricing.ts'
import { COMMISSION_STATUSES, type Commission, type CommissionStatus, termsFromEnv, verifierFromEnv } from './referrals.ts'
import { startRingFooterRefresh } from './ring-footer.ts'
import { cleanRef, consoleMailer, esc, InputError, resendMailer, Service } from './service.ts'
import { VERSION } from './version.ts'

const PUBLIC_DIR = join(import.meta.dir, '..', 'public')

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://crawlproof.com",
  "style-src 'self' 'unsafe-inline'",
  'img-src * data:',
  "connect-src 'self' https://crawlproof.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://coinpayportal.com",
].join('; ')

/** The service as the MCP tools and API see it: same shapes as HolidaysClient. */
export function localBackend(svc: Service, unit: string | null = null, ref: string | null = null): Backend {
  // One answer per request: every read below awaits the same price (and the same referral check).
  const price = svc.pricingFor(unit, ref)
  const years = (slug: string) => {
    const c = calendar(slug)!
    const y = Number(svc.today().slice(0, 4))
    return [y - 1, y, y + 1, y + 2].filter((yr) => {
      const e = edition(c, yr)
      return e && e.end >= svc.today()
    })
  }
  return {
    calendars: async () => svc.calendars(await price),
    calendar: async (slug, year) => {
      const e = svc.edition(slug, year)
      const p = await price
      return { calendar: svc.summary(e.calendar, e, p), doors: svc.doors(e, p), years: years(slug) }
    },
    door: async (slug, year, n) => svc.door(slug, year, n, await price),
    day: async (date) => ({ date: date ?? svc.today(), doors: svc.day(date) }),
    book: (input) => svc.book({ ...input, unit: unit ?? undefined }),
    booking: async (id) => {
      const b = svc.booking(id)
      if (!b) throw new InputError('No such booking')
      return b
    },
    verifyBadge: (id) => svc.verifyBadge(id),
    leaderboard: async () => svc.leaderboard(),
    subscribe: (email, cal) => svc.subscribe(email, cal),
  }
}

/** Crawlers, link checkers, previews, scripts and our own badge checker: never counted as visits. */
const BOT_UA = /bot|crawl|spider|slurp|preview|fetch|scrape|curl|wget|python|httpclient|okhttp|axios|go-http|java\/|headless|lighthouse|monitor|uptime|holi\.days|crawlproof|facebookexternalhit|embedly|whatsapp|telegram|discord|slack/i
export const isBot = (ua: string | undefined) => !ua || BOT_UA.test(ua)

/** First-party visitor id (the A/B unit and the visit dedupe key). Random; nothing about the person. */
function visitorId(c: Context, create = true): string | null {
  const have = getCookie(c, 'hd_vid')
  if (have && /^v_[\w-]{8,40}$/.test(have)) return have
  if (!create) return null
  const v = `v_${randomBytes(12).toString('base64url')}`
  setCookie(c, 'hd_vid', v, { path: '/', maxAge: 365 * 86_400, sameSite: 'Lax', secure: true, httpOnly: true })
  return v
}

/** A few form posts per IP per hour: subscribe sends an email, booking holds a door. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>()
  return (key: string, now = Date.now()) => {
    const list = (hits.get(key) ?? []).filter((t) => t > now - windowMs)
    list.push(now)
    hits.set(key, list)
    if (hits.size > 50_000) hits.clear()
    return list.length <= max
  }
}

/** A ledger row for the admin API: cents as stored, plus USD and ISO times to read. */
const commissionJson = (r: Commission & { buyerEmail?: string | null }) => ({
  ...r,
  listUsd: r.listCents / 100,
  discountUsd: r.discountCents / 100,
  paidUsd: r.paidCents / 100,
  commissionUsd: r.commissionCents / 100,
  createdAt: new Date(r.createdAt).toISOString(),
  confirmedAt: r.confirmedAt ? new Date(r.confirmedAt).toISOString() : null,
  paidAt: r.paidAt ? new Date(r.paidAt).toISOString() : null,
  voidedAt: r.voidedAt ? new Date(r.voidedAt).toISOString() : null,
})

const clientIp = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local'

export function createApp(svc: Service, opts: { adminKey?: string } = {}) {
  const siteLimit = limiter(60, 60 * 60_000)
  const app = new Hono()
  const api = localBackend(svc)
  const formLimit = limiter(20, 60 * 60_000)
  // Free (badge) holds send an email and tie up a door: a tighter cap per IP.
  const freeLimit = limiter(5, 60 * 60_000)
  const verifyLimit = limiter(30, 60 * 60_000)
  const ownHost = new URL(svc.config.origin).hostname

  app.use('*', async (c, next) => {
    await next()
    if (!c.res.headers.has('content-security-policy')) c.header('content-security-policy', CSP)
    c.header('x-content-type-options', 'nosniff')
    c.header('referrer-policy', 'strict-origin-when-cross-origin')
  })

  // First touch wins: a visitor sent by a widget or badge (?ref=<site>) stays that site's for 30 days.
  // Each human visit with a ref counts once per visitor per ref per UTC day (the leaderboard).
  app.use('*', async (c, next) => {
    const ref = cleanRef(c.req.query('ref'))
    const site = ref ? normalizeHost(ref) : null
    if (site && site !== ownHost) {
      if (!getCookie(c, 'hd_ref')) setCookie(c, 'hd_ref', site, { path: '/', maxAge: 30 * 86_400, sameSite: 'Lax', secure: true, httpOnly: true })
      if (site.includes('.') && c.req.method === 'GET' && !c.req.path.startsWith('/api/') && !isBot(c.req.header('user-agent'))) svc.store.recordVisit(site, svc.today(), visitorId(c)!)
    }
    await next()
  })

  const page = (c: Context, body: string, status = 200) => c.html(body, status as any)
  const notFound = (c: Context, what = 'That page') => page(c, html.messagePage('Not found', `<p>${esc(what)} is not here. <a href="/calendars">See every calendar</a>.</p>`), 404)
  const fail = (c: Context, e: unknown) => {
    if (e instanceof InputError) return notFound(c, e.message)
    console.error('[holidays]', e)
    return page(c, html.messagePage('Something broke', '<p>Try again in a minute.</p>'), 500)
  }

  // ------------------------------------------------------------ static
  const statics: Record<string, string> = { '/style.css': 'text/css; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8', '/favicon.svg': 'image/svg+xml' }
  for (const [path, type] of Object.entries(statics)) {
    const body = readFileSync(join(PUBLIC_DIR, path.slice(1)))
    app.get(path, (c) => c.body(body, 200, { 'content-type': type, 'cache-control': 'public, max-age=86400' }))
  }
  app.get('/health', (c) => c.json({ ok: true, version: VERSION, today: svc.today() }))

  // ------------------------------------------------------------ pages
  app.get('/', (c) => {
    const all = svc.calendars()
    return page(c, html.homePage({ running: all.filter((x) => x.running), upcoming: all.filter((x) => !x.running), today: svc.day(), date: svc.today(), stats: svc.store.stats() }))
  })
  app.get('/calendars', (c) => page(c, html.calendarsPage(svc.calendars())))
  app.get('/today', (c) => page(c, html.homePage({ running: [], upcoming: [], today: svc.day(), date: svc.today(), stats: svc.store.stats() })))
  app.get('/about', (c) => page(c, html.aboutPage(CALENDARS.length, svc.terms())))
  app.get('/rules', (c) => page(c, html.rulesPage()))
  app.get('/developers', (c) => page(c, html.developersPage()))

  app.get('/c/:file{[a-z0-9-]+\\.ics}', (c) => {
    const body = ics(svc, c.req.param('file').replace(/\.ics$/, ''))
    if (!body) return notFound(c)
    return c.body(body, 200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'public, max-age=3600' })
  })
  app.get('/c/:slug/feed.xml', (c) => (calendar(c.req.param('slug')) ? c.body(rss(svc, c.req.param('slug')), 200, { 'content-type': 'application/rss+xml; charset=utf-8' }) : notFound(c)))
  app.get('/feed.xml', (c) => c.body(rss(svc, null), 200, { 'content-type': 'application/rss+xml; charset=utf-8' }))

  /** The ref in force for this request: the first-touch cookie, else the ?ref= it arrived with. */
  const refOf = (c: Context): string | null => {
    const q = cleanRef(c.req.query('ref'))
    return getCookie(c, 'hd_ref') || (q ? normalizeHost(q) : null)
  }
  /** The visitor's price without the badge (A/B arm, less the referral discount on a personal referral link), and their unit. */
  const visitorPrice = async (c: Context, create = false) => {
    const unit = visitorId(c, create)
    return { unit, ...(await svc.pricingFor(unit, refOf(c))) }
  }
  const coinpayOn = !!svc.config.coinpay

  const calendarView = async (c: Context, slug: string, year?: number, flash = '') => {
    try {
      const v = await localBackend(svc, visitorId(c, false), refOf(c)).calendar(slug, year)
      return page(c, html.calendarPage(v.calendar, v.doors, v.years, flash))
    } catch (e) {
      return fail(c, e)
    }
  }
  app.get('/c/:slug', (c) => calendarView(c, c.req.param('slug')))
  app.get('/c/:slug/:year{\\d{4}}', (c) => calendarView(c, c.req.param('slug'), Number(c.req.param('year'))))
  app.get('/c/:slug/:year{\\d{4}}/:n{\\d+}', async (c) => {
    try {
      const { calendar: cal, door } = svc.door(c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n')), await visitorPrice(c))
      return page(c, html.doorPage(cal, door))
    } catch (e) {
      return fail(c, e)
    }
  })

  // ------------------------------------------------------------ booking (web)
  app.get('/book', async (c) => page(c, html.bookPickPage(svc.calendars(await visitorPrice(c)))))
  const bookForm = async (c: Context, slug: string, year?: number, n?: number) => {
    try {
      const e = svc.edition(slug, year)
      // A widget link can prefill: ?ref=<site>&url=&name=&tagline=
      const pre: Record<string, string> = {}
      for (const k of ['ref', 'url', 'name', 'tagline']) {
        const v = c.req.query(k)
        if (v) pre[k] = v.slice(0, 200)
      }
      // The site that sent them is usually the one they want a door for: read what it says about
      // itself and fill the form. Anything the link already gave wins; a slow site just leaves it empty.
      // A personal referral ref is <code>.<site>: the site is the part after the code.
      const site = pre.url || (pre.ref ? `https://${svc.personalRef(pre.ref)?.site ?? normalizeHost(pre.ref)}/` : '')
      if (site && !isBot(c.req.header('user-agent'))) {
        const info = await fetchSiteInfo(site, { net: svc.config.net, timeoutMs: 3000 })
        if (info) {
          pre.url ||= info.url
          for (const k of ['name', 'tagline', 'description', 'logoUrl'] as const) if (!pre[k] && info[k]) pre[k] = info[k]
          pre.autofilled = site
        } else pre.url ||= site
      }
      // The A/B exposure: this page is where the price is shown and chosen.
      const v = await visitorPrice(c, true)
      if (!isBot(c.req.header('user-agent'))) svc.exposed(v.unit!)
      return page(c, html.bookFormPage(svc.summary(e.calendar, e, v), svc.doors(e, v), n ?? null, null, pre, { coinpay: coinpayOn }))
    } catch (err) {
      return fail(c, err)
    }
  }
  app.get('/book/:slug', (c) => bookForm(c, c.req.param('slug')))
  app.get('/book/:slug/:year{\\d{4}}', (c) => bookForm(c, c.req.param('slug'), Number(c.req.param('year'))))
  app.get('/book/:slug/:year{\\d{4}}/:n{\\d+}', (c) => bookForm(c, c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n'))))
  app.post('/book', async (c) => {
    const f = Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, String(v)]))
    const path = f.path === 'paid' ? 'paid' : 'badge'
    if (!formLimit(clientIp(c)) || (path === 'badge' && !freeLimit(clientIp(c)))) return page(c, html.messagePage('Slow down', '<p>Too many tries from here. Wait a few minutes.</p>'), 429)
    const v = await visitorPrice(c, true)
    // The same ref the booking is made with prices the form when it has to be shown again.
    const ref = getCookie(c, 'hd_ref') || f.ref
    const pv = await svc.pricingFor(v.unit, ref)
    try {
      const r = await svc.book({ calendar: f.calendar ?? '', year: Number(f.year), door: Number(f.door), name: f.name ?? '', url: f.url ?? '', tagline: f.tagline ?? '', description: f.description, logoUrl: f.logoUrl, highlights: f.highlights, email: f.email ?? '', ref, path, unit: v.unit! })
      // The form may have shown the referral price. When the booking was made at the list price
      // instead, say why before the checkout shows a number the buyer did not expect.
      if (r.referralNote && r.checkoutUrl)
        return page(c, html.messagePage('Your door is held: one thing before you pay', `<p>${esc(r.referralNote)}</p><p>Amount due: <b>$${r.priceUsd}</b>. We are holding ${esc(r.door)} for ${r.holdMinutes} minutes.</p><p><a class="btn" href="${esc(r.checkoutUrl)}">Continue to payment</a></p><p class="small muted">Not what you wanted? Do not pay, and the hold lapses by itself.</p>`))
      return c.redirect(r.checkoutUrl ?? `/booked/${r.bookingId}`, 303)
    } catch (e) {
      if (!(e instanceof InputError) && !(e instanceof Error)) throw e
      try {
        const ed = svc.edition(f.calendar ?? '', Number(f.year) || undefined)
        const err = { message: e.message, field: e instanceof InputError ? e.field : undefined }
        return page(c, html.bookFormPage(svc.summary(ed.calendar, ed, pv), svc.doors(ed, pv), Number(f.door) || null, err, f, { coinpay: coinpayOn }), e instanceof InputError ? 400 : 502)
      } catch (e2) {
        return fail(c, e2)
      }
    }
  })
  const bookedView = (c: Context, id: string, flash: { ok: boolean; text: string } | null = null) => {
    const b = svc.booking(id)
    if (!b) return notFound(c, 'That booking')
    return page(c, html.bookedPage(b, flash))
  }
  app.get('/booked/:id', (c) => bookedView(c, c.req.param('id')))
  app.post('/booked/:id/verify', async (c) => {
    if (!verifyLimit(clientIp(c))) return page(c, html.messagePage('Slow down', '<p>Too many checks from here. Wait a few minutes.</p>'), 429)
    try {
      const r = await svc.verifyBadge(c.req.param('id'))
      return bookedView(c, c.req.param('id'), { ok: r.ok, text: r.ok ? `Badge found. ${r.detail}.` : r.detail })
    } catch (e) {
      if (e instanceof InputError) return bookedView(c, c.req.param('id'), { ok: false, text: e.message })
      return fail(c, e)
    }
  })
  app.get('/confirm-booking/:token', (c) => {
    const b = svc.confirmBookingEmail(c.req.param('token'))
    if (!b) return notFound(c, 'That link')
    const lapsed = b.status !== 'live' && !b.emailConfirmedAt
    return bookedView(c, b.id, lapsed ? { ok: false, text: 'This hold has lapsed, so the link no longer works. Book the door again.' } : { ok: true, text: 'Email confirmed.' })
  })

  // ------------------------------------------------------------ badge + referral leaderboard
  const svgHeaders = { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=86400', 'cross-origin-resource-policy': 'cross-origin', 'access-control-allow-origin': '*' }
  const theme = (c: Context) => (c.req.query('theme') === 'dark' ? 'dark' : 'light')
  app.get('/badge.svg', (c) => c.body(badgeSvg(theme(c)), 200, svgHeaders))
  app.get('/badge/:file{[a-z0-9-]+\\.svg}', (c) => {
    const cal = calendar(c.req.param('file').replace(/\.svg$/, ''))
    return c.body(badgeSvg(theme(c), cal ? `holi.days ${cal.name}` : 'holi.days'), 200, svgHeaders)
  })
  app.get('/leaderboard', (c) => page(c, html.leaderboardPage(svc.leaderboard(), normalizeHost(c.req.query('ref') ?? '') || null)))
  const leaderboardJson = (c: Context) => {
    c.header('access-control-allow-origin', '*')
    c.header('cache-control', 'public, max-age=300')
    return c.json(svc.leaderboard())
  }
  app.get('/api/leaderboard', leaderboardJson)

  // ------------------------------------------------------------ email (web)
  app.post('/subscribe', async (c) => {
    const f = await c.req.parseBody()
    if (!formLimit(clientIp(c))) return page(c, html.messagePage('Slow down', '<p>Too many tries from here. Wait a few minutes.</p>'), 429)
    const slug = String(f.calendar ?? '')
    try {
      const r = await svc.subscribe(String(f.email ?? ''), slug)
      const cal = calendar(slug)!
      return calendarView(c, slug, undefined, `<p class="flash">${r.status === 'already' ? `You are already subscribed to ${esc(cal.name)}.` : 'Check your inbox and click the link to confirm.'}</p>`)
    } catch (e) {
      return fail(c, e)
    }
  })
  app.get('/confirm/:token', (c) => {
    const s = svc.store.confirm(c.req.param('token'))
    if (!s) return notFound(c, 'That link')
    const cal = calendar(s.calendar)
    return page(c, html.messagePage('Subscribed', `<p>You will get one email on each day of <a href="/c/${esc(s.calendar)}">${esc(cal?.emoji ?? '')} ${esc(cal?.name ?? s.calendar)}</a>.</p>`))
  })
  app.get('/unsubscribe/:token', (c) => {
    const s = svc.store.unsubscribe(c.req.param('token'))
    return page(c, html.messagePage('Unsubscribed', s ? `<p>No more ${esc(calendar(s.calendar)?.name ?? s.calendar)} emails to ${esc(s.email)}.</p>` : '<p>That link was already used.</p>'))
  })

  // ------------------------------------------------------------ API
  app.use('/api/v1/*', async (c, next) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' })
    await next()
    c.header('access-control-allow-origin', '*')
  })
  const json = async (c: Context, fn: () => Promise<unknown>) => {
    try {
      return c.json(await fn())
    } catch (e) {
      if (e instanceof InputError) return c.json({ error: e.message, field: e.field ?? null }, 400)
      console.error('[holidays] api', e)
      return c.json({ error: e instanceof Error ? e.message : 'error' }, 502)
    }
  }
  // Reads price doors for the caller's visitor cookie when there is one, else at the control price.
  // A personal referral ref (the hd_ref cookie or ?ref=<code>.<site>) adds `referralPrice`.
  const apiFor = (c: Context) => localBackend(svc, visitorId(c, false), refOf(c))
  // The referral programme's real numbers, for any site that states them (CORS open, no key).
  app.get('/api/v1/referral-terms', (c) => {
    c.header('cache-control', 'public, max-age=300')
    return c.json(svc.referralTerms())
  })
  // What a website says about itself (title, description, icon), for the booking form's autofill.
  app.get('/api/v1/site-info', async (c) => {
    if (!siteLimit(clientIp(c))) return c.json({ error: 'Too many lookups from here. Wait a few minutes.' }, 429)
    const url = (c.req.query('url') ?? '').slice(0, 300)
    if (!url) return c.json({ error: 'url is required' }, 400)
    const info = await fetchSiteInfo(url, { net: svc.config.net })
    return info ? c.json(info) : c.json({ error: 'Could not read that site. Fill the form in by hand.' }, 404)
  })
  app.get('/api/v1/calendars', (c) => json(c, async () => ({ calendars: await apiFor(c).calendars() })))
  app.get('/api/v1/calendars/:slug', (c) => json(c, () => apiFor(c).calendar(c.req.param('slug'), c.req.query('year') ? Number(c.req.query('year')) : undefined)))
  app.get('/api/v1/calendars/:slug/:year{\\d{4}}/doors/:n{\\d+}', (c) => json(c, () => apiFor(c).door(c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n')))))
  app.get('/api/v1/today', (c) => {
    const d = c.req.query('date')
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return c.json({ error: 'date is YYYY-MM-DD' }, 400)
    return json(c, () => api.day(d))
  })
  app.get('/api/v1/offers', (c) => {
    const keywords = (c.req.query('keywords') ?? '').split(',').map((k) => k.trim()).filter(Boolean).slice(0, 20)
    const offers = svc.offers({ limit: Number(c.req.query('limit')) || 3, keywords, ref: c.req.query('ref') ?? null })
    c.header('cache-control', 'public, max-age=300')
    return c.json({ offers, about: svc.link('/about'), book: svc.link('/book') })
  })
  app.post('/api/v1/book', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as BookInput
    if (!formLimit(clientIp(c)) || (body.path !== 'paid' && !freeLimit(clientIp(c)))) return c.json({ error: 'Too many tries, wait a few minutes' }, 429)
    // API callers: the A/B unit is their visitor cookie if they have one, else a hash of their email.
    return json(c, () => svc.book({ ...body, unit: visitorId(c, false) ?? undefined, ref: getCookie(c, 'hd_ref') || body.ref }))
  })
  app.get('/api/v1/bookings/:id', (c) => json(c, () => api.booking(c.req.param('id'))))
  app.post('/api/v1/bookings/:id/verify-badge', (c) => {
    if (!verifyLimit(clientIp(c))) return c.json({ error: 'Too many checks, wait a few minutes' }, 429)
    return json(c, () => api.verifyBadge(c.req.param('id')))
  })
  app.get('/api/v1/leaderboard', leaderboardJson)
  app.post('/api/v1/subscribe', async (c) => {
    if (!formLimit(clientIp(c))) return c.json({ error: 'Too many tries, wait a few minutes' }, 429)
    const body = (await c.req.json().catch(() => ({}))) as { email?: string; calendar?: string }
    return json(c, () => api.subscribe(body.email ?? '', body.calendar ?? ''))
  })

  // Admin: God Mode key from the vault. Hide a door that breaks the rules, see every booking.
  const admin = (c: Context) => !!opts.adminKey && c.req.header('authorization') === `Bearer ${opts.adminKey}`
  app.get('/api/v1/admin/bookings', (c) => (admin(c) ? c.json({ bookings: svc.store.list({ status: (c.req.query('status') as any) || undefined }) }) : c.json({ error: 'admin key required' }, 401)))
  app.post('/api/v1/admin/bookings/:id/:action{hide|show}', (c) => {
    if (!admin(c)) return c.json({ error: 'admin key required' }, 401)
    // Hiding a door also voids its referral commission (unless paid out already); showing it again does not restore it.
    const ok = svc.store.setStatus(c.req.param('id'), c.req.param('action') === 'hide' ? 'hidden' : 'live', svc.now())
    return ok ? c.json({ ok: true }) : c.json({ error: 'no such booking' }, 404)
  })
  // The referral ledger (src/referrals.ts): what is owed to whom, and marking it paid.
  const noAdmin = (c: Context) => c.json({ error: 'admin key required' }, 401)
  app.get('/api/v1/admin/commissions', (c) => {
    if (!admin(c)) return noAdmin(c)
    const status = c.req.query('status')
    if (status && !COMMISSION_STATUSES.includes(status as CommissionStatus)) return c.json({ error: `status is one of ${COMMISSION_STATUSES.join(', ')}` }, 400)
    const rows = svc.store.commissions({ status: (status as CommissionStatus) || undefined, code: c.req.query('code')?.toLowerCase() || undefined, site: c.req.query('site')?.toLowerCase() || undefined, limit: Number(c.req.query('limit')) || undefined })
    const totals: Record<string, { rows: number; commissionCents: number }> = {}
    for (const r of rows) {
      const t = (totals[r.status] ??= { rows: 0, commissionCents: 0 })
      t.rows++
      t.commissionCents += r.commissionCents
    }
    return c.json({ commissions: rows.map(commissionJson), totals })
  })
  app.get('/api/v1/admin/commissions/owed', (c) => {
    if (!admin(c)) return noAdmin(c)
    const owed = svc.store.owedByCode()
    return c.json({ owed: owed.map((o) => ({ ...o, owedUsd: o.owedCents / 100 })), totalOwedCents: owed.reduce((n, o) => n + o.owedCents, 0) })
  })
  const payoutRefOf = async (c: Context) => {
    const body = (await c.req.json().catch(() => ({}))) as { payoutRef?: unknown; code?: unknown; site?: unknown }
    return { payoutRef: String(body.payoutRef ?? '').trim().slice(0, 200), code: String(body.code ?? '').trim().toLowerCase(), site: String(body.site ?? '').trim().toLowerCase() }
  }
  // One payment for everything owed to a code on a site: {code, site, payoutRef}.
  app.post('/api/v1/admin/commissions/paid', async (c) => {
    if (!admin(c)) return noAdmin(c)
    const { payoutRef, code, site } = await payoutRefOf(c)
    if (!payoutRef) return c.json({ error: 'payoutRef is required' }, 400)
    if (!code || !site) return c.json({ error: 'code and site are required' }, 400)
    const rows = svc.store.markCodePaid(code, site, payoutRef, svc.now())
    return c.json({ ok: true, paid: rows.length, paidCents: rows.reduce((n, r) => n + r.commissionCents, 0), commissions: rows.map(commissionJson) })
  })
  app.post('/api/v1/admin/commissions/:id{\\d+}/:action{paid|void}', async (c) => {
    if (!admin(c)) return noAdmin(c)
    const row = svc.store.commission(Number(c.req.param('id')))
    if (!row) return c.json({ error: 'no such commission' }, 404)
    if (c.req.param('action') === 'void') {
      if (!svc.store.voidCommission(row.bookingId, 'admin', svc.now())) return c.json({ error: `this commission is ${row.status}; only pending or owed can be voided` }, 409)
      return c.json({ ok: true, commission: commissionJson(svc.store.commission(row.id)!) })
    }
    const { payoutRef } = await payoutRefOf(c)
    if (!payoutRef) return c.json({ error: 'payoutRef is required' }, 400)
    if (!svc.store.markCommissionPaid(row.id, payoutRef, svc.now())) return c.json({ error: `this commission is ${row.status}; only owed can be paid` }, 409)
    return c.json({ ok: true, commission: commissionJson(svc.store.commission(row.id)!) })
  })
  app.post('/api/v1/admin/send-daily', async (c) => (admin(c) ? c.json({ sent: await svc.dailySend(c.req.query('date') || undefined) }) : c.json({ error: 'admin key required' }, 401)))

  app.post('/hooks/coinpay', async (c) => {
    const r = svc.webhook(await c.req.text(), c.req.header('x-coinpay-signature'))
    return r.ok ? c.json({ ok: true, settled: !!r.settled, ...(r.voided ? { voided: true } : {}) }) : c.json({ error: 'rejected' }, (r.status ?? 400) as any)
  })

  // ------------------------------------------------------------ MCP (stateless streamable HTTP)
  app.all('/mcp', async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    const server = createMcpServer(api)
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  // ------------------------------------------------------------ crawlers and agents
  app.get('/robots.txt', (c) => c.text(`User-agent: *\nAllow: /\nDisallow: /booked/\nDisallow: /confirm/\nDisallow: /confirm-booking/\nDisallow: /unsubscribe/\nSitemap: ${svc.link('/sitemap.xml')}\n`))
  app.get('/sitemap.xml', (c) => {
    const urls = ['/', '/calendars', '/book', '/about', '/rules', '/developers', '/leaderboard', ...svc.calendars().flatMap((x) => [`/c/${x.slug}`, `/c/${x.slug}/${x.year}`])]
    return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${esc(svc.link(u))}</loc></url>`).join('')}</urlset>`, 200, { 'content-type': 'application/xml' })
  })
  app.get('/llms.txt', (c) => {
    const t = svc.terms()
    return c.text(
      `# holi.days\n\n> Advent-style calendars for every holiday and season: ${CALENDARS.length} calendars, one product behind each door, each door opening at 00:00 UTC on its day.\n\n## Read\n- [Every calendar](${svc.link('/api/v1/calendars')}): JSON\n- [Doors opening today](${svc.link('/api/v1/today')}): JSON\n- One calendar: ${svc.link('/api/v1/calendars/{slug}')}\n\n## Act\n- MCP: ${svc.link('/mcp')} (streamable HTTP, no key). Tools: list_calendars, get_calendar, get_door, doors_on, book_door, verify_badge, booking_status, referral_leaderboard, subscribe.\n- Book a door free with the holi.days badge: POST ${svc.link('/api/v1/book')} (path "badge", the default) returns the badge HTML to put on your site; then POST ${svc.link('/api/v1/bookings/{id}/verify-badge')} and click the link we email. Both done within 60 minutes: the door is live. One free door per email and per website.\n- Without the badge: path "paid" returns a CoinPay checkout_url. The price is A/B tested per booker ($9, $19 or $49); the response says which.\n- Referral programme: a paid door booked with a personal waitlist referral ref (ref "<code>.<site>") costs ${t.discountPct}% less, and the referrer earns ${t.commissionPct}% of what was paid. Terms as JSON: ${svc.link('/api/v1/referral-terms')}\n- Referral leaderboard: ${svc.link('/api/leaderboard')}\n- CLI: npx @profullstack/holidays\n\n## Calendars\n${svc.calendars().map((x) => `- [${x.name}](${x.page}): ${x.blurb} ${x.start} to ${x.end}. Free with the badge.`).join('\n')}\n`,
    )
  })

  app.notFound((c) => notFound(c))
  return app
}

/** The morning email: checked every 10 minutes, sent once per calendar per day after 07:00 UTC. */
export function startDailySend(svc: Service, hourUtc = 7): () => void {
  const tick = () => {
    if (new Date(svc.now()).getUTCHours() < hourUtc) return
    svc.dailySend().then(
      (r) => r.length && console.log('[holidays] daily send', JSON.stringify(r)),
      (e) => console.error('[holidays] daily send failed', e),
    )
  }
  const timer = setInterval(tick, 10 * 60_000)
  ;(timer as { unref?: () => void }).unref?.()
  tick()
  return () => clearInterval(timer)
}

/** The badge recheck: hourly tick; each free door is fetched about once a day (src/service.ts recheckBadges). */
export function startBadgeRecheck(svc: Service): () => void {
  let busy = false
  const tick = () => {
    if (busy) return
    busy = true
    svc
      .recheckBadges()
      .then(
        (r) => r.checked && console.log('[holidays] badge recheck', JSON.stringify(r)),
        (e) => console.error('[holidays] badge recheck failed', e),
      )
      .finally(() => (busy = false))
  }
  const timer = setInterval(tick, 60 * 60_000)
  ;(timer as { unref?: () => void }).unref?.()
  setTimeout(tick, 60_000)
  return () => clearInterval(timer)
}

if (import.meta.main) {
  const env = process.env
  const dbPath = env.DB_PATH ?? join(env.HOME ?? '.', '.local/share/holi-days/holidays.db')
  mkdirSync(dirname(dbPath), { recursive: true })
  const store = new Store(dbPath)
  const svc = new Service(store, {
    origin: html.ORIGIN,
    coinpay: env.COINPAY_API_KEY ? { apiKey: env.COINPAY_API_KEY, baseUrl: env.COINPAY_API_URL, webhookSecret: env.COINPAY_WEBHOOK_SECRET } : null,
    mailer: env.RESEND_API_KEY ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM ?? 'holi.days <holidays@pit.world>') : consoleMailer,
    ab: env.CRAWLPROOF_TOKEN ? crawlproofAb(env.CRAWLPROOF_TOKEN, { baseUrl: env.CRAWLPROOF_URL }) : undefined,
    referral: { ...termsFromEnv(env), verify: verifierFromEnv(env) },
  })
  const terms = svc.terms()
  console.log(`[holidays] referral programme: ${terms.commissionPct}% commission, ${terms.discountPct}% discount, sites ${terms.sites ? terms.sites.join(',') : 'any'}`)
  if (!env.REFERRAL_LOOKUP_URL?.trim()) console.log('[holidays] REFERRAL_LOOKUP_URL unset: referral codes are not checked (any well-formed code gets the discount; self-referral is not refused)')
  else if (!env.REFERRAL_LOOKUP_KEY?.trim()) console.error('[holidays] REFERRAL_LOOKUP_URL is set but REFERRAL_LOOKUP_KEY is not: every lookup fails, so no referral gets a discount or a commission')
  else console.log('[holidays] referral codes are checked against the waitlist lookup (fail closed)')
  if (env.CRAWLPROOF_TOKEN)
    ensurePriceExperiment(env.CRAWLPROOF_TOKEN, { baseUrl: env.CRAWLPROOF_URL }).then(
      (r) => console.log(`[holidays] abtest ${PRICE_EXPERIMENT}: ${r.ok ? (r.created ? 'created' : 'exists') : r.error}`),
      (e) => console.error('[holidays] abtest setup', e),
    )
  else console.log('[holidays] CRAWLPROOF_TOKEN unset: price arms assigned locally, no A/B events sent')
  const app = createApp(svc, { adminKey: env.HOLIDAYS_ADMIN_KEY })
  startRingFooterRefresh()
  startPitFooterRefresh('holi.days')
  startDailySend(svc)
  startBadgeRecheck(svc)
  const port = Number(env.PORT ?? 8840)
  Bun.serve({ port, hostname: env.HOST ?? '127.0.0.1', fetch: app.fetch, idleTimeout: 60 })
  console.log(`holi.days ${VERSION} on :${port} (${html.ORIGIN})`)
}
