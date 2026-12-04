import { describe, expect, test } from 'bun:test'
import { signWebhook } from '@profullstack/coinpay-onboard'
import { Store } from '../src/db.ts'
import { type AbEvents, armFor, armPrice, PRICE_ARMS } from '../src/pricing.ts'
import { clampPct, normalizeEmail, parseReferral, priceLabel, quote, type ReferralLookup, referralPrice, referralVerifier, termsFromEnv, usd } from '../src/referrals.ts'
import { createApp } from '../src/server.ts'
import { type Config, isRefund, Service } from '../src/service.ts'
import { fakeNet } from './helpers.ts'

const SECRET = 'whsec_test'
const ADMIN = { authorization: 'Bearer admin' }
/** A personal referral ref: the referrer's code, a dot, the waitlist site's host. */
const CODE = 'k3m9x2pq'
const SITE = 'comp.lang.pit.world'
const REF = `${CODE}.${SITE}`

/** A unit (visitor id) that lands in each price arm, so every price is tested on purpose. */
const unitFor = (arm: string) => {
  for (let i = 0; i < 10_000; i++) if (armFor(`v_unit${i}`, '') === arm) return `v_unit${i}`
  throw new Error(`no unit for ${arm}`)
}

function setup(referral: Config['referral'] = undefined, now = '2026-11-20T12:00:00Z') {
  const clock = { t: Date.parse(now) }
  const checkouts: { amount: number; metadata: Record<string, unknown> }[] = []
  const events: { kind: string; arm: string; amount?: number; bookingId: string }[] = []
  const ab: AbEvents = {
    exposure() {},
    conversion: (_u, arm, _p, bookingId) => void events.push({ kind: 'conversion', arm, bookingId }),
    revenue: (_u, arm, amount, bookingId) => void events.push({ kind: 'revenue', arm, amount, bookingId }),
    event() {},
  }
  const coinpayFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    checkouts.push({ amount: body.amount, metadata: body.metadata })
    const n = checkouts.length
    return new Response(JSON.stringify({ session: { id: `cs_${n}`, url: `https://coinpayportal.com/checkout/cs_${n}`, status: 'open', amount: body.amount, methods: ['BTC'] } }), { status: 201, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  const svc = new Service(new Store(), {
    origin: 'https://holi.days.pit.world',
    coinpay: { apiKey: 'cp_test', baseUrl: 'https://coinpay.test', webhookSecret: SECRET, fetch: coinpayFetch },
    mailer: async () => {},
    now: () => clock.t,
    ab,
    net: fakeNet({ 'https://acme.example/': { body: '<a href="https://holi.days.pit.world/c/advent/2026?ref=acme.example">holi.days</a>' } }),
    referral,
  })
  const app = createApp(svc, { adminKey: 'admin' })
  return { svc, app, clock, checkouts, events }
}

const product = { name: 'Acme', url: 'acme.example', tagline: 'Rockets for everyone', email: 'buyer@example.com', path: 'paid' as const }
let door = 0
/** A paid booking on the next free Advent door. */
const book = (svc: Service, extra: Record<string, unknown> = {}) => svc.book({ calendar: 'advent', year: 2026, door: 1 + (door++ % 24), ...product, ...extra })

function hook(svc: Service, type: string, sessionId: string, bookingId: string, status = 'confirmed') {
  const raw = JSON.stringify({ id: 'evt_1', type, data: { payment_id: 'pay_1', status, checkout_session_id: sessionId, metadata: { booking_id: bookingId } } })
  return svc.webhook(raw, signWebhook(raw, SECRET, svc.now()))
}
const paid = (svc: Service, sessionId: string, bookingId: string) => hook(svc, 'payment.confirmed', sessionId, bookingId)

describe('the split, in cents', () => {
  test('9, 19 and 49 USD at 10% off and 20% commission', () => {
    const at = (usdPrice: number) => quote(usdPrice * 100, { discountPct: 10, commissionPct: 20 })
    expect(at(9)).toMatchObject({ listCents: 900, discountCents: 90, paidCents: 810, commissionCents: 162 })
    expect(at(19)).toMatchObject({ listCents: 1900, discountCents: 190, paidCents: 1710, commissionCents: 342 })
    expect(at(49)).toMatchObject({ listCents: 4900, discountCents: 490, paidCents: 4410, commissionCents: 882 })
  })

  test('both roundings go down: the buyer never overpays, the referrer never gets a fraction', () => {
    // 10% of $9.99 is 99.9 cents: 99 off, 900 due (ceil of 899.1).
    expect(quote(999, { discountPct: 10, commissionPct: 20 })).toMatchObject({ discountCents: 99, paidCents: 900, commissionCents: 180 })
    // 33% of $8.10 paid is 267.3 cents: 267.
    expect(quote(900, { discountPct: 10, commissionPct: 33 }).commissionCents).toBe(267)
    // Commission is on what was paid, not on the list price.
    expect(quote(4900, { discountPct: 10, commissionPct: 20 }).commissionCents).toBe(Math.floor((4410 * 20) / 100))
    for (const list of [1, 7, 333, 900, 999, 1900, 4900, 4999])
      for (const d of [0, 1, 7, 10, 33, 50])
        for (const c of [0, 1, 20, 33, 50]) {
          const q = quote(list, { discountPct: d, commissionPct: c })
          expect(q.paidCents).toBe(Math.ceil((list * (100 - d)) / 100))
          expect(q.discountCents + q.paidCents).toBe(list)
          expect(q.commissionCents).toBe(Math.floor((q.paidCents * c) / 100))
          expect(q.commissionCents).toBeLessThanOrEqual(q.paidCents)
        }
  })

  test('percentages: integers, defaults when unset or not an integer, clamped to 0..50', () => {
    expect(termsFromEnv({})).toEqual({ commissionPct: 20, discountPct: 10, sites: null })
    expect(termsFromEnv({ REFERRAL_COMMISSION_PCT: '25', REFERRAL_DISCOUNT_PCT: '0', REFERRAL_SITES: ' comp.lang.pit.world, .Flower.pit.world ' })).toEqual({ commissionPct: 25, discountPct: 0, sites: ['comp.lang.pit.world', '.flower.pit.world'] })
    expect(clampPct('12.5', 20)).toBe(20)
    expect(clampPct('lots', 20)).toBe(20)
    expect(clampPct('', 20)).toBe(20)
    expect(clampPct('-5', 20)).toBe(0)
    expect(clampPct('95', 20)).toBe(50)
  })

  test('money reads as dollars and cents', () => {
    expect(usd(900)).toBe('$9')
    expect(usd(810)).toBe('$8.10')
    expect(referralPrice(9, 10)).toEqual({ listPrice: 9, discountPct: 10, discount: 0.9, price: 8.1 })
    expect(referralPrice(9, 0)).toBeNull()
    expect(priceLabel({ price: 9 })).toBe('$9')
    expect(priceLabel({ price: 9, referralPrice: referralPrice(9, 10) })).toBe('$8.10 (10% off $9 with your referral link)')
  })
})

describe('personal ref or bare domain', () => {
  test('a code plus a host is personal; a bare host is not', () => {
    expect(parseReferral(REF)).toEqual({ code: CODE, site: SITE })
    expect(parseReferral('abc234.mums.flower')).toEqual({ code: 'abc234', site: 'mums.flower' })
    for (const bare of ['mums.flower', 'acme.example', 'comp.lang.pit.world', 'a.b.c.example.com', 'my-shop.example.com', 'k3m9x2pq', '', null]) expect(parseReferral(bare)).toBeNull()
  })

  test('REFERRAL_SITES names the hosts a personal ref may carry, and a listed site alone is bare', () => {
    const sites = ['comp.lang.pit.world', 'mothers.flower.pit.world', '.saas']
    expect(parseReferral(REF, sites)).toEqual({ code: CODE, site: SITE })
    expect(parseReferral(`${CODE}.board.saas`, sites)).toEqual({ code: CODE, site: 'board.saas' })
    expect(parseReferral(`${CODE}.other.example`, sites)).toBeNull()
    // Without the list this host reads as code "mothers" on flower.pit.world.
    expect(parseReferral('mothers.flower.pit.world')).toEqual({ code: 'mothers', site: 'flower.pit.world' })
    expect(parseReferral('mothers.flower.pit.world', sites)).toBeNull()
    expect(parseReferral(`${CODE}.mothers.flower.pit.world`, sites)).toEqual({ code: CODE, site: 'mothers.flower.pit.world' })
  })
})

describe('booking a paid door', () => {
  for (const { key, price } of PRICE_ARMS) {
    test(`$${price}: full price without a ref, 10% off with a personal one`, async () => {
      const { svc, checkouts } = setup()
      const unit = unitFor(key)
      const plain = await book(svc, { unit })
      expect(plain).toMatchObject({ priceUsd: price, listPriceUsd: price })
      expect(plain.discountUsd).toBeUndefined()
      expect(svc.store.commissionFor(plain.bookingId)).toBeNull()

      const referred = await book(svc, { unit, ref: REF })
      const q = quote(price * 100, { discountPct: 10, commissionPct: 20 })
      expect(referred).toMatchObject({ priceUsd: q.paidCents / 100, listPriceUsd: price, discountPct: 10, discountUsd: q.discountCents / 100 })
      expect(referred.next).toContain(`Pay ${usd(q.paidCents)} (${usd(q.listCents)} less the 10% referral discount of ${usd(q.discountCents)})`)
      // CoinPay is asked for the discounted amount; the booking keeps its arm and the amount due.
      expect(checkouts.map((c) => c.amount)).toEqual([price, q.paidCents / 100])
      expect(checkouts[1]!.metadata).toMatchObject({ arm: key, ref: REF, referral_code: CODE, referral_site: SITE, list_price: price })
      const b = svc.store.get(referred.bookingId)!
      expect(b).toMatchObject({ arm: key, unit, priceUsd: q.paidCents / 100, ref: REF })
      expect(svc.store.commissionFor(referred.bookingId)).toMatchObject({ code: CODE, site: SITE, status: 'pending', payoutRef: null, ...q })
      expect(svc.booking(referred.bookingId)).toMatchObject({ priceUsd: q.paidCents / 100, listPriceUsd: price, discountPct: 10, discountUsd: q.discountCents / 100 })
    })
  }

  test('a bare domain ref gets no discount and no ledger row', async () => {
    const { svc, checkouts } = setup()
    const unit = unitFor('p19')
    for (const ref of ['mums.flower', SITE, 'board.saas']) {
      const r = await book(svc, { unit, ref })
      expect(r.priceUsd).toBe(19)
      expect(r.discountUsd).toBeUndefined()
      expect(svc.store.get(r.bookingId)!.ref).toBe(ref)
      expect(svc.store.commissionFor(r.bookingId)).toBeNull()
    }
    expect(checkouts.every((c) => c.amount === 19)).toBe(true)
    expect(svc.store.commissions()).toHaveLength(0)
  })

  test('a free badge door carries no discount and no commission, even with a personal ref', async () => {
    const { svc } = setup()
    const r = await book(svc, { path: 'badge', ref: REF })
    expect(r.priceUsd).toBe(0)
    expect(r.listPriceUsd).toBeUndefined()
    expect(svc.store.commissionFor(r.bookingId)).toBeNull()
    await svc.verifyBadge(r.bookingId)
    svc.confirmBookingEmail(svc.store.get(r.bookingId)!.confirmToken!)
    expect(svc.store.get(r.bookingId)!.status).toBe('live')
    expect(svc.store.commissions()).toHaveLength(0)
  })

  test('both percentages at 0 turn the programme off; one at 0 keeps the other', async () => {
    const off = setup({ commissionPct: 0, discountPct: 0 })
    const a = await book(off.svc, { unit: unitFor('p49'), ref: REF })
    expect(a.priceUsd).toBe(49)
    expect(off.svc.store.commissionFor(a.bookingId)).toBeNull()
    expect(off.svc.referralTerms().active).toBe(false)

    const noDiscount = setup({ commissionPct: 20, discountPct: 0 })
    const b = await book(noDiscount.svc, { unit: unitFor('p49'), ref: REF })
    expect(b.priceUsd).toBe(49)
    expect(b.discountUsd).toBeUndefined()
    expect(noDiscount.svc.store.commissionFor(b.bookingId)).toMatchObject({ discountCents: 0, paidCents: 4900, commissionCents: 980 })
  })

  test('REFERRAL_SITES: a personal ref for a site off the list is a plain ref', async () => {
    const { svc } = setup({ sites: ['.pit.world'] })
    const unit = unitFor('p9')
    expect((await book(svc, { unit, ref: REF })).priceUsd).toBe(8.1)
    const other = await book(svc, { unit, ref: `${CODE}.shop.example.com` })
    expect(other.priceUsd).toBe(9)
    expect(svc.store.commissionFor(other.bookingId)).toBeNull()
  })

  test('a failed checkout voids the ledger row it opened', async () => {
    const { svc } = setup()
    svc.config.coinpay!.fetch = (async () => new Response('{"error":"down"}', { status: 500 })) as unknown as typeof fetch
    await expect(book(svc, { ref: REF })).rejects.toThrow(/CoinPay/)
    expect(svc.store.commissions()).toMatchObject([{ status: 'void', voidReason: 'expired' }])
  })
})

describe('self-referral', () => {
  const owners: Record<string, string> = { [`${CODE}.${SITE}`]: 'Ref.Errer+list@GoogleMail.com' }
  // The waitlist's answer, as the lookup gives it: two booleans, never the owner's email.
  const lookup: ReferralLookup = async (code, site, email) => {
    if (code === 'brokenxx') throw new Error('lookup down')
    const owner = owners[`${code}.${site}`]
    return { exists: !!owner, self: !!owner && !!email && normalizeEmail(owner) === normalizeEmail(email) }
  }
  const verified = () => ({ verify: referralVerifier(lookup, { log: () => {} }) })

  test('the same person by the waitlist rule: case, +tags, Gmail dots', () => {
    expect(normalizeEmail('Ref.Errer+list@GoogleMail.com')).toBe('referrer@gmail.com')
    expect(normalizeEmail('referrer@gmail.com')).toBe('referrer@gmail.com')
    expect(normalizeEmail('A.B+x@example.com')).toBe('a.b@example.com')
  })

  test('the referrer buying through their own link pays full price and earns nothing', async () => {
    const { svc, checkouts } = setup(verified())
    const unit = unitFor('p19')
    const own = await book(svc, { unit, ref: REF, email: 'referrer@gmail.com' })
    expect(own.priceUsd).toBe(19)
    expect(own.discountUsd).toBeUndefined()
    expect(own.referralRefused).toBe('self')
    expect(own.next).toContain('your own')
    expect(checkouts[0]!.amount).toBe(19)
    expect(svc.store.commissionFor(own.bookingId)).toBeNull()
    // Someone else through the same link: discount and commission.
    const friend = await book(svc, { unit, ref: REF, email: 'friend@example.com' })
    expect(friend.priceUsd).toBe(17.1)
    expect(svc.store.commissionFor(friend.bookingId)).toMatchObject({ status: 'pending', commissionCents: 342 })
  })

  test('a code its site does not know is not a referral; a lookup that fails lets the booking through at the list price', async () => {
    const { svc } = setup(verified())
    const unit = unitFor('p19')
    const unknown = await book(svc, { unit, ref: `zzzz9999.${SITE}` })
    expect(unknown.priceUsd).toBe(19)
    expect(unknown.referralRefused).toBe('unknown')
    expect(svc.store.commissionFor(unknown.bookingId)).toBeNull()
    const outage = await book(svc, { unit, ref: `brokenxx.${SITE}` })
    expect(outage.priceUsd).toBe(19)
    expect(outage.referralRefused).toBe('unavailable')
    expect(svc.store.commissionFor(outage.bookingId)).toBeNull()
  })

  test('with no lookup configured the buyer email is not checked (the documented gap)', async () => {
    const { svc } = setup()
    const r = await book(svc, { unit: unitFor('p19'), ref: REF, email: 'referrer@gmail.com' })
    expect(r.priceUsd).toBe(17.1)
    expect(svc.store.commissionFor(r.bookingId)).toMatchObject({ status: 'pending' })
  })
})

describe('the payment webhook', () => {
  test('confirms the commission once, however often it is delivered; revenue is the amount paid', async () => {
    const { svc, events } = setup()
    const r = await book(svc, { unit: unitFor('p49'), ref: REF })
    expect(svc.store.commissionFor(r.bookingId)!.status).toBe('pending')
    expect(svc.store.owedByCode()).toEqual([])
    expect(paid(svc, r.sessionId!, r.bookingId)).toEqual({ ok: true, settled: true })
    const first = svc.store.commissionFor(r.bookingId)!
    expect(first).toMatchObject({ status: 'owed', paidCents: 4410, commissionCents: 882, confirmedAt: svc.now() })
    // Delivered again, and a third time later.
    expect(paid(svc, r.sessionId!, r.bookingId)).toEqual({ ok: true, settled: false })
    expect(paid(svc, r.sessionId!, r.bookingId)).toEqual({ ok: true, settled: false })
    expect(svc.store.commissions()).toHaveLength(1)
    expect(svc.store.commissionFor(r.bookingId)).toEqual(first)
    expect(svc.store.owedByCode()).toEqual([{ code: CODE, site: SITE, bookings: 1, owedCents: 882 }])
    // The experiment still gets the arm; revenue is what was paid, not the list price.
    expect(events).toEqual([
      { kind: 'conversion', arm: 'p49', bookingId: r.bookingId },
      { kind: 'revenue', arm: 'p49', amount: 44.1, bookingId: r.bookingId },
    ])
  })

  test('an unreferred sale reports list-price revenue and opens no ledger row', async () => {
    const { svc, events } = setup()
    const r = await book(svc, { unit: unitFor('p19') })
    paid(svc, r.sessionId!, r.bookingId)
    expect(events.find((e) => e.kind === 'revenue')).toMatchObject({ arm: 'p19', amount: 19 })
    expect(svc.store.commissions()).toHaveLength(0)
  })

  test('a payment that lost its door voids its commission', async () => {
    const { svc, clock } = setup()
    const a = await svc.book({ calendar: 'halloween', year: 2027, door: 31, ...product, ref: REF })
    clock.t += 61 * 60_000
    const b = await svc.book({ calendar: 'halloween', year: 2027, door: 31, ...product, name: 'Other', ref: REF })
    expect(paid(svc, a.sessionId!, a.bookingId).settled).toBe(false)
    expect(svc.store.commissionFor(a.bookingId)).toMatchObject({ status: 'void', voidReason: 'lost-door' })
    expect(svc.store.commissionFor(b.bookingId)!.status).toBe('pending')
  })

  test('a refund voids an owed commission, once; a paid-out one is left for a person', async () => {
    const { svc } = setup()
    expect(isRefund({ type: 'payment.refunded', status: 'refunded' })).toBe(true)
    expect(isRefund({ type: 'payment.confirmed', status: 'confirmed' })).toBe(false)
    const r = await book(svc, { ref: REF })
    paid(svc, r.sessionId!, r.bookingId)
    expect(hook(svc, 'payment.refunded', r.sessionId!, r.bookingId, 'refunded')).toEqual({ ok: true, settled: false, voided: true })
    expect(svc.store.commissionFor(r.bookingId)).toMatchObject({ status: 'void', voidReason: 'refunded' })
    expect(hook(svc, 'payment.refunded', r.sessionId!, r.bookingId, 'refunded')).toEqual({ ok: true, settled: false, voided: false })
    expect(svc.store.owedByCode()).toEqual([])

    const p = await book(svc, { ref: REF })
    paid(svc, p.sessionId!, p.bookingId)
    expect(svc.store.markCommissionPaid(svc.store.commissionFor(p.bookingId)!.id, 'tx_1', svc.now())).toBe(true)
    expect(hook(svc, 'payment.refunded', p.sessionId!, p.bookingId, 'refunded').voided).toBe(false)
    expect(svc.store.commissionFor(p.bookingId)).toMatchObject({ status: 'paid', payoutRef: 'tx_1' })
  })
})

describe('void before payout', () => {
  test('hiding a door voids what is owed on it; showing it again does not bring it back', async () => {
    const { svc, app } = setup()
    const r = await book(svc, { ref: REF })
    paid(svc, r.sessionId!, r.bookingId)
    expect((await app.request(`/api/v1/admin/bookings/${r.bookingId}/hide`, { method: 'POST', headers: ADMIN })).status).toBe(200)
    expect(svc.store.commissionFor(r.bookingId)).toMatchObject({ status: 'void', voidReason: 'hidden', voidedAt: svc.now() })
    await app.request(`/api/v1/admin/bookings/${r.bookingId}/show`, { method: 'POST', headers: ADMIN })
    expect(svc.store.get(r.bookingId)!.status).toBe('live')
    expect(svc.store.commissionFor(r.bookingId)!.status).toBe('void')
  })

  test('a released booking voids a pending or owed commission; a paid one stays paid', async () => {
    const { svc } = setup()
    const pending = await book(svc, { ref: REF })
    svc.store.setStatus(pending.bookingId, 'released', svc.now())
    expect(svc.store.commissionFor(pending.bookingId)).toMatchObject({ status: 'void', voidReason: 'released' })

    const owed = await book(svc, { ref: REF })
    paid(svc, owed.sessionId!, owed.bookingId)
    svc.store.setStatus(owed.bookingId, 'released', svc.now())
    expect(svc.store.commissionFor(owed.bookingId)!.status).toBe('void')

    const done = await book(svc, { ref: REF })
    paid(svc, done.sessionId!, done.bookingId)
    svc.store.markCommissionPaid(svc.store.commissionFor(done.bookingId)!.id, 'tx_9', svc.now())
    svc.store.setStatus(done.bookingId, 'hidden', svc.now())
    expect(svc.store.commissionFor(done.bookingId)).toMatchObject({ status: 'paid', payoutRef: 'tx_9' })
    // A voided booking that is then paid for late does not come back as owed.
    expect(svc.store.settle(pending.bookingId, 'pay_late', svc.now())).toBe(false)
    expect(svc.store.commissionFor(pending.bookingId)!.status).toBe('void')
  })
})

describe('admin API', () => {
  const json = (body: unknown) => ({ method: 'POST', headers: { ...ADMIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

  async function ledger() {
    const s = setup()
    const unit = unitFor('p49')
    const other = 'abc234xy'
    const a = await book(s.svc, { unit, ref: REF })
    const b = await book(s.svc, { unit, ref: REF, email: 'second@example.com' })
    const c = await book(s.svc, { unit, ref: `${other}.${SITE}` })
    const d = await book(s.svc, { unit, ref: `${CODE}.mums.flower` })
    const e = await book(s.svc, { unit, ref: REF })
    for (const r of [a, b, c, d]) paid(s.svc, r.sessionId!, r.bookingId)
    return { ...s, other, a, b, c, d, e }
  }

  test('needs the admin key', async () => {
    const { app } = await ledger()
    for (const [method, path] of [['GET', '/api/v1/admin/commissions'], ['GET', '/api/v1/admin/commissions/owed'], ['POST', '/api/v1/admin/commissions/paid'], ['POST', '/api/v1/admin/commissions/1/paid'], ['POST', '/api/v1/admin/commissions/1/void']] as const) {
      expect((await app.request(path, { method })).status).toBe(401)
      expect((await app.request(path, { method, headers: { authorization: 'Bearer nope' } })).status).toBe(401)
    }
  })

  test('lists the ledger with filters and totals', async () => {
    const { app, other, a } = await ledger()
    const all = await (await app.request('/api/v1/admin/commissions', { headers: ADMIN })).json()
    expect(all.commissions).toHaveLength(5)
    expect(all.totals).toEqual({ owed: { rows: 4, commissionCents: 4 * 882 }, pending: { rows: 1, commissionCents: 882 } })
    const row = all.commissions.find((r: any) => r.bookingId === a.bookingId)
    expect(row).toMatchObject({ code: CODE, site: SITE, status: 'owed', listCents: 4900, discountCents: 490, paidCents: 4410, commissionCents: 882, commissionPct: 20, discountPct: 10, listUsd: 49, discountUsd: 4.9, paidUsd: 44.1, commissionUsd: 8.82, buyerEmail: 'buyer@example.com', payoutRef: null, paidAt: null })
    expect(row.confirmedAt).toBe('2026-11-20T12:00:00.000Z')
    const get = async (qs: string) => (await (await app.request(`/api/v1/admin/commissions?${qs}`, { headers: ADMIN })).json()).commissions
    expect(await get('status=pending')).toHaveLength(1)
    expect(await get('status=owed')).toHaveLength(4)
    expect(await get(`code=${CODE}`)).toHaveLength(4)
    expect(await get(`code=${other}`)).toHaveLength(1)
    expect(await get('site=mums.flower')).toHaveLength(1)
    expect(await get(`status=owed&code=${CODE}&site=${SITE}`)).toHaveLength(2)
    expect(await get('limit=2')).toHaveLength(2)
    expect((await app.request('/api/v1/admin/commissions?status=nope', { headers: ADMIN })).status).toBe(400)
  })

  test('totals owed per code, and one payout for a code marks its owed rows paid', async () => {
    const { app, svc, other, e } = await ledger()
    const owed = await (await app.request('/api/v1/admin/commissions/owed', { headers: ADMIN })).json()
    expect(owed.totalOwedCents).toBe(4 * 882)
    expect(owed.owed).toEqual([
      { code: CODE, site: SITE, bookings: 2, owedCents: 1764, owedUsd: 17.64 },
      { code: other, site: SITE, bookings: 1, owedCents: 882, owedUsd: 8.82 },
      { code: CODE, site: 'mums.flower', bookings: 1, owedCents: 882, owedUsd: 8.82 },
    ])
    expect((await app.request('/api/v1/admin/commissions/paid', json({ code: CODE, site: SITE }))).status).toBe(400)
    expect((await app.request('/api/v1/admin/commissions/paid', json({ payoutRef: 'usdc:0xabc' }))).status).toBe(400)
    const pay = await (await app.request('/api/v1/admin/commissions/paid', json({ code: CODE, site: SITE, payoutRef: 'usdc:0xabc' }))).json()
    expect(pay).toMatchObject({ ok: true, paid: 2, paidCents: 1764 })
    expect(pay.commissions.every((r: any) => r.status === 'paid' && r.payoutRef === 'usdc:0xabc' && r.paidAt === '2026-11-20T12:00:00.000Z')).toBe(true)
    // The pending row of that code is untouched, and paying again pays nothing.
    expect(svc.store.commissionFor(e.bookingId)!.status).toBe('pending')
    expect(await (await app.request('/api/v1/admin/commissions/paid', json({ code: CODE, site: SITE, payoutRef: 'usdc:0xdef' }))).json()).toMatchObject({ paid: 0, paidCents: 0 })
    expect(svc.store.commissions({ status: 'paid' }).every((r) => r.payoutRef === 'usdc:0xabc')).toBe(true)
    const after = await (await app.request('/api/v1/admin/commissions/owed', { headers: ADMIN })).json()
    expect(after.totalOwedCents).toBe(2 * 882)
  })

  test('marks one row paid with a payout reference; only owed rows can be paid', async () => {
    const { app, svc, c, e } = await ledger()
    const id = svc.store.commissionFor(c.bookingId)!.id
    expect((await app.request(`/api/v1/admin/commissions/${id}/paid`, json({}))).status).toBe(400)
    const ok = await app.request(`/api/v1/admin/commissions/${id}/paid`, json({ payoutRef: 'usdc:0x123' }))
    expect(await ok.json()).toMatchObject({ ok: true, commission: { id, status: 'paid', payoutRef: 'usdc:0x123' } })
    expect((await app.request(`/api/v1/admin/commissions/${id}/paid`, json({ payoutRef: 'usdc:0x456' }))).status).toBe(409)
    expect(svc.store.commission(id)!.payoutRef).toBe('usdc:0x123')
    const pendingId = svc.store.commissionFor(e.bookingId)!.id
    expect((await app.request(`/api/v1/admin/commissions/${pendingId}/paid`, json({ payoutRef: 'x' }))).status).toBe(409)
    expect((await app.request('/api/v1/admin/commissions/9999/paid', json({ payoutRef: 'x' }))).status).toBe(404)
  })

  test('voids a row by hand (a refund made outside the webhook); a paid row cannot be voided', async () => {
    const { app, svc, a, c } = await ledger()
    const id = svc.store.commissionFor(a.bookingId)!.id
    expect(await (await app.request(`/api/v1/admin/commissions/${id}/void`, { method: 'POST', headers: ADMIN })).json()).toMatchObject({ ok: true, commission: { status: 'void', voidReason: 'admin' } })
    expect((await app.request(`/api/v1/admin/commissions/${id}/void`, { method: 'POST', headers: ADMIN })).status).toBe(409)
    const paidId = svc.store.commissionFor(c.bookingId)!.id
    svc.store.markCommissionPaid(paidId, 'tx', svc.now())
    expect((await app.request(`/api/v1/admin/commissions/${paidId}/void`, { method: 'POST', headers: ADMIN })).status).toBe(409)
  })
})

describe('what the buyer and other sites see', () => {
  const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' }

  test('public terms as JSON, no key, CORS open', async () => {
    const { app } = setup()
    const r = await app.request('/api/v1/referral-terms')
    expect(r.status).toBe(200)
    expect(r.headers.get('access-control-allow-origin')).toBe('*')
    expect(await r.json()).toMatchObject({ active: true, commissionPct: 20, discountPct: 10, paidBookingOpen: true, payout: 'USDC through CoinPay.' })
    const custom = setup({ commissionPct: 25, discountPct: 5 })
    expect(await (await custom.app.request('/api/v1/referral-terms')).json()).toMatchObject({ commissionPct: 25, discountPct: 5 })
    const about = await (await custom.app.request('/about')).text()
    expect(about).toContain('costs 5% less')
    expect(about).toContain('earns 25% of what the buyer paid')
  })

  test('the booking page shows the original price, the discount and the amount due', async () => {
    const { app } = setup()
    const land = await app.request(`/book/advent/2026/3?ref=${REF}`, { headers: UA })
    const page = await land.text()
    // The last hd_vid set is the one a browser keeps.
    const vid = land.headers.getSetCookie().findLast((c) => c.startsWith('hd_vid='))!.split(';')[0]!
    const list = armPrice(armFor(vid.slice('hd_vid='.length), ''))
    const q = quote(list * 100, { discountPct: 10, commissionPct: 20 })
    expect(page).toContain(`a paid door is 10% off: ${usd(q.listCents)} less ${usd(q.discountCents)} is <b>${usd(q.paidCents)}</b> due`)
    expect(page).toContain(`or ${usd(q.paidCents)} (10% off ${usd(q.listCents)} with your referral link) without it`)
    expect(page).toContain(`No badge: pay ${usd(q.paidCents)}</button>`)
    expect(land.headers.getSetCookie().find((c) => c.startsWith('hd_ref='))).toContain(`hd_ref=${REF}`)
    // The form reads the waitlist site for its autofill, not the code-prefixed ref.
    expect(page).toContain(`value="https://${SITE}/"`)
    expect(page).not.toContain(`https://${REF}`)

    // The cookie carries the discount to the form post, the checkout and the booked page.
    const cookie = `${vid}; hd_ref=${REF}`
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '3', ...product })
    const post = await app.request('/book', { method: 'POST', body: form, headers: { ...UA, cookie, 'content-type': 'application/x-www-form-urlencoded' } })
    expect(post.status).toBe(303)
    const all = await (await app.request('/api/v1/admin/commissions', { headers: ADMIN })).json()
    expect(all.commissions).toMatchObject([{ code: CODE, site: SITE, ...q, status: 'pending' }])
    const booked = await (await app.request(`/booked/${all.commissions[0].bookingId}`, { headers: UA })).text()
    expect(booked).toContain(`Amount due: <b>${usd(q.paidCents)}</b> (${usd(q.listCents)} less the 10% referral discount of ${usd(q.discountCents)})`)

    // A visitor with a bare site ref, or none, sees one price and no referral line.
    for (const path of ['/book/advent/2026/4?ref=mums.flower', '/book/advent/2026/4']) {
      const plain = await (await app.request(path, { headers: UA })).text()
      expect(plain).not.toContain('referral link')
      expect(plain).not.toContain('% off')
    }
  })

  test('API reads add referralPrice for a personal ref and keep price as the list price', async () => {
    const { app } = setup()
    const withRef = await (await app.request(`/api/v1/calendars/advent?year=2026&ref=${REF}`)).json()
    expect(withRef.calendar).toMatchObject({ price: 49, referralPrice: { listPrice: 49, discountPct: 10, discount: 4.9, price: 44.1 } })
    expect(withRef.doors[0]).toMatchObject({ price: 49, referralPrice: { price: 44.1 } })
    const door = await (await app.request(`/api/v1/calendars/advent/2026/doors/5?ref=${REF}`)).json()
    expect(door.door.referralPrice).toEqual({ listPrice: 49, discountPct: 10, discount: 4.9, price: 44.1 })
    for (const qs of ['', '&ref=mums.flower']) {
      const plain = await (await app.request(`/api/v1/calendars/advent?year=2026${qs}`)).json()
      expect(plain.calendar.price).toBe(49)
      expect(plain.calendar.referralPrice).toBeUndefined()
      expect(plain.doors[0].referralPrice).toBeUndefined()
    }
  })

  test('API and MCP bookings take a ref and answer with the three numbers', async () => {
    const { app } = setup()
    const r = await app.request('/api/v1/book', { method: 'POST', body: JSON.stringify({ calendar: 'advent', year: 2026, door: 9, ...product, ref: REF }), headers: { 'content-type': 'application/json' } })
    const body = await r.json()
    // Whichever arm this email lands in: the list price comes back in the answer.
    expect([9, 19, 49]).toContain(body.listPriceUsd)
    const q = quote(body.listPriceUsd * 100, { discountPct: 10, commissionPct: 20 })
    expect(body).toMatchObject({ priceUsd: q.paidCents / 100, discountPct: 10, discountUsd: q.discountCents / 100 })
    const st = await (await app.request(`/api/v1/bookings/${body.bookingId}`)).json()
    expect(st).toMatchObject({ priceUsd: q.paidCents / 100, listPriceUsd: body.listPriceUsd, discountPct: 10, discountUsd: q.discountCents / 100 })

    const mcp = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'book_door', arguments: { slug: 'advent', year: 2026, door: 10, name: 'Acme', url: 'acme.example', tagline: 'Rockets', email: 'buyer@example.com', path: 'paid', ref: REF } } }),
    })
    const out = JSON.parse((await mcp.json()).result.content[0].text)
    expect(out).toMatchObject({ priceUsd: q.paidCents / 100, listPriceUsd: body.listPriceUsd, discountPct: 10 })
  })
})
