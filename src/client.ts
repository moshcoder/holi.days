/**
 * The holi.days API, as used by the CLI, the TUI and the stdio MCP server.
 * HOLIDAYS_URL points it elsewhere (default https://holi.days.pit.world).
 */
import type { BadgeResult } from './badge.ts'
import type { LeaderRow } from './db.ts'
import type { BookResult, CalendarSummary, DoorView } from './service.ts'

export type { BookResult }

export type BookInput = {
  calendar: string
  year: number
  door: number
  name: string
  url: string
  tagline: string
  description?: string
  logoUrl?: string
  highlights?: string[]
  email: string
  /** Who sent the booker: a site host, or a personal waitlist referral ref `<code>.<site>` (referral discount on a paid door). */
  ref?: string
  /** badge (default): free with the holi.days badge on your site. paid: CoinPay checkout. */
  path?: 'badge' | 'paid'
}

export type DayRow = { calendar: CalendarSummary; door: DoorView }
export type BookingStatus = {
  id: string
  status: string
  path: 'badge' | 'paid'
  calendar: string
  calendarName: string
  year: number
  door: number
  date: string
  name: string
  url: string
  domain: string | null
  /** USD due (after the referral discount, when there is one). */
  priceUsd: number
  /** A referred paid booking: the list price and what came off it. */
  listPriceUsd?: number
  discountPct?: number
  discountUsd?: number
  holdUntil: string
  emailConfirmed: boolean
  badgeVerified: boolean
  badgeFailingSince: string | null
  badge: { html: string; markdown: string; link: string; image: string } | null
  referrals: (LeaderRow & { leaderboard: string }) | null
  page: string
}
export type VerifyResult = BadgeResult & { status: string; emailConfirmed: boolean }
export type Leaderboard = { season: { label: string; since: string; rows: LeaderRow[] }; allTime: LeaderRow[]; about: string }

/** What every surface (MCP tools, CLI, TUI) needs. The server implements it locally; HolidaysClient over HTTP. */
export interface Backend {
  calendars(): Promise<CalendarSummary[]>
  calendar(slug: string, year?: number): Promise<{ calendar: CalendarSummary; doors: DoorView[]; years: number[] }>
  door(slug: string, year: number, n: number): Promise<{ calendar: CalendarSummary; door: DoorView }>
  day(date?: string): Promise<{ date: string; doors: DayRow[] }>
  book(input: BookInput): Promise<BookResult>
  booking(id: string): Promise<BookingStatus>
  verifyBadge(id: string): Promise<VerifyResult>
  leaderboard(): Promise<Leaderboard>
  subscribe(email: string, calendar: string): Promise<{ status: string }>
}

export class HolidaysClient implements Backend {
  readonly base: string
  constructor(base = process.env.HOLIDAYS_URL ?? 'https://holi.days.pit.world') {
    this.base = base.replace(/\/$/, '')
  }

  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const r = await fetch(`${this.base}${path}`, { ...init, headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'holidays-cli', ...(init?.headers ?? {}) } })
    const body: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(body?.error ?? `${r.status} ${r.statusText}`)
    return body as T
  }

  async calendars() {
    return (await this.req<{ calendars: CalendarSummary[] }>('/api/v1/calendars')).calendars
  }
  calendar(slug: string, year?: number) {
    return this.req<{ calendar: CalendarSummary; doors: DoorView[]; years: number[] }>(`/api/v1/calendars/${encodeURIComponent(slug)}${year ? `?year=${year}` : ''}`)
  }
  door(slug: string, year: number, n: number) {
    return this.req<{ calendar: CalendarSummary; door: DoorView }>(`/api/v1/calendars/${encodeURIComponent(slug)}/${year}/doors/${n}`)
  }
  day(date?: string) {
    return this.req<{ date: string; doors: DayRow[] }>(`/api/v1/today${date ? `?date=${encodeURIComponent(date)}` : ''}`)
  }
  book(input: BookInput) {
    return this.req<BookResult>('/api/v1/book', { method: 'POST', body: JSON.stringify(input) })
  }
  booking(id: string) {
    return this.req<BookingStatus>(`/api/v1/bookings/${encodeURIComponent(id)}`)
  }
  verifyBadge(id: string) {
    return this.req<VerifyResult>(`/api/v1/bookings/${encodeURIComponent(id)}/verify-badge`, { method: 'POST', body: '{}' })
  }
  leaderboard() {
    return this.req<Leaderboard>('/api/leaderboard')
  }
  subscribe(email: string, calendar: string) {
    return this.req<{ status: string }>('/api/v1/subscribe', { method: 'POST', body: JSON.stringify({ email, calendar }) })
  }
}
