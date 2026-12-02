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
`POST /api/v1/bookings/:id/verify-badge`, `GET /api/leaderboard`, `POST /api/v1/subscribe`, `GET /badge.svg`.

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

Deploy: dev2, `/opt/holi.days`, user unit `holi-days` (anthony) via `bin/install.sh`; nginx
vhost `deploy/nginx-holi.days.conf` with the Moshpit origin certificate. Merges to `main`
deploy themselves: `deploy/holi-days-pull` runs every 2 minutes from a user timer.

MIT, Profullstack.
