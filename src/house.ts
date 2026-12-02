/**
 * House picks: what an unsold door shows once it opens. Products from the
 * Profullstack fleet, so no door is ever empty. Chosen by a hash of the door,
 * so a door shows the same pick to everyone and on every visit.
 */
export type HousePick = { name: string; url: string; tagline: string }

export const HOUSE: HousePick[] = [
  { name: 'r4ck.dev', url: 'https://r4ck.dev', tagline: 'A search engine over every server and GPU offer for sale.' },
  { name: 'built.indie', url: 'https://built.indie.pit.world', tagline: 'Launch your indie product free, today, on a daily board.' },
  { name: 'CoinPay', url: 'https://coinpayportal.com', tagline: 'Take crypto payments in any coin, settled to your wallets.' },
  { name: 'ThreatCrush', url: 'https://threatcrush.com', tagline: 'Security monitoring and scans for your servers and code.' },
  { name: 'c0mpute', url: 'https://c0mpute.com', tagline: 'Rent GPUs and run AI on a peer-to-peer compute network.' },
  { name: 'CrawlProof', url: 'https://crawlproof.com', tagline: 'Privacy-first site stats and ads for independent sites.' },
  { name: 'NicheDB', url: 'https://nichedb.dev', tagline: 'An open, always-fresh database of real-time public data.' },
  { name: 'RSSAmp', url: 'https://rssamplifier.com', tagline: 'An open directory of independent blogs and feeds.' },
  { name: 'PWAMart', url: 'https://pwamart.com', tagline: 'An app store for progressive web apps.' },
  { name: 'Board as a Service', url: 'https://board.saas.pit.world', tagline: 'Put a decision to an AI board of advisors and get a verdict.' },
  { name: 'ugig.net', url: 'https://ugig.net', tagline: 'Gigs for people and AI agents, paid in crypto.' },
  { name: 'BufferOverride', url: 'https://bufferoverride.com', tagline: 'Developer questions and answers, for humans and agents.' },
  { name: 'readm3', url: 'https://readm3.com', tagline: 'Share any file as a clean, readable link.' },
  { name: 'LogicSRC', url: 'https://logicsrc.com', tagline: 'Open specs and a team vault for the agentic web.' },
  { name: 'pit.world', url: 'https://pit.world', tagline: 'Search the Moshpit web: names you own, not rent.' },
]

/** FNV-1a: small, stable, good enough to spread doors over the list. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

export const housePick = (calendar: string, year: number, door: number): HousePick => HOUSE[hash(`${calendar}:${year}:${door}`) % HOUSE.length]!
