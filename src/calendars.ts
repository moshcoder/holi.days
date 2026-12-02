/**
 * Every calendar holi.days runs, and the dates its doors open on.
 *
 * A calendar recurs every year. One year of it is an edition: a run of doors,
 * one per day, each opening at 00:00 UTC on its date. Fixed-date calendars
 * compute themselves; moveable feasts use the computus (Easter), the nth
 * weekday of a month (Thanksgiving, Mother's Day) or, for lunar and lunisolar
 * holidays, a table of published dates (LUNAR below). A lunar date can move a
 * day with the moon sighting; the page says so.
 */

export type Category = 'faith' | 'culture' | 'shopping' | 'awareness' | 'season'

export const CATEGORIES: Record<Category, string> = {
  season: 'Seasons and celebrations',
  shopping: 'Shopping events',
  faith: 'Faith and tradition',
  culture: 'Culture and festivals',
  awareness: 'Heritage and awareness months',
}

export type Calendar = {
  slug: string
  name: string
  emoji: string
  category: Category
  /** One line on what it is. */
  blurb: string
  /** USD for one door. */
  price: number
  /** The doors of `year`'s edition as YYYY-MM-DD, or null when that year is not known (lunar tables). */
  dates: (year: number) => string[] | null
  /** Lunar dates follow published calendars and can shift a day. */
  lunar?: boolean
}

// ------------------------------------------------------------ date helpers

const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
export const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d))
export const parseIso = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return utc(y!, m!, d!)
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000)

/** `count` consecutive days from `start`. */
export function run(start: Date, count: number): string[] {
  return Array.from({ length: count }, (_, i) => iso(addDays(start, i)))
}

/** Every day from `start` to `end`, both included. */
export function span(start: Date, end: Date): string[] {
  const n = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
  return n > 0 ? run(start, n) : []
}

/** The nth (1-based; -1 = last) `weekday` (0 = Sunday) of a month. */
export function nthWeekday(year: number, month: number, weekday: number, nth: number): Date {
  if (nth < 0) {
    const last = utc(year, month + 1, 0)
    return addDays(last, -((last.getUTCDay() - weekday + 7) % 7))
  }
  const first = utc(year, month, 1)
  return addDays(first, ((weekday - first.getUTCDay() + 7) % 7) + (nth - 1) * 7)
}

/** Western Easter Sunday (anonymous Gregorian computus). */
export function easter(year: number): Date {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return utc(year, month, day)
}

const thanksgiving = (y: number) => nthWeekday(y, 11, 4, 4)

/**
 * Published first days of lunar and lunisolar holidays (Gregorian, the day
 * itself rather than the evening before). Add a year here to open it.
 */
export const LUNAR: Record<string, Record<number, string>> = {
  'lunar-new-year': { 2026: '2026-02-17', 2027: '2027-02-06', 2028: '2028-01-26', 2029: '2029-02-13' },
  ramadan: { 2026: '2026-02-18', 2027: '2027-02-08', 2028: '2028-01-28', 2029: '2029-01-16' },
  'eid-al-adha': { 2026: '2026-05-27', 2027: '2027-05-16', 2028: '2028-05-05', 2029: '2029-04-24' },
  hanukkah: { 2026: '2026-12-05', 2027: '2027-12-25', 2028: '2028-12-13', 2029: '2029-12-02' },
  passover: { 2026: '2026-04-02', 2027: '2027-04-22', 2028: '2028-04-11', 2029: '2029-03-31' },
  'rosh-hashanah': { 2026: '2026-09-12', 2027: '2027-10-02', 2028: '2028-09-21', 2029: '2029-09-10' },
  diwali: { 2026: '2026-11-08', 2027: '2027-10-29', 2028: '2028-10-17', 2029: '2029-11-05' },
  holi: { 2026: '2026-03-04', 2027: '2027-03-22', 2028: '2028-03-11', 2029: '2029-03-01' },
  'mid-autumn': { 2026: '2026-09-25', 2027: '2027-09-15', 2028: '2028-10-03', 2029: '2029-09-22' },
}

