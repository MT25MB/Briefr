import './helpers.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import { resetStorage } from './helpers.mjs'

const read = (path) => readFileSync(path, 'utf8')
const { parseIcsFeed, validateIcsUrl } = await import('../api/icsShared.js')
const { parseFeed, validateFeedUrl, fetchFeed } = await import('../api/rssShared.js')
const { fetchGoogleEvents, fetchIcsEvents, fetchNotionEvents, toCalendarConfig } =
  await import('../src/lib/calendarService.js').catch(() => ({}))
const calendarService = await import('../src/lib/calendarService.js')
const db = await import('../src/lib/db.js')
const { clearSession, getSession, setSession } = await import('../src/lib/session.js')
const { deleteAccount } = await import('../src/lib/auth.js')
const {
  loadKeys,
  loadPrefs,
  saveKeys,
  savePrefs,
  scopeKey,
} = await import('../src/lib/storage.js')
const { runWithRotation } = await import('../src/lib/llmRotator.js')
const { clearTriage, loadTriage, triageMessages } = await import('../src/lib/triageService.js')

const date = '2026-11-27'

beforeEach(() => {
  resetStorage()
  clearSession()
})

test('SSRF validators reject trailing-dot hosts and .local names', () => {
  assert.throws(() => validateFeedUrl('http://localhost./rss'), /Private/)
  assert.throws(() => validateFeedUrl('http://printer.local/feed'), /Private/)
  assert.throws(() => validateFeedUrl('http://nas.local/feed'), /Private/)
  assert.throws(() => validateIcsUrl('https://localhost./cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://sub.localhost./cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://printer.local/cal.ics'), /Private/)
})

test('ancient YEARLY COUNT rule parses fast instead of stepping every day', () => {
  const text = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:ancient-1',
    'DTSTART:00010101T090000Z', 'DTEND:00010101T100000Z',
    'RRULE:FREQ=YEARLY;COUNT=900', 'SUMMARY:Ancient yearly',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')
  const started = Date.now()
  const events = parseIcsFeed(text, { source: 'Apple', date, timeZone: 'UTC' })
  const elapsed = Date.now() - started
  assert.equal(events.length, 0)
  assert.ok(elapsed < 2000, `parse took ${elapsed}ms`)
})

test('RSS entity decoder survives out-of-range code points', () => {
  const items = parseFeed(
    '<rss><channel><item><title>Bad &#x110000; title</title><link>https://example.com/a</link></item></channel></rss>',
  )
  assert.equal(items.length, 1)
  assert.doesNotMatch(items[0].title, /110000/)
})

test('capped reader cancels an oversized upstream stream', async () => {
  let cancelled = false
  const big = new Uint8Array(2_000_001)
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: big }),
        releaseLock() {},
        cancel: async () => { cancelled = true },
      }),
    },
  })
  const result = await fetchFeed('https://example.com/feed.xml')
  assert.equal(result.status, 413)
  assert.equal(cancelled, true)
})

test('localOnly session mirror cannot impersonate another account scope', () => {
  setSession('victim-uuid', { localOnly: true, email: 'victim@example.com' })
  assert.equal(getSession(), null)
  assert.equal(scopeKey('briefr_keys', '../../etc'), 'briefr_keys')
  setSession('local', { localOnly: true })
  assert.equal(getSession()?.accountId, 'local')
})

test('deleteAccount wipes the captured account scope', async () => {
  setSession('victim-123', { email: 'victim@example.com' })
  localStorage.setItem('briefr_victim-123_briefr_keys', JSON.stringify([{ id: 'k1', apiKey: 'secret' }]))
  localStorage.setItem('briefr_victim-123_briefr_calendars', JSON.stringify({ google: { token: 'secret' } }))
  await deleteAccount()
  assert.equal(localStorage.getItem('briefr_victim-123_briefr_keys'), null)
  assert.equal(localStorage.getItem('briefr_victim-123_briefr_calendars'), null)
  assert.equal(getSession(), null)
})

test('malformed persisted prefs and keys normalize to safe defaults', () => {
  localStorage.setItem('briefr_prefs', JSON.stringify({ topics: null, feeds: 'nope', location: 42, tone: null }))
  localStorage.setItem('briefr_keys', JSON.stringify({ not: 'an-array' }))
  const prefs = loadPrefs()
  assert.ok(Array.isArray(prefs.topics))
  assert.ok(Array.isArray(prefs.feeds))
  assert.equal(typeof prefs.location, 'string')
  assert.deepEqual(loadKeys(), [])
})

