import { describe, expect, test } from 'bun:test'
import { signWebhook } from '@profullstack/coinpay-onboard'
import { Store } from '../src/db.ts'
import { createApp } from '../src/server.ts'
import { armFor, armPrice, emailUnit } from '../src/pricing.ts'
import { Service } from '../src/service.ts'

const SECRET = 'whsec_test'

/** A service frozen at a date, with a fake CoinPay and a mail outbox. */
function setup(now = '2026-11-20T12:00:00Z') {
  const clock = { t: Date.parse(now) }
  const mail: { to: string; subject: string; text: string }[] = []
  let sessions = 0
  const coinpayFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sessions++
    return new Response(JSON.stringify({ session: { id: `cs_${sessions}`, url: `https://coinpayportal.com/checkout/cs_${sessions}`, status: 'open', amount: body.amount, methods: ['BTC', 'PAYPAL'] } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const svc = new Service(new Store(), {
    origin: 'https://holi.days.pit.world',
    coinpay: { apiKey: 'cp_test', baseUrl: 'https://coinpay.test', webhookSecret: SECRET, fetch: coinpayFetch },
    mailer: async (to, subject, _html, text) => void mail.push({ to, subject, text }),
    now: () => clock.t,
  })
  const app = createApp(svc, { adminKey: 'admin' })
  return { svc, app, mail, clock }
}

const product = { name: 'Acme', url: 'acme.example', tagline: 'Rockets for everyone', email: 'buyer@example.com', path: 'paid' as const }

function paid(svc: Service, sessionId: string, bookingId: string) {
  const raw = JSON.stringify({ id: 'evt_1', type: 'payment.confirmed', data: { payment_id: 'pay_1', status: 'confirmed', checkout_session_id: sessionId, metadata: { booking_id: bookingId } } })
  return svc.webhook(raw, signWebhook(raw, SECRET, svc.now()))
}

describe('booking', () => {
  test('hold, pay, live; the door is surprise until it opens', async () => {
    const { svc, app, mail, clock } = setup()
    const r = await svc.book({ calendar: 'advent', year: 2026, door: 5, ...product })
    expect(r.checkoutUrl).toContain('coinpayportal.com/checkout/')
    expect(r.priceUsd).toBe(armPrice(armFor(emailUnit('buyer@example.com'))))
    // Held: nobody else can take door 5.
    await expect(svc.book({ calendar: 'advent', year: 2026, door: 5, ...product })).rejects.toThrow(/taken/)
    expect(paid(svc, r.sessionId!, r.bookingId)).toEqual({ ok: true, settled: true })
    expect(svc.booking(r.bookingId)!.status).toBe('live')
    await Bun.sleep(5)
    expect(mail.some((m) => m.subject.startsWith('Booked: Acme'))).toBe(true)
    // Before it opens: taken, no product.
    let d = svc.door('advent', 2026, 5).door
    expect(d.state).toBe('locked')
    expect(d.taken).toBe(true)
    expect(d.product).toBeNull()
    // On the day: Acme.
    clock.t = Date.parse('2026-12-05T00:00:01Z')
    d = svc.door('advent', 2026, 5).door
    expect(d.state).toBe('today')
    expect(d.product!.name).toBe('Acme')
    const page = await (await app.request('/c/advent/2026/5')).text()
    expect(page).toContain('Acme')
    expect(page).toContain('Rockets for everyone')
  })

  test('a lapsed hold frees the door; a bad signature is refused; a paid webhook settles once', async () => {
    const { svc, clock } = setup()
    const a = await svc.book({ calendar: 'halloween', year: 2027, door: 31, ...product })
    clock.t += 61 * 60_000
    const b = await svc.book({ calendar: 'halloween', year: 2027, door: 31, ...product, name: 'Other' })
    expect(b.bookingId).not.toBe(a.bookingId)
    // The first buyer pays late: the door went to someone else, so it is not settled.
    expect(paid(svc, a.sessionId!, a.bookingId).settled).toBe(false)
    expect(svc.webhook('{}', 't=1,v1=00')).toEqual({ ok: false, status: 401 })
    expect(paid(svc, b.sessionId!, b.bookingId).settled).toBe(true)
    expect(paid(svc, b.sessionId!, b.bookingId).settled).toBe(false)
  })

  test('refuses opened doors, bad input and unknown calendars', async () => {
    const { svc } = setup()
    await expect(svc.book({ calendar: 'advent', year: 2025, door: 1, ...product })).rejects.toThrow()
    await expect(svc.book({ calendar: 'advent', year: 2026, door: 1, ...product, url: 'not a url' })).rejects.toThrow(/URL/)
    await expect(svc.book({ calendar: 'advent', year: 2026, door: 1, ...product, email: 'nope' })).rejects.toThrow(/email/)
    await expect(svc.book({ calendar: 'nope', year: 2026, door: 1, ...product })).rejects.toThrow(/No calendar/)
    await expect(svc.book({ calendar: 'advent', year: 2026, door: 99, ...product })).rejects.toThrow(/no door/)
  })
})

describe('web and API', () => {
  test('pages render', async () => {
    const { app } = setup()
    for (const path of ['/', '/calendars', '/today', '/book', '/book/advent', '/book/advent/2026/3', '/c/advent', '/c/advent/2026', '/c/lunar-new-year', '/about', '/rules', '/developers', '/llms.txt', '/robots.txt', '/sitemap.xml', '/feed.xml', '/c/advent/feed.xml', '/health']) {
      const r = await app.request(path)
      expect({ path, status: r.status }).toEqual({ path, status: 200 })
    }
    expect((await app.request('/c/nope')).status).toBe(404)
  })

  test('form booking redirects to CoinPay', async () => {
    const { app } = setup()
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '7', ...product })
    const r = await app.request('/book', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(r.status).toBe(303)
    expect(r.headers.get('location')).toContain('coinpayportal.com/checkout/')
    const bad = await app.request('/book', { method: 'POST', body: new URLSearchParams({ calendar: 'advent', year: '2026', door: '7', ...product, url: '' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(bad.status).toBe(400)
  })

  test('API reads and books', async () => {
    const { app } = setup()
    const cals = await (await app.request('/api/v1/calendars')).json()
    expect(cals.calendars.length).toBeGreaterThan(30)
    const adv = await (await app.request('/api/v1/calendars/advent?year=2026')).json()
    expect(adv.doors).toHaveLength(24)
    const r = await app.request('/api/v1/book', { method: 'POST', body: JSON.stringify({ calendar: 'advent', year: 2026, door: 9, ...product }), headers: { 'content-type': 'application/json' } })
    const body = await r.json()
    expect(body.checkoutUrl).toContain('checkout')
    const st = await (await app.request(`/api/v1/bookings/${body.bookingId}`)).json()
    expect(st.status).toBe('pending')
    expect((await app.request('/api/v1/admin/bookings')).status).toBe(401)
    expect((await app.request('/api/v1/admin/bookings', { headers: { authorization: 'Bearer admin' } })).status).toBe(200)
  })

  test('ics feed has every door', async () => {
    const { app } = setup()
    const r = await app.request('/c/hanukkah.ics')
    expect(r.headers.get('content-type')).toContain('text/calendar')
    const t = await r.text()
    expect(t.match(/BEGIN:VEVENT/g)!.length).toBeGreaterThanOrEqual(8)
    expect(t).toContain('DTSTART;VALUE=DATE:20261205')
  })

  test('MCP over HTTP lists tools', async () => {
    const { app } = setup()
    const r = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const body = await r.json()
    expect(body.result.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['list_calendars', 'get_calendar', 'book_door', 'doors_on']))
  })
})

describe('email', () => {
  test('subscribe, confirm, daily send once', async () => {
    const { svc, app, mail, clock } = setup()
    await svc.subscribe('fan@example.com', 'advent')
    const link = mail.at(-1)!.text.match(/\/confirm\/([\w-]+)/)![1]!
    expect((await app.request(`/confirm/${link}`)).status).toBe(200)
    clock.t = Date.parse('2026-12-03T08:00:00Z')
    const first = await svc.dailySend()
    expect(first.find((x) => x.calendar === 'advent')!.sent).toBe(1)
    expect(mail.at(-1)!.subject).toContain('Advent door 3')
    expect((await svc.dailySend()).length).toBe(0)
  })
})
