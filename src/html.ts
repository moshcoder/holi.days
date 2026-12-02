/**
 * holi.days pages, rendered on the server as strings. One stylesheet
 * (public/style.css), no client framework: the only script is the door
 * countdown and the CrawlProof stats tag.
 */
import { CATEGORIES, type Category } from './calendars.ts'
import { pitFooter } from './pit-footer.ts'
import { ringFooter } from './ring-footer.ts'
import { type CalendarSummary, type DoorView, esc } from './service.ts'
import { VERSION } from './version.ts'

const TRACK_SITE = process.env.CRAWLPROOF_SITE ?? ''
const TRACKER = TRACK_SITE && TRACK_SITE !== 'off' ? `<script data-site="${esc(TRACK_SITE)}" src="https://crawlproof.com/stats.js" async></script>` : ''

export const ORIGIN = (process.env.PUBLIC_URL ?? 'https://holi.days.pit.world').replace(/\/$/, '')

const fmtDate = (d: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' })
export const longDate = (d: string) => fmtDate(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
const range = (a: string, b: string) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b, { month: 'short', day: 'numeric', year: 'numeric' })}`)

export function layout(p: { title: string; description: string; path: string; body: string; head?: string }): string {
  const url = `${ORIGIN}${p.path}`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="holi.days">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css?v=${VERSION}">
<link rel="alternate" type="application/rss+xml" title="holi.days: doors as they open" href="/feed.xml">
${p.head ?? ''}
${TRACKER}
</head>
<body>
<header class="top">
  <a class="brand" href="/"><span class="brand-mark">🚪</span> holi.days</a>
  <nav>
    <a href="/calendars">Calendars</a>
    <a href="/today">Today</a>
    <a href="/book">Book a door</a>
    <a href="/developers">API &amp; MCP</a>
  </nav>
</header>
<main>
${p.body}
</main>
<footer class="site-footer">
  <p>holi.days: one product behind every door of every holiday. Doors open at 00:00 UTC. <a href="/about">How it works</a> · <a href="/rules">Rules</a> · <a href="/feed.xml">RSS</a> · <a href="/llms.txt">llms.txt</a></p>
</footer>
${ringFooter()}
${pitFooter()}
<script src="/app.js?v=${VERSION}" defer></script>
</body>
</html>`
}

const calCard = (c: CalendarSummary) => `
<a class="cal-card${c.running ? ' running' : ''}" href="/c/${esc(c.slug)}">
  <span class="cal-emoji" aria-hidden="true">${esc(c.emoji)}</span>
  <span class="cal-name">${esc(c.name)}</span>
  <span class="cal-dates">${range(c.start, c.end)} · ${c.doors} doors</span>
  <span class="cal-blurb">${esc(c.blurb)}</span>
  <span class="cal-meta">${c.running ? '<b class="pill live">Running now</b>' : `<span class="pill">Opens ${fmtDate(c.start)}</span>`} <span class="price">$${c.price}/door</span></span>
</a>`

function doorTile(d: DoorView, slug: string, year: number): string {
  const label = `Door ${d.n}, ${fmtDate(d.date)}`
  if (d.state === 'locked')
    return `<a class="door locked${d.taken ? ' taken' : ''}" href="${d.taken ? `/c/${esc(slug)}/${year}/${d.n}` : `/book/${esc(slug)}/${year}/${d.n}`}" aria-label="${esc(label)}${d.taken ? ', booked' : ', available'}">
  <span class="door-n">${d.n}</span><span class="door-date">${fmtDate(d.date)}</span>
  <span class="door-foot">${d.taken ? 'Booked' : `Book $${d.price}`}</span></a>`
  const p = d.product ?? d.house!
  const logo = d.product?.logoUrl ? `<img src="${esc(d.product.logoUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="mono">${esc(p.name.slice(0, 1).toUpperCase())}</span>`
  return `<a class="door open${d.state === 'today' ? ' today' : ''}${d.house ? ' house' : ''}" href="/c/${esc(slug)}/${year}/${d.n}" aria-label="${esc(label)}: ${esc(p.name)}">
  <span class="door-n">${d.n}</span><span class="door-logo">${logo}</span>
  <span class="door-name">${esc(p.name)}</span>
  <span class="door-foot">${d.state === 'today' ? 'Open today' : fmtDate(d.date)}</span></a>`
}

