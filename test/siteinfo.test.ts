import { describe, expect, test } from 'bun:test'
import { Store } from '../src/db.ts'
import { createApp } from '../src/server.ts'
import { Service } from '../src/service.ts'
import { fetchSiteInfo, parseSiteInfo } from '../src/siteinfo.ts'
import { fakeNet } from './helpers.ts'

const HOME = `<!doctype html><html><head>
<title>Home | Rocketry &amp; Co</title>
<meta name="description" content="Rockets for everyone. We build small launch vehicles for hobbyists and schools, shipped flat-packed.">
<meta property="og:site_name" content="Rocketry &amp; Co">
<link rel="icon" href="/favicon-16.png" sizes="16x16">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
</head><body><h1>ignored</h1></body></html>`

describe('reading a site for the booking form', () => {
  test('name, one-line tagline, description and the best icon', () => {
    const info = parseSiteInfo(HOME, 'https://rocketry.example/')
    expect(info).toEqual({
      url: 'https://rocketry.example/',
      name: 'Rocketry & Co',
      tagline: 'Rockets for everyone.',
      description: 'Rockets for everyone. We build small launch vehicles for hobbyists and schools, shipped flat-packed.',
      logoUrl: 'https://rocketry.example/apple-touch-icon.png',
    })
  })

  test('falls back to the title when there is no site name, and never to an http logo', () => {
    const info = parseSiteInfo('<title>Widgetly - The widget shop for teams</title><meta property="og:image" content="http://insecure.example/x.png">', 'https://widgetly.example/')
    expect(info.name).toBe('Widgetly')
    expect(info.tagline).toBe('The widget shop for teams')
    expect(info.logoUrl).toBe('')
  })

  test('fetches through the badge guard: private addresses are refused', async () => {
    const ok = await fetchSiteInfo('https://rocketry.example', { net: fakeNet({ 'https://rocketry.example/': { body: HOME } }) })
    expect(ok?.name).toBe('Rocketry & Co')
    const internal = await fetchSiteInfo('intranet.example', { net: fakeNet({ 'https://intranet.example/': { body: HOME } }, { 'intranet.example': '10.0.0.5' }) })
    expect(internal).toBeNull()
    expect(await fetchSiteInfo('not a host', {})).toBeNull()
  })
})

describe('the booking page', () => {
  function app(pages: Record<string, { body?: string }>) {
    const svc = new Service(new Store(), { origin: 'https://holi.days.pit.world', net: fakeNet(pages), now: () => Date.parse('2026-12-03T12:00:00Z') } as never)
    return createApp(svc)
  }
  const get = (a: ReturnType<typeof app>, path: string) => a.request(`https://holi.days.pit.world${path}`, { headers: { 'user-agent': 'Mozilla/5.0 test' } })

  test('a ref prefills the form from that site, and a gone door gives way to the next free one', async () => {
    const a = app({ 'https://sharp.example/': { body: HOME } })
    const body = await (await get(a, '/book/advent/2026/3?ref=sharp.example')).text()
    expect(body).toContain('value="https://sharp.example/"')
    expect(body).toContain('value="Rocketry &amp; Co"')
    expect(body).toContain('value="Rockets for everyone."')
    expect(body).toContain('Filled in from sharp.example')
    expect(body).toMatch(/value="4" checked/)
    expect(body).not.toMatch(/value="3"[^>]*checked/)
  })

  test('the link\'s own values win over what the site says', async () => {
    const a = app({ 'https://sharp.example/': { body: HOME } })
    const body = await (await get(a, '/book/advent/2026?ref=sharp.example&name=My%20Own')).text()
    expect(body).toContain('value="My Own"')
  })

  test('site-info answers JSON, and 404 for a site it cannot read', async () => {
    const a = app({ 'https://sharp.example/': { body: HOME } })
    const ok = await get(a, '/api/v1/site-info?url=https://sharp.example/pricing')
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { name: string }).name).toBe('Rocketry & Co')
    expect((await get(a, '/api/v1/site-info?url=nowhere.example')).status).toBe(404)
  })
})