test('Notion database id is path-encoded before use', async () => {
  const urls = []
  globalThis.fetch = async (url) => {
    urls.push(String(url))
    if (!String(url).includes('/query')) {
      return {
        ok: true, status: 200,
        json: async () => ({ properties: { Name: { type: 'title' }, When: { type: 'date' } } }),
      }
    }
    return { ok: true, status: 200, json: async () => ({ results: [], has_more: false }) }
  }
  await calendarService.fetchNotionEvents({ token: 't', databaseId: 'a/b?admin=1', date })
  assert.ok(urls[0].includes('/databases/a%2Fb%3Fadmin%3D1'), urls[0])
})

test('concurrent Notion calls with different tokens do not share results', async () => {
  let schemaCalls = 0
  const resolvers = []
  globalThis.fetch = async (url) => {
    if (String(url).includes('/query')) {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({ results: [], has_more: false }) }
    }
    schemaCalls += 1
    return new Promise((resolve) => {
      resolvers.push(() => resolve({
        ok: true, status: 200,
        headers: new Headers(),
        json: async () => ({ properties: { Name: { type: 'title' }, When: { type: 'date' } } }),
      }))
    })
  }
  const first = calendarService.fetchNotionEvents({ token: 'token-A', databaseId: 'db-1', date })
  const second = calendarService.fetchNotionEvents({ token: 'token-B', databaseId: 'db-1', date })
  // Give both callers a tick to reach fetch, then release whichever arrived.
  await new Promise((resolve) => setTimeout(resolve, 30))
  const arrived = schemaCalls
  resolvers.forEach((resolve) => resolve())
  await Promise.allSettled([first, second])
  assert.equal(arrived, 2, 'second token must trigger its own schema fetch')
})

test('stalled Google calendar fetch times out instead of hanging', async () => {
  globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    })
  })
  const outcome = await Promise.race([
    calendarService.fetchGoogleEvents({ token: 't', date, timeoutMs: 50 })
      .then(() => 'resolved', (error) => `rejected:${error.message}`),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 1500)),
  ])
  assert.match(outcome, /timed out/i)
})

test('ICS service failure does not fall back to a direct browser fetch', async () => {
  const seen = []
  globalThis.fetch = async (url) => {
    seen.push(String(url))
    return {
      ok: false, status: 400,
      json: async () => ({ error: 'Private addresses are not allowed', items: [] }),
    }
  }
  await assert.rejects(
    () => calendarService.fetchIcsEvents({ url: 'https://short.example/cal.ics', source: 'Apple', date }),
    /Private addresses/,
  )
  assert.equal(seen.length, 1)
  assert.ok(seen[0].startsWith('/api/ics'))
})

test('legacy apple/proton/caldav cloud rows do not resurrect secret URLs', () => {
  const config = db.toCalendarConfig([
    { provider: 'apple', feed_url: 'https://secret.example/cal.ics', config: { id: '1', source: 'Apple' } },
    { provider: 'caldav', config: { proxyUrl: 'https://proxy.example', calendarUrl: 'https://secret.example/dav' } },
  ])
  assert.deepEqual(config.ics, [])
  assert.equal(config.caldav.calendarUrl, '')
})

test('theme boot script is external and CSP drops script unsafe-inline plus unused channels', () => {
  const html = read('index.html')
  assert.doesNotMatch(html, /<script>\s*try \{/)
  assert.match(html, /<script src="\/theme-init\.js"><\/script>/)
  const headers = read('public/_headers')
  assert.doesNotMatch(headers, /script-src[^;]*unsafe-inline/)
  assert.doesNotMatch(headers, /(^|[\s:;])ws:/)
  assert.doesNotMatch(headers, /img-src[^;]*https:/)
})

test('concurrent rotation runs keep the harsher key status and never resurrect deleted keys', async () => {
  const key = {
    id: 'k1', provider: 'gemini', model: 'm1', baseUrl: 'https://example.com/v1',
    apiKey: 'secret', label: 'K1', cooldownUntil: null, dailyExhausted: false, lastError: null,
  }
  saveKeys([key])
  const reply = (status, delay) => new Promise((resolve) => {
    setTimeout(() => resolve({
      status, ok: status >= 200 && status < 300,
      text: async () => (status === 401 ? 'unauthorized' : 'slow down'),
      headers: new Headers(),
    }), delay)
  })
  const queue = [reply(401, 10), reply(429, 60)]
  globalThis.fetch = async () => queue.shift()
  const runA = runWithRotation({ keys: [key], prompt: 'a', cacheKey: null }).catch(() => null)
  await new Promise((resolve) => setTimeout(resolve, 5))
  const runB = runWithRotation({ keys: [key], prompt: 'b', cacheKey: null }).catch(() => null)
  await Promise.all([runA, runB])
  const stored = loadKeys()
  assert.equal(stored.length, 1)
  assert.equal(stored[0].lastError, 'Invalid API key', 'later 429 must not downgrade an invalid key')

  // Deleting the key mid-run must stick: the finishing run cannot re-add it.
  saveKeys([key])
  globalThis.fetch = async () => reply(429, 40)
  const runC = runWithRotation({ keys: [key], prompt: 'c', cacheKey: null }).catch(() => null)
  await new Promise((resolve) => setTimeout(resolve, 10))
  saveKeys([])
  await runC
  assert.deepEqual(loadKeys(), [])
})

test('clearing triage mid-flight stops the in-flight sort from resurrecting it', async () => {
  const key = {
    id: 'k1', provider: 'gemini', model: 'm1', baseUrl: 'https://example.com/v1',
    apiKey: 'secret', label: 'K1', cooldownUntil: null, dailyExhausted: false, lastError: null,
  }
  saveKeys([key])
  let releaseFetch
  globalThis.fetch = () => new Promise((resolve) => {
    releaseFetch = () => resolve({
      status: 200, ok: true, headers: new Headers(),
      text: async () => JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                needsAction: [{ sender: 'Ana', summary: 'Call about the venue', subjectOrTitle: 'Venue call', suggestedAction: 'Call Ana back' }],
                fyi: [], noiseItems: [],
              }),
            }],
          },
        }],
      }),
    })
  })
  const pending = triageMessages({ rawText: 'Ana: Call about the venue', keys: [key], date })
  await new Promise((resolve) => setTimeout(resolve, 10))
  clearTriage(date)
  releaseFetch()
  await pending
  assert.deepEqual(loadTriage(date).needsAction, [])
})

