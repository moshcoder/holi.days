/**
 * holi.days pages, rendered on the server as strings. One stylesheet
 * (public/style.css), no client framework: the only script is the door
 * countdown and the CrawlProof stats tag.
 */
import { CATEGORIES, type Category } from './calendars.ts'
import { pitFooter } from './pit-footer.ts'
import { ringFooter } from './ring-footer.ts'
import { badgeSnippet, type Snippet } from './badge.ts'
import type { LeaderRow } from './db.ts'
import { priceLabel, type ReferralPrice, usd } from './referrals.ts'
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
    <a href="/leaderboard">Leaderboard</a>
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

/** The price without the badge as the visitor should read it: "$9", or the referral price and what it is off. */
const price = (p: { price: number; referralPrice?: ReferralPrice | null }) => esc(priceLabel(p))
/** The amount due for a paid door, alone: "$8.10". */
const due = (p: { price: number; referralPrice?: ReferralPrice | null }) => esc(usd(Math.round((p.referralPrice?.price ?? p.price) * 100)))
/** Original price, discount and amount due, spelled out once on the pages where someone decides to pay. */
const referralNote = (p: { referralPrice?: ReferralPrice | null }) =>
  p.referralPrice
    ? `<p class="flash">You came through a referral link, so a paid door is ${p.referralPrice.discountPct}% off: ${esc(usd(Math.round(p.referralPrice.listPrice * 100)))} less ${esc(usd(Math.round(p.referralPrice.discount * 100)))} is <b>${esc(usd(Math.round(p.referralPrice.price * 100)))}</b> due. Doors with the badge stay free.</p>`
    : ''

const calCard = (c: CalendarSummary) => `
<a class="cal-card${c.running ? ' running' : ''}" href="/c/${esc(c.slug)}">
  <span class="cal-emoji" aria-hidden="true">${esc(c.emoji)}</span>
  <span class="cal-name">${esc(c.name)}</span>
  <span class="cal-dates">${range(c.start, c.end)} · ${c.doors} doors</span>
  <span class="cal-blurb">${esc(c.blurb)}</span>
  <span class="cal-meta">${c.running ? '<b class="pill live">Running now</b>' : `<span class="pill">Opens ${fmtDate(c.start)}</span>`} <span class="price">Free with our badge</span></span>
</a>`

