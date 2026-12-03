/**
 * The holi.days badge: a free door in exchange for a link back.
 *
 * The booker puts an <a href="https://holi.days.pit.world/...?ref=<their domain>">
 * on their site (the snippet below wraps our SVG badge in it). "Verify badge"
 * fetches their home page and the exact URL they gave, and passes when any <a>
 * on a reachable page points at holi.days (any path; rel=nofollow is fine).
 *
 * The fetch is SSRF-guarded: https only on the default port, every hop's host
 * resolved and refused if any address is private, loopback, link-local, CGNAT,
 * multicast or reserved; at most 3 redirects and only within the booker's
 * registrable domain; 10 s for the whole check; 2 MB per page.
 */
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export const BADGE_HOST = 'holi.days.pit.world'
const MAX_BYTES = 2 * 1024 * 1024
const TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 3

// ------------------------------------------------------------ domains

/** Two-label public suffixes common enough to matter; everything else is one label. */
const TWO_LABEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'org.nz', 'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.mx', 'co.in', 'co.za', 'com.sg', 'com.tr', 'com.cn', 'com.hk', 'co.kr', 'com.ar', 'co.il', 'com.tw', 'pit.world'])

/** lowercase, no scheme/path/port, no leading www. */
export function normalizeHost(s: string): string {
  return String(s ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '').replace(/^www\./, '')
}

/** example.co.uk for shop.example.co.uk; example.com for a.b.example.com. */
export function registrableDomain(host: string): string {
  const h = normalizeHost(host)
  if (isIP(h)) return h
  const parts = h.split('.')
  if (parts.length <= 2) return h
  const last2 = parts.slice(-2).join('.')
  return parts.slice(TWO_LABEL.has(last2) ? -3 : -2).join('.')
}

// ------------------------------------------------------------ the badge

export type BadgeTheme = 'light' | 'dark'

export function badgeSvg(theme: BadgeTheme = 'light', label = 'holi.days'): string {
  const dark = theme === 'dark'
  const bg = dark ? '#16131f' : '#fffaf2'
  const fg = dark ? '#f6efe4' : '#2a2238'
  const sub = dark ? '#c9b8ff' : '#8a3ffc'
  const stroke = dark ? '#3b3350' : '#e7dccb'
  const text = label.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!).slice(0, 40)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="44" viewBox="0 0 200 44" role="img" aria-label="On ${text}">
