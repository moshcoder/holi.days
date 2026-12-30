/**
 * holi.days' footer from @profullstack/footer: its links, the << Profullstack >>
 * webring row and the copyright line. Rendered into the HTML on the server
 * because the ring verifier reads the page and never runs script. The bundled
 * template renders at boot; the @latest template from the CDN replaces it
 * every 15 minutes, so a footer release reaches us with no redeploy. A failed
 * refresh keeps the last good copy.
 */
import { footerHtml, footerHtmlSync } from '@profullstack/footer'

/** Sanity cap on a fetched footer. The template carries 480+ launch-directory icons since 0.10 (~145 KB). */
const MAX_FOOTER = 1_000_000

type FooterOptions = Parameters<typeof footerHtmlSync>[0]

const OPTIONS: FooterOptions = {
  site: 'https://holi.days.pit.world/',
  links: [
    { label: 'Calendars', href: '/calendars' },
    { label: 'Book a door', href: '/book' },
    { label: 'API & MCP', href: '/developers' },
    { label: 'Source', href: 'https://github.com/moshcoder/holi.days' },
  ],
  since: 2026,
  tagline: 'Free, open source (MIT)',
} as FooterOptions

let html = ''
try {
  html = footerHtmlSync(OPTIONS)
} catch {
  html = ''
}

export const ringFooter = () => html

export function setRingFooter(next: unknown): boolean {
  if (typeof next !== 'string' || !next.includes('/ring/profullstack') || next.length > MAX_FOOTER) return false
  html = next
  return true
}

export function startRingFooterRefresh(everyMs = 15 * 60_000): () => void {
  const run = () => void footerHtml(OPTIONS).then(setRingFooter, () => {})
  run()
  const timer = setInterval(run, everyMs)
  ;(timer as { unref?: () => void }).unref?.()
  return () => clearInterval(timer)
}