test('App completion persists through saveTriage import and disconnects confirm', () => {
  const app = read('src/App.jsx')
  assert.match(app, /import \{[^}]*saveTriage/)
  assert.match(app, /window\.confirm\([^)]*Disconnect Google Calendar/)
  assert.doesNotMatch(app, /keys\.find\(isKeyEligible\)/)
})

test('validators reject wildcard-DNS rebinding services and embedded private addresses', () => {
  assert.throws(() => validateFeedUrl('https://lvh.me/feed'), /Private/)
  assert.throws(() => validateFeedUrl('https://127.0.0.1.nip.io/feed'), /Private/)
  assert.throws(() => validateFeedUrl('https://foo.10.0.0.1.sslip.io/feed'), /Private/)
  assert.throws(() => validateIcsUrl('https://lvh.me/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://foo.192.168.1.1.xip.io/cal.ics'), /Private/)
})

test('migration 004 drops the legacy feed_url column and pins secret-free configs', () => {
  const migration = read('supabase/migrations/004_drop_feed_url_and_secret_configs.sql')
  assert.match(migration, /drop column if exists feed_url/)
  assert.match(migration, /provider in \('google', 'notion'\)/)
  assert.match(migration, /config \?\| array\['token'/)
  const schema = read('supabase/schema.sql')
  assert.match(schema, /drop column if exists feed_url/)
  assert.match(schema, /calendar_sources_config_no_secrets_check/)
})

test('edge functions are GET-only and rate limited', () => {
  for (const file of ['functions/api/rss.js', 'functions/api/ics.js']) {
    const source = read(file)
    assert.doesNotMatch(source, /export const onRequest =/)
    assert.match(source, /onRequestGet/)
    assert.match(source, /rateLimited\(/)
    assert.match(source, /method !== 'GET'/)
  }
  const rss = read('functions/api/rss.js')
  assert.match(rss, /validateFeedUrl\(raw\)/)
  assert.match(rss, /fetchFeed\(target\.href\)/)
})

test('App wires sequence guards, guarded retries, and strict wipe confirmation', () => {
  const app = read('src/App.jsx')
  assert.match(app, /accountSeqRef/)
  assert.match(app, /skipConfirm !== true/)
  assert.match(app, /invalidateTriageRuns\(\)/)
  assert.match(app, /isCurrent: \(\) => seq === triageSeqRef\.current/)
  assert.match(app, /onRetry=\{refreshDigest\}/)
  assert.match(app, /key=\{`[^`]*\$\{today\}`\}/)
  assert.doesNotMatch(app, /meta=\{newsRankMeta\}/)
  assert.doesNotMatch(app, /sourceCount=\{newsMeta\.sourceCount\}/)
  const panel = read('src/components/PrivacyPanel.jsx')
  assert.match(panel, /onClick=\{\(\) => onWipeLocalData\(\)\}/)
  const triage = read('src/components/TriageCard.jsx')
  assert.match(triage, /copied=\{copied\}/)
  assert.doesNotMatch(triage, /Re-run/)
})
