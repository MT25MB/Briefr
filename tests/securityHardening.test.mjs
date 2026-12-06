import './helpers.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import { resetStorage } from './helpers.mjs'

const read = (path) => readFileSync(path, 'utf8')
const { clearSession, getActiveAccountId, getSession, setSession } =
  await import('../src/lib/session.js')
const { getCurrentAccount, getSession: getAuthSession } = await import('../src/lib/auth.js')
const { exportAccountData } = await import('../src/lib/db.js')
const { saveKeys, savePrefs } = await import('../src/lib/storage.js')

beforeEach(() => {
  resetStorage()
  clearSession()
})

test('stored session expiry is honored for cloud mirrors', () => {
  setSession('cloud-user', { email: 'a@example.com', expiresAt: Date.now() - 1000 })
  assert.equal(getSession(), null)
  assert.equal(getCurrentAccount(), null)
  assert.equal(getActiveAccountId(), '')

  setSession('cloud-user', { email: 'a@example.com', expiresAt: Date.now() + 60_000 })
  assert.equal(getCurrentAccount()?.email, 'a@example.com')
})

test('supabase second-based expiry is normalized to milliseconds', () => {
  const seconds = Math.floor(Date.now() / 1000) - 10
  setSession('cloud-user', { email: 'a@example.com', expiresAt: seconds })
  assert.equal(getSession(), null)
})

test('local-only guest session stays available without cloud config', async () => {
  setSession('local', { email: 'This device', localOnly: true })
  const account = await getAuthSession()
  assert.equal(account?.localOnly, true)
  assert.equal(getCurrentAccount()?.id, 'local')
})

test('export works for anonymous local data and hides keys', () => {
  savePrefs({ tone: 'Direct', onboardingDone: true })
  saveKeys([{ id: 'k1', provider: 'groq', apiKey: 'sk-should-hide', label: 'Main' }])
  const data = exportAccountData()
  assert.equal(data.account.localOnly, true)
  assert.equal(data.keys[0].apiKey, '[hidden]')
  assert.equal(data.preferences.tone, 'Direct')
  assert.doesNotMatch(JSON.stringify(data), /sk-should-hide/)
})

test('RLS migration enables owner policies on every table for all operations', () => {
  const sql = read('supabase/migrations/001_init.sql')
  const tables = ['user_profiles', 'user_preferences', 'calendar_sources', 'triage_items']
  tables.forEach((table) => {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`))
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`))
    assert.match(sql, new RegExp(`public\\.${table}[\\s\\S]{0,400}references auth\\.users\\(id\\) on delete cascade`))
  })
  ;['select', 'insert', 'update', 'delete'].forEach((operation) => {
    const count = (sql.match(new RegExp(`for ${operation} to authenticated`, 'g')) ?? []).length
    assert.equal(count, 4, `${operation} policies`)
  })
  assert.equal((sql.match(/auth\.uid\(\) = user_id/g) ?? []).length >= 16, true)
  assert.doesNotMatch(sql, /grant .* to anon/i)
})

test('migration 003 revokes trigger functions and scrubs legacy private calendar URLs', () => {
  const sql = read('supabase/migrations/003_harden_triggers_and_legacy_urls.sql')
  assert.match(sql, /revoke all on function public\.briefr_handle_new_user\(\) from public/i)
  assert.match(sql, /revoke all on function public\.briefr_set_updated_at\(\) from public/i)
  assert.match(sql, /feed_url\s*=\s*null/i)
  assert.match(sql, /calendarUrl/)
})

test('edge security headers and CSP are present without breaking provider calls', () => {
  const headers = read('public/_headers')
  assert.match(headers, /^\/\*/m)
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/)
  assert.match(headers, /X-Frame-Options:\s*DENY/)
  assert.match(headers, /Content-Security-Policy:/)
  assert.match(headers, /frame-ancestors 'none'/)
  assert.match(headers, /object-src 'none'/)
  assert.match(headers, /connect-src 'self'/)
})

test('privacy panel masks private calendar URLs and export is always available', () => {
  const panel = read('src/components/PrivacyPanel.jsx')
  assert.doesNotMatch(panel, /detail=\{feed\.url\}/)
  assert.doesNotMatch(panel, /disabled=\{!account\}\s*\n\s*title=\{!account \? 'Choose an account first'/)
  const app = read('src/App.jsx')
  assert.match(app, /window\.confirm\([^)]*Disconnect Google Calendar/)
  assert.match(app, /window\.confirm\(`Remove this \$\{/)
})
