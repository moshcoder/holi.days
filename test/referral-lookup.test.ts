/**
 * The waitlist lookup (REFERRAL_LOOKUP_URL): a personal ref carries money only
 * for a code that exists and a buyer who is not its owner, and a lookup that
 * cannot answer means no money. In every case the page, the checkout amount
 * and the ledger must say the same thing.
 */
import { describe, expect, test } from 'bun:test'
import { Store } from '../src/db.ts'
import { armFor, armPrice } from '../src/pricing.ts'
import { httpLookup, normalizeEmail, quote, referralVerifier, usd, verifierFromEnv } from '../src/referrals.ts'
import { createApp } from '../src/server.ts'
import { Service } from '../src/service.ts'
import { fakeNet } from './helpers.ts'

const URL_ = 'https://moshcoding.test/api/waitlist/referrals/lookup'
const KEY = 'lookup-key-for-tests'
const SITE = 'comp.lang.pit.world'
const CODE = 'k3m9x2pq'
const REF = `${CODE}.${SITE}`
const OWNER = 'Ref.Errer+list@GoogleMail.com'
const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' }
const ADMIN = { authorization: 'Bearer admin' }

const unitFor = (arm: string) => {
  for (let i = 0; i < 10_000; i++) if (armFor(`v_unit${i}`, '') === arm) return `v_unit${i}`
  throw new Error(`no unit for ${arm}`)
}

type Mode = 'ok' | 'down' | 'slow' | 'html' | 'shape' | '401' | '500'

