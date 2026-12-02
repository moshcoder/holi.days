import { describe, expect, test } from 'bun:test'
import { badgeSnippet, badgeSvg, hasBadgeLink, isPrivateIp, normalizeHost, registrableDomain, verifyBadge } from '../src/badge.ts'
import { fakeNet } from './helpers.ts'

const BADGE = '<a href="https://holi.days.pit.world/c/advent/2026?ref=acme.example" rel="nofollow"><img src="https://holi.days.pit.world/badge/advent.svg"></a>'

describe('badge detection', () => {
  test('finds a link to holi.days, nofollow included; ignores comments, scripts and other hosts', () => {
    expect(hasBadgeLink(`<p>hi</p>${BADGE}`, 'https://acme.example/')).toBe(true)
    expect(hasBadgeLink("<a rel='nofollow ugc' href='https://holi.days.pit.world/'>x</a>", 'https://acme.example/')).toBe(true)
    expect(hasBadgeLink(`<!-- ${BADGE} -->`, 'https://acme.example/')).toBe(false)
    expect(hasBadgeLink(`<script>var s='${BADGE}'</script>`, 'https://acme.example/')).toBe(false)
    expect(hasBadgeLink('<a href="https://holi.days.pit.world.evil.example/">x</a><a href="https://evil.example/?u=holi.days.pit.world">y</a>', 'https://acme.example/')).toBe(false)
    expect(hasBadgeLink('<img src="https://holi.days.pit.world/badge.svg">', 'https://acme.example/')).toBe(false)
  })

  test('verify passes on the home page', async () => {
    const net = fakeNet({ 'https://acme.example/': { body: `<html>${BADGE}</html>` } })
    const r = await verifyBadge('https://acme.example/', net)
    expect(r.ok).toBe(true)
  })

  test('verify checks the exact URL too when the home page lacks it', async () => {
    const net = fakeNet({ 'https://acme.example/': { body: '<html>nothing</html>' }, 'https://acme.example/friends': { body: BADGE } })
    expect((await verifyBadge('https://acme.example/friends', net)).ok).toBe(true)
    expect(net.fetched).toEqual(['https://acme.example/', 'https://acme.example/friends'])
  })

  test('missing badge: says what was not found', async () => {
    const net = fakeNet({ 'https://acme.example/': { body: '<a href="https://other.example/">x</a>' } })
    const r = await verifyBadge('https://acme.example/', net)
    expect(r.ok).toBe(false)
    expect(r.detail).toContain('No link to holi.days.pit.world')
  })

  test('a redirect within the domain is followed; to another domain it is refused', async () => {
    const ok = fakeNet({ 'https://acme.example/': { location: 'https://www.acme.example/home' }, 'https://www.acme.example/home': { body: BADGE } })
    expect((await verifyBadge('https://acme.example/', ok)).ok).toBe(true)
    const away = fakeNet({ 'https://acme.example/': { location: 'https://badge-farm.example/' }, 'https://badge-farm.example/': { body: BADGE } })
    const r = await verifyBadge('https://acme.example/', away)
    expect(r.ok).toBe(false)
    expect(r.detail).toContain('outside acme.example')
    expect(away.fetched).not.toContain('https://badge-farm.example/')
  })

  test('private, loopback and metadata addresses are refused before any fetch', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '172.20.0.1', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
      const net = fakeNet({ 'https://acme.example/': { body: BADGE } }, { 'acme.example': ip })
      const r = await verifyBadge('https://acme.example/', net)
      expect({ ip, ok: r.ok }).toEqual({ ip, ok: false })
      expect(r.detail).toContain('private address')
      expect(net.fetched).toEqual([])
    }
  })

  test('too many redirects, plain http and odd ports are refused', async () => {
    const loop = fakeNet({
      'https://acme.example/': { location: '/a' },
      'https://acme.example/a': { location: '/b' },
      'https://acme.example/b': { location: '/c' },
      'https://acme.example/c': { location: '/d' },
      'https://acme.example/d': { body: BADGE },
    })
    expect((await verifyBadge('https://acme.example/', loop)).ok).toBe(false)
    const http = fakeNet({ 'https://acme.example/': { location: 'http://acme.example/' } })
    expect((await verifyBadge('https://acme.example/', http)).detail).toContain('not https')
    const port = fakeNet({ 'https://acme.example/': { location: 'https://acme.example:8443/' } })
    expect((await verifyBadge('https://acme.example/', port)).detail).toContain('non-standard port')
  })

  test('isPrivateIp', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false)
    expect(isPrivateIp('2606:4700::1111')).toBe(false)
    expect(isPrivateIp('0.0.0.0')).toBe(true)
    expect(isPrivateIp('not-an-ip')).toBe(true)
  })
})

describe('domains, snippet and svg', () => {
  test('normalize and registrable domain', () => {
    expect(normalizeHost('https://WWW.Acme.Example/path?q')).toBe('acme.example')
    expect(registrableDomain('shop.acme.example')).toBe('acme.example')
    expect(registrableDomain('www.acme.co.uk')).toBe('acme.co.uk')
    expect(registrableDomain('x.pit.world')).toBe('x.pit.world')
  })
  test('snippet carries the booker domain as ref; svg has light and dark', () => {
    const s = badgeSnippet('https://holi.days.pit.world', { slug: 'advent', year: 2026, name: 'Advent' }, 'www.acme.example')
    expect(s.html).toContain('href="https://holi.days.pit.world/c/advent/2026?ref=acme.example"')
    expect(s.markdown).toStartWith('[![On the holi.days Advent calendar](https://holi.days.pit.world/badge/advent.svg)]')
    expect(badgeSvg('dark')).toContain('#16131f')
    expect(badgeSvg('light', '<x>')).toContain('&lt;x&gt;')
  })
})
