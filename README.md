# holi.days

**An advent calendar for every holiday.** Advent, Halloween, Lunar New Year, Ramadan, Hanukkah,
Diwali, Lent, Pride, Black Friday and 30 more calendars, each with one door per day. A door
opens at 00:00 UTC on its date and has one product behind it: the one that booked it, or a
house pick when nobody did.

Live: <https://holi.days.pit.world> (Moshpit name `holi.days`).

- **Book a door:** pick the calendar and the exact day, describe your product, pay on CoinPay in
  any coin or PayPal. Live the moment it is paid.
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
`GET /api/v1/today?date=`, `POST /api/v1/book`, `GET /api/v1/bookings/:id`, `POST /api/v1/subscribe`.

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
`COINPAY_API_URL`, `COINPAY_API_KEY`, `COINPAY_WEBHOOK_SECRET`, `CRAWLPROOF_SITE`. Secrets live in
the logicsrc vault `profullstack/holi-days--prod`, never in the repo.

Deploy: dev2, `/opt/holi.days`, user unit `holi-days` (anthony) via `bin/install.sh`; nginx
vhost `deploy/nginx-holi.days.conf` with the Moshpit origin certificate. Merges to `main`
deploy themselves: `deploy/holi-days-pull` runs every 2 minutes from a user timer.

MIT, Profullstack.
