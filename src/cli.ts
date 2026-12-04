/**
 * holidays: holi.days in the terminal.
 *
 *   holidays                      the calendar dashboard (TUI)
 *   holidays calendars            every calendar, running ones first
 *   holidays today [YYYY-MM-DD]   doors opening on a day
 *   holidays show <slug> [year]   one calendar, door by door
 *   holidays door <slug> <year> <n>
 *   holidays book <slug> <year> <door> --name N --url U --tagline T --email E [--description D] [--logo URL] [--highlight H]... [--paid] [--ref R]
 *   holidays verify <booking-id>
 *   holidays leaderboard
 *   holidays status <booking-id>
 *   holidays subscribe <slug> <email>
 *   holidays mcp                  the MCP server on stdio
 *
 * --json prints raw JSON. HOLIDAYS_URL points at another server.
 */
import { type Backend, HolidaysClient } from './client.ts'
import { priceLabel } from './referrals.ts'
import { VERSION } from './version.ts'

const HELP = `holidays ${VERSION}: advent-style calendars for every holiday (holi.days.pit.world)

  holidays                          the calendar dashboard (TUI)
  holidays calendars                every calendar, running ones first
  holidays today [YYYY-MM-DD]       doors opening on a day (UTC)
  holidays show <slug> [year]       one calendar, door by door
  holidays door <slug> <year> <n>   one door
  holidays book <slug> <year> <door> --name N --url U --tagline T --email E
                [--description D] [--logo URL] [--highlight H]... [--paid] [--ref R]
                                    hold a door: free with the badge (prints it),
                                    or --paid for a CoinPay checkout link.
                                    --ref <code>.<site> is a personal referral
                                    link: a paid door costs less
  holidays verify <booking-id>      check the badge on your site
  holidays status <booking-id>      is it live?
  holidays leaderboard              top referrers
  holidays subscribe <slug> <email> the morning email for one calendar
  holidays mcp                      MCP server on stdio (claude mcp add holidays -- npx -y @profullstack/holidays mcp)

  --json   raw JSON          HOLIDAYS_URL   another server
`

function parse(argv: string[]) {
  const pos: string[] = []
  const flags: Record<string, string[]> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined]
      const v = inline ?? (argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true')
      ;(flags[k] ??= []).push(v)
    } else pos.push(a)
  }
  return { pos, flag: (k: string) => flags[k]?.at(-1), all: (k: string) => flags[k] ?? [], has: (k: string) => !!flags[k] }
}

const line = (s = '') => process.stdout.write(`${s}\n`)