export function homePage(p: { running: CalendarSummary[]; upcoming: CalendarSummary[]; today: { calendar: CalendarSummary; door: DoorView }[]; date: string; stats: { live: number } }): string {
  const todayList = p.today.length
    ? `<div class="today-grid">${p.today.map(({ calendar: c, door: d }) => {
        const x = d.product ?? d.house!
        return `<a class="today-card" href="${esc(d.page.replace(ORIGIN, ''))}"><span class="cal-emoji">${esc(c.emoji)}</span><span><b>${esc(c.name)}</b> door ${d.n}</span><span class="today-name">${esc(x.name)}</span><span class="muted">${esc(x.tagline)}</span></a>`
      }).join('')}</div>`
    : '<p class="muted">No calendar has a door today. The next ones are below.</p>'
  return layout({
    title: 'holi.days: an advent calendar for every holiday',
    description: 'Advent, Halloween, Lunar New Year, Ramadan, Hanukkah, Diwali, Black Friday and 30 more: calendars with one product behind every door, opening on its day.',
    path: '/',
    body: `
<section class="hero">
  <h1>An advent calendar for <em>every</em> holiday.</h1>
  <p class="lede">${p.running.length + p.upcoming.length} calendars, from Advent to Ramadan to Black Friday. Each door opens on its day and has one product behind it. Put yours behind a door, or subscribe and open one every morning.</p>
  <p class="cta"><a class="btn" href="/book">Book a door</a> <a class="btn ghost" href="/calendars">See every calendar</a></p>
</section>
<section>
  <h2>Opening today <span class="muted small">${longDate(p.date)}</span></h2>
  ${todayList}
</section>
${p.running.length ? `<section><h2>Running now</h2><div class="cal-grid">${p.running.map(calCard).join('')}</div></section>` : ''}
<section><h2>Coming up</h2><div class="cal-grid">${p.upcoming.slice(0, 12).map(calCard).join('')}</div>
<p><a href="/calendars">All ${p.running.length + p.upcoming.length} calendars →</a></p></section>`,
  })
}

export function calendarsPage(all: CalendarSummary[]): string {
  const groups = (Object.keys(CATEGORIES) as Category[])
    .map((k) => {
      const cs = all.filter((c) => c.category === k).sort((a, b) => a.start.localeCompare(b.start))
      return cs.length ? `<section><h2>${esc(CATEGORIES[k])}</h2><div class="cal-grid">${cs.map(calCard).join('')}</div></section>` : ''
    })
    .join('')
  return layout({ title: 'Every calendar on holi.days', description: `${all.length} holiday and season calendars, each with a door a day.`, path: '/calendars', body: `<h1>Every calendar</h1>${groups}` })
}

export function calendarPage(c: CalendarSummary, doors: DoorView[], years: number[], flash = ''): string {
  const free = doors.filter((d) => d.state === 'locked' && !d.taken).length
  return layout({
    title: `${c.name} ${c.year} calendar · holi.days`,
    description: `${c.blurb} ${c.doors} doors, ${range(c.start, c.end)}. One product behind each.`,
    path: `/c/${c.slug}`,
    head: `<link rel="alternate" type="application/rss+xml" title="${esc(c.name)} doors" href="/c/${esc(c.slug)}/feed.xml">`,
    body: `
<section class="cal-head">
  <p class="crumbs"><a href="/calendars">Calendars</a> / ${esc(CATEGORIES[c.category as Category] ?? c.category)}</p>
  <h1><span aria-hidden="true">${esc(c.emoji)}</span> ${esc(c.name)} ${c.year}</h1>
  <p class="lede">${esc(c.blurb)}</p>
  <p class="muted">${range(c.start, c.end)} · ${c.doors} doors · doors open 00:00 UTC${c.lunar ? ' · lunar dates can move a day with the moon sighting' : ''}</p>
  ${years.length > 1 ? `<p class="years">${years.map((y) => (y === c.year ? `<b>${y}</b>` : `<a href="/c/${esc(c.slug)}/${y}">${y}</a>`)).join(' · ')}</p>` : ''}
  ${flash}
</section>
<div class="doors" style="--doors:${c.doors}">${doors.map((d) => doorTile(d, c.slug, c.year)).join('')}</div>
<section class="cal-actions">
  <div class="panel">
    <h2>Get a door every morning</h2>
    <p class="muted">One email on each day of ${esc(c.name)} with what is behind the door. Confirm by email; unsubscribe in one click.</p>
    <form method="post" action="/subscribe" class="inline">
      <input type="hidden" name="calendar" value="${esc(c.slug)}">
      <input type="email" name="email" required placeholder="you@example.com" aria-label="Email">
      <button class="btn">Subscribe</button>
    </form>
    <p class="small"><a href="/c/${esc(c.slug)}.ics">Add to your calendar app (.ics)</a> · <a href="/c/${esc(c.slug)}/feed.xml">RSS</a></p>
  </div>
  <div class="panel">
    <h2>Put your product behind a door</h2>
    <p class="muted">${free ? `${free} door${free === 1 ? '' : 's'} left` : 'Every door is booked'} at $${c.price} each, paid in crypto or PayPal on CoinPay. You pick the exact day. Live the moment it is paid.</p>
    ${free ? `<a class="btn" href="/book/${esc(c.slug)}/${c.year}">Pick a door</a>` : ''}
  </div>
</section>`,
  })
}

