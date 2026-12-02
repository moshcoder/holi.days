import { describe, expect, test } from 'bun:test'
import { Store } from '../src/db.ts'
import { createApp } from '../src/server.ts'
import { Service } from '../src/service.ts'

function setup(now = '2026-12-02T12:00:00Z') {
  const coinpayFetch = (async () =>
    new Response(JSON.stringify({ session: { id: `cs_${Math.random()}`, url: 'https://coinpayportal.com/checkout/x', status: 'open', amount: 1 } }), { status: 201, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
  const svc = new Service(new Store(), { origin: 'https://holi.days.pit.world', coinpay: { apiKey: 'k', baseUrl: 'https://coinpay.test', webhookSecret: 's', fetch: coinpayFetch }, now: () => Date.parse(now) })
  return { svc, app: createApp(svc) }
}

describe('offers for widgets', () => {
  test('soonest free doors, one per calendar, tagged with ref', () => {
    const { svc } = setup()
    const o = svc.offers({ limit: 3, ref: 'https://mums.flower/x' })
    expect(o).toHaveLength(3)
    expect(new Set(o.map((x) => x.calendar)).size).toBe(3)
    expect(o[0]!.date > '2026-12-02').toBe(true)
    expect(o[0]!.bookUrl).toContain('?ref=mums.flower')
  })
  test('keywords pull matching calendars first', () => {
    const { svc } = setup()
    expect(svc.offers({ limit: 1, keywords: ['kwanzaa'] })[0]!.calendar).toBe('kwanzaa')
    expect(svc.offers({ limit: 1, keywords: ['halloween'] })[0]!.calendar).toBe('halloween') // 10 months out
  })
  test('a booked door is skipped', async () => {
    const { svc } = setup()
    const first = svc.offers({ limit: 1, keywords: ['advent'] })[0]!
    await svc.book({ calendar: first.calendar, year: first.year, door: first.door, name: 'A', url: 'a.example', tagline: 't', email: 'a@b.co', ref: 'mums.flower' })
    const next = svc.offers({ limit: 1, keywords: ['advent'] })[0]!
    expect(next.door).toBe(first.door + 1)
    expect(svc.store.list()[0]!.ref).toBe('mums.flower')
  })
  test('API, CORS and ref cookie through to the booking', async () => {
    const { app, svc } = setup()
    const r = await app.request('/api/v1/offers?limit=2&keywords=hanukkah&ref=board.saas')
    expect(r.headers.get('access-control-allow-origin')).toBe('*')
    const body = await r.json()
    expect(body.offers[0].calendar).toBe('hanukkah')
    const land = await app.request('/c/advent?ref=board.saas')
    const cookie = land.headers.get('set-cookie')!.split(';')[0]!
    const form = new URLSearchParams({ calendar: 'advent', year: '2026', door: '20', name: 'B', url: 'b.example', tagline: 't', email: 'b@b.co' })
    const post = await app.request('/book', { method: 'POST', body: form, headers: { 'content-type': 'application/x-www-form-urlencoded', cookie } })
    expect(post.status).toBe(303)
    expect(svc.store.list()[0]!.ref).toBe('board.saas')
  })
  test('book form prefills from a widget link', async () => {
    const { app } = setup()
    const t = await (await app.request('/book/advent/2026/22?ref=x.pit.world&url=https%3A%2F%2Fx.example&name=Xco')).text()
    expect(t).toContain('value="Xco"')
    expect(t).toContain('name="ref" value="x.pit.world"')
  })
})
