# holi.days

**An advent calendar for every holiday.** Advent, Halloween, Lunar New Year, Ramadan, Hanukkah,
Diwali, Lent, Pride, Black Friday and 30 more calendars, each with one door per day. A door
opens at 00:00 UTC on its date and has one product behind it: the one that booked it, or a
house pick when nobody did.

Live: <https://holi.days.pit.world> (Moshpit name `holi.days`).

- **Book a door, free with our badge:** pick the calendar and the exact day, describe your
  product, put the holi.days badge on your site, verify it and confirm your email. We recheck
  the badge daily until the door opens (missing 48 hours: the door is released). One free door
  per email and per website. Without the badge, pay on CoinPay at a price A/B tested on
  CrawlProof (experiment `holidays-door-price`: $9 / $19 / $49 control).
- **Referral leaderboard:** badge links carry `?ref=<your domain>`; `/leaderboard` ranks sites
  with a booked door by referred visits and bookings.
- **Referral programme:** a paid door booked through a personal waitlist referral link
  (`?ref=<code>.<site>`) costs 10% less, and the referrer earns 20% of what the buyer paid. See
  [Referral programme](#referral-programme).
- **Subscribe:** one email on each day of a calendar, plus `.ics` and RSS feeds.
- **For agents:** a JSON API, an MCP server, a CLI and a TUI over the same calls.

## Use it

```sh
npx @profullstack/holidays            # the TUI
npx @profullstack/holidays calendars
npx @profullstack/holidays today
npx @profullstack/holidays show advent 2026
npx @profullstack/holidays book advent 2026 12 --name Acme --url acme.com --tagline "Rockets" --email you@x.com
claude mcp add holidays -- npx -y @profullstack/holidays mcp      # or remote: https://holi.days.pit.world/mcp
```

API: `GET /api/v1/calendars`, `GET /api/v1/calendars/:slug?year=`, `GET /api/v1/calendars/:slug/:year/doors/:n`,
`GET /api/v1/today?date=`, `POST /api/v1/book` (`path: "badge"|"paid"`), `GET /api/v1/bookings/:id`,
`POST /api/v1/bookings/:id/verify-badge`, `GET /api/leaderboard`, `POST /api/v1/subscribe`, `GET /badge.svg`,
`GET /api/v1/referral-terms`.

## Referral programme

Sites built with `@profullstack/waitlist` give every signup a personal link. A door bought by a
visitor who came through one arrives with `ref=<code>.<site>`: the referrer's code
(`[a-z0-9]{6,16}`), a dot, then the waitlist site's host. That is a personal ref. A bare
`ref=<site>` counts on the leaderboard and carries no money.

For a paid door with a personal ref:

- the buyer pays the A/B list price less `REFERRAL_DISCOUNT_PCT` (default 10);
- the referrer earns `REFERRAL_COMMISSION_PCT` (default 20) of the amount the buyer paid.

Doors booked free with the badge carry no discount and no commission.

**Rounding.** All money is integer cents and both roundings go down:
`discount = floor(list * discountPct / 100)`, `paid = list - discount`,
`commission = floor(paid * commissionPct / 100)`.

| List price | Discount (10%) | Buyer pays | Commission (20% of paid) |
| --- | --- | --- | --- |
| $9.00 | $0.90 | $8.10 | $1.62 |
| $19.00 | $1.90 | $17.10 | $3.42 |
| $49.00 | $4.90 | $44.10 | $8.82 |

**Where the buyer sees it.** The booking form, the calendar and door pages, the booked page, the
API, the MCP `book_door` answer and the CLI all give the list price, the discount and the amount
due. API reads keep `price` as the list price and add `referralPrice` when the caller has a
personal ref (the `hd_ref` cookie or `?ref=`). `POST /api/v1/book` answers with `listPriceUsd`,
`discountPct`, `discountUsd` and `priceUsd` (the amount due). The CrawlProof experiment still
records the arm; its revenue event is the amount paid.

**The ledger.** Table `referral_commissions` has one row per referred paid booking: booking id,
code, site, list / discount / paid / commission cents, both percentages, status, timestamps and a
payout reference. A row is `pending` while the checkout is open, `owed` once the payment webhook
confirms (in the same transaction that makes the door live, so a webhook delivered twice changes
nothing), then `paid` when an admin records the payout. It becomes `void` when the door is hidden
or released, the checkout fails, the payment loses its door, a refund event arrives, or an admin
voids it, as long as it has not been paid out. Showing a hidden door again does not restore its
commission.

**Admin** (`Authorization: Bearer $HOLIDAYS_ADMIN_KEY`):

```
GET  /api/v1/admin/commissions            ?status=pending|owed|paid|void &code= &site= &limit=
GET  /api/v1/admin/commissions/owed       totals owed per code and site
POST /api/v1/admin/commissions/paid       {code, site, payoutRef}   every owed row of that code
POST /api/v1/admin/commissions/:id/paid   {payoutRef}               one owed row
POST /api/v1/admin/commissions/:id/void                             one pending or owed row
```

**Public:** `GET /api/v1/referral-terms` returns the percentages in force and what they apply to
(no key, CORS open), so other sites show the real numbers.

**What is not checked.** holi.days has the code but not the list of codes, so:

- It cannot tell that a code exists. Anyone who adds a well-formed `ref=<code>.<site>` gets the
  discount. A commission for a code the waitlist does not know is never payable: resolve the code
  to a person in the waitlist API (moshcoding) before paying.
- It cannot tell that the buyer is the referrer. Each ledger row in the admin list carries the
  buyer's email (`buyerEmail`): compare it with the code owner's email before paying, and void the
  row when they are the same person. `Config.referral.referrer` in `src/service.ts` is the seam for
  an automatic check (it refuses the discount and the commission when the code owner's email
  equals the buyer's, and drops unknown codes); nothing is wired to it in `src/server.ts` because
  the waitlist API has no lookup for it yet.
- The shape cannot tell `<code>.<site>` from a site on a subdomain: `mothers.flower.pit.world`
  reads as code `mothers` on `flower.pit.world`. Set `REFERRAL_SITES` to the waitlist hosts to
  close that: a ref that is itself a listed host is a bare ref, and a personal ref must name a
  listed host.
- CoinPay's refund event name is not in `@profullstack/coinpay-onboard` 0.5.1. Any event whose
  type contains `refund`, or whose status starts with `refund`, voids the commission. Until that is
  confirmed against a real refund, void by hand after refunding.

## Calendars and dates

`src/calendars.ts` holds every calendar. Fixed dates compute themselves; Easter uses the
computus, US holidays the nth weekday; lunar and lunisolar holidays (Lunar New Year, Ramadan,
Eid al-Adha, Hanukkah, Passover, Rosh Hashanah, Diwali, Holi, Mid-Autumn) read a table of
published dates (`LUNAR`). Add a year to the table to open it. A new calendar is one entry.

## Run it

```sh
bun install
bun test
PORT=8840 bun src/server.ts
```

Env: `PUBLIC_URL`, `DB_PATH`, `HOLIDAYS_ADMIN_KEY`, `RESEND_API_KEY`, `MAIL_FROM`,
`COINPAY_API_URL`, `COINPAY_API_KEY`, `COINPAY_WEBHOOK_SECRET`, `CRAWLPROOF_SITE`,
`CRAWLPROOF_TOKEN` (price A/B events; unset = arms still assigned locally), `DOOR_PRICE_ARM`
(pin every visitor to the winning arm once the test is stopped). Secrets live in
the logicsrc vault `profullstack/holi-days--prod`, never in the repo.

Referral programme (none of these is a secret):

| Variable | Default | Meaning |
| --- | --- | --- |
| `REFERRAL_COMMISSION_PCT` | `20` | Percent of the amount paid that the referrer earns. Integer, clamped to 0..50; anything else falls back to the default. |
| `REFERRAL_DISCOUNT_PCT` | `10` | Percent off the list price for the referred buyer. Integer, clamped to 0..50; anything else falls back to the default. |
| `REFERRAL_SITES` | unset (any host) | Comma-separated hosts a personal ref may name. An entry is an exact host (`comp.lang.pit.world`) or, with a leading dot, a suffix (`.pit.world`). |

Both percentages at `0` turn the programme off. Paid doors need `COINPAY_API_KEY`: without it
paid booking is closed and no discount or commission can arise.

Deploy: dev2, `/opt/holi.days`, user unit `holi-days` (anthony) via `bin/install.sh`; nginx
vhost `deploy/nginx-holi.days.conf` with the Moshpit origin certificate. Merges to `main`
deploy themselves: `deploy/holi-days-pull` runs every 2 minutes from a user timer.

MIT, Profullstack.
