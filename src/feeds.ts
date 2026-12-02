/**
 * Feeds: an .ics per calendar (every door as an all-day event, so a calendar
 * app shows when each opens) and RSS of doors as they open.
 */
import { CALENDARS, type Edition, edition } from './calendars.ts'
import type { Service } from './service.ts'
import { esc } from './service.ts'

const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
const compact = (d: string) => d.replace(/-/g, '')
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/** Fold lines at 75 octets, as RFC 5545 asks. */
function fold(line: string): string {
  const out: string[] = []
  let rest = line
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut--
    out.push(rest.slice(0, cut))
    rest = ` ${rest.slice(cut)}`
  }
  out.push(rest)
  return out.join('\r\n')
}

/** This year's and next year's editions, so a subscribed feed always has the next run. */
export function ics(svc: Service, slug: string): string | null {
  const c = CALENDARS.find((x) => x.slug === slug)
  if (!c) return null
  const y = Number(svc.today().slice(0, 4))
  const editions = [y - 1, y, y + 1].map((yr) => edition(c, yr)).filter((e): e is Edition => !!e && e.end >= svc.today())
  const stamp = new Date(svc.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//holi.days//calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(`${c.emoji} ${c.name} (holi.days)`)}`, `X-WR-CALDESC:${icsText(c.blurb)}`, 'REFRESH-INTERVAL;VALUE=DURATION:P1D']
  for (const e of editions) {
    for (const d of svc.doors(e)) {
      const p = d.product ?? d.house
      const summary = d.state === 'locked' ? `${c.emoji} ${c.name}: door ${d.n} opens` : `${c.emoji} ${c.name} door ${d.n}: ${p!.name}`
      lines.push(
        'BEGIN:VEVENT',
        `UID:${c.slug}-${e.year}-${d.n}@holi.days`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${compact(d.date)}`,
        `DTEND;VALUE=DATE:${compact(nextDay(d.date))}`,
        `SUMMARY:${icsText(summary)}`,
        `DESCRIPTION:${icsText(p ? `${p.tagline}\n${d.page}` : d.page)}`,
        `URL:${d.page}`,
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      )
    }
  }
  lines.push('END:VCALENDAR')
  return `${lines.map(fold).join('\r\n')}\r\n`
}

/** RSS of opened doors that were booked (all calendars, or one). */
export function rss(svc: Service, slug: string | null): string {
  const c = slug ? CALENDARS.find((x) => x.slug === slug) : null
  const rows = svc.store.opened(slug, svc.today(), 50)
  const title = c ? `${c.emoji} ${c.name} on holi.days` : 'holi.days: doors as they open'
  const link = svc.link(c ? `/c/${c.slug}` : '/')
  const items = rows
    .map((b) => {
      const cal = CALENDARS.find((x) => x.slug === b.calendar)
      const url = svc.link(`/c/${b.calendar}/${b.year}/${b.door}`)
      return `<item><title>${esc(`${cal?.emoji ?? ''} ${cal?.name ?? b.calendar} door ${b.door}: ${b.name}`)}</title><link>${esc(url)}</link><guid isPermaLink="true">${esc(url)}</guid><pubDate>${new Date(`${b.date}T00:00:00Z`).toUTCString()}</pubDate><description>${esc(b.tagline)}</description></item>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${esc(title)}</title><link>${esc(link)}</link><description>One product behind every door, opening on its day.</description>${items}</channel></rss>`
}
