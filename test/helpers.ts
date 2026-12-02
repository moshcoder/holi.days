import type { Net } from '../src/badge.ts'

/** A tiny fake internet: pages by URL, addresses by host. */
export function fakeNet(pages: Record<string, { status?: number; body?: string; location?: string }>, hosts: Record<string, string> = {}): Net & { fetched: string[] } {
  const fetched: string[] = []
  return {
    fetched,
    lookup: async (host) => {
      const ip = hosts[host] ?? (Object.keys(pages).some((u) => new URL(u).hostname === host) ? '93.184.216.34' : null)
      if (!ip) throw new Error('ENOTFOUND')
      return [{ address: ip, family: ip.includes(':') ? 6 : 4 }]
    },
    fetch: async (url) => {
      fetched.push(url)
      const p = pages[url]
      if (!p) return new Response('not found', { status: 404 })
      return new Response(p.body ?? '', { status: p.status ?? (p.location ? 301 : 200), headers: p.location ? { location: p.location } : {} })
    },
  }
}
