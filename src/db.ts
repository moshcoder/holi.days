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
 * referral_commissions
 *              the referral ledger: one row per paid booking that came through
 *              a personal referral link (src/referrals.ts). `pending` until the
 *              payment confirms, then `owed`, then `paid` with a payout
 *              reference, or `void` when the sale is undone before the payout.
 */
import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import type { Commission, CommissionStatus } from './referrals.ts'

export type BookingStatus = 'pending' | 'live' | 'hidden' | 'expired' | 'released'

/** badge: free, for a verified holi.days badge on the booker's site. paid: CoinPay at the A/B price. */
export type BookingPath = 'badge' | 'paid'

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
  /** The site whose widget or badge sent the buyer (first touch, 30 days), or null. */
  ref: string | null
  path: BookingPath
  /** Price A/B arm (src/pricing.ts) and the unit it was assigned to. */
  arm: string | null
  unit: string | null
  /** The booker's website host, normalized (no www). */
  domain: string | null
  confirmToken: string | null
  emailConfirmedAt: number | null
  badgeVerifiedAt: number | null
  badgeCheckedAt: number | null
  /** The daily recheck first missed the badge here; released 48 h later unless restored. */
  badgeFailingSince: number | null
}

export type HoldInput = Omit<Booking, 'id' | 'status' | 'checkoutSessionId' | 'paymentId' | 'createdAt' | 'paidAt' | 'ref' | 'path' | 'arm' | 'unit' | 'domain' | 'confirmToken' | 'emailConfirmedAt' | 'badgeVerifiedAt' | 'badgeCheckedAt' | 'badgeFailingSince'> & {
  ref?: string | null
  path?: BookingPath
  arm?: string | null
  unit?: string | null
  domain?: string | null
  confirmToken?: string | null
}

/** The ledger row to open with a hold: a paid booking that came through a personal referral link. */
export type CommissionInput = Pick<Commission, 'code' | 'site' | 'listCents' | 'discountCents' | 'paidCents' | 'commissionCents' | 'commissionPct' | 'discountPct'>
export type OwedRow = { code: string; site: string; bookings: number; owedCents: number }

