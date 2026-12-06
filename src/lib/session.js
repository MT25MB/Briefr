// Tiny local mirror of the active auth session. No secrets are stored here.
const SESSION_KEY = 'briefr_session'

export function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const session = JSON.parse(raw)
    if (!session?.accountId || typeof session.accountId !== 'string') return null
    // A local-only mirror may only ever claim the local guest scope. Anything
    // else would let a tampered mirror impersonate a cloud account's data.
    if (session.localOnly && session.accountId !== 'local') return null
    if (session.expiresAt && session.expiresAt < Date.now()) return null
    return session
  } catch {
    return null
  }
}

export function getActiveAccountId() {
  return getSession()?.accountId ?? ''
}

export function setSession(accountId, meta = {}) {
  // Supabase reports expires_at in seconds; normalize to milliseconds so the
  // expiry check in getSession compares like with like.
  const rawExpiry = Number(meta.expiresAt ?? meta.expires_at)
  const expiresAt = Number.isFinite(rawExpiry) && rawExpiry > 0
    ? (rawExpiry < 1e12 ? rawExpiry * 1000 : rawExpiry)
    : null
  const session = {
    accountId,
    email: meta.email ?? '',
    name: meta.name ?? '',
    localOnly: Boolean(meta.localOnly),
    expiresAt,
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session))
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY)
}
