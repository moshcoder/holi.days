/**
 * holi.days: the web site, the API (/api/v1), the MCP server (/mcp), the feeds
 * and the CoinPay webhook, from one Hono app on Bun.
 *
 * Env: PORT (8840), PUBLIC_URL, DB_PATH, HOLIDAYS_ADMIN_KEY, RESEND_API_KEY,
 * MAIL_FROM, COINPAY_API_KEY, COINPAY_API_URL, COINPAY_WEBHOOK_SECRET,
 * CRAWLPROOF_SITE. Secrets come from the vault profullstack/holi-days--prod.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { type Context, Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { CALENDARS, calendar, edition } from './calendars.ts'
import type { Backend, BookInput } from './client.ts'
import { Store } from './db.ts'
import { ics, rss } from './feeds.ts'
import * as html from './html.ts'
import { createMcpServer } from './mcp.ts'
import { startPitFooterRefresh } from './pit-footer.ts'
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
export function localBackend(svc: Service): Backend {
  const years = (slug: string) => {
    const c = calendar(slug)!
    const y = Number(svc.today().slice(0, 4))
    return [y - 1, y, y + 1, y + 2].filter((yr) => {
      const e = edition(c, yr)
      return e && e.end >= svc.today()
    })
  }
  return {
    calendars: async () => svc.calendars(),
    calendar: async (slug, year) => {
      const e = svc.edition(slug, year)
      return { calendar: svc.summary(e.calendar, e), doors: svc.doors(e), years: years(slug) }
    },
    door: async (slug, year, n) => svc.door(slug, year, n),
    day: async (date) => ({ date: date ?? svc.today(), doors: svc.day(date) }),
    book: (input) => svc.book(input),
    booking: async (id) => {
      const b = svc.booking(id)
      if (!b) throw new InputError('No such booking')
      return b
    },
    subscribe: (email, cal) => svc.subscribe(email, cal),
  }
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

const clientIp = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || c.req.header('x-real-ip') || 'local'

export function createApp(svc: Service, opts: { adminKey?: string } = {}) {
  const app = new Hono()
  const api = localBackend(svc)
  const formLimit = limiter(20, 60 * 60_000)

  app.use('*', async (c, next) => {
    await next()
    if (!c.res.headers.has('content-security-policy')) c.header('content-security-policy', CSP)
    c.header('x-content-type-options', 'nosniff')
    c.header('referrer-policy', 'strict-origin-when-cross-origin')
  })

  // First touch wins: a visitor sent by a widget (?ref=<site>) stays that site's for 30 days.
  app.use('*', async (c, next) => {
    const ref = cleanRef(c.req.query('ref'))
    if (ref && !getCookie(c, 'hd_ref')) setCookie(c, 'hd_ref', ref, { path: '/', maxAge: 30 * 86_400, sameSite: 'Lax', secure: true, httpOnly: true })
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
  app.get('/about', (c) => page(c, html.aboutPage(CALENDARS.length)))
  app.get('/rules', (c) => page(c, html.rulesPage()))
  app.get('/developers', (c) => page(c, html.developersPage()))

  app.get('/c/:file{[a-z0-9-]+\\.ics}', (c) => {
    const body = ics(svc, c.req.param('file').replace(/\.ics$/, ''))
    if (!body) return notFound(c)
    return c.body(body, 200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'public, max-age=3600' })
  })
  app.get('/c/:slug/feed.xml', (c) => (calendar(c.req.param('slug')) ? c.body(rss(svc, c.req.param('slug')), 200, { 'content-type': 'application/rss+xml; charset=utf-8' }) : notFound(c)))
  app.get('/feed.xml', (c) => c.body(rss(svc, null), 200, { 'content-type': 'application/rss+xml; charset=utf-8' }))

  const calendarView = async (c: Context, slug: string, year?: number, flash = '') => {
    try {
      const v = await api.calendar(slug, year)
      return page(c, html.calendarPage(v.calendar, v.doors, v.years, flash))
    } catch (e) {
      return fail(c, e)
    }
  }
  app.get('/c/:slug', (c) => calendarView(c, c.req.param('slug')))
  app.get('/c/:slug/:year{\\d{4}}', (c) => calendarView(c, c.req.param('slug'), Number(c.req.param('year'))))
  app.get('/c/:slug/:year{\\d{4}}/:n{\\d+}', (c) => {
    try {
      const { calendar: cal, door } = svc.door(c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n')))
      return page(c, html.doorPage(cal, door))
    } catch (e) {
      return fail(c, e)
    }
  })

  // ------------------------------------------------------------ booking (web)
  app.get('/book', (c) => page(c, html.bookPickPage(svc.calendars())))
  const bookForm = (c: Context, slug: string, year?: number, n?: number) => {
    try {
      const e = svc.edition(slug, year)
      // A widget link can prefill: ?ref=<site>&url=&name=&tagline=
      const pre: Record<string, string> = {}
      for (const k of ['ref', 'url', 'name', 'tagline']) {
        const v = c.req.query(k)
        if (v) pre[k] = v.slice(0, 200)
      }
      return page(c, html.bookFormPage(svc.summary(e.calendar, e), svc.doors(e), n ?? null, null, pre))
    } catch (err) {
      return fail(c, err)
    }
  }
  app.get('/book/:slug', (c) => bookForm(c, c.req.param('slug')))
  app.get('/book/:slug/:year{\\d{4}}', (c) => bookForm(c, c.req.param('slug'), Number(c.req.param('year'))))
  app.get('/book/:slug/:year{\\d{4}}/:n{\\d+}', (c) => bookForm(c, c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n'))))
  app.post('/book', async (c) => {
    const f = Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, String(v)]))
    if (!formLimit(clientIp(c))) return page(c, html.messagePage('Slow down', '<p>Too many tries from here. Wait a few minutes.</p>'), 429)
    try {
      const r = await svc.book({ calendar: f.calendar ?? '', year: Number(f.year), door: Number(f.door), name: f.name ?? '', url: f.url ?? '', tagline: f.tagline ?? '', description: f.description, logoUrl: f.logoUrl, highlights: f.highlights, email: f.email ?? '', ref: f.ref || getCookie(c, 'hd_ref') })
      return c.redirect(r.checkoutUrl, 303)
    } catch (e) {
      if (!(e instanceof InputError) && !(e instanceof Error)) throw e
      try {
        const ed = svc.edition(f.calendar ?? '', Number(f.year) || undefined)
        const err = { message: e.message, field: e instanceof InputError ? e.field : undefined }
        return page(c, html.bookFormPage(svc.summary(ed.calendar, ed), svc.doors(ed), Number(f.door) || null, err, f), e instanceof InputError ? 400 : 502)
      } catch (e2) {
        return fail(c, e2)
      }
    }
  })
  app.get('/booked/:id', (c) => {
    const b = svc.booking(c.req.param('id'))
    if (!b) return notFound(c, 'That booking')
    const body =
      b.status === 'live'
        ? `<p><b>${esc(b.name)}</b> is behind door ${b.door} of ${esc(b.calendarName)} ${b.year}. It opens ${html.longDate(b.date)} at 00:00 UTC.</p><p><a class="btn" href="${esc(b.page.replace(html.ORIGIN, ''))}">See your door</a></p><p class="muted">Tell your people to subscribe to <a href="/c/${esc(b.calendar)}">${esc(b.calendarName)}</a> so they see it the morning it opens.</p>`
        : b.status === 'pending'
          ? '<p>We are waiting for CoinPay to confirm the payment. Crypto can take a few minutes. This page updates when you reload it, and we email you when the door is yours.</p>'
          : `<p>This booking is ${esc(b.status)}. If you paid, reply to the CoinPay receipt and we will sort it out.</p>`
    return page(c, html.messagePage(b.status === 'live' ? 'Your door is booked' : 'Almost there', body, `/booked/${b.id}`))
  })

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
  app.get('/api/v1/calendars', (c) => json(c, async () => ({ calendars: await api.calendars() })))
  app.get('/api/v1/calendars/:slug', (c) => json(c, () => api.calendar(c.req.param('slug'), c.req.query('year') ? Number(c.req.query('year')) : undefined)))
  app.get('/api/v1/calendars/:slug/:year{\\d{4}}/doors/:n{\\d+}', (c) => json(c, () => api.door(c.req.param('slug'), Number(c.req.param('year')), Number(c.req.param('n')))))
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
    if (!formLimit(clientIp(c))) return c.json({ error: 'Too many tries, wait a few minutes' }, 429)
    const body = (await c.req.json().catch(() => ({}))) as BookInput
    return json(c, () => api.book(body))
  })
  app.get('/api/v1/bookings/:id', (c) => json(c, () => api.booking(c.req.param('id'))))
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
    const ok = svc.store.setStatus(c.req.param('id'), c.req.param('action') === 'hide' ? 'hidden' : 'live')
    return ok ? c.json({ ok: true }) : c.json({ error: 'no such booking' }, 404)
  })
  app.post('/api/v1/admin/send-daily', async (c) => (admin(c) ? c.json({ sent: await svc.dailySend(c.req.query('date') || undefined) }) : c.json({ error: 'admin key required' }, 401)))

  app.post('/hooks/coinpay', async (c) => {
    const r = svc.webhook(await c.req.text(), c.req.header('x-coinpay-signature'))
    return r.ok ? c.json({ ok: true, settled: !!r.settled }) : c.json({ error: 'rejected' }, (r.status ?? 400) as any)
  })

  // ------------------------------------------------------------ MCP (stateless streamable HTTP)
  app.all('/mcp', async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    const server = createMcpServer(api)
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  // ------------------------------------------------------------ crawlers and agents
  app.get('/robots.txt', (c) => c.text(`User-agent: *\nAllow: /\nDisallow: /booked/\nDisallow: /confirm/\nDisallow: /unsubscribe/\nSitemap: ${svc.link('/sitemap.xml')}\n`))
  app.get('/sitemap.xml', (c) => {
    const urls = ['/', '/calendars', '/book', '/about', '/rules', '/developers', ...svc.calendars().flatMap((x) => [`/c/${x.slug}`, `/c/${x.slug}/${x.year}`])]
    return c.body(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${esc(svc.link(u))}</loc></url>`).join('')}</urlset>`, 200, { 'content-type': 'application/xml' })
  })
  app.get('/llms.txt', (c) =>
    c.text(
      `# holi.days\n\n> Advent-style calendars for every holiday and season: ${CALENDARS.length} calendars, one product behind each door, each door opening at 00:00 UTC on its day.\n\n## Read\n- [Every calendar](${svc.link('/api/v1/calendars')}): JSON\n- [Doors opening today](${svc.link('/api/v1/today')}): JSON\n- One calendar: ${svc.link('/api/v1/calendars/{slug}')}\n\n## Act\n- MCP: ${svc.link('/mcp')} (streamable HTTP, no key). Tools: list_calendars, get_calendar, get_door, doors_on, book_door, booking_status, subscribe.\n- Book a door: POST ${svc.link('/api/v1/book')} returns a CoinPay checkout_url.\n- CLI: npx @profullstack/holidays\n\n## Calendars\n${svc.calendars().map((x) => `- [${x.name}](${x.page}): ${x.blurb} ${x.start} to ${x.end}, $${x.price}/door`).join('\n')}\n`,
    ),
  )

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

if (import.meta.main) {
  const env = process.env
  const dbPath = env.DB_PATH ?? join(env.HOME ?? '.', '.local/share/holi-days/holidays.db')
  mkdirSync(dirname(dbPath), { recursive: true })
  const store = new Store(dbPath)
  const svc = new Service(store, {
    origin: html.ORIGIN,
    coinpay: env.COINPAY_API_KEY ? { apiKey: env.COINPAY_API_KEY, baseUrl: env.COINPAY_API_URL, webhookSecret: env.COINPAY_WEBHOOK_SECRET } : null,
    mailer: env.RESEND_API_KEY ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM ?? 'holi.days <holidays@pit.world>') : consoleMailer,
  })
  const app = createApp(svc, { adminKey: env.HOLIDAYS_ADMIN_KEY })
  startRingFooterRefresh()
  startPitFooterRefresh('holi.days')
  startDailySend(svc)
  const port = Number(env.PORT ?? 8840)
  Bun.serve({ port, hostname: env.HOST ?? '127.0.0.1', fetch: app.fetch, idleTimeout: 60 })
  console.log(`holi.days ${VERSION} on :${port} (${html.ORIGIN})`)
}