export function doorPage(c: CalendarSummary, d: DoorView): string {
  const title = `${c.name} ${c.year}, door ${d.n}`
  let inner: string
  if (d.state === 'locked') {
    inner = `<div class="door-big locked">
  <p class="door-big-n">${d.n}</p>
  <p>Opens <b>${longDate(d.date)}</b> at 00:00 UTC.</p>
  <p class="countdown" data-opens="${esc(d.date)}T00:00:00Z"></p>
  ${d.taken ? '<p class="muted">Someone has booked this door. What is behind it is a surprise.</p>' : `<p><a class="btn" href="/book/${esc(c.slug)}/${c.year}/${d.n}">Book this door, $${d.price}</a></p>`}
</div>`
  } else {
    const p = d.product
    const h = d.house
    const x = p ?? h!
    inner = `<article class="door-big open">
  ${p?.logoUrl ? `<img class="door-big-logo" src="${esc(p.logoUrl)}" alt="" referrerpolicy="no-referrer">` : `<span class="door-big-logo mono">${esc(x.name.slice(0, 1).toUpperCase())}</span>`}
  <h2>${esc(x.name)}</h2>
  <p class="lede">${esc(x.tagline)}</p>
  ${p?.description ? `<p>${esc(p.description)}</p>` : ''}
  ${p?.highlights.length ? `<ul class="highlights">${p.highlights.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
  <p><a class="btn" href="${esc(x.url)}" rel="noopener${h ? '' : ' sponsored'}" target="_blank">Visit ${esc(x.name)} →</a></p>
  ${h ? `<p class="muted small">Nobody booked this door, so it holds a pick from the Profullstack family. <a href="/book/${esc(c.slug)}">Book a door next time.</a></p>` : '<p class="muted small">This door was booked and paid for.</p>'}
</article>`
  }
  const prev = d.n > 1 ? `<a href="/c/${esc(c.slug)}/${c.year}/${d.n - 1}">← Door ${d.n - 1}</a>` : '<span></span>'
  const next = d.n < c.doors ? `<a href="/c/${esc(c.slug)}/${c.year}/${d.n + 1}">Door ${d.n + 1} →</a>` : '<span></span>'
  const shareText = d.state === 'locked' ? `${title} opens ${fmtDate(d.date)}` : `${title}: ${(d.product ?? d.house!).name}`
  return layout({
    title: `${title} · holi.days`,
    description: d.state === 'locked' ? `Door ${d.n} of the ${c.name} calendar opens ${longDate(d.date)}.` : `${(d.product ?? d.house!).name}: ${(d.product ?? d.house!).tagline}`,
    path: `/c/${c.slug}/${c.year}/${d.n}`,
    body: `
<p class="crumbs"><a href="/c/${esc(c.slug)}">${esc(c.emoji)} ${esc(c.name)} ${c.year}</a> / Door ${d.n} · ${longDate(d.date)}</p>
${inner}
<nav class="door-nav">${prev}<a href="/c/${esc(c.slug)}/${c.year}">All doors</a>${next}</nav>
<p class="share small">Share: <a href="https://bsky.app/intent/compose?text=${encodeURIComponent(`${shareText} ${d.page}`)}" target="_blank" rel="noopener">Bluesky</a> · <a href="https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(d.page)}" target="_blank" rel="noopener">X</a> · <a href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(d.page)}" target="_blank" rel="noopener">LinkedIn</a></p>`,
  })
}

