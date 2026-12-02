/**
 * holi.days storage: one SQLite file (bun:sqlite).
 *
 * bookings     one product behind one door. A door is held while its checkout
 *              is open (`pending`, until `hold_until`), then `live` once paid,
 *              `hidden` if an admin takes it down. Only one live-or-held
 *              booking per door, enforced here in a transaction.
 * subscribers  one row per email per calendar, confirmed by a link.
 * sends        which calendar-day emails have gone out, so a restart never
 *              sends twice.
 */
import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'

export type BookingStatus = 'pending' | 'live' | 'hidden' | 'expired'

export type Booking = {
  id: string
  calendar: string
  year: number
  door: number
  date: string
  status: BookingStatus
  name: string
  url: string
  tagline: string
  description: string
  logoUrl: string | null
  highlights: string[]
  email: string
  priceUsd: number
  holdUntil: number
  checkoutSessionId: string | null
  paymentId: string | null
  createdAt: number
  paidAt: number | null
  /** The site whose widget sent the buyer (marketing-widgets), or null. */
  ref: string | null
}

export type Subscriber = { email: string; calendar: string; token: string; confirmed: boolean; createdAt: number }

const id = (prefix: string) => `${prefix}_${randomBytes(9).toString('base64url')}`

export class Store {
  db: Database
  constructor(path = ':memory:') {
    this.db = new Database(path, { create: true })
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bookings (
        id TEXT PRIMARY KEY,
        calendar TEXT NOT NULL,
        year INTEGER NOT NULL,
        door INTEGER NOT NULL,
        date TEXT NOT NULL,
        status TEXT NOT NULL,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        tagline TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        logo_url TEXT,
        highlights TEXT NOT NULL DEFAULT '[]',
        email TEXT NOT NULL,
        price_usd REAL NOT NULL,
        hold_until INTEGER NOT NULL,
        checkout_session_id TEXT UNIQUE,
        payment_id TEXT,
        created_at INTEGER NOT NULL,
        paid_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS bookings_door ON bookings(calendar, year, door);
      CREATE INDEX IF NOT EXISTS bookings_date ON bookings(date);
      CREATE TABLE IF NOT EXISTS subscribers (
        email TEXT NOT NULL,
        calendar TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        confirmed INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (email, calendar)
      );
      CREATE TABLE IF NOT EXISTS sends (
        calendar TEXT NOT NULL,
        date TEXT NOT NULL,
        sent INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (calendar, date)
      );
    `)
    const cols = (this.db.query('PRAGMA table_info(bookings)').all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes('ref')) this.db.exec('ALTER TABLE bookings ADD COLUMN ref TEXT')
  }

  private row(r: any): Booking {
    return {
      id: r.id,
      calendar: r.calendar,
      year: r.year,
      door: r.door,
      date: r.date,
      status: r.status,
      name: r.name,
      url: r.url,
      tagline: r.tagline,
      description: r.description,
      logoUrl: r.logo_url,
      highlights: JSON.parse(r.highlights || '[]'),
      email: r.email,
      priceUsd: r.price_usd,
      holdUntil: r.hold_until,
      checkoutSessionId: r.checkout_session_id,
      paymentId: r.payment_id,
      createdAt: r.created_at,
      paidAt: r.paid_at,
      ref: r.ref ?? null,
    }
  }

  /** The booking that holds a door now: live, or pending inside its hold. */
  holder(calendar: string, year: number, door: number, now = Date.now()): Booking | null {
    const r = this.db
      .query("SELECT * FROM bookings WHERE calendar = ? AND year = ? AND door = ? AND (status = 'live' OR (status = 'pending' AND hold_until > ?)) ORDER BY status = 'live' DESC LIMIT 1")
      .get(calendar, year, door, now)
    return r ? this.row(r) : null
  }

  /** Every holder of an edition, by door number. */
  holders(calendar: string, year: number, now = Date.now()): Map<number, Booking> {
    const rows = this.db
      .query("SELECT * FROM bookings WHERE calendar = ? AND year = ? AND (status = 'live' OR (status = 'pending' AND hold_until > ?)) ORDER BY status = 'live' ASC")
      .all(calendar, year, now)
    const out = new Map<number, Booking>()
    for (const r of rows) out.set((r as any).door, this.row(r))
    return out
  }

  /** Hold a door for a checkout. Returns null when someone else holds it. */
  hold(b: Omit<Booking, 'id' | 'status' | 'checkoutSessionId' | 'paymentId' | 'createdAt' | 'paidAt' | 'ref'> & { ref?: string | null }, now = Date.now()): Booking | null {
    const tx = this.db.transaction(() => {
      if (this.holder(b.calendar, b.year, b.door, now)) return null
      const bid = id('bk')
      this.db
        .query('INSERT INTO bookings (id, calendar, year, door, date, status, name, url, tagline, description, logo_url, highlights, email, price_usd, hold_until, created_at, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(bid, b.calendar, b.year, b.door, b.date, 'pending', b.name, b.url, b.tagline, b.description, b.logoUrl, JSON.stringify(b.highlights), b.email, b.priceUsd, b.holdUntil, now, b.ref ?? null)
      return this.get(bid)
    })
    return tx.immediate()
  }

  get(bookingId: string): Booking | null {
    const r = this.db.query('SELECT * FROM bookings WHERE id = ?').get(bookingId)
    return r ? this.row(r) : null
  }

  bySession(sessionId: string): Booking | null {
    const r = this.db.query('SELECT * FROM bookings WHERE checkout_session_id = ?').get(sessionId)
    return r ? this.row(r) : null
  }

  setSession(bookingId: string, sessionId: string): void {
    this.db.query('UPDATE bookings SET checkout_session_id = ? WHERE id = ?').run(sessionId, bookingId)
  }

  /** Paid: the door is theirs. Returns false when it was already settled. */
  settle(bookingId: string, paymentId: string | null, now = Date.now()): boolean {
    const r = this.db
      .query("UPDATE bookings SET status = 'live', paid_at = ?, payment_id = COALESCE(?, payment_id) WHERE id = ? AND status IN ('pending', 'expired')")
      .run(now, paymentId, bookingId)
    return r.changes > 0
  }

  setStatus(bookingId: string, status: BookingStatus): boolean {
    return this.db.query('UPDATE bookings SET status = ? WHERE id = ?').run(status, bookingId).changes > 0
  }

  /** Live bookings whose door opens on `date`. */
  liveOn(date: string): Booking[] {
    return this.db.query("SELECT * FROM bookings WHERE date = ? AND status = 'live'").all(date).map((r) => this.row(r))
  }

  list({ status, limit = 200 }: { status?: BookingStatus; limit?: number } = {}): Booking[] {
    const rows = status
      ? this.db.query('SELECT * FROM bookings WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
      : this.db.query('SELECT * FROM bookings ORDER BY created_at DESC LIMIT ?').all(limit)
    return rows.map((r) => this.row(r))
  }

  /** Live doors already open, newest first (feeds). */
  opened(calendar: string | null, today: string, limit = 50): Booking[] {
    const rows = calendar
      ? this.db.query("SELECT * FROM bookings WHERE status = 'live' AND calendar = ? AND date <= ? ORDER BY date DESC LIMIT ?").all(calendar, today, limit)
      : this.db.query("SELECT * FROM bookings WHERE status = 'live' AND date <= ? ORDER BY date DESC LIMIT ?").all(today, limit)
    return rows.map((r) => this.row(r))
  }

  stats(): { live: number; calendarsBooked: number; subscribers: number } {
    const live = (this.db.query("SELECT COUNT(*) n FROM bookings WHERE status = 'live'").get() as any).n
    const cal = (this.db.query("SELECT COUNT(DISTINCT calendar) n FROM bookings WHERE status = 'live'").get() as any).n
    const subs = (this.db.query('SELECT COUNT(DISTINCT email) n FROM subscribers WHERE confirmed = 1').get() as any).n
    return { live, calendarsBooked: cal, subscribers: subs }
  }

  // ------------------------------------------------------------ subscribers

  subscribe(email: string, calendar: string, now = Date.now()): Subscriber {
    const existing = this.db.query('SELECT * FROM subscribers WHERE email = ? AND calendar = ?').get(email, calendar) as any
    if (existing) return { email, calendar, token: existing.token, confirmed: !!existing.confirmed, createdAt: existing.created_at }
    const token = randomBytes(18).toString('base64url')
    this.db.query('INSERT INTO subscribers (email, calendar, token, confirmed, created_at) VALUES (?, ?, ?, 0, ?)').run(email, calendar, token, now)
    return { email, calendar, token, confirmed: false, createdAt: now }
  }

  confirm(token: string): Subscriber | null {
    this.db.query('UPDATE subscribers SET confirmed = 1 WHERE token = ?').run(token)
    const r = this.db.query('SELECT * FROM subscribers WHERE token = ?').get(token) as any
    return r ? { email: r.email, calendar: r.calendar, token: r.token, confirmed: !!r.confirmed, createdAt: r.created_at } : null
  }

  unsubscribe(token: string): Subscriber | null {
    const r = this.db.query('SELECT * FROM subscribers WHERE token = ?').get(token) as any
    if (!r) return null
    this.db.query('DELETE FROM subscribers WHERE token = ?').run(token)
    return { email: r.email, calendar: r.calendar, token: r.token, confirmed: false, createdAt: r.created_at }
  }

  confirmedFor(calendar: string): Subscriber[] {
    return this.db
      .query('SELECT * FROM subscribers WHERE calendar = ? AND confirmed = 1')
      .all(calendar)
      .map((r: any) => ({ email: r.email, calendar: r.calendar, token: r.token, confirmed: true, createdAt: r.created_at }))
  }

  /** Claim the right to send a calendar's email for a day; false if already sent. */
  claimSend(calendar: string, date: string, now = Date.now()): boolean {
    return this.db.query('INSERT OR IGNORE INTO sends (calendar, date, sent, at) VALUES (?, ?, 0, ?)').run(calendar, date, now).changes > 0
  }

  recordSend(calendar: string, date: string, sent: number): void {
    this.db.query('UPDATE sends SET sent = ? WHERE calendar = ? AND date = ?').run(sent, calendar, date)
  }
}