function doorTile(d: DoorView, slug: string, year: number): string {
  const label = `Door ${d.n}, ${fmtDate(d.date)}`
  if (d.state === 'locked')
    return `<a class="door locked${d.taken ? ' taken' : ''}" href="${d.taken ? `/c/${esc(slug)}/${year}/${d.n}` : `/book/${esc(slug)}/${year}/${d.n}`}" aria-label="${esc(label)}${d.taken ? ', booked' : ', available'}">
  <span class="door-n">${d.n}</span><span class="door-date">${fmtDate(d.date)}</span>
  <span class="door-foot">${d.taken ? 'Booked' : 'Book free'}</span></a>`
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
    <p class="muted">${free ? `${free} door${free === 1 ? '' : 's'} left` : 'Every door is booked'}. Free with the holi.days badge on your site, or ${price(c)} without it. You pick the exact day.</p>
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
  ${d.taken ? '<p class="muted">Someone has booked this door. What is behind it is a surprise.</p>' : `<p><a class="btn" href="/book/${esc(c.slug)}/${c.year}/${d.n}">Book this door free</a></p><p class="muted small">Free with the holi.days badge on your site, or ${price(d)} without it.</p>`}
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
  ${h ? `<p class="muted small">Nobody booked this door, so it holds a pick from the Profullstack family. <a href="/book/${esc(c.slug)}">Book a door next time.</a></p>` : '<p class="muted small">This door was booked.</p>'}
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
<p class="lede">Pick a calendar, then the exact day. Your product sits behind that door: on the calendar page, the door page, the RSS and .ics feeds, the API, and the morning email to that calendar's subscribers. <b>Free with the holi.days badge on your site</b>, or ${cals[0] ? price(cals[0]) : '$49'} per door without it.</p>
<div class="cal-grid">${cals.map((c) => calCard(c).replace(`href="/c/${esc(c.slug)}"`, `href="/book/${esc(c.slug)}"`)).join('')}</div>`,
  })
}

/** The badge snippet, as copy-paste HTML and Markdown, with a preview. */
function badgeBlock(s: Snippet, note = ''): string {
  return `<div class="badge-block">
  <p><a href="${esc(s.link)}"><img src="${esc(s.image)}" alt="holi.days badge" width="200" height="44"></a> <a href="${esc(s.image.includes('?') ? s.image : `${s.image}?theme=dark`)}" target="_blank" rel="noopener" class="small">dark version</a></p>
  ${note}
  <label class="small">HTML<textarea readonly rows="3">${esc(s.html)}</textarea></label>
  <label class="small">Markdown<textarea readonly rows="2">${esc(s.markdown)}</textarea></label>
</div>`
}

export function bookFormPage(
  c: CalendarSummary,
  doors: DoorView[],
  chosen: number | null,
  error: { message: string; field?: string } | null = null,
  values: Record<string, string> = {},
  opts: { coinpay?: boolean } = {},
): string {
  const free = doors.filter((d) => d.state === 'locked' && !d.taken)
  const v = (k: string) => esc(values[k] ?? '')
  const errFor = (f: string) => (error?.field === f ? `<span class="err">${esc(error.message)}</span>` : '')
  const snippet = badgeSnippet(ORIGIN, { slug: c.slug, year: c.year, name: c.name }, null)
  // The door asked for, when it is still free; otherwise the first free one, so one is always picked.
  const pick = free.some((d) => d.n === chosen) ? chosen : free[0]?.n
  return layout({
    title: `Book a door: ${c.name} ${c.year} · holi.days`,
    description: `Put your product behind a door of ${c.name} ${c.year}: free with the holi.days badge on your site.`,
    path: `/book/${c.slug}/${c.year}`,
    body: `<p class="crumbs"><a href="/book">Book a door</a> / ${esc(c.emoji)} ${esc(c.name)} ${c.year}</p>
<h1>Book a door on ${esc(c.name)} ${c.year}</h1>
<p class="lede"><b>Free with our badge</b>, or ${price(c)} without it${opts.coinpay ? '' : ' (paid checkout opens soon)'}.</p>
${referralNote(c)}
<p class="muted">${free.length} of ${c.doors} left · doors open 00:00 UTC on their date</p>
${error && !error.field ? `<p class="err block">${esc(error.message)}</p>` : ''}
${error?.field === 'path' ? `<p class="err block">${esc(error.message)}</p>` : ''}
${free.length ? `<div class="book-grid">
<form method="post" action="/book" class="book-form" data-autofill>
  <input type="hidden" name="calendar" value="${esc(c.slug)}">
  <input type="hidden" name="year" value="${c.year}">
  ${values.ref ? `<input type="hidden" name="ref" value="${v('ref')}">` : ''}
  <label class="site-field">Your website <small>(where the badge goes; we read it to fill in the rest)</small> ${errFor('url')}
    <span class="site-row"><input name="url" type="url" inputmode="url" required placeholder="https://yoursite.com" value="${v('url')}" autocomplete="url"><button type="button" class="btn ghost small" data-fetch-site>Fill from site</button></span>
    <span class="autofill-status small muted" role="status">${values.autofilled ? `Filled in from ${esc(new URL(values.url || 'https://x').hostname)}. Check it and change anything.` : ''}</span>
  </label>
  <fieldset><legend>Your door</legend>
    <div class="door-pick">${doors
      .map((d) => {
        const ok = d.state === 'locked' && !d.taken
        const checked = ok && d.n === pick
        return `<label class="pick${ok ? '' : ' off'}"><input type="radio" name="door" value="${d.n}"${ok ? '' : ' disabled'}${checked ? ' checked' : ''}><span><b>${d.n}</b><small>${fmtDate(d.date)}</small></span></label>`
      })
      .join('')}</div>${errFor('door')}
  </fieldset>
  <div class="two">
    <label>Product name ${errFor('name')}<input name="name" maxlength="60" required value="${v('name')}"></label>
    <label class="logo-field">Logo URL <small>(optional, square works best)</small> ${errFor('logoUrl')}<span class="logo-row"><img class="logo-preview" alt="" ${values.logoUrl ? `src="${v('logoUrl')}"` : 'hidden'} width="40" height="40" referrerpolicy="no-referrer"><input name="logoUrl" type="url" placeholder="https://…/logo.png" value="${v('logoUrl')}"></span></label>
  </div>
  <label>Tagline <small>(one line, 100 characters)</small> ${errFor('tagline')}<input name="tagline" maxlength="100" required value="${v('tagline')}"></label>
  <label>Description <small>(optional, 600 characters)</small><textarea name="description" maxlength="600" rows="4">${v('description')}</textarea></label>
  <label>Highlights <small>(optional, up to three, one per line)</small><textarea name="highlights" rows="3">${v('highlights')}</textarea></label>
  <label>Your email <small>(we email a confirmation link; never shown)</small> ${errFor('email')}<input type="email" name="email" required autocomplete="email" value="${v('email')}"></label>
  <p class="small muted">By booking you agree to the <a href="/rules">rules</a>. We hold the door for an hour: confirm your email and verify the badge in that time${opts.coinpay ? ', or pay' : ''}.</p>
  <p class="actions"><button class="btn" name="path" value="badge">Book this door free</button>
  ${opts.coinpay ? `<button class="btn ghost" name="path" value="paid">No badge: pay ${due(c)}</button>` : `<span class="small muted">Paying ${due(c)} instead of showing the badge is not open yet.</span>`}</p>
</form>
<aside class="panel badge-panel">
  <h2>Free with our badge</h2>
  <p>Put this badge on your website and keep it there until your door opens. We check it when you book and once a day after that. One free door per email and per website.</p>
  ${badgeBlock(snippet, '<p class="small muted">After you book, your booking page gives you this snippet with your own domain filled in, so every visit it sends counts for you on the <a href="/leaderboard">referral leaderboard</a>.</p>')}
</aside>
</div>` : '<p>Every door on this edition is booked. <a href="/book">Pick another calendar.</a></p>'}`,
  })
}

type BookedView = {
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
  priceUsd: number
  listPriceUsd?: number
  discountPct?: number
  discountUsd?: number
  holdUntil: string
  emailConfirmed: boolean
  badgeVerified: boolean
  badgeFailingSince: string | null
  badge: Snippet | null
  referrals: { site: string; visits: number; bookings: number; leaderboard: string } | null
  page: string
}

/** Where a booking stands: the badge steps for a free door, the payment for a paid one, and referral stats. */
export function bookedPage(b: BookedView, flash: { ok: boolean; text: string } | null = null): string {
  const label = `door ${b.door} of ${esc(b.calendarName)} ${b.year}`
  const flashHtml = flash ? `<p class="${flash.ok ? 'flash' : 'err block'}">${esc(flash.text)}</p>` : ''
  const refs = b.referrals
    ? `<div class="panel"><h2>Your referrals</h2><p>Visits your badge sent: <b>${b.referrals.visits}</b> · bookings they made: <b>${b.referrals.bookings}</b>. <a href="${esc(b.referrals.leaderboard.replace(ORIGIN, ''))}">See the leaderboard</a>.</p></div>`
    : ''
  let body: string
  let title: string
  if (b.status === 'live') {
    title = 'Your door is booked'
    body = `<p><b>${esc(b.name)}</b> is behind ${label}. It opens ${longDate(b.date)} at 00:00 UTC.</p>
<p><a class="btn" href="${esc(b.page.replace(ORIGIN, ''))}">See your door</a></p>
${b.path === 'badge' ? `<p class="muted">Free with the holi.days badge on ${esc(b.domain)}. Keep it up until the door opens: we check daily, and a badge missing for 48 hours releases the door.${b.badgeFailingSince ? ` <b>Our last check could not find it</b> (since ${esc(b.badgeFailingSince.slice(0, 16).replace('T', ' '))} UTC).` : ''}</p>
${b.badge ? badgeBlock(b.badge) : ''}
<form method="post" action="/booked/${esc(b.id)}/verify"><button class="btn ghost">Check my badge now</button></form>` : ''}
<p class="muted">Tell your people to subscribe to <a href="/c/${esc(b.calendar)}">${esc(b.calendarName)}</a> so they see it the morning it opens.</p>`
  } else if (b.status === 'pending' && b.path === 'badge') {
    title = 'Almost there: two steps'
    const step = (done: boolean, text: string) => `<li class="${done ? 'done' : ''}">${done ? '✓ ' : ''}${text}</li>`
    body = `<p>We are holding ${label} for <b>${esc(b.name)}</b> until ${esc(b.holdUntil.slice(11, 16))} UTC. Both steps before then and it is live, free.</p>
<ol class="steps">
${step(b.emailConfirmed, 'Click the link we emailed you.')}
${step(b.badgeVerified, `Put the badge on ${esc(b.domain)} (the home page, or ${esc(b.url)}), then press Verify badge.`)}
</ol>
${b.badge ? badgeBlock(b.badge) : ''}
${b.badgeVerified ? '' : `<form method="post" action="/booked/${esc(b.id)}/verify"><button class="btn">Verify badge</button></form>`}
<p class="small muted">We look for a link to holi.days.pit.world on that page (rel="nofollow" is fine). This page shows the latest state when you reload it.</p>`
  } else if (b.status === 'pending') {
    title = 'Almost there'
    const cents = (n: number) => esc(usd(Math.round(n * 100)))
    const amount = b.discountUsd && b.listPriceUsd ? `<p>Amount due: <b>${cents(b.priceUsd)}</b> (${cents(b.listPriceUsd)} less the ${b.discountPct}% referral discount of ${cents(b.discountUsd)}).</p>` : `<p>Amount due: <b>${cents(b.priceUsd)}</b>.</p>`
    body = `${amount}<p>We are waiting for CoinPay to confirm the payment. Crypto can take a few minutes. This page updates when you reload it, and we email you when the door is yours.</p>`
  } else {
    title = 'This booking is not active'
    body =
      b.status === 'released'
        ? `<p>This door was released because the holi.days badge was missing from ${esc(b.domain)} for 48 hours. <a href="/book">Book another door</a>.</p>`
        : `<p>This booking is ${esc(b.status)}.${b.path === 'paid' ? ' If you paid, reply to the CoinPay receipt and we will sort it out.' : ' <a href="/book">Book a door again</a>.'}</p>`
  }
  return messagePage(title, `${flashHtml}${body}${refs}`, `/booked/${b.id}`)
}

export function leaderboardPage(lb: { season: { label: string; rows: LeaderRow[] }; allTime: LeaderRow[]; about: string }, mine: string | null): string {
  const table = (rows: LeaderRow[]) =>
    rows.length
      ? `<table class="board"><thead><tr><th>#</th><th>Site</th><th>Referred visits</th><th>Referred bookings</th></tr></thead><tbody>${rows
          .map(
            (r, i) =>
              `<tr${r.site === mine ? ' class="mine" id="mine"' : ''}><td>${i + 1}</td><td><a href="https://${esc(r.site)}" rel="nofollow ugc noopener" target="_blank">${esc(r.site)}</a></td><td>${r.visits}</td><td>${r.bookings}</td></tr>`,
          )
          .join('')}</tbody></table>`
      : '<p class="muted">No referrals yet. Book a door with the badge and yours can be first.</p>'
  const listed = mine && [...lb.season.rows, ...lb.allTime].some((r) => r.site === mine)
  return layout({
    title: 'Referral leaderboard · holi.days',
    description: 'The sites sending the most visitors and bookings to holi.days through their badge.',
    path: '/leaderboard',
    body: `<h1>Referral leaderboard</h1>