const lunar = (key: string, before: number, count: number) => (year: number) => {
  const day = LUNAR[key]?.[year]
  return day ? run(addDays(parseIso(day), -before), count) : null
}

const fixed = (m1: number, d1: number, m2: number, d2: number) => (y: number) =>
  // A run that crosses New Year (12 Days, Kwanzaa) belongs to the year it starts in.
  span(utc(y, m1, d1), m2 < m1 ? utc(y + 1, m2, d2) : utc(y, m2, d2))

const month = (m: number) => (y: number) => span(utc(y, m, 1), utc(y, m + 1, 0))

// ------------------------------------------------------------ the catalogue

export const CALENDARS: Calendar[] = [
  // Seasons and celebrations
  { slug: 'advent', name: 'Advent', emoji: '🎄', category: 'season', price: 49, blurb: 'The classic: 24 doors from December 1 to Christmas Eve.', dates: fixed(12, 1, 12, 24) },
  { slug: 'twelve-days-of-christmas', name: 'The 12 Days of Christmas', emoji: '🎁', category: 'season', price: 29, blurb: 'Christmas Day to Twelfth Night, January 5.', dates: fixed(12, 25, 1, 5) },
  { slug: 'new-year-countdown', name: 'New Year Countdown', emoji: '🎆', category: 'season', price: 29, blurb: 'Ten doors down to midnight on December 31.', dates: fixed(12, 22, 12, 31) },
  { slug: 'valentines', name: "Valentine's", emoji: '💘', category: 'season', price: 39, blurb: 'Fourteen doors, February 1 to 14.', dates: fixed(2, 1, 2, 14) },
  { slug: 'st-patricks', name: "St. Patrick's", emoji: '☘️', category: 'season', price: 19, blurb: 'March 1 to 17, one door a day to the parade.', dates: fixed(3, 1, 3, 17) },
  { slug: 'mothers-day', name: "Mother's Day week", emoji: '💐', category: 'season', price: 29, blurb: 'The week up to the second Sunday of May (US).', dates: (y) => run(addDays(nthWeekday(y, 5, 0, 2), -6), 7) },
  { slug: 'fathers-day', name: "Father's Day week", emoji: '👔', category: 'season', price: 29, blurb: 'The week up to the third Sunday of June (US).', dates: (y) => run(addDays(nthWeekday(y, 6, 0, 3), -6), 7) },
  { slug: 'fourth-of-july', name: 'Fourth of July week', emoji: '🎇', category: 'season', price: 29, blurb: 'June 28 to Independence Day.', dates: fixed(6, 28, 7, 4) },
  { slug: 'christmas-in-july', name: 'Christmas in July', emoji: '🌴', category: 'season', price: 19, blurb: 'Twenty-five summer doors, July 1 to 25.', dates: fixed(7, 1, 7, 25) },
  { slug: 'back-to-school', name: 'Back to School', emoji: '🎒', category: 'season', price: 19, blurb: 'Two weeks of doors, August 18 to 31.', dates: fixed(8, 18, 8, 31) },
  { slug: 'halloween', name: 'Halloween', emoji: '🎃', category: 'season', price: 39, blurb: '31 nights of October.', dates: month(10) },
  { slug: 'thanksgiving', name: 'Thanksgiving week', emoji: '🦃', category: 'season', price: 29, blurb: 'Monday to Sunday around the fourth Thursday of November (US).', dates: (y) => run(addDays(thanksgiving(y), -3), 7) },

  // Shopping events
  { slug: 'black-friday', name: 'Black Friday to Cyber Week', emoji: '🛍️', category: 'shopping', price: 49, blurb: 'Black Friday through the week after Cyber Monday: eight doors of deals.', dates: (y) => run(addDays(thanksgiving(y), 1), 8) },
  { slug: 'singles-day', name: "Singles' Day countdown", emoji: '1️⃣', category: 'shopping', price: 19, blurb: 'November 1 to 11.11, the biggest shopping day on earth.', dates: fixed(11, 1, 11, 11) },
  { slug: 'summer-sale', name: 'Summer Sale Week', emoji: '☀️', category: 'shopping', price: 19, blurb: 'Seven doors of midsummer deals, July 8 to 14.', dates: fixed(7, 8, 7, 14) },

  // Faith and tradition
  { slug: 'lent', name: 'Lent', emoji: '✝️', category: 'faith', price: 19, blurb: 'The forty days from Ash Wednesday to Holy Saturday, Sundays not counted.', dates: (y) => {
    const out: string[] = []
    for (let d = addDays(easter(y), -46); out.length < 40; d = addDays(d, 1)) if (d.getUTCDay() !== 0) out.push(iso(d))
    return out
  } },
  { slug: 'holy-week', name: 'Holy Week and Easter', emoji: '🐣', category: 'faith', price: 29, blurb: 'Palm Sunday to Easter Sunday.', dates: (y) => run(addDays(easter(y), -7), 8) },
  { slug: 'passover', name: 'Passover', emoji: '🍷', category: 'faith', price: 19, lunar: true, blurb: 'Eight days of Pesach.', dates: lunar('passover', 0, 8) },
  { slug: 'ramadan', name: 'Ramadan', emoji: '🌙', category: 'faith', price: 29, lunar: true, blurb: 'Thirty days of the holy month, door by door to Eid al-Fitr.', dates: lunar('ramadan', 0, 30) },
  { slug: 'eid-al-adha', name: 'Eid al-Adha', emoji: '🐑', category: 'faith', price: 19, lunar: true, blurb: 'The four days of the Feast of the Sacrifice.', dates: lunar('eid-al-adha', 0, 4) },
  { slug: 'high-holy-days', name: 'High Holy Days', emoji: '🍎', category: 'faith', price: 19, lunar: true, blurb: 'Rosh Hashanah to Yom Kippur: the ten Days of Awe.', dates: lunar('rosh-hashanah', 0, 10) },
  { slug: 'hanukkah', name: 'Hanukkah', emoji: '🕎', category: 'faith', price: 29, lunar: true, blurb: 'Eight nights, eight doors (each opens the day after its candle is lit).', dates: lunar('hanukkah', 0, 8) },
  { slug: 'diwali', name: 'Diwali', emoji: '🪔', category: 'faith', price: 29, lunar: true, blurb: 'The five days of the festival of lights, Dhanteras to Bhai Dooj.', dates: lunar('diwali', 2, 5) },

  // Culture and festivals
  { slug: 'lunar-new-year', name: 'Lunar New Year', emoji: '🧧', category: 'culture', price: 39, lunar: true, blurb: 'The fifteen days of the Spring Festival, New Year to the Lantern Festival.', dates: lunar('lunar-new-year', 0, 15) },
  { slug: 'holi', name: 'Holi', emoji: '🎨', category: 'culture', price: 19, lunar: true, blurb: 'Five colourful doors up to the festival of colours.', dates: lunar('holi', 4, 5) },
  { slug: 'nowruz', name: 'Nowruz', emoji: '🌱', category: 'culture', price: 19, blurb: 'The thirteen days of the Persian New Year, March 20 to Sizdah Bedar.', dates: fixed(3, 20, 4, 1) },
  { slug: 'songkran', name: 'Songkran', emoji: '💦', category: 'culture', price: 19, blurb: 'The Thai New Year water festival, April 13 to 15.', dates: fixed(4, 13, 4, 15) },
  { slug: 'oktoberfest', name: 'Oktoberfest', emoji: '🍺', category: 'culture', price: 19, blurb: 'Every day of the Munich Wiesn, from the Saturday after September 15 to the first Sunday of October (or October 3).', dates: (y) => {
    const sep16 = utc(y, 9, 16)
    const start = addDays(sep16, (6 - sep16.getUTCDay() + 7) % 7)
    let end = nthWeekday(y, 10, 0, 1)
    if (end < utc(y, 10, 3)) end = utc(y, 10, 3)
    return span(start, end)
  } },
  { slug: 'mid-autumn', name: 'Mid-Autumn Festival', emoji: '🥮', category: 'culture', price: 19, lunar: true, blurb: 'A mooncake week, ending on the full moon of the eighth month.', dates: lunar('mid-autumn', 6, 7) },
  { slug: 'dia-de-muertos', name: 'Día de Muertos', emoji: '💀', category: 'culture', price: 19, blurb: 'October 31 to November 2.', dates: fixed(10, 31, 11, 2) },
  { slug: 'kwanzaa', name: 'Kwanzaa', emoji: '🕯️', category: 'culture', price: 19, blurb: 'Seven principles, seven doors: December 26 to January 1.', dates: fixed(12, 26, 1, 1) },

  // Heritage and awareness months
  { slug: 'veganuary', name: 'Veganuary', emoji: '🥦', category: 'awareness', price: 19, blurb: 'Every day of January.', dates: month(1) },
  { slug: 'black-history-month', name: 'Black History Month', emoji: '✊🏿', category: 'awareness', price: 19, blurb: 'Every day of February (US and Canada).', dates: month(2) },
  { slug: 'womens-history-month', name: "Women's History Month", emoji: '♀️', category: 'awareness', price: 19, blurb: 'Every day of March.', dates: month(3) },
  { slug: 'earth-month', name: 'Earth Month', emoji: '🌍', category: 'awareness', price: 19, blurb: 'April, with Earth Day on the 22nd.', dates: month(4) },
  { slug: 'mental-health-month', name: 'Mental Health Awareness Month', emoji: '🧠', category: 'awareness', price: 19, blurb: 'Every day of May.', dates: month(5) },
  { slug: 'aapi-heritage-month', name: 'AAPI Heritage Month', emoji: '🏮', category: 'awareness', price: 19, blurb: 'Asian American and Pacific Islander Heritage Month, every day of May.', dates: month(5) },
  { slug: 'pride', name: 'Pride Month', emoji: '🏳️‍🌈', category: 'awareness', price: 29, blurb: 'Thirty doors in June.', dates: month(6) },
  { slug: 'hispanic-heritage-month', name: 'Hispanic Heritage Month', emoji: '🪅', category: 'awareness', price: 19, blurb: 'September 15 to October 15.', dates: fixed(9, 15, 10, 15) },
  { slug: 'movember', name: 'Movember', emoji: '🥸', category: 'awareness', price: 19, blurb: "Every day of November, for men's health.", dates: month(11) },
]

