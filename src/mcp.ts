/**
 * holi.days for agents. The same tools run in two places:
 *
 *   remote   https://holi.days.pit.world/mcp (streamable HTTP, served by src/server.ts)
 *   local    claude mcp add holidays -- npx -y @profullstack/holidays mcp   (stdio, over the API)
 *
 * Nothing needs a key. book_door returns a CoinPay checkout_url for a person to pay.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { Backend } from './client.ts'
import { VERSION } from './version.ts'

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })
const failure = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }] })
const wrap =
  <A,>(fn: (a: A) => Promise<unknown>) =>
  async (a: A) => {
    try {
      return text(await fn(a))
    } catch (e) {
      return failure(e)
    }
  }

const slug = z.string().min(2).max(60).describe('Calendar slug, e.g. advent, halloween, ramadan, black-friday (list_calendars has them all)')
const year = z.number().int().min(2026).max(2100)
const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }

export function createMcpServer(api: Backend): McpServer {
  const server = new McpServer({ name: 'holi.days', version: VERSION })
  server.registerTool(
    'list_calendars',
    { title: 'List Calendars', description: 'Every holiday and season calendar on holi.days at its current or next edition: dates, number of doors, price per door, and whether it is running now.', inputSchema: {}, annotations: READ },
    wrap(async () => (await api.calendars()).map(({ slug, name, emoji, category, year, start, end, doors, price, running }) => ({ slug, name, emoji, category, year, start, end, doors, price, running }))),
  )
  server.registerTool(
    'get_calendar',
    { title: 'Get Calendar', description: 'One calendar edition with every door: its date, whether it is open, what is behind it once open, and whether a future door is taken.', inputSchema: { slug, year: year.optional().describe('Default: the edition running now or next') }, annotations: READ },
    wrap((a: { slug: string; year?: number }) => api.calendar(a.slug, a.year)),
  )
  server.registerTool(
    'get_door',
    { title: 'Get Door', description: 'One door: the product behind it if it has opened, else when it opens and whether it is booked.', inputSchema: { slug, year, door: z.number().int().min(1).max(60) }, annotations: READ },
    wrap((a: { slug: string; year: number; door: number }) => api.door(a.slug, a.year, a.door)),
  )
  server.registerTool(
    'doors_on',
    { title: 'Doors On A Day', description: 'Every door opening on a day across all calendars (default today, UTC), with what is behind each.', inputSchema: { date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD') }, annotations: READ },
    wrap((a: { date?: string }) => api.day(a.date)),
  )
  server.registerTool(
    'book_door',
    {
      title: 'Book Door',
      description:
        'Put a product behind a future door; holds it for 60 minutes. path "badge" (default) is free: it returns badge HTML/Markdown to put on the product website; then call verify_badge and the booker clicks the link emailed to them. Both within the hold and the door is live (one free door per email and per website; the badge must stay up until the door opens). path "paid" returns a CoinPay checkout_url at priceUsd (A/B tested per booker) for a person to pay. With ref set to a personal waitlist referral ref ("<code>.<site>") a paid door costs less: the answer gives listPriceUsd, discountPct, discountUsd and priceUsd (the amount due). Check get_calendar first for free doors.',
      inputSchema: {
        slug,
        year,
        door: z.number().int().min(1).max(60),
        name: z.string().min(1).max(60),
        url: z.string().min(3).describe('The product website'),
        tagline: z.string().min(1).max(100),
        description: z.string().max(600).optional(),
        logo_url: z.string().optional(),
        highlights: z.array(z.string().max(120)).max(3).optional(),
        email: z.string().email().describe('Where the confirmation link (and receipt) go'),
        path: z.enum(['badge', 'paid']).optional().describe('badge (default): free with the holi.days badge on the website. paid: CoinPay checkout'),
        ref: z.string().max(120).optional().describe('Who sent the booker: a site host, or a personal waitlist referral ref "<code>.<site>" (referral discount on a paid door)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    wrap((a: { slug: string; year: number; door: number; name: string; url: string; tagline: string; description?: string; logo_url?: string; highlights?: string[]; email: string; path?: 'badge' | 'paid'; ref?: string }) =>
      api.book({ calendar: a.slug, year: a.year, door: a.door, name: a.name, url: a.url, tagline: a.tagline, description: a.description, logoUrl: a.logo_url, highlights: a.highlights, email: a.email, path: a.path, ref: a.ref }),
    ),
  )
  server.registerTool(
    'verify_badge',
    {
      title: 'Verify Badge',
      description: "Check a badge booking's website for a link to holi.days (the home page and the exact URL booked). Pass + confirmed email = the door is live. Fail says what was not found; fix the page and call again.",
      inputSchema: { booking_id: z.string().min(3) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    wrap((a: { booking_id: string }) => api.verifyBadge(a.booking_id)),
  )
  server.registerTool(
    'referral_leaderboard',
    { title: 'Referral Leaderboard', description: 'Sites whose holi.days badge sends the most visitors and bookings, this season and all time. Only sites with a booked door are listed.', inputSchema: {}, annotations: READ },
    wrap(() => api.leaderboard()),
  )
  server.registerTool(
    'booking_status',
    { title: 'Booking Status', description: 'Whether a booking is pending payment, live, expired or hidden. priceUsd is the amount due; a referred paid booking also has listPriceUsd, discountPct and discountUsd.', inputSchema: { booking_id: z.string().min(3) }, annotations: READ },
    wrap((a: { booking_id: string }) => api.booking(a.booking_id)),
  )
  server.registerTool(
    'subscribe',
    { title: 'Subscribe', description: "Subscribe an email to a calendar's morning email (one per door). Sends a confirmation link first; nothing more is sent unless it is clicked.", inputSchema: { email: z.string().email(), slug }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
    wrap((a: { email: string; slug: string }) => api.subscribe(a.email, a.slug)),
  )
  return server
}