<title>On ${text}</title>
<rect x="0.5" y="0.5" width="199" height="43" rx="9" fill="${bg}" stroke="${stroke}"/>
<rect x="10" y="9" width="20" height="26" rx="3" fill="${sub}"/>
<circle cx="25" cy="23" r="1.8" fill="${bg}"/>
<text x="40" y="19" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="10" fill="${sub}" letter-spacing=".4">BEHIND A DOOR ON</text>
<text x="40" y="34" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="14" font-weight="700" fill="${fg}">${text}</text>
</svg>`
}

export type Snippet = { html: string; markdown: string; link: string; image: string }

/** The copy-paste badge for a booker's site, tagged with their domain as ref. */
export function badgeSnippet(origin: string, calendar: { slug: string; year: number; name: string }, domain: string | null, theme: BadgeTheme = 'light'): Snippet {
  const ref = domain ? normalizeHost(domain) : 'yourdomain.com'
  const link = `${origin}/c/${calendar.slug}/${calendar.year}?ref=${encodeURIComponent(ref)}`
  const image = `${origin}/badge/${calendar.slug}.svg${theme === 'dark' ? '?theme=dark' : ''}`
  const alt = `On the holi.days ${calendar.name} calendar`
  return {
    link,
    image,
    html: `<a href="${link}"><img src="${image}" alt="${alt}" width="200" height="44"></a>`,
    markdown: `[![${alt}](${image})](${link})`,
  }
}

// ------------------------------------------------------------ verification

export type Net = {
  lookup: (host: string) => Promise<{ address: string; family: number }[]>
  fetch: (url: string, init: RequestInit) => Promise<Response>
}

export const realNet: Net = {
  lookup: (host) => dnsLookup(host, { all: true, verbatim: true }),
  fetch: (url, init) => fetch(url, init),
}

/** Private, loopback, link-local, CGNAT, multicast, reserved, or v4-mapped of any of those. */
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number]
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    )
  }
  if (v === 6) {
    const s = ip.toLowerCase()
    if (s === '::' || s === '::1') return true
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateIp(mapped[1]!)
    if (/^::ffff:/.test(s)) return true
    return /^(fc|fd|fe[89ab]|ff)/.test(s) || s.startsWith('64:ff9b') || s.startsWith('2001:db8') || s.startsWith('100:')
  }
  return true
}

export type PageCheck = { url: string; ok: boolean; found: boolean; detail: string }
export type BadgeResult = { ok: boolean; detail: string; pages: PageCheck[] }

export class FetchRefused extends Error {}

/** Fetch one page within the booker's domain, guarded. Returns the final URL and body text. */
export async function guardedGet(start: string, allowed: string, net: Net, deadline: number): Promise<{ url: string; status: number; body: string }> {
  let url = new URL(start)
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:') throw new FetchRefused(`${url.href} is not https`)
    if (url.port && url.port !== '443') throw new FetchRefused(`${url.href} uses a non-standard port`)
    if (url.username || url.password) throw new FetchRefused('URLs with credentials are refused')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (registrableDomain(host) !== allowed) throw new FetchRefused(`${url.hostname} is outside ${allowed}`)
    if (isIP(host)) throw new FetchRefused('IP address URLs are refused')
    const addrs = await net.lookup(host).catch(() => [])
    if (!addrs.length) throw new FetchRefused(`${host} does not resolve`)
    if (addrs.some((a) => isPrivateIp(a.address))) throw new FetchRefused(`${host} resolves to a private address`)
    const left = deadline - Date.now()
    if (left <= 0) throw new FetchRefused('timed out')
    const r = await net.fetch(url.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(left),
      headers: { 'user-agent': 'holi.days-badge-check/1 (+https://holi.days.pit.world/rules)', accept: 'text/html,application/xhtml+xml' },
    })
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      if (hop >= MAX_REDIRECTS) throw new FetchRefused('too many redirects')
      void r.body?.cancel().catch(() => {})
      url = new URL(r.headers.get('location')!, url)
      continue
    }
    return { url: url.href, status: r.status, body: await readCapped(r, MAX_BYTES) }
  }
}

async function readCapped(r: Response, max: number): Promise<string> {
  if (!r.body) return ''
  const reader = r.body.getReader()
  const chunks: Uint8Array[] = []
  let n = 0
  while (n < max) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    n += value.byteLength
  }
  void reader.cancel().catch(() => {})
  const all = new Uint8Array(Math.min(n, max))
  let off = 0
  for (const c of chunks) {
    const take = Math.min(c.byteLength, all.length - off)
    all.set(c.subarray(0, take), off)
    off += take
    if (off >= all.length) break
  }
  return new TextDecoder().decode(all)
}

/** Any <a href> on the page that points at holi.days (comments and scripts ignored). */
export function hasBadgeLink(html: string, pageUrl: string, host = BADGE_HOST): boolean {
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script>/gi, '')
  const re = /<a\b([^>]*)>/gi
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const attr = m[1]!.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    if (!attr) continue
    const raw = (attr[1] ?? attr[2] ?? attr[3] ?? '').replace(/&amp;/g, '&').trim()
    try {
      const u = new URL(raw, pageUrl)
      if (/^https?:$/.test(u.protocol) && u.hostname.toLowerCase() === host) return true
    } catch {}
  }
  return false
}

/**
 * Check the booker's site for the badge link: the home page of their website
 * and the exact URL they gave (when different). Pass when any reachable page
 * has it.
 */
export async function verifyBadge(website: string, net: Net = realNet, host = BADGE_HOST): Promise<BadgeResult> {
  const deadline = Date.now() + TIMEOUT_MS
  let site: URL
  try {
    site = new URL(website)
  } catch {
    return { ok: false, detail: 'Your website is not a valid URL.', pages: [] }
  }
  const allowed = registrableDomain(site.hostname)
  const home = `https://${site.hostname}/`
  const exact = new URL(site.href)
  exact.protocol = 'https:'
  const targets = [...new Set([home, exact.href])]
  const pages: PageCheck[] = []
  for (const t of targets) {
    try {
      const p = await guardedGet(t, allowed, net, deadline)
      if (p.status >= 400) {
        pages.push({ url: t, ok: false, found: false, detail: `answered HTTP ${p.status}` })
        continue
      }
      const found = hasBadgeLink(p.body, p.url, host)
      pages.push({ url: t, ok: true, found, detail: found ? 'badge link found' : `no link to ${host} found` })
      if (found) return { ok: true, detail: `Found a link to ${host} on ${p.url}`, pages }
    } catch (e) {
      const msg = e instanceof FetchRefused ? e.message : (e as Error)?.name === 'TimeoutError' ? 'timed out' : `could not be fetched (${(e as Error)?.message ?? 'error'})`.slice(0, 160)
      pages.push({ url: t, ok: false, found: false, detail: msg })
    }
  }
  const reachable = pages.filter((p) => p.ok)
  const detail = reachable.length
    ? `No link to ${host} on ${reachable.map((p) => p.url).join(' or ')}. Paste the badge snippet into the page and publish it, then retry.`
    : `We could not load ${pages.map((p) => `${p.url} (${p.detail})`).join('; ')}.`
  return { ok: false, detail, pages }
}
