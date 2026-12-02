import { describe, expect, test } from 'bun:test'
import { CALENDARS, calendar, currentEdition, doorsOn, easter, edition, iso, nthWeekday } from '../src/calendars.ts'

const doors = (slug: string, year: number) => edition(calendar(slug)!, year)!.doors.map((d) => d.date)

describe('date engine', () => {
  test('Easter', () => {
    expect(iso(easter(2026))).toBe('2026-04-05')
    expect(iso(easter(2027))).toBe('2027-03-28')
    expect(iso(easter(2028))).toBe('2028-04-16')
  })
  test('nth weekday', () => {
    expect(iso(nthWeekday(2026, 11, 4, 4))).toBe('2026-11-26') // Thanksgiving
    expect(iso(nthWeekday(2027, 5, 0, 2))).toBe('2027-05-09') // Mother's Day
    expect(iso(nthWeekday(2026, 5, 1, -1))).toBe('2026-05-25') // Memorial Day
  })
})

describe('calendars', () => {
  test('every calendar has a unique slug and doors in order, one a day', () => {
    expect(new Set(CALENDARS.map((c) => c.slug)).size).toBe(CALENDARS.length)
    for (const c of CALENDARS) {
      const e = edition(c, 2027)
      expect(e).not.toBeNull()
      const d = e!.doors.map((x) => x.date)
      expect([...d].sort()).toEqual(d)
      expect(new Set(d).size).toBe(d.length)
    }
  })
  test('fixed and computed runs', () => {
    expect(doors('advent', 2026)).toHaveLength(24)
    expect(doors('advent', 2026)[23]).toBe('2026-12-24')
    expect(doors('twelve-days-of-christmas', 2026)).toEqual(expect.arrayContaining(['2026-12-25', '2027-01-05']))
    expect(doors('twelve-days-of-christmas', 2026)).toHaveLength(12)
    expect(doors('kwanzaa', 2026)).toHaveLength(7)
    expect(doors('black-friday', 2026)[0]).toBe('2026-11-27')
    expect(doors('lent', 2026)).toHaveLength(40)
    expect(doors('lent', 2026)[0]).toBe('2026-02-18') // Ash Wednesday
    expect(doors('lent', 2026).at(-1)).toBe('2026-04-04') // Holy Saturday
    expect(doors('holy-week', 2026)).toEqual(['2026-03-29', '2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04', '2026-04-05'])
    expect(doors('oktoberfest', 2026)[0]).toBe('2026-09-19')
    expect(doors('oktoberfest', 2026).at(-1)).toBe('2026-10-04')
    expect(doors('halloween', 2026)).toHaveLength(31)
    expect(doors('black-history-month', 2028)).toHaveLength(29) // leap year
  })
  test('lunar calendars are only open for years in the table', () => {
    expect(doors('hanukkah', 2026)[0]).toBe('2026-12-05')
    expect(edition(calendar('ramadan')!, 2040)).toBeNull()
  })
  test('current edition crosses New Year', () => {
    expect(currentEdition(calendar('twelve-days-of-christmas')!, '2027-01-03')!.year).toBe(2026)
    expect(currentEdition(calendar('advent')!, '2026-12-25')!.year).toBe(2027)
    expect(currentEdition(calendar('advent')!, '2026-12-02')!.year).toBe(2026)
  })
  test('doors opening on a day across calendars', () => {
    const today = doorsOn('2026-12-24').map((x) => x.calendar.slug)
    expect(today).toEqual(expect.arrayContaining(['advent', 'new-year-countdown']))
    expect(doorsOn('2027-01-01').map((x) => x.calendar.slug)).toEqual(expect.arrayContaining(['twelve-days-of-christmas', 'kwanzaa', 'veganuary']))
  })
})