export function bookPickPage(cals: CalendarSummary[]): string {
  return layout({
    title: 'Book a door · holi.days',
    description: 'Put your product behind a door of any holiday calendar. You pick the day; it opens to every visitor and subscriber that morning.',
    path: '/book',
    body: `<h1>Book a door</h1>
<p class="lede">Pick a calendar, then the exact day. Your product sits behind that door: on the calendar page, the door page, the RSS and .ics feeds, the API, and the morning email to that calendar's subscribers. Pay once, in crypto or PayPal, on CoinPay. Live the moment it is paid.</p>
<div class="cal-grid">${cals.map((c) => calCard(c).replace(`href="/c/${esc(c.slug)}"`, `href="/book/${esc(c.slug)}"`)).join('')}</div>`,
  })
}

export function bookFormPage(c: CalendarSummary, doors: DoorView[], chosen: number | null, error: { message: string; field?: string } | null = null, values: Record<string, string> = {}): string {
  const free = doors.filter((d) => d.state === 'locked' && !d.taken)
  const v = (k: string) => esc(values[k] ?? '')
  const errFor = (f: string) => (error?.field === f ? `<span class="err">${esc(error.message)}</span>` : '')
  return layout({
    title: `Book a door: ${c.name} ${c.year} · holi.days`,
    description: `Put your product behind a door of ${c.name} ${c.year}, $${c.price}.`,
    path: `/book/${c.slug}/${c.year}`,
    body: `<p class="crumbs"><a href="/book">Book a door</a> / ${esc(c.emoji)} ${esc(c.name)} ${c.year}</p>
<h1>Book a door on ${esc(c.name)} ${c.year}</h1>
<p class="muted">$${c.price} per door · ${free.length} of ${c.doors} left · doors open 00:00 UTC on their date</p>
${error && !error.field ? `<p class="err block">${esc(error.message)}</p>` : ''}
${free.length ? `<form method="post" action="/book" class="book-form">
  <input type="hidden" name="calendar" value="${esc(c.slug)}">
  <input type="hidden" name="year" value="${c.year}">
  ${values.ref ? `<input type="hidden" name="ref" value="${v('ref')}">` : ''}
  <fieldset><legend>Your door</legend>
    <div class="door-pick">${doors
      .map((d) => {
        const ok = d.state === 'locked' && !d.taken
        const checked = ok && (chosen === d.n || (!chosen && d.n === free[0]!.n))
        return `<label class="pick${ok ? '' : ' off'}"><input type="radio" name="door" value="${d.n}"${ok ? '' : ' disabled'}${checked ? ' checked' : ''}><span><b>${d.n}</b><small>${fmtDate(d.date)}</small></span></label>`
      })
      .join('')}</div>${errFor('door')}
  </fieldset>
  <label>Product name ${errFor('name')}<input name="name" maxlength="60" required value="${v('name')}"></label>
  <label>Website ${errFor('url')}<input name="url" required placeholder="https://" value="${v('url')}"></label>
  <label>Tagline <small>(one line, 100 characters)</small> ${errFor('tagline')}<input name="tagline" maxlength="100" required value="${v('tagline')}"></label>
  <label>Description <small>(optional, 600 characters)</small><textarea name="description" maxlength="600" rows="4">${v('description')}</textarea></label>
  <label>Logo URL <small>(optional, square works best)</small> ${errFor('logoUrl')}<input name="logoUrl" placeholder="https://…/logo.png" value="${v('logoUrl')}"></label>
  <label>Highlights <small>(optional, up to three, one per line)</small><textarea name="highlights" rows="3">${v('highlights')}</textarea></label>
  <label>Your email <small>(receipt and confirmation; never shown)</small> ${errFor('email')}<input type="email" name="email" required value="${v('email')}"></label>
  <p class="small muted">By booking you agree to the <a href="/rules">rules</a>. We hold the door for an hour while you pay.</p>
  <button class="btn">Continue to payment ($${c.price})</button>
</form>` : '<p>Every door on this edition is booked. <a href="/book">Pick another calendar.</a></p>'}`,
  })
}

export function messagePage(title: string, body: string, path = '/'): string {
  return layout({ title: `${title} · holi.days`, description: title, path, body: `<section class="message"><h1>${esc(title)}</h1>${body}</section>` })
}

