/**
 * What a website says about itself, for prefilling the booking form: name, tagline, description and a
 * logo, read from the page's own <title>, meta description, Open Graph tags and icons.
 *
 * The fetch goes through the badge checker's guard (https only, public addresses only, redirects kept
 * inside the same registrable domain, capped size and time), so a booker cannot point it at anything else.
 */
import { FetchRefused, guardedGet, normalizeHost, realNet, registrableDomain, type Net } from './badge.ts'

export type SiteInfo = { url: string; name: string; tagline: string; description: string; logoUrl: string }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", mdash: '-', ndash: '-', hellip: '...', middot: '·' }
export function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9#]+);/gi, (m, k) => ENTITIES[k.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim()
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`)

/** Every <meta>/<link> tag in the head as attribute maps. */
function tags(head: string, name: 'meta' | 'link'): Record<string, string>[] {
  const out: Record<string, string>[] = []
  for (const m of head.matchAll(new RegExp(`<${name}\\b([^>]*)>`, 'gi'))) {
    const attrs: Record<string, string> = {}
    for (const a of m[1]!.matchAll(/([a-z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '')
    out.push(attrs)
  }
  return out
}

/** The site's name without the "Home | " / " - Tagline" decoration titles usually carry. */
function nameFrom(title: string, siteName: string, host: string): string {
  if (siteName) return siteName
  const parts = title.split(/\s+[|·•–—:-]\s+/).map((p) => p.trim()).filter(Boolean)
  const generic = /^(home|homepage|welcome|index)$/i
  const best = parts.find((p) => !generic.test(p) && p.length <= 40) ?? parts[0] ?? ''
  return best || host.replace(/^www\./, '')
}

/** Read the page's head. Pure: the network part is fetchSiteInfo. */
export function parseSiteInfo(html: string, pageUrl: string): SiteInfo {
  const end = html.search(/<\/head>/i)
  const head = end > 0 ? html.slice(0, end) : html.slice(0, 200_000)
  const metas = tags(head, 'meta')
  const meta = (...keys: string[]) => {
    for (const k of keys) {
      const hit = metas.find((m) => (m.property ?? m.name ?? '').toLowerCase() === k && m.content)
      if (hit) return hit.content!
    }
    return ''
  }
  const host = new URL(pageUrl).hostname
  const title = decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
  const name = nameFrom(title || meta('og:title', 'twitter:title'), meta('og:site_name', 'application-name'), host)
  const description = meta('description', 'og:description', 'twitter:description')
  // A tagline is one line: the description's first sentence, else what the title says besides the name.
  const rest = title.split(/\s+[|·•–—:-]\s+/).map((p) => p.trim()).find((p) => p && p !== name && p.length > 12) ?? ''
  const first = description.match(/^(.{20,}?[.!?])(\s|$)/)?.[1] ?? description
  const tagline = clip(first || rest, 100)

  const abs = (u: string) => {
    try {
      const x = new URL(u, pageUrl)
      return x.protocol === 'https:' ? x.href : ''
    } catch {
      return ''
    }
  }
  const links = tags(head, 'link')
  const rel = (r: string) => links.filter((l) => (l.rel ?? '').toLowerCase().split(/\s+/).includes(r) && l.href)
  const size = (l: Record<string, string>) => Math.max(0, ...String(l.sizes ?? '').split(/\s+/).map((s) => Number(s.split('x')[0]) || 0))
  const icons = [...rel('apple-touch-icon'), ...rel('icon').sort((a, b) => size(b) - size(a))]
  const svg = rel('icon').find((l) => /svg/i.test(l.type ?? '') || /\.svg(\?|$)/i.test(l.href!))
  const logo = abs(icons.find((l) => size(l) >= 120 || /apple/i.test(l.rel!))?.href ?? svg?.href ?? icons[0]?.href ?? meta('og:image', 'twitter:image'))

  return {
    url: `https://${host}/`,
    name: clip(name, 60),
    tagline,
    description: clip(description === tagline || description.length <= tagline.length ? '' : description, 600),
    logoUrl: logo,
  }
}

const cache = new Map<string, { at: number; info: SiteInfo | null }>()

/** Fetch a site's home page and read it. null when it cannot be fetched; never throws. */
export async function fetchSiteInfo(input: string, opts: { net?: Net; timeoutMs?: number; now?: () => number } = {}): Promise<SiteInfo | null> {
  const now = opts.now ?? Date.now
  let host: string
  try {
    host = normalizeHost(input)
    if (!host || !host.includes('.')) return null
  } catch {
    return null
  }
  const hit = cache.get(host)
  // A good read is kept an hour; a failure only two minutes, so a site that hiccuped is tried again soon.
  if (hit && now() - hit.at < (hit.info ? 3_600_000 : 120_000)) return hit.info
  let info: SiteInfo | null = null
  try {
    const page = await guardedGet(`https://${host}/`, registrableDomain(host), opts.net ?? realNet, now() + (opts.timeoutMs ?? 5000))
    if (page.status >= 200 && page.status < 300) info = parseSiteInfo(page.body, page.url)
  } catch (err) {
    if (!(err instanceof FetchRefused) && !(err instanceof Error)) throw err
  }
  cache.set(host, { at: now(), info })
  if (cache.size > 2000) cache.delete(cache.keys().next().value!)
  return info
}
