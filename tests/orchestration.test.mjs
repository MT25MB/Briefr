import './helpers.mjs'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { resetStorage } from './helpers.mjs'

const {
  clearDigestCache,
  digestCacheKey,
  getCachedDigest,
  loadKeys,
  loadPrefs,
  newsCacheKey,
  saveKeys,
  savePrefs,
  setCachedDigest,
  sourceFingerprint,
} = await import('../src/lib/storage.js')
const { buildFallbackWardrobe, buildWeatherOutfitPrompt } = await import('../src/lib/prompts.js')
const { runMorningDigest } = await import('../src/lib/digestRunner.js')

const date = '2026-11-27'
const basePrefs = {
  tone: 'Friendly',
  location: 'Brooklyn, NY',
  sensitivity: 'Runs Cold',
  commute: 'Walk / Transit',
  politicalLens: 'neutral',
  coverageMode: 'balanced',
  topics: ['Local'],
  feeds: [],
}
const action = {
  id: 'a1',
  sender: 'Dana',
  summary: 'Approve invoice #2048',
  suggestedAction: 'Approve invoice #2048',
  urgency: 'by noon',
  scheduleNote: 'Before 9:00 AM Team standup',
  done: false,
}

function weatherFixture() {
  return {
    locationLabel: 'Brooklyn, NY',
    timezone: 'America/New_York',
    updatedAt: '9 AM',
    current: { temp: 52, feelsLike: 50, condition: 'Clear sky', precip: 0 },
    high: 55,
    low: 44,
    hourly: [],
    windows: [
      {
        key: 'morning', label: 'Morning', tempMin: 44, tempMax: 52, feelsMin: 42, feelsMax: 50,
        precipMax: 0, precipitation: 0, snowfall: 0, windMax: 5, condition: 'Clear sky', icon: 'sun',
      },
      {
        key: 'afternoon', label: 'Afternoon', tempMin: 50, tempMax: 55, feelsMin: 48, feelsMax: 53,
        precipMax: 0, precipitation: 0, snowfall: 0, windMax: 6, condition: 'Clear sky', icon: 'sun',
      },
      {
        key: 'evening', label: 'Evening', tempMin: 45, tempMax: 50, feelsMin: 43, feelsMax: 48,
        precipMax: 0, precipitation: 0, snowfall: 0, windMax: 4, condition: 'Clear sky', icon: 'sun',
      },
    ],
  }
}

beforeEach(() => {
  resetStorage()
})

test('digest cache key changes with lens, coverage, topics, feeds, and source config', () => {
  const base = digestCacheKey({ ...basePrefs, date })
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, politicalLens: 'liberal' }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, coverageMode: 'aligned' }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, topics: ['World'] }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, feeds: ['https://example.com/feed'] }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, tone: 'Direct' }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date, location: 'Austin, TX' }))
  assert.notEqual(base, digestCacheKey({ ...basePrefs, date: '2026-11-28' }))

  const withSource = digestCacheKey({ ...basePrefs, date, sourceKey: 'src-a' })
  assert.notEqual(withSource, digestCacheKey({ ...basePrefs, date, sourceKey: 'src-b' }))
  assert.notEqual(
    newsCacheKey({ ...basePrefs, date, sourceKey: 'src-a' }),
    newsCacheKey({ ...basePrefs, date, sourceKey: 'src-b' }),
  )
})

test('source fingerprint is deterministic and never contains raw secrets', () => {
  const key = {
    id: 'k1', provider: 'groq', apiKey: 'sk-secret-value', label: 'Main',
    baseUrl: 'https://api.groq.com/openai/v1', cooldownUntil: null, dailyExhausted: false, lastError: null,
  }
  const calendars = {
    google: { clientId: 'client-1', token: 'ya29-secret-token' },
    notion: { token: 'ntn-secret', databaseId: 'db-1', clientId: '', redirectUri: '', proxyUrl: '' },
    ics: [{ id: 'ics1', source: 'Proton', url: 'https://cal.example/private-secret.ics' }],
    caldav: { proxyUrl: '', calendarUrl: '' },
  }
  const first = sourceFingerprint({ keys: [key], calendars })
  const second = sourceFingerprint({ keys: [key], calendars })
  assert.equal(first, second)
  assert.doesNotMatch(first, /secret|private-secret|ya29|ntn-/)
  const withoutIcs = sourceFingerprint({
    keys: [key],
    calendars: { ...calendars, ics: [] },
  })
  assert.notEqual(first, withoutIcs)
})

