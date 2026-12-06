// Best-effort per-isolate rate limiting for the public edge proxies.
// Workers isolates are short-lived and per-datacenter, so this blunts abuse
// and runaway loops rather than guaranteeing a global quota.
const buckets = new Map()

export function clientKey(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown'
}

export function rateLimited(key, limit = 60, windowMs = 60_000) {
  const now = Date.now()
  const cutoff = now - windowMs
  const stamps = (buckets.get(key) ?? []).filter((stamp) => stamp > cutoff)
  if (stamps.length >= limit) {
    buckets.set(key, stamps)
    return true
  }
  stamps.push(now)
  buckets.set(key, stamps)
  return false
}

// Test/maintenance hook: drop all buckets without restarting the isolate.
export function resetRateLimits() {
  buckets.clear()
}
