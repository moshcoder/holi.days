import { afterEach, describe, expect, test } from 'bun:test'
import { signWebhook } from '@profullstack/coinpay-onboard'
import { Store } from '../src/db.ts'
import { type AbEvents, armFor, armPrice, emailUnit, PRICE_ARMS } from '../src/pricing.ts'
import { createApp } from '../src/server.ts'
import { Service } from '../src/service.ts'
import { fakeNet } from './helpers.ts'

const SECRET = 'whsec_test'
const BADGE = '<a href="https://holi.days.pit.world/c/advent/2026?ref=acme.example">holi.days</a>'
const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' }

/** A service at a fixed time, with a fake site to check, a mail outbox and a recording A/B client. */
function setup(now = '2026-12-02T12:00:00Z') {
  const clock = { t: Date.parse(now) }
  const mail: { to: string; subject: string; text: string }[] = []
  const events: { type: string; unit: string; arm: string; extra?: unknown }[] = []
  const ab: AbEvents = {
    exposure: (unit, arm) => void events.push({ type: 'exposure', unit, arm }),
    conversion: (unit, arm, path, id) => void events.push({ type: 'conversion', unit, arm, extra: { path, id } }),
    revenue: (unit, arm, amount, id) => void events.push({ type: 'revenue', unit, arm, extra: { amount, id } }),
    event: (unit, arm, name, id) => void events.push({ type: `event:${name}`, unit, arm, extra: { id } }),
  }
  const site = { body: `<html>${BADGE}</html>` }
  const net = fakeNet({ 'https://acme.example/': site, 'https://beta.example/': site })
  let sessions = 0
  const charged: number[] = []
  const coinpayFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    charged.push(body.amount)
    sessions++
    return new Response(JSON.stringify({ session: { id: `cs_${sessions}`, url: `https://coinpayportal.com/checkout/cs_${sessions}`, status: 'open', amount: body.amount } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const svc = new Service(new Store(), {
    origin: 'https://holi.days.pit.world',
    coinpay: { apiKey: 'cp_test', baseUrl: 'https://coinpay.test', webhookSecret: SECRET, fetch: coinpayFetch },
    mailer: async (to, subject, _html, text) => void mail.push({ to, subject, text }),
    now: () => clock.t,
    ab,
    net,
  })
  return { svc, app: createApp(svc), mail, events, clock, site, charged }
}

const acme = { calendar: 'advent', year: 2026, door: 10, name: 'Acme', url: 'https://acme.example/', tagline: 'Rockets', email: 'a@acme.example' }
const confirmToken = (mail: { subject: string; text: string }[]) => mail.find((m) => m.subject.startsWith('Confirm your holi.days door'))!.text.match(/\/confirm-booking\/([\w-]+)/)![1]!

describe('free with the badge', () => {
  test('book, verify, confirm email: live at $0, with A/B events', async () => {
    const { svc, mail, events } = setup()
    const r = await svc.book({ ...acme, unit: 'v_unit-one' })
    expect(r.path).toBe('badge')
    expect(r.priceUsd).toBe(0)
    expect(r.checkoutUrl).toBeUndefined()
    expect(r.badge!.html).toContain('?ref=acme.example')
    // Badge first: still waiting on the email.
    const v = await svc.verifyBadge(r.bookingId)
    expect(v.ok).toBe(true)
    expect(v.status).toBe('pending')
    expect(svc.door('advent', 2026, 10).door.taken).toBe(true)
    // Then the email link: live.
    expect(svc.confirmBookingEmail(confirmToken(mail))!.status).toBe('live')
    expect(mail.some((m) => m.subject.startsWith('Booked: Acme'))).toBe(true)
    const arm = armFor('v_unit-one')
    expect(events).toEqual([
      { type: 'event:badge_verified', unit: 'v_unit-one', arm, extra: { id: `badge_verified:${r.bookingId}` } },
      { type: 'conversion', unit: 'v_unit-one', arm, extra: { path: 'badge', id: r.bookingId } },
    ])
    expect(svc.store.badgeChecks(r.bookingId).map((c) => c.ok)).toEqual([true])
  })

  test('email first, then badge, also goes live; a lapsed hold does not', async () => {
    const { svc, mail, clock } = setup()
    const r = await svc.book(acme)
    expect(svc.confirmBookingEmail(confirmToken(mail))!.status).toBe('pending')
    expect((await svc.verifyBadge(r.bookingId)).status).toBe('live')

    const late = setup()
    const r2 = await late.svc.book(acme)
    await late.svc.verifyBadge(r2.bookingId)
    late.clock.t += 61 * 60_000
    const b = late.svc.confirmBookingEmail(confirmToken(late.mail))!
    expect(b.status).toBe('pending')
    expect(late.svc.booking(r2.bookingId)!.status).toBe('expired')
    expect(late.svc.door('advent', 2026, 10).door.taken).toBe(false)
    void clock
  })

  test('no badge on the site: not live, and the reason is given', async () => {
    const { svc, mail, site } = setup()
    site.body = '<html>no link here</html>'
    const r = await svc.book(acme)
    svc.confirmBookingEmail(confirmToken(mail))
    const v = await svc.verifyBadge(r.bookingId)
    expect(v.ok).toBe(false)
    expect(v.detail).toContain('No link to holi.days.pit.world')
    expect(v.status).toBe('pending')
  })

  test('one free door per email and per website domain, across calendars', async () => {
    const { svc } = setup()
    await svc.book(acme)
    await expect(svc.book({ ...acme, calendar: 'halloween', year: 2027, door: 3, url: 'https://beta.example/' })).rejects.toThrow(/already has a free door/)
    await expect(svc.book({ ...acme, calendar: 'halloween', year: 2027, door: 3, email: 'other@else.example', url: 'https://www.ACME.example/x' })).rejects.toThrow(/already has a free door/)
    // Paying is still open to them.
    const paid = await svc.book({ ...acme, calendar: 'halloween', year: 2027, door: 3, path: 'paid' })
    expect(paid.checkoutUrl).toContain('checkout')
    // A different person and site can take a free door.
    expect((await svc.book({ ...acme, door: 11, email: 'b@beta.example', url: 'https://beta.example/' })).path).toBe('badge')
  })

  test('web: the form books free and lands on the booking page; verify button works', async () => {
    const { app, svc, mail } = setup()
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '12', name: 'Acme', url: 'acme.example', tagline: 'Rockets', email: 'a@acme.example', path: 'badge' })
    const r = await app.request('/book', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', ...UA } })
    expect(r.status).toBe(303)
    const loc = r.headers.get('location')!
    expect(loc).toStartWith('/booked/bk_')
    const page = await (await app.request(loc)).text()
    expect(page).toContain('Verify badge')
    expect(page).toContain('ref=acme.example')
    const after = await (await app.request(`${loc}/verify`, { method: 'POST' })).text()
    expect(after).toContain('Badge found')
    const confirmed = await (await app.request(`/confirm-booking/${confirmToken(mail)}`)).text()
    expect(confirmed).toContain('Your door is booked')
    expect(svc.store.list()[0]!.status).toBe('live')
  })
})

describe('daily badge recheck', () => {
  async function liveFree() {
    const s = setup()
    const r = await s.svc.book(acme)
    await s.svc.verifyBadge(r.bookingId)
    s.svc.confirmBookingEmail(confirmToken(s.mail))
    expect(s.svc.booking(r.bookingId)!.status).toBe('live')
    return { ...s, id: r.bookingId }
  }

  test('a missing badge warns, then releases the door after 48 hours', async () => {
    const { svc, mail, clock, site, id } = await liveFree()
    // Checked at booking: not due again for a day.
    expect((await svc.recheckBadges()).checked).toBe(0)
    site.body = '<html>badge removed</html>'
    clock.t += 24 * 3_600_000
    expect(await svc.recheckBadges()).toEqual({ checked: 1, failing: 1, released: 0 })
    expect(mail.at(-1)!.subject).toContain('Action needed')
    clock.t += 24 * 3_600_000
    expect(await svc.recheckBadges()).toEqual({ checked: 1, failing: 1, released: 0 })
    expect(mail.filter((m) => m.subject.includes('Action needed'))).toHaveLength(1)
    clock.t += 24 * 3_600_000
    expect(await svc.recheckBadges()).toEqual({ checked: 1, failing: 0, released: 1 })
    expect(svc.booking(id)!.status).toBe('released')
    expect(mail.at(-1)!.subject).toStartWith('Released')
    expect(svc.door('advent', 2026, 10).door.taken).toBe(false)
    expect(svc.store.badgeChecks(id).filter((c) => c.kind === 'recheck').length).toBe(4)
  })

  test('restoring the badge in time clears the warning', async () => {
    const { svc, clock, site, id } = await liveFree()
    site.body = 'gone'
    clock.t += 24 * 3_600_000
    await svc.recheckBadges()
    expect(svc.booking(id)!.badgeFailingSince).not.toBeNull()
    site.body = BADGE
    clock.t += 24 * 3_600_000
    await svc.recheckBadges()
    expect(svc.booking(id)!.badgeFailingSince).toBeNull()
    clock.t += 72 * 3_600_000
    await svc.recheckBadges()
    expect(svc.booking(id)!.status).toBe('live')
  })

  test('checked once on the open date, then never again', async () => {
    const { svc, clock } = await liveFree()
    clock.t = Date.parse('2026-12-09T23:00:00Z')
    expect((await svc.recheckBadges()).checked).toBe(1)
    clock.t = Date.parse('2026-12-10T00:30:00Z')
    expect((await svc.recheckBadges()).checked).toBe(1)
    clock.t = Date.parse('2026-12-10T05:00:00Z')
    expect((await svc.recheckBadges()).checked).toBe(0)
    clock.t = Date.parse('2026-12-11T05:00:00Z')
    expect((await svc.recheckBadges()).checked).toBe(0)
  })
})

describe('price A/B test', () => {
  afterEach(() => {
    delete process.env.DOOR_PRICE_ARM
  })

  test('arms are deterministic, cover $9/$19/$49, and can be pinned', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 300; i++) seen.add(armFor(`v_${i}`))
    expect([...seen].sort()).toEqual(PRICE_ARMS.map((a) => a.key).sort())
    expect(armFor('v_same')).toBe(armFor('v_same'))
    process.env.DOOR_PRICE_ARM = 'p19'
    expect(armFor('v_anything')).toBe('p19')
  })

  test('the arm price is shown, stored on the hold, charged, and reported on settle', async () => {
    const { svc, events, charged } = setup()
    const unit = [...Array(50).keys()].map((i) => `v_u${i}`).find((u) => armFor(u) === 'p9')!
    const r = await svc.book({ ...acme, path: 'paid', unit })
    expect(r.priceUsd).toBe(9)
    expect(charged).toEqual([9])
    const b = svc.store.get(r.bookingId)!
    expect([b.arm, b.unit, b.priceUsd, b.path]).toEqual(['p9', unit, 9, 'paid'])
    const raw = JSON.stringify({ id: 'evt_1', type: 'payment.confirmed', data: { payment_id: 'pay_1', status: 'confirmed', checkout_session_id: r.sessionId, metadata: { booking_id: r.bookingId } } })
    expect(svc.webhook(raw, signWebhook(raw, SECRET, svc.now())).settled).toBe(true)
    expect(events).toEqual([
      { type: 'conversion', unit, arm: 'p9', extra: { path: 'paid', id: r.bookingId } },
      { type: 'revenue', unit, arm: 'p9', extra: { amount: 9, id: r.bookingId } },
    ])
  })

  test('API callers without a cookie are priced by a hash of their email', async () => {
    const { svc } = setup()
    const r = await svc.book({ ...acme, path: 'paid' })
    expect(r.priceUsd).toBe(armPrice(armFor(emailUnit(acme.email))))
    expect(svc.store.get(r.bookingId)!.unit).toBe(emailUnit(acme.email))
    expect(emailUnit(acme.email)).not.toContain('acme')
  })

  test('the booking page logs one exposure for the visitor and shows their price', async () => {
    const { app, events } = setup()
    const r = await app.request('/book/advent/2026/3', { headers: UA })
    const html = await r.text()
    const vid = r.headers.get('set-cookie')!.match(/hd_vid=(v_[\w-]+)/)![1]!
    const price = armPrice(armFor(vid))
    expect(html).toContain('Free with our badge</b>, or $' + price + ' without it')
    expect(html).toContain('Book this door free')
    expect(events).toEqual([{ type: 'exposure', unit: vid, arm: armFor(vid) }])
    // Bots are not exposures.
    await app.request('/book/advent/2026/3', { headers: { 'user-agent': 'Googlebot/2.1' } })
    expect(events).toHaveLength(1)
  })
})