export function aboutPage(count: number): string {
  return layout({
    title: 'How holi.days works',
    description: 'Advent-style calendars for every holiday: how doors, booking and the morning email work.',
    path: '/about',
    body: `<h1>How it works</h1>
<div class="prose">
<p>holi.days runs ${count} calendars, one for nearly every holiday, festival, shopping event and awareness month we could find. Each calendar comes back every year with one door per day.</p>
<h2>Doors</h2>
<p>A door opens at 00:00 UTC on its date and stays open afterwards. Behind it is one product: the one that booked it, or, if nobody did, a pick from the Profullstack family of sites. A door that has not opened yet shows only whether it is taken.</p>
<h2>Booking</h2>
<p>Pick a calendar and the exact day you want, describe your product (name, link, one-line tagline, an optional description, logo and three highlights) and pay on CoinPay in the coin of your choice or PayPal. The door is held for you for an hour while you pay, and goes live as soon as the payment confirms. First paid, first served; one product per door.</p>
<h2>Subscribers</h2>
<p>Anyone can subscribe to a calendar. On each day of it they get one email with what is behind that day's door. Every calendar also has an .ics feed for calendar apps and an RSS feed.</p>
<h2>For agents</h2>
<p>Everything on the site is in the <a href="/developers">API, the MCP server and the CLI</a>, booking included.</p>
</div>`,
  })
}

export function rulesPage(): string {
  return layout({
    title: 'Rules · holi.days',
    description: 'What can go behind a door.',
    path: '/rules',
    body: `<h1>Rules</h1><div class="prose">
<ul>
<li>A real, working product, service, shop, app, book, game or project with a public website.</li>
<li>No adult content, gambling, weapons, scams, malware, or anything illegal where you or your buyers are.</li>
<li>Be accurate: no fake claims, no fake discounts.</li>
<li>We hide a door that breaks these rules. If we hide yours before it opens, you get a refund.</li>
<li>Dates follow the calendar shown. Lunar holidays follow published calendars and can move a day with the moon sighting; your door keeps its date.</li>
</ul></div>`,
  })
}

export function developersPage(): string {
  return layout({
    title: 'API, MCP and CLI · holi.days',
    description: 'Read every calendar and door, and book one, from the API, an MCP server or the holidays CLI.',
    path: '/developers',
    body: `<h1>API, MCP and CLI</h1><div class="prose">
<h2>MCP</h2>
<p>Remote: <code>${esc(ORIGIN)}/mcp</code> (streamable HTTP, no key). Local:</p>
<pre>claude mcp add holidays -- npx -y @profullstack/holidays mcp</pre>
<p>Tools: <code>list_calendars</code>, <code>get_calendar</code>, <code>get_door</code>, <code>doors_on</code>, <code>book_door</code>, <code>booking_status</code>, <code>subscribe</code>.</p>
<h2>CLI and TUI</h2>
<pre>npx @profullstack/holidays            # the terminal calendar (TUI)
npx @profullstack/holidays calendars  # every calendar
npx @profullstack/holidays today      # doors opening today
npx @profullstack/holidays show advent 2026
npx @profullstack/holidays book advent 2026 12 --name Acme --url acme.com --tagline "…" --email you@x.com</pre>
<h2>API</h2>
<pre>GET  /api/v1/calendars
GET  /api/v1/calendars/:slug            ?year=2026
GET  /api/v1/calendars/:slug/:year/doors/:n
GET  /api/v1/today                      ?date=2026-12-24
GET  /api/v1/offers                     ?limit=3&keywords=a,b&ref=yoursite   next free doors, for widgets
POST /api/v1/book                       {calendar, year, door, name, url, tagline, description?, logoUrl?, highlights?, email}
GET  /api/v1/bookings/:id
POST /api/v1/subscribe                  {email, calendar}
GET  /c/:slug.ics   /c/:slug/feed.xml   /feed.xml</pre>
<h2>Sell doors on your site</h2>
<p>Drop in the <code>@profullstack/marketing-widgets</code> buy-a-day widget: it lists the next free doors and tags every sale with your site.</p>
<pre>&lt;script type="module" src="https://cdn.jsdelivr.net/npm/@profullstack/marketing-widgets/src/widgets.js"&gt;&lt;/script&gt;
&lt;pf-buy-a-day ref="yoursite.com" keywords="halloween,gifts"&gt;&lt;/pf-buy-a-day&gt;</pre>
<p>JSON in, JSON out, CORS open for reads. <code>POST /api/v1/book</code> answers with a CoinPay <code>checkout_url</code>; the door goes live when it is paid.</p>
</div>`,
  })
}
