// Node-only DNS guard for the local/Vercel adapters (api/rss.js, api/ics.js).
// URL-string validation cannot see rebinding hostnames; resolving here and
// rejecting private answers closes that hole on the Node path. Cloudflare
// Workers cannot resolve, so the Pages Functions rely on validator checks.
import { isPrivateAddress } from './rssShared.js'

export async function assertPublicDns(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '')
  if (!host || host.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return
  let lookup
  try {
    lookup = (await import('node:dns/promises')).lookup
  } catch {
    return
  }
  if (typeof lookup !== 'function') return
  const records = await lookup(host, { all: true }).catch(() => [])
  if (records.some((record) => isPrivateAddress(record.address))) {
    throw Object.assign(new Error('Private addresses are not allowed'), { status: 400 })
  }
}