/** A fake moshcoding: answers the lookup the way the real route does, or misbehaves on request. */
function fakeWaitlist(owners: Record<string, string> = { [REF]: OWNER }) {
  const state = { mode: 'ok' as Mode }
  const calls: { code: string; site: string; email?: string; auth: string | null }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    expect(String(url)).toBe(URL_)
    const body = JSON.parse(String(init.body))
    calls.push({ ...body, auth: new Headers(init.headers).get('authorization') })
    if (state.mode === 'down') throw new Error('ECONNREFUSED')
    if (state.mode === 'slow') return new Promise<Response>(() => {}) // never answers, and ignores the abort signal
    if (state.mode === 'html') return new Response('<html>Bad gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    if (state.mode === 'shape') return new Response(JSON.stringify({ exists: 'yes', self: 0 }), { status: 200 })
    if (state.mode === '401') return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })
    if (state.mode === '500') return new Response(JSON.stringify({ error: 'lookup unavailable' }), { status: 500 })
    const owner = owners[`${body.code}.${body.site}`]
    return new Response(JSON.stringify({ exists: !!owner, self: !!owner && !!body.email && normalizeEmail(owner) === normalizeEmail(body.email) }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { state, calls, fetchImpl }
}

function setup(opts: { waitlist?: ReturnType<typeof fakeWaitlist> | null; timeoutMs?: number; key?: string } = {}) {
  const clock = { t: Date.parse('2026-11-20T12:00:00Z') }
  const waitlist = opts.waitlist === null ? null : (opts.waitlist ?? fakeWaitlist())
  const logs: string[] = []
  const checkouts: { amount: number; metadata: Record<string, unknown>; customerEmail?: string }[] = []
  const coinpayFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    checkouts.push({ amount: body.amount, metadata: body.metadata })
    const n = checkouts.length
    return new Response(JSON.stringify({ session: { id: `cs_${n}`, url: `https://coinpayportal.com/checkout/cs_${n}`, status: 'open', amount: body.amount, methods: ['BTC'] } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const verify = waitlist ? referralVerifier(httpLookup({ url: URL_, key: opts.key ?? KEY, fetch: waitlist.fetchImpl, timeoutMs: opts.timeoutMs ?? 200 }), { now: () => clock.t, log: (m) => void logs.push(m) }) : undefined
  const svc = new Service(new Store(), {
    origin: 'https://holi.days.pit.world',
    coinpay: { apiKey: 'cp_test', baseUrl: 'https://coinpay.test', webhookSecret: 'whsec_test', fetch: coinpayFetch },
    mailer: async () => {},
    now: () => clock.t,
    net: fakeNet({}),
    referral: { sites: ['.pit.world'], verify },
  })
  return { svc, app: createApp(svc, { adminKey: 'admin' }), clock, waitlist: waitlist!, checkouts, logs }
}

const product = { name: 'Acme', url: 'acme.example', tagline: 'Rockets for everyone', email: 'buyer@example.com', path: 'paid' as const }
let door = 0
const book = (svc: Service, extra: Record<string, unknown> = {}) => svc.book({ calendar: 'advent', year: 2026, door: 1 + (door++ % 24), ...product, ...extra })

/** What the charge, the ledger and the booking status say about one booking: they must agree. */
async function agreed(t: ReturnType<typeof setup>, r: Awaited<ReturnType<typeof book>>, want: { paid: number; referred: boolean }) {
  expect(r.priceUsd).toBe(want.paid)
  expect(t.checkouts.at(-1)!.amount).toBe(want.paid)
  const row = t.svc.store.commissionFor(r.bookingId)
  const st = t.svc.booking(r.bookingId)!
  expect(st.priceUsd).toBe(want.paid)
  const page = await (await t.app.request(`/booked/${r.bookingId}`, { headers: UA })).text()
  expect(page).toContain(`Amount due: <b>${usd(Math.round(want.paid * 100))}</b>`)
  if (want.referred) {
    expect(row).toMatchObject({ status: 'pending', paidCents: Math.round(want.paid * 100) })
    expect(st.discountUsd).toBe(r.discountUsd!)
    expect(t.checkouts.at(-1)!.metadata.referral_code).toBeDefined()
    expect(page).toContain('referral discount')
  } else {
    expect(row).toBeNull()
    expect(r.discountUsd).toBeUndefined()
    expect(r.discountPct).toBeUndefined()
    expect(st.discountUsd).toBeUndefined()
    expect(t.checkouts.at(-1)!.metadata.referral_code).toBeUndefined()
    expect(page).not.toContain('referral discount')
    expect(t.svc.store.commissions()).toEqual([])
  }
}

describe('the lookup client', () => {
  test('posts code, site and email with the bearer key, and reads exactly two booleans', async () => {
    const w = fakeWaitlist()
    const lookup = httpLookup({ url: URL_, key: KEY, fetch: w.fetchImpl, timeoutMs: 200 })
    expect(await lookup(CODE, SITE)).toEqual({ exists: true, self: false })
    expect(await lookup(CODE, SITE, 'referrer@gmail.com')).toEqual({ exists: true, self: true })
    expect(await lookup('zzzz9999', SITE, 'referrer@gmail.com')).toEqual({ exists: false, self: false })
    expect(w.calls[0]).toEqual({ code: CODE, site: SITE, auth: `Bearer ${KEY}` })
    expect(w.calls[1]).toEqual({ code: CODE, site: SITE, email: 'referrer@gmail.com', auth: `Bearer ${KEY}` })
  })

  test('anything unexpected throws: down, slow, a 401, a 500, HTML, the wrong shape, no key', async () => {
    const w = fakeWaitlist()
    const lookup = httpLookup({ url: URL_, key: KEY, fetch: w.fetchImpl, timeoutMs: 30 })
    for (const mode of ['down', 'html', 'shape', '401', '500'] as Mode[]) {
      w.state.mode = mode
      await expect(lookup(CODE, SITE)).rejects.toThrow()
    }
    w.state.mode = 'slow'
    const t0 = Date.now()
    await expect(lookup(CODE, SITE)).rejects.toThrow(/no answer in 30 ms/)
    expect(Date.now() - t0).toBeLessThan(1000)
    w.state.mode = 'ok'
    const before = w.calls.length
    await expect(httpLookup({ url: URL_, key: '', fetch: w.fetchImpl })(CODE, SITE)).rejects.toThrow(/REFERRAL_LOOKUP_KEY/)
    expect(w.calls.length).toBe(before)
  })

  test('the environment: no URL means no verifier; a URL without a key fails closed', async () => {
    expect(verifierFromEnv({})).toBeUndefined()
    expect(verifierFromEnv({ REFERRAL_LOOKUP_URL: '  ', REFERRAL_LOOKUP_KEY: KEY })).toBeUndefined()
    const w = fakeWaitlist()
    const on = verifierFromEnv({ REFERRAL_LOOKUP_URL: URL_, REFERRAL_LOOKUP_KEY: KEY }, w.fetchImpl)!
    expect(await on.exists({ code: CODE, site: SITE })).toBe(true)
    const realError = console.error
    console.error = () => {}
    try {
      const noKey = verifierFromEnv({ REFERRAL_LOOKUP_URL: URL_ }, w.fetchImpl)!
      expect(await noKey.exists({ code: CODE, site: SITE })).toBeNull()
      expect(await noKey.check({ code: CODE, site: SITE }, 'buyer@example.com')).toBeNull()
    } finally {
      console.error = realError
    }
  })
})

describe('the cache', () => {
  test('existence is cached for five minutes, yes and no alike; concurrent asks share one call', async () => {
    const t = setup()
    const yes = { code: CODE, site: SITE }
    const no = { code: 'zzzz9999', site: SITE }
    const v = t.svc.config.referral!.verify!
    expect(await Promise.all([v.exists(yes), v.exists(yes), v.exists(yes)])).toEqual([true, true, true])
    expect(await v.exists(no)).toBe(false)
    expect(await v.exists(yes)).toBe(true)
    expect(await v.exists(no)).toBe(false)
    expect(t.waitlist.calls.length).toBe(2)
    t.clock.t += 5 * 60_000 + 1
    expect(await v.exists(yes)).toBe(true)
    expect(await v.exists(no)).toBe(false)
    expect(t.waitlist.calls.length).toBe(4)
  })

  test('the self answer is never cached: each email is asked, and one buyer never answers for another', async () => {
    const t = setup()
    const v = t.svc.config.referral!.verify!
    const ref = { code: CODE, site: SITE }
    expect(await v.check(ref, 'referrer@gmail.com')).toEqual({ exists: true, self: true })
    expect(await v.check(ref, 'friend@example.com')).toEqual({ exists: true, self: false })
    expect(await v.check(ref, 'REFERRER@gmail.com')).toEqual({ exists: true, self: true })
    expect(await v.check(ref, 'friend@example.com')).toEqual({ exists: true, self: false })
    expect(t.waitlist.calls.map((c) => c.email)).toEqual(['referrer@gmail.com', 'friend@example.com', 'REFERRER@gmail.com', 'friend@example.com'])
    // A price page after those still gets the cached existence, with no email sent.
    expect(await v.exists(ref)).toBe(true)
    expect(t.waitlist.calls.length).toBe(4)
  })

  test('a failed lookup is not retried by price pages for 30 seconds, and a booking still asks', async () => {
    const t = setup()
    const v = t.svc.config.referral!.verify!
    const ref = { code: CODE, site: SITE }
    t.waitlist.state.mode = 'down'
    expect(await v.exists(ref)).toBeNull()
    expect(await v.exists(ref)).toBeNull()
    expect(t.waitlist.calls.length).toBe(1)
    t.waitlist.state.mode = 'ok'
    expect(await v.exists(ref)).toBeNull() // still inside the 30 seconds
    expect(await v.check(ref, 'friend@example.com')).toEqual({ exists: true, self: false })
    expect(await v.exists(ref)).toBe(true) // the booking's answer refreshed it
    expect(t.logs.length).toBe(1)
    expect(t.logs[0]).toContain(REF)
  })
})

describe('booking with the lookup on', () => {
  const unit = unitFor('p19')

  test('a valid referral: discount, commission and one ledger row', async () => {
    const t = setup()
    const r = await book(t.svc, { unit, ref: REF, email: 'friend@example.com' })
    expect(r).toMatchObject({ priceUsd: 17.1, listPriceUsd: 19, discountPct: 10, discountUsd: 1.9 })
    expect(r.referralRefused).toBeUndefined()
    expect(r.next).not.toContain('referral link')
    expect(t.svc.store.commissionFor(r.bookingId)).toMatchObject({ code: CODE, site: SITE, listCents: 1900, discountCents: 190, paidCents: 1710, commissionCents: 342, status: 'pending' })
    await agreed(t, r, { paid: 17.1, referred: true })
    expect(t.waitlist.calls.at(-1)).toMatchObject({ code: CODE, site: SITE, email: 'friend@example.com' })
  })

  test('an unknown code: list price, no ledger row, and the buyer is told', async () => {
    const t = setup()
    const r = await book(t.svc, { unit, ref: `zzzz9999.${SITE}` })
    expect(r.referralRefused).toBe('unknown')
    expect(r.next).toContain('is not one the waitlist knows')
    expect(r.next).toContain('full $19')
    await agreed(t, r, { paid: 19, referred: false })
  })

  test('self-referral at booking: list price, no commission, told plainly; case, +tag and Gmail dots do not get round it', async () => {
    const t = setup()
    for (const email of ['referrer@gmail.com', 'R.e.f.errer+door@googlemail.com', 'REFERRER@GMAIL.COM']) {
      const r = await book(t.svc, { unit, ref: REF, email })
      expect(r.referralRefused).toBe('self')
      expect(r.referralNote).toBe('That referral link is your own, so it carries no discount and no commission: this door is the full $19.')
      expect(r.next).toContain(r.referralNote!)
      await agreed(t, r, { paid: 19, referred: false })
    }
    // The owner saw the discount on the page (only existence can be checked there)...
    expect((await t.svc.pricingFor(unit, REF)).referralPrice).toMatchObject({ price: 17.1 })
    // ...and someone else through the same link still gets it.
    const friend = await book(t.svc, { unit, ref: REF, email: 'friend@example.com' })
    expect(friend.priceUsd).toBe(17.1)
    expect(t.svc.store.commissions().length).toBe(1)
  })

  for (const mode of ['down', 'slow', '500', '401', 'html', 'shape'] as Mode[]) {
    test(`lookup ${mode}: the booking goes through at the list price with no commission`, async () => {
      const t = setup({ timeoutMs: 40 })
      t.waitlist.state.mode = mode
      const t0 = Date.now()
      const r = await book(t.svc, { unit, ref: REF, email: 'friend@example.com' })
      expect(Date.now() - t0).toBeLessThan(1500)
      expect(r.status).toBe('pending')
      expect(r.checkoutUrl).toContain('coinpayportal.com')
      expect(r.referralRefused).toBe('unavailable')
      expect(r.next).toContain('could not check your referral link')
      await agreed(t, r, { paid: 19, referred: false })
      // The log names the public ref, never the buyer.
      expect(t.logs.join('\n')).toContain(REF)
      expect(t.logs.join('\n')).not.toContain('friend@example.com')
      // Price pages agree while it is down: no referral price.
      expect((await t.svc.pricingFor(unit, REF)).referralPrice).toBeNull()
    })
  }

  test('a URL with no key behaves as a lookup that is down', async () => {
    const t = setup({ key: '' })
    const r = await book(t.svc, { unit, ref: REF, email: 'friend@example.com' })
    expect(r.referralRefused).toBe('unavailable')
    await agreed(t, r, { paid: 19, referred: false })
    expect(t.waitlist.calls.length).toBe(0)
  })

  test('a bare site ref and a free badge door never call the lookup', async () => {
    const t = setup()
    const bare = await book(t.svc, { unit, ref: SITE })
    expect(bare.priceUsd).toBe(19)
    expect(bare.referralRefused).toBeUndefined()
    const free = await book(t.svc, { unit, ref: REF, path: 'badge' })
    expect(free.priceUsd).toBe(0)
    expect(t.waitlist.calls.length).toBe(0)
    expect(t.svc.store.commissions()).toEqual([])
  })
})

describe('what is shown before the email is known', () => {
  test('pages and API reads show the referral price only for a code that exists, from one cached lookup', async () => {
    const t = setup()
    const good = await (await t.app.request(`/api/v1/calendars/advent?year=2026&ref=${REF}`)).json()
    expect(good.calendar).toMatchObject({ price: 49, referralPrice: { listPrice: 49, discountPct: 10, discount: 4.9, price: 44.1 } })
    expect(good.doors[0].referralPrice).toMatchObject({ price: 44.1 })
    const door = await (await t.app.request(`/api/v1/calendars/advent/2026/doors/5?ref=${REF}`)).json()
    expect(door.door.referralPrice).toMatchObject({ price: 44.1 })
    expect(t.waitlist.calls.length).toBe(1)
    expect(t.waitlist.calls[0]!.email).toBeUndefined()

    const bad = await (await t.app.request(`/api/v1/calendars/advent?year=2026&ref=zzzz9999.${SITE}`)).json()
    expect(bad.calendar.price).toBe(49)
    expect(bad.calendar.referralPrice).toBeUndefined()
    expect(bad.doors[0].referralPrice).toBeUndefined()
    const page = await (await t.app.request(`/book/advent/2026/3?ref=zzzz9999.${SITE}`, { headers: UA })).text()
    expect(page).not.toContain('% off')
    expect(page).not.toContain('referral link')
    expect(t.waitlist.calls.length).toBe(2)
  })

  test('the web form: a valid link shows the discount and goes straight to checkout at that amount', async () => {
    const t = setup()
    const land = await t.app.request(`/book/advent/2026/3?ref=${REF}`, { headers: UA })
    const vid = land.headers.getSetCookie().findLast((c) => c.startsWith('hd_vid='))!.split(';')[0]!
    const q = quote(armPrice(armFor(vid.slice('hd_vid='.length), '')) * 100, { discountPct: 10, commissionPct: 20 })
    expect(await land.text()).toContain(`No badge: pay ${usd(q.paidCents)}</button>`)
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '3', ...product })
    const post = await t.app.request('/book', { method: 'POST', body: form, headers: { ...UA, cookie: `${vid}; hd_ref=${REF}`, 'content-type': 'application/x-www-form-urlencoded' } })
    expect(post.status).toBe(303)
    expect(post.headers.get('location')).toContain('coinpayportal.com/checkout')
    expect(t.checkouts.at(-1)!.amount).toBe(q.paidCents / 100)
    const all = await (await t.app.request('/api/v1/admin/commissions', { headers: ADMIN })).json()
    expect(all.commissions).toMatchObject([{ code: CODE, site: SITE, ...q, status: 'pending' }])
  })

  test('the web form: the owner saw the discount, so the page says why it went away before the checkout', async () => {
    const t = setup()
    const land = await t.app.request(`/book/advent/2026/4?ref=${REF}`, { headers: UA })
    const vid = land.headers.getSetCookie().findLast((c) => c.startsWith('hd_vid='))!.split(';')[0]!
    const list = armPrice(armFor(vid.slice('hd_vid='.length), ''))
    expect(await land.text()).toContain('with your referral link')
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '4', ...product, email: 'referrer@gmail.com' })
    const post = await t.app.request('/book', { method: 'POST', body: form, headers: { ...UA, cookie: `${vid}; hd_ref=${REF}`, 'content-type': 'application/x-www-form-urlencoded' } })
    expect(post.status).toBe(200)
    const page = await post.text()
    expect(page).toContain('That referral link is your own, so it carries no discount and no commission')
    expect(page).toContain(`Amount due: <b>$${list}</b>`)
    expect(page).toContain('href="https://coinpayportal.com/checkout/cs_1"')
    expect(t.checkouts).toMatchObject([{ amount: list }])
    expect(t.svc.store.commissions()).toEqual([])
  })

  test('the web form: lookup down at booking still books, at the list price, and says so', async () => {
    const t = setup({ timeoutMs: 40 })
    const land = await t.app.request(`/book/advent/2026/5?ref=${REF}`, { headers: UA })
    const vid = land.headers.getSetCookie().findLast((c) => c.startsWith('hd_vid='))!.split(';')[0]!
    const list = armPrice(armFor(vid.slice('hd_vid='.length), ''))
    t.waitlist.state.mode = 'slow'
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '5', ...product })
    const post = await t.app.request('/book', { method: 'POST', body: form, headers: { ...UA, cookie: `${vid}; hd_ref=${REF}`, 'content-type': 'application/x-www-form-urlencoded' } })
    expect(post.status).toBe(200)
    const page = await post.text()
    expect(page).toContain('We could not check your referral link just now')
    expect(page).toContain(`Amount due: <b>$${list}</b>`)
    expect(t.checkouts).toMatchObject([{ amount: list }])
    expect(t.svc.store.commissions()).toEqual([])
  })

  test('the JSON API booking answers with the refusal and the list price', async () => {
    const t = setup()
    const r = await t.app.request('/api/v1/book', { method: 'POST', body: JSON.stringify({ calendar: 'advent', year: 2026, door: 9, ...product, email: 'referrer@gmail.com', ref: REF }), headers: { 'content-type': 'application/json' } })
    const body = await r.json()
    expect(r.status).toBe(200)
    expect(body.referralRefused).toBe('self')
    expect(body.priceUsd).toBe(body.listPriceUsd)
    expect(body.discountUsd).toBeUndefined()
    expect(t.checkouts).toMatchObject([{ amount: body.listPriceUsd }])
  })
})