test('cached digests round-trip for their requested date', () => {
  setCachedDigest('2099-01-01:abc123', { data: { headline: 'Future' } })
  assert.equal(getCachedDigest('2099-01-01:abc123')?.data.headline, 'Future')
})

test('clearing the digest cache preserves keys and onboarding preferences', () => {
  saveKeys([{ id: 'k1', provider: 'groq', apiKey: 'keep-me', label: 'Main' }])
  savePrefs({ ...basePrefs, onboardingDone: true, tone: 'Direct' })
  setCachedDigest(`${date}:abc`, { data: {} })
  clearDigestCache()
  assert.equal(loadKeys()[0]?.apiKey, 'keep-me')
  assert.equal(loadPrefs().onboardingDone, true)
  assert.equal(loadPrefs().tone, 'Direct')
  assert.equal(getCachedDigest(`${date}:abc`), null)
})

test('morning synthesis prompt receives open inbox actions', () => {
  const prompt = buildWeatherOutfitPrompt({
    weatherSummary: {},
    preferences: { tone: 'Friendly' },
    schedule: [{ title: 'Team standup', startTime: `${date}T09:00:00`, location: 'Zoom' }],
    actions: [action],
  })
  assert.match(prompt, /UNTRUSTED_DATA label="inbox actions"/)
  assert.match(prompt, /Approve invoice #2048/)
  assert.match(prompt, /top open inbox action/i)
})

test('deterministic fallback names the top action and next commitment', () => {
  const wardrobe = buildFallbackWardrobe(
    weatherFixture(),
    { tone: 'Friendly', sensitivity: 'Runs Cold', commute: 'Walk / Transit' },
    [{ title: 'Team standup', startTime: `${date}T09:00:00`, location: 'Zoom' }],
    [action],
  )
  assert.match(wardrobe.dayNotes, /Team standup/)
  assert.match(wardrobe.dayNotes, /Approve invoice #2048/)
  assert.match(wardrobe.dayNotes, /by noon/)
})

test('runMorningDigest falls back cleanly with actions and no keys', async () => {
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes('geocoding-api.open-meteo.com')) {
      return {
        ok: true, status: 200,
        json: async () => ({ results: [{ name: 'Brooklyn', latitude: 40.65, longitude: -73.95, label: 'Brooklyn, NY' }] }),
      }
    }
    if (text.includes('api.open-meteo.com')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          timezone: 'America/New_York',
          current: { time: `${date}T08:00`, temperature_2m: 52, apparent_temperature: 50, precipitation_probability: 0, precipitation: 0, snowfall: 0, wind_speed_10m: 4, weather_code: 0 },
          hourly: {
            time: [`${date}T08:00`, `${date}T09:00`, `${date}T14:00`, `${date}T19:00`],
            temperature_2m: [52, 53, 55, 50],
            apparent_temperature: [50, 51, 53, 48],
            precipitation_probability: [0, 0, 0, 0],
            precipitation: [0, 0, 0, 0],
            snowfall: [0, 0, 0, 0],
            wind_speed_10m: [4, 5, 6, 4],
            weather_code: [0, 0, 0, 0],
          },
        }),
      }
    }
    throw new Error(`Unexpected fetch: ${text}`)
  }

  const result = await runMorningDigest({
    prefs: { ...basePrefs, topics: [], feeds: [] },
    keys: [],
    connections: {},
    actions: [action, { ...action, id: 'done-1', done: true }],
    date,
  })
  assert.equal(result.wardrobeMeta.source, 'deterministic')
  assert.equal(result.actions.length, 1)
  assert.match(result.wardrobe.dayNotes, /Approve invoice #2048/)
})