<p class="lede">The sites whose holi.days badge sends us the most people.</p>
${mine && !listed ? `<p class="flash">${esc(mine)} is not on the board yet: it shows once it has a booked door and its badge has sent a visit.</p>` : ''}
<section><h2>${esc(lb.season.label)}</h2>${table(lb.season.rows)}</section>
<section><h2>All time</h2>${table(lb.allTime)}</section>
<p class="small muted">${esc(lb.about)} JSON: <a href="/api/leaderboard">/api/leaderboard</a>. Get on it: <a href="/book">book a door free with the badge</a>.</p>`,
  })
}

export function messagePage(title: string, body: string, path = '/'): string {
  return layout({ title: `${title} · holi.days`, description: title, path, body: `<section class="message"><h1>${esc(title)}</h1>${body}</section>` })
}

export function aboutPage(count: number, terms: { commissionPct: number; discountPct: number } | null = null): string {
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
<p>Pick a calendar and the exact day you want and describe your product (name, link, one-line tagline, an optional description, logo and three highlights). The door is held for you for an hour.</p>
<p><b>Free with our badge.</b> Put the holi.days badge (a small linked image) on your website, press Verify badge, and click the link we email you. Both done within the hour and the door is live. We check the badge once a day until your door opens; if it goes missing we email you, and after 48 hours without it the door is released. One free door per email and per website.</p>
<p><b>Or pay without the badge</b>, on CoinPay in the coin of your choice or PayPal. The price is shown when you book; the door goes live as soon as the payment confirms. One product per door, first come, first served.</p>
<h2>Referrals</h2>
<p>Your badge link carries your domain, so every visitor it sends counts for you on the <a href="/leaderboard">referral leaderboard</a>, along with the doors they book.</p>
${terms && (terms.commissionPct || terms.discountPct) ? `<p><b>Waitlist referral links.</b> Sites built on our waitlist give every signup a personal link. ${terms.discountPct ? `A paid door booked through one costs ${terms.discountPct}% less. ` : ''}${terms.commissionPct ? `The person whose link it was earns ${terms.commissionPct}% of what the buyer paid, once the payment confirms. ` : ''}Doors booked free with the badge carry no discount and no commission, and neither does a door you book through your own link. A commission is void if the door is refunded, released or hidden before we pay it out. The numbers as JSON: <a href="/api/v1/referral-terms">/api/v1/referral-terms</a>.</p>` : ''}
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
<li>We hide a door that breaks these rules. If we hide a paid door before it opens, you get a refund.</li>
<li>Free doors: the holi.days badge link stays on your website until your door opens. We check it daily; if it is gone we email you, and after 48 hours without it the door is released. One free door per email and per website.</li>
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
<p>Tools: <code>list_calendars</code>, <code>get_calendar</code>, <code>get_door</code>, <code>doors_on</code>, <code>book_door</code>, <code>verify_badge</code>, <code>booking_status</code>, <code>referral_leaderboard</code>, <code>subscribe</code>.</p>
<h2>CLI and TUI</h2>
<pre>npx @profullstack/holidays            # the terminal calendar (TUI)
npx @profullstack/holidays calendars  # every calendar
npx @profullstack/holidays today      # doors opening today
npx @profullstack/holidays show advent 2026
npx @profullstack/holidays book advent 2026 12 --name Acme --url acme.com --tagline "…" --email you@x.com
npx @profullstack/holidays verify &lt;booking-id&gt;   # after the badge is on acme.com
npx @profullstack/holidays leaderboard</pre>
<h2>API</h2>
<pre>GET  /api/v1/calendars
GET  /api/v1/calendars/:slug            ?year=2026
GET  /api/v1/calendars/:slug/:year/doors/:n
GET  /api/v1/today                      ?date=2026-12-24
GET  /api/v1/offers                     ?limit=3&keywords=a,b&ref=yoursite   next free doors, for widgets
POST /api/v1/book                       {calendar, year, door, name, url, tagline, description?, logoUrl?, highlights?, email, path?: "badge"|"paid", ref?}
GET  /api/v1/bookings/:id
POST /api/v1/bookings/:id/verify-badge
POST /api/v1/subscribe                  {email, calendar}
GET  /api/v1/referral-terms             the referral programme: commission and discount percentages
GET  /api/leaderboard                   referral leaderboard
GET  /badge.svg  /badge/:slug.svg       ?theme=dark
GET  /c/:slug.ics   /c/:slug/feed.xml   /feed.xml</pre>
<h2>Sell doors on your site</h2>
<p>Drop in the <code>@profullstack/marketing-widgets</code> buy-a-day widget: it lists the next free doors and tags every sale with your site.</p>
<pre>&lt;script type="module" src="https://cdn.jsdelivr.net/npm/@profullstack/marketing-widgets/src/widgets.js"&gt;&lt;/script&gt;
&lt;pf-buy-a-day ref="yoursite.com" keywords="halloween,gifts"&gt;&lt;/pf-buy-a-day&gt;</pre>
<p>JSON in, JSON out, CORS open for reads. <code>POST /api/v1/book</code> with <code>path: "badge"</code> (the default) is free: it answers with the badge HTML for your site. Put it up, call <code>verify-badge</code>, and click the link we email; both done within 60 minutes and the door is live. With <code>path: "paid"</code> it answers with a CoinPay <code>checkout_url</code> at the price in <code>priceUsd</code>; the door goes live when it is paid. A <code>ref</code> of the form <code>&lt;code&gt;.&lt;site&gt;</code> is a personal waitlist referral link: a paid door then costs less, and the answer carries <code>listPriceUsd</code>, <code>discountPct</code>, <code>discountUsd</code> and <code>priceUsd</code> (the amount due). Reads called with that <code>ref</code> add <code>referralPrice</code> next to <code>price</code>.</p>
</div>`,
  })
}