describe('referral leaderboard', () => {
  const visit = (app: ReturnType<typeof setup>['app'], ref: string, cookie = '', ua: Record<string, string> = UA) => app.request(`/c/advent/2026?ref=${ref}`, { headers: { ...ua, ...(cookie ? { cookie } : {}) } })
  const cookiesOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

  test('visits dedupe per visitor per ref per day; bots are not counted', async () => {
    const { app, svc, clock } = setup()
    const first = await visit(app, 'acme.example')
    const jar = cookiesOf(first)
    expect(first.headers.getSetCookie().find((c) => c.startsWith('hd_ref='))).toContain('Max-Age=2592000')
    await visit(app, 'acme.example', jar)
    await visit(app, 'www.acme.example', jar)
    expect(svc.store.referralStats('acme.example').visits).toBe(1)
    await visit(app, 'acme.example') // a new visitor
    await visit(app, 'acme.example', '', { 'user-agent': 'curl/8.0' })
    await visit(app, 'acme.example', '', {})
    expect(svc.store.referralStats('acme.example').visits).toBe(2)
    clock.t += 86_400_000
    await visit(app, 'acme.example', jar)
    expect(svc.store.referralStats('acme.example').visits).toBe(3)
  })

  test('first-touch attribution, and only sites with a booked door are listed', async () => {
    const { app, svc, mail } = setup()
    // acme books a door with its badge.
    const a = await svc.book(acme)
    await svc.verifyBadge(a.bookingId)
    svc.confirmBookingEmail(confirmToken(mail))
    // A visitor from acme's badge (then from spam) books a door.
    const jar = cookiesOf(await visit(app, 'acme.example'))
    await visit(app, 'spam.example', jar)
    await visit(app, 'spam.example')
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '20', name: 'Beta', url: 'beta.example', tagline: 't', email: 'b@beta.example' })
    await app.request('/book', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar, ...UA } })
    const beta = svc.store.list().find((b) => b.name === 'Beta')!
    expect(beta.ref).toBe('acme.example')
    // Not live yet: not counted.
    expect(svc.store.referralStats('acme.example').bookings).toBe(0)
    await svc.verifyBadge(beta.id)
    svc.confirmBookingEmail(beta.confirmToken!)
    const lb = svc.leaderboard()
    expect(lb.allTime).toEqual([
      { site: 'acme.example', visits: 1, bookings: 1 },
      { site: 'beta.example', visits: 0, bookings: 0 },
    ].filter((r) => r.visits || r.bookings))
    expect(JSON.stringify(lb)).not.toContain('spam.example')
    expect(lb.season.rows[0]!.site).toBe('acme.example')
    const page = await (await app.request('/leaderboard?ref=acme.example')).text()
    expect(page).toContain('class="mine"')
    expect(page).toContain('rel="nofollow ugc noopener"')
    expect(page).not.toContain('spam.example')
    const json = await (await app.request('/api/leaderboard')).json()
    expect(json.allTime[0].site).toBe('acme.example')
    // The booker sees their own numbers.
    expect(svc.booking(a.bookingId)!.referrals).toMatchObject({ site: 'acme.example', visits: 1, bookings: 1 })
  })

  test('a site does not refer itself', async () => {
    const { app, svc, mail } = setup()
    const jar = cookiesOf(await visit(app, 'acme.example'))
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '15', name: 'Acme', url: 'acme.example', tagline: 't', email: 'a@acme.example' })
    await app.request('/book', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: jar, ...UA } })
    const b = svc.store.list()[0]!
    expect(b.ref).toBeNull()
    await svc.verifyBadge(b.id)
    svc.confirmBookingEmail(confirmToken(mail))
    expect(svc.leaderboard().allTime).toEqual([{ site: 'acme.example', visits: 1, bookings: 0 }])
  })
})

describe('badge svg and MCP', () => {
  test('svg is served cross-origin; MCP lists the new tools', async () => {
    const { app } = setup()
    const r = await app.request('/badge/advent.svg?theme=dark')
    expect(r.headers.get('content-type')).toContain('image/svg+xml')
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
    expect(await r.text()).toContain('Advent')
    const m = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const names = (await m.json()).result.tools.map((t: any) => t.name)
    expect(names).toEqual(expect.arrayContaining(['verify_badge', 'referral_leaderboard', 'book_door']))
  })
})