export async function main(argv = process.argv.slice(2), api: Backend & { base?: string } = new HolidaysClient()): Promise<number> {
  const { pos, flag, all, has } = parse(argv)
  const json = has('json')
  const out = (v: unknown, human: () => void) => (json ? line(JSON.stringify(v, null, 2)) : human())
  const [cmd, ...args] = pos
  try {
    switch (cmd) {
      case undefined: {
        if (has('help') || has('h') || !process.stdout.isTTY) return line(HELP), 0
        const { runTui } = await import('./tui.ts')
        await runTui(api)
        return 0
      }
      case 'help':
        return line(HELP), 0
      case 'version':
        return line(VERSION), 0
      case 'mcp': {
        const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
        const { createMcpServer } = await import('./mcp.ts')
        await createMcpServer(api).connect(new StdioServerTransport())
        await new Promise(() => {})
        return 0
      }
      case 'calendars': {
        const cs = await api.calendars()
        out(cs, () => {
          for (const c of cs) line(`${c.running ? '●' : ' '} ${c.emoji} ${c.name.padEnd(32)} ${c.start} → ${c.end}  ${String(c.doors).padStart(2)} doors  ${c.slug}`)
          line('\nEvery door is free with the holi.days badge on your site.')
        })
        return 0
      }
      case 'today': {
        const d = await api.day(args[0])
        out(d, () => {
          if (!d.doors.length) return line(`No doors open on ${d.date}.`)
          line(`Doors opening ${d.date} (UTC):`)
          for (const { calendar: c, door } of d.doors) {
            const p = door.product ?? door.house!
            line(`  ${c.emoji} ${c.name} #${door.n}: ${p.name}, ${p.tagline}\n     ${p.url}`)
          }
        })
        return 0
      }
      case 'show': {
        if (!args[0]) throw new Error('holidays show <slug> [year]')
        const v = await api.calendar(args[0], args[1] ? Number(args[1]) : undefined)
        out(v, () => {
          const c = v.calendar
          line(`${c.emoji} ${c.name} ${c.year}: ${c.start} → ${c.end}, free with the badge or ${priceLabel(c)}/door without\n${c.blurb}\n`)
          for (const d of v.doors) {
            const p = d.product ?? d.house
            line(`  ${String(d.n).padStart(2)}  ${d.date}  ${d.state === 'locked' ? (d.taken ? 'booked' : `free, book: holidays book ${c.slug} ${c.year} ${d.n} …`) : `${p!.name}${d.house ? ' (house pick)' : ''}`}`)
          }
          line(`\n${c.page}`)
        })
        return 0
      }
      case 'door': {
        if (args.length < 3) throw new Error('holidays door <slug> <year> <n>')
        const v = await api.door(args[0]!, Number(args[1]), Number(args[2]))
        out(v, () => {
          const d = v.door
          const p = d.product ?? d.house
          line(`${v.calendar.emoji} ${v.calendar.name} ${v.calendar.year}, door ${d.n} (${d.date})`)
          if (d.state === 'locked') line(d.taken ? 'Booked. Opens 00:00 UTC on its date.' : `Available: free with the badge, or ${priceLabel(d)} without`)
          else line(`${p!.name}: ${p!.tagline}\n${p!.url}`)
          line(d.page)
        })
        return 0
      }
      case 'book': {
        if (args.length < 3) throw new Error('holidays book <slug> <year> <door> --name … --url … --tagline … --email …')
        const r = await api.book({
          calendar: args[0]!,
          year: Number(args[1]),
          door: Number(args[2]),
          name: flag('name') ?? '',
          url: flag('url') ?? '',
          tagline: flag('tagline') ?? '',
          description: flag('description'),
          logoUrl: flag('logo'),
          highlights: all('highlight'),
          email: flag('email') ?? '',
          path: has('paid') ? 'paid' : 'badge',
          ref: flag('ref'),
        })
        out(r, () =>
          r.checkoutUrl
            ? line(`Held ${r.door} for ${r.holdMinutes} minutes. Pay $${r.priceUsd}${r.discountUsd ? ` ($${r.listPriceUsd} less the ${r.discountPct}% referral discount of $${r.discountUsd})` : ''} here (any coin or PayPal):\n${r.checkoutUrl}${r.referralNote ? `\n\n${r.referralNote}` : ''}\n\nThen: holidays status ${r.bookingId}`)
            : line(`Held ${r.door} for ${r.holdMinutes} minutes, free with the badge.\n\n1. Put this on your site:\n${r.badge!.html}\n\n2. holidays verify ${r.bookingId}\n3. Click the link we emailed you.\n\nBoth done within the hold and the door is live: ${r.bookingUrl}`),
        )
        return 0
      }
      case 'verify': {
        if (!args[0]) throw new Error('holidays verify <booking-id>')
        const r = await api.verifyBadge(args[0])
        out(r, () => line(`${r.ok ? 'Badge found.' : 'Badge not found.'} ${r.detail}\nStatus: ${r.status}${r.status === 'pending' && !r.emailConfirmed ? ' (click the link we emailed you)' : ''}`))
        return r.ok ? 0 : 1
      }
      case 'leaderboard': {
        const lb = await api.leaderboard()
        out(lb, () => {
          for (const [title, rows] of [[lb.season.label, lb.season.rows], ['All time', lb.allTime]] as const) {
            line(`${title}:`)
            if (!rows.length) line('  nobody yet')
            rows.forEach((r, i) => line(`  ${String(i + 1).padStart(2)}. ${r.site.padEnd(32)} ${String(r.visits).padStart(6)} visits  ${String(r.bookings).padStart(4)} bookings`))
          }
        })
        return 0
      }
      case 'status': {
        if (!args[0]) throw new Error('holidays status <booking-id>')
        const b = await api.booking(args[0])
        out(b, () => line(`${b.name}: ${b.status}. ${b.calendarName} ${b.year} door ${b.door} (${b.date})\n${b.page}`))
        return 0
      }
      case 'subscribe': {
        if (args.length < 2) throw new Error('holidays subscribe <slug> <email>')
        const r = await api.subscribe(args[1]!, args[0]!)
        out(r, () => line(r.status === 'already' ? 'Already subscribed.' : 'Check your inbox for the confirmation link.'))
        return 0
      }
      default:
        line(HELP)
        return 2
    }
  } catch (e) {
    process.stderr.write(`holidays: ${e instanceof Error ? e.message : String(e)}\n`)
    return 1
  }
}