const BY_SLUG = new Map(CALENDARS.map((c) => [c.slug, c]))
export const calendar = (slug: string) => BY_SLUG.get(slug) ?? null

export type Door = { n: number; date: string }
export type Edition = { calendar: Calendar; year: number; doors: Door[]; start: string; end: string }

export function edition(c: Calendar, year: number): Edition | null {
  const dates = c.dates(year)
  if (!dates?.length) return null
  return { calendar: c, year, doors: dates.map((date, i) => ({ n: i + 1, date })), start: dates[0]!, end: dates.at(-1)! }
}

/**
 * The edition a visitor means by "this calendar" on `today`: the one running,
 * else the next to start. Editions that started the year before are checked
 * too, so the 12 Days of Christmas is still running on January 3.
 */
export function currentEdition(c: Calendar, today: string): Edition | null {
  const y = Number(today.slice(0, 4))
  for (const year of [y - 1, y, y + 1, y + 2]) {
    const e = edition(c, year)
    if (e && e.end >= today) return e
  }
  return null
}

export type DoorState = 'open' | 'today' | 'locked'
export const doorState = (date: string, today: string): DoorState => (date < today ? 'open' : date === today ? 'today' : 'locked')

/** Today's date in UTC: doors open at 00:00 UTC. */
export const todayUtc = (now = new Date()) => iso(now)

/** Every door that opens on `day`, across all calendars. */
export function doorsOn(day: string): { calendar: Calendar; year: number; door: Door }[] {
  const out: { calendar: Calendar; year: number; door: Door }[] = []
  const y = Number(day.slice(0, 4))
  for (const c of CALENDARS)
    for (const year of [y - 1, y]) {
      const door = edition(c, year)?.doors.find((d) => d.date === day)
      if (door) out.push({ calendar: c, year, door })
    }
  return out
}