export type BadgeCheck = { bookingId: string; at: number; kind: 'verify' | 'recheck'; ok: boolean; detail: string }
export type LeaderRow = { site: string; visits: number; bookings: number }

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
      CREATE TABLE IF NOT EXISTS badge_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        ok INTEGER NOT NULL,
        detail TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS badge_checks_booking ON badge_checks(booking_id, at);
      CREATE TABLE IF NOT EXISTS referral_visits (
        ref TEXT NOT NULL,
        day TEXT NOT NULL,
        visitor TEXT NOT NULL,
        PRIMARY KEY (ref, day, visitor)
      );
      CREATE TABLE IF NOT EXISTS sends (
        calendar TEXT NOT NULL,
        date TEXT NOT NULL,
        sent INTEGER NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (calendar, date)
      );
      CREATE TABLE IF NOT EXISTS referral_commissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_id TEXT NOT NULL UNIQUE,
        code TEXT NOT NULL,
        site TEXT NOT NULL,
        list_cents INTEGER NOT NULL,
        discount_cents INTEGER NOT NULL,
        paid_cents INTEGER NOT NULL,
        commission_cents INTEGER NOT NULL,
        commission_pct INTEGER NOT NULL,
        discount_pct INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        confirmed_at INTEGER,
        paid_at INTEGER,
        voided_at INTEGER,
        void_reason TEXT,
        payout_ref TEXT
      );
      CREATE INDEX IF NOT EXISTS referral_commissions_status ON referral_commissions(status);
      CREATE INDEX IF NOT EXISTS referral_commissions_code ON referral_commissions(code, site);
    `)
    const cols = (this.db.query('PRAGMA table_info(bookings)').all() as { name: string }[]).map((c) => c.name)
    const add: [string, string][] = [
      ['ref', 'TEXT'],
      ['path', "TEXT NOT NULL DEFAULT 'paid'"],
      ['arm', 'TEXT'],
      ['unit', 'TEXT'],
      ['domain', 'TEXT'],
      ['confirm_token', 'TEXT'],
      ['email_confirmed_at', 'INTEGER'],
      ['badge_verified_at', 'INTEGER'],
      ['badge_checked_at', 'INTEGER'],
      ['badge_failing_since', 'INTEGER'],
    ]
    for (const [col, type] of add) if (!cols.includes(col)) this.db.exec(`ALTER TABLE bookings ADD COLUMN ${col} ${type}`)
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS bookings_confirm ON bookings(confirm_token) WHERE confirm_token IS NOT NULL')
    this.db.exec('CREATE INDEX IF NOT EXISTS bookings_ref ON bookings(ref)')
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
      path: r.path === 'badge' ? 'badge' : 'paid',
      arm: r.arm ?? null,
      unit: r.unit ?? null,
      domain: r.domain ?? null,
      confirmToken: r.confirm_token ?? null,
      emailConfirmedAt: r.email_confirmed_at ?? null,
      badgeVerifiedAt: r.badge_verified_at ?? null,
      badgeCheckedAt: r.badge_checked_at ?? null,
      badgeFailingSince: r.badge_failing_since ?? null,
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
  /**
   * Hold a door. Returns null when someone else holds it, and 'free-used' when
   * `freeCheck` is given and that email or domain already has a free door.
   */
  hold(b: HoldInput, now = Date.now(), freeCheck?: { email: string; domain: string }, commission?: CommissionInput | null): Booking | null | 'free-used' {
    const tx = this.db.transaction((): Booking | null | 'free-used' => {
      if (this.holder(b.calendar, b.year, b.door, now)) return null
      if (freeCheck && this.freeDoorFor(freeCheck.email, freeCheck.domain, now)) return 'free-used'
      const bid = id('bk')
      this.db
        .query(
          'INSERT INTO bookings (id, calendar, year, door, date, status, name, url, tagline, description, logo_url, highlights, email, price_usd, hold_until, created_at, ref, path, arm, unit, domain, confirm_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(bid, b.calendar, b.year, b.door, b.date, 'pending', b.name, b.url, b.tagline, b.description, b.logoUrl, JSON.stringify(b.highlights), b.email, b.priceUsd, b.holdUntil, now, b.ref ?? null, b.path ?? 'paid', b.arm ?? null, b.unit ?? null, b.domain ?? null, b.confirmToken ?? null)
      if (commission)
        this.db
          .query('INSERT INTO referral_commissions (booking_id, code, site, list_cents, discount_cents, paid_cents, commission_cents, commission_pct, discount_pct, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(bid, commission.code, commission.site, commission.listCents, commission.discountCents, commission.paidCents, commission.commissionCents, commission.commissionPct, commission.discountPct, 'pending', now)
      return this.get(bid)
    })
    return tx.immediate()
  }

  /** The free (badge) door this email or website domain already has: live, or held right now. */
  freeDoorFor(email: string, domain: string, now = Date.now()): Booking | null {
    const r = this.db
      .query("SELECT * FROM bookings WHERE path = 'badge' AND (status = 'live' OR (status = 'pending' AND hold_until > ?)) AND (email = ? OR domain = ?) LIMIT 1")
      .get(now, email, domain)
    return r ? this.row(r) : null
  }

  byConfirmToken(token: string): Booking | null {
    const r = this.db.query('SELECT * FROM bookings WHERE confirm_token = ?').get(token)
    return r ? this.row(r) : null
  }

  markEmailConfirmed(bookingId: string, now = Date.now()): void {
    this.db.query('UPDATE bookings SET email_confirmed_at = COALESCE(email_confirmed_at, ?) WHERE id = ?').run(now, bookingId)
  }

  markBadgeVerified(bookingId: string, now = Date.now()): void {
    this.db.query('UPDATE bookings SET badge_verified_at = COALESCE(badge_verified_at, ?), badge_checked_at = ?, badge_failing_since = NULL WHERE id = ?').run(now, now, bookingId)
  }

  /** A held badge booking with both checks done goes live. False if not ready, lapsed or already live. */
  goLiveFree(bookingId: string, now = Date.now()): boolean {
    return (
      this.db
        .query("UPDATE bookings SET status = 'live', paid_at = ? WHERE id = ? AND path = 'badge' AND status = 'pending' AND hold_until > ? AND email_confirmed_at IS NOT NULL AND badge_verified_at IS NOT NULL")
        .run(now, bookingId, now).changes > 0
    )
  }

  /** Live badge doors that have not opened yet, or open today: the daily recheck's list. */
  liveBadgeDoors(today: string): Booking[] {
    return this.db.query("SELECT * FROM bookings WHERE path = 'badge' AND status = 'live' AND date >= ? ORDER BY date").all(today).map((r) => this.row(r))
  }

  recordBadgeCheck(c: BadgeCheck): void {
    this.db.query('INSERT INTO badge_checks (booking_id, at, kind, ok, detail) VALUES (?, ?, ?, ?, ?)').run(c.bookingId, c.at, c.kind, c.ok ? 1 : 0, c.detail.slice(0, 500))
  }

  badgeChecks(bookingId: string): BadgeCheck[] {
    return this.db
      .query('SELECT * FROM badge_checks WHERE booking_id = ? ORDER BY at, id')
      .all(bookingId)
      .map((r: any) => ({ bookingId: r.booking_id, at: r.at, kind: r.kind, ok: !!r.ok, detail: r.detail }))
  }

  /** The recheck's outcome: ok clears a failing streak; a miss starts one (kept if already started). */
  setBadgeRecheck(bookingId: string, ok: boolean, now = Date.now()): void {
    if (ok) this.db.query('UPDATE bookings SET badge_checked_at = ?, badge_failing_since = NULL WHERE id = ?').run(now, bookingId)
    else this.db.query('UPDATE bookings SET badge_checked_at = ?, badge_failing_since = COALESCE(badge_failing_since, ?) WHERE id = ?').run(now, now, bookingId)
  }

  // ------------------------------------------------------------ referrals

  /** One visit per visitor per ref per UTC day. True when it was new. */
  recordVisit(ref: string, day: string, visitor: string): boolean {
    return this.db.query('INSERT OR IGNORE INTO referral_visits (ref, day, visitor) VALUES (?, ?, ?)').run(ref, day, visitor).changes > 0
  }

  /**
   * Referrers ranked by referred bookings, then visits. Only sites with a live
   * booked door are listed, so arbitrary ?ref strings never get published.
   * `sinceDay` (YYYY-MM-DD) counts visits and bookings from that day on. A
   * site's own booking never counts as one it referred.
   */
  leaderboard(sinceDay: string | null = null, limit = 50): LeaderRow[] {
    const sites = (this.db.query("SELECT DISTINCT domain FROM bookings WHERE status = 'live' AND domain IS NOT NULL").all() as { domain: string }[]).map((r) => r.domain)
    return sites
      .map((s) => this.referralStats(s, sinceDay))
      .filter((r) => r.visits > 0 || r.bookings > 0)
      .sort((a, b) => b.bookings - a.bookings || b.visits - a.visits || a.site.localeCompare(b.site))
      .slice(0, limit)
  }

  /** One site's referral numbers, listed or not. */
  referralStats(site: string, sinceDay: string | null = null): LeaderRow {
    const sinceMs = sinceDay ? Date.parse(`${sinceDay}T00:00:00Z`) : 0
    const visits = (this.db.query('SELECT COUNT(*) n FROM referral_visits WHERE ref = ? AND day >= ?').get(site, sinceDay ?? '') as any).n
    const bookings = (this.db.query("SELECT COUNT(*) n FROM bookings WHERE ref = ? AND status = 'live' AND created_at >= ? AND (domain IS NULL OR domain != ?)").get(site, sinceMs, site) as any).n
    return { site, visits, bookings }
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

  /**
   * Paid: the door is theirs, and the referral commission on it (if any) is now
   * owed. One transaction; returns false when it was already settled, so a
   * webhook delivered twice changes nothing the second time.
   */
  settle(bookingId: string, paymentId: string | null, now = Date.now()): boolean {
    const tx = this.db.transaction((): boolean => {
      const r = this.db
        .query("UPDATE bookings SET status = 'live', paid_at = ?, payment_id = COALESCE(?, payment_id) WHERE id = ? AND status IN ('pending', 'expired')")
        .run(now, paymentId, bookingId)
      if (!r.changes) return false
      this.db.query("UPDATE referral_commissions SET status = 'owed', confirmed_at = ? WHERE booking_id = ? AND status = 'pending'").run(now, bookingId)
      return true
    })
    return tx.immediate()
  }

  /**
   * Set a booking's status. Anything but live or pending (hidden, released,
   * expired) also voids its referral commission, unless that was already paid out.
   */
  setStatus(bookingId: string, status: BookingStatus, now = Date.now()): boolean {
    const tx = this.db.transaction((): boolean => {
      const ok = this.db.query('UPDATE bookings SET status = ? WHERE id = ?').run(status, bookingId).changes > 0
      if (ok && status !== 'live' && status !== 'pending') this.voidCommission(bookingId, status, now)
      return ok
    })
    return tx.immediate()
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

  // ------------------------------------------------------------ referral ledger

  private commissionRow(r: any): Commission {
    return {
      id: r.id,
      bookingId: r.booking_id,
      code: r.code,
      site: r.site,
      listCents: r.list_cents,
      discountCents: r.discount_cents,
      paidCents: r.paid_cents,
      commissionCents: r.commission_cents,
      commissionPct: r.commission_pct,
      discountPct: r.discount_pct,
      status: r.status,
      createdAt: r.created_at,
      confirmedAt: r.confirmed_at ?? null,
      paidAt: r.paid_at ?? null,
      voidedAt: r.voided_at ?? null,
      voidReason: r.void_reason ?? null,
      payoutRef: r.payout_ref ?? null,
    }
  }

  commission(id: number): Commission | null {
    const r = this.db.query('SELECT * FROM referral_commissions WHERE id = ?').get(id)
    return r ? this.commissionRow(r) : null
  }

  commissionFor(bookingId: string): Commission | null {
    const r = this.db.query('SELECT * FROM referral_commissions WHERE booking_id = ?').get(bookingId)
    return r ? this.commissionRow(r) : null
  }

  /** Ledger rows, newest first, each with the buyer's email so a payer can rule out a self-referral. */
  commissions({ status, code, site, limit = 200 }: { status?: CommissionStatus; code?: string; site?: string; limit?: number } = {}): (Commission & { buyerEmail: string | null })[] {
    const where: string[] = []
    const args: (string | number)[] = []
    if (status) where.push('c.status = ?'), args.push(status)
    if (code) where.push('c.code = ?'), args.push(code)
    if (site) where.push('c.site = ?'), args.push(site)
    const rows = this.db
      .query(`SELECT c.*, b.email AS buyer_email FROM referral_commissions c LEFT JOIN bookings b ON b.id = c.booking_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.created_at DESC, c.id DESC LIMIT ?`)
      .all(...args, Math.min(Math.max(1, Math.floor(limit) || 200), 1000))
    return rows.map((r: any) => ({ ...this.commissionRow(r), buyerEmail: r.buyer_email ?? null }))
  }

  /** What we owe each referral code on each site, largest first. */
  owedByCode(): OwedRow[] {
    return (this.db
      .query("SELECT code, site, COUNT(*) AS bookings, SUM(commission_cents) AS owed_cents FROM referral_commissions WHERE status = 'owed' GROUP BY code, site ORDER BY owed_cents DESC, code, site")
      .all() as any[]).map((r) => ({ code: r.code, site: r.site, bookings: r.bookings, owedCents: r.owed_cents }))
  }

  /** One owed row is paid out. False when it is not owed (pending, void, or paid already). */
  markCommissionPaid(id: number, payoutRef: string, now = Date.now()): boolean {
    return this.db.query("UPDATE referral_commissions SET status = 'paid', paid_at = ?, payout_ref = ? WHERE id = ? AND status = 'owed'").run(now, payoutRef, id).changes > 0
  }

  /** Every owed row of one code on one site is paid out in one payment. Returns the rows it marked. */
  markCodePaid(code: string, site: string, payoutRef: string, now = Date.now()): Commission[] {
    const tx = this.db.transaction((): Commission[] => {
      const ids = (this.db.query("SELECT id FROM referral_commissions WHERE code = ? AND site = ? AND status = 'owed' ORDER BY id").all(code, site) as { id: number }[]).map((r) => r.id)
      return ids.filter((id) => this.markCommissionPaid(id, payoutRef, now)).map((id) => this.commission(id)!)
    })
    return tx.immediate()
  }

  /** The sale was undone before the payout. False when there is no row, or it is paid or void already. */
  voidCommission(bookingId: string, reason: string, now = Date.now()): boolean {
    return (
      this.db
        .query("UPDATE referral_commissions SET status = 'void', voided_at = ?, void_reason = ? WHERE booking_id = ? AND status IN ('pending', 'owed')")
        .run(now, reason.slice(0, 80), bookingId).changes > 0
    )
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