describe('REFERRAL_LOOKUP_URL unset: exactly as before', () => {
  test('any well-formed code for a listed site gets the discount and a ledger row, the owner included, and nothing is called', async () => {
    const t = setup({ waitlist: null })
    const unit = unitFor('p19')
    expect((await t.svc.pricingFor(unit, `zzzz9999.${SITE}`)).referralPrice).toMatchObject({ price: 17.1 })
    const unknown = await book(t.svc, { unit, ref: `zzzz9999.${SITE}` })
    expect(unknown).toMatchObject({ priceUsd: 17.1, discountPct: 10, discountUsd: 1.9 })
    expect(unknown.referralRefused).toBeUndefined()
    expect(t.svc.store.commissionFor(unknown.bookingId)).toMatchObject({ code: 'zzzz9999', commissionCents: 342, status: 'pending' })
    const own = await book(t.svc, { unit, ref: REF, email: 'referrer@gmail.com' })
    expect(own.priceUsd).toBe(17.1)
    expect(own.next).not.toContain('your own')
    expect(t.svc.store.commissionFor(own.bookingId)).toMatchObject({ status: 'pending' })
    // REFERRAL_SITES still applies.
    const off = await book(t.svc, { unit, ref: `${CODE}.elsewhere.example` })
    expect(off.priceUsd).toBe(19)
  })
})
