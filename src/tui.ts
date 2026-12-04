/**
 * `holidays` with no arguments: every calendar in the terminal.
 *
 * ↑/↓ pick a calendar, Enter opens its doors, Esc goes back, t shows today's
 * doors, q quits.
 */
import { createApp } from '@profullstack/hqtui'
import type { Backend, DayRow } from './client.ts'
import { priceLabel } from './referrals.ts'
import type { CalendarSummary, DoorView } from './service.ts'

export type TuiState = {
  cals: CalendarSummary[]
  at: number
  open: { calendar: CalendarSummary; doors: DoorView[] } | null
  today: DayRow[] | null
  busy: string | null
  flash: string | null
}

export const initialState = (): TuiState => ({ cals: [], at: 0, open: null, today: null, busy: null, flash: null })

export function onKey(s: TuiState, key: { name: string; key: string; char?: string }): 'quit' | 'open' | 'today' | null {
  if (key.key === 'ctrl+c' || key.char === 'q') return 'quit'
  if (key.name === 'escape') {
    if (s.open || s.today) {
      s.open = null
      s.today = null
      return null
    }
    return 'quit'
  }
  if (key.char === 't') return 'today'
  if (s.open || s.today) return null
  if (key.name === 'down') s.at = Math.min(s.at + 1, Math.max(0, s.cals.length - 1))
  if (key.name === 'up') s.at = Math.max(0, s.at - 1)
  if (key.name === 'enter' && s.cals[s.at]) return 'open'
  return null
}

export async function runTui(api: Backend & { base?: string }): Promise<void> {
  const s = initialState()
  const app = await createApp({ title: 'holi.days', quitKeys: [] })
  const run = async (label: string, fn: () => Promise<void>) => {
    s.busy = label
    s.flash = null
    app.invalidate()
    try {
      await fn()
    } catch (e) {
      s.flash = e instanceof Error ? e.message : String(e)
    } finally {
      s.busy = null
      app.invalidate()
    }
  }
  app.on('key', (event: any) => {
    const a = onKey(s, event)
    if (a === 'quit') app.quit()
    else if (a === 'open') {
      const c = s.cals[s.at]!
      void run(`Opening ${c.name}…`, async () => {
        const v = await api.calendar(c.slug)
        s.open = { calendar: v.calendar, doors: v.doors }
      })
    } else if (a === 'today') void run('Loading today…', async () => void (s.today = (await api.day()).doors))
    app.invalidate()
  })
  app.render(({ ui, theme }: any) => {
    ui.row({ size: 1 }, (h: any) => {
      h.text(' 🚪 holi.days', { fg: theme.accent, bold: true, size: 14 })
      h.text(s.open ? `${s.open.calendar.emoji} ${s.open.calendar.name} ${s.open.calendar.year}` : s.today ? 'Opening today' : `${s.cals.length} calendars`, { fg: theme.text })
      h.text(`${(api.base ?? '').replace(/^https?:\/\//, '')} `, { fg: theme.muted, align: 'right' })
    })
    if (s.open) {
      const { calendar: c, doors } = s.open
      ui.panel({ title: `${c.start} → ${c.end} · free with the badge, ${priceLabel(c)} without` }, (b: any) => {
        for (const d of doors) {
          const p = d.product ?? d.house
          const what = d.state === 'locked' ? (d.taken ? 'booked' : 'free') : `${p!.name}${d.house ? ' (house pick)' : ''}: ${p!.tagline}`
          b.text(`${String(d.n).padStart(3)}  ${d.date}  ${what}`, { fg: d.state === 'today' ? theme.accent : d.state === 'locked' ? theme.muted : theme.text, bold: d.state === 'today' })
        }
      })
    } else if (s.today) {
      ui.panel({ title: 'Doors opening today (UTC)' }, (b: any) => {
        if (!s.today!.length) b.text('No doors today.', { fg: theme.muted })
        for (const { calendar: c, door } of s.today!) {
          const p = door.product ?? door.house!
          b.text(`${c.emoji} ${c.name} #${door.n}  ${p.name}: ${p.tagline}`, { fg: theme.text })
        }
      })
    } else {
      ui.panel({ title: s.busy ?? 'Calendars (● running now)' }, (b: any) => {
        s.cals.slice(Math.max(0, s.at - 15), Math.max(0, s.at - 15) + 32).forEach((c) => {
          const i = s.cals.indexOf(c)
          b.text(`${i === s.at ? '›' : ' '} ${c.running ? '●' : ' '} ${c.emoji} ${c.name.padEnd(30)} ${c.start} → ${c.end}  ${String(c.doors).padStart(2)} doors`, { fg: i === s.at ? theme.accent : theme.text, bold: i === s.at })
        })
      })
    }
    if (s.flash) ui.panel({ title: 'holi.days', size: 3 }, (b: any) => b.text(s.flash, { fg: theme.accent }))
    ui.statusBar({ items: [{ key: '↑↓', label: 'pick' }, { key: 'Enter', label: 'doors' }, { key: 't', label: 'today' }, { key: 'Esc', label: 'back' }, { key: 'q', label: 'quit' }], right: [{ label: 'holi.days' }] })
  })
  void run('Loading…', async () => void (s.cals = await api.calendars()))
  await app.start()
}
