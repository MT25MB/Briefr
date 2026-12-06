import './helpers.mjs'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { resetStorage } from './helpers.mjs'

const {
  loadTriage,
  normalizeTriageResult,
  saveTriage,
  triageMessages,
} = await import('../src/lib/triageService.js')
const { buildCloudTriageRows, cloudTriageFromRows, stripCloudTriageRows } =
  await import('../src/lib/db.js')

const date = '2026-11-27'
const schedule = [{
  id: 'standup', title: 'Team standup', startTime: `${date}T09:00:00`,
  endTime: `${date}T09:30:00`, isAllDay: false, location: 'Zoom', source: 'Google', status: '', notes: '',
}]

beforeEach(resetStorage)

test('normalize preserves subjectOrTitle, noise category, done state, and noise alias', () => {
  const result = normalizeTriageResult({
    needsAction: [{
      sender: 'Dana', subject: 'Invoice approval', summary: 'Approve invoice #2048',
      suggestedAction: 'Approve or decline today', urgency: 'by noon', scheduleNote: 'Before 9:00 AM Team standup', done: true,
    }],
    fyi: [{ sender: 'Sam', summary: 'Release shipped' }],
    noiseItems: [
      { sender: 'Shop', summary: 'Weekly deals' },
      { sender: 'News', summary: 'Digest', category: 'Newsletter' },
    ],
    noiseCount: 2,
  }, { source: 'ai', date })

  assert.equal(result.needsAction[0].subjectOrTitle, 'Invoice approval')
  assert.equal(result.needsAction[0].done, true)
  assert.equal(result.noiseItems[0].category, 'Promo')
  assert.equal(result.noiseItems[1].category, 'Newsletter')
  assert.deepEqual(result.noise, result.noiseItems)
  assert.equal(result.noiseCount, 2)
})

test('deterministic fallback extracts subject, category, and schedule note with no keys', async () => {
  const actionResult = await triageMessages({
    rawText: 'From: Dana\nSubject: Invoice approval\nPlease approve invoice #2048 by noon.',
    todayEvents: schedule,
    keys: [],
    date,
  })
  assert.equal(actionResult.source, 'rules')
  assert.equal(actionResult.needsAction[0].subjectOrTitle, 'Invoice approval')
  assert.match(actionResult.needsAction[0].scheduleNote, /Before 9:00 AM Team standup/)

  const newsletter = await triageMessages({
    rawText: 'From: Weekly\nOur newsletter: top stories this week. Unsubscribe anytime.',
    keys: [],
    date,
  })
  assert.equal(newsletter.noiseItems[0].category, 'Newsletter')

  const promo = await triageMessages({
    rawText: 'Big sale: 40% off everything this weekend only.',
    keys: [],
    date,
  })
  assert.equal(promo.noiseItems[0].category, 'Promo')
})

test('LLM JSON path preserves the strict triage schema', async () => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            needsAction: [{
              sender: 'Alex', subjectOrTitle: 'RSVP needed', summary: 'RSVP for the offsite',
              suggestedAction: 'Send your RSVP', urgency: 'by Friday', scheduleNote: 'Before 9:00 AM Team standup',
            }],
            fyi: [{ sender: 'Sam', summary: 'Notes are posted' }],
            noiseCount: 1,
            noiseItems: [{ sender: 'Alerts', summary: 'Storage at 80%', category: 'Automated alert' }],
          }),
        },
      }],
    }),
    headers: new Headers(),
  })
  const key = {
    id: 'k_triage', provider: 'groq', apiKey: 'test', label: 'Test',
    baseUrl: 'https://api.groq.com/openai/v1', cooldownUntil: null, dailyExhausted: false, lastError: null,
  }
  const result = await triageMessages({
    rawText: 'From: Alex\nSubject: RSVP needed\nPlease RSVP by Friday.',
    todayEvents: schedule,
    keys: [key],
    date,
  })
  assert.equal(result.source, 'ai')
  assert.equal(result.needsAction[0].subjectOrTitle, 'RSVP needed')
  assert.equal(result.fyi[0].sender, 'Sam')
  assert.equal(result.noiseItems[0].category, 'Automated alert')
})

test('local persistence round-trips completion, subject, and category', async () => {
  const result = await triageMessages({
    rawText: 'From: Dana\nSubject: Invoice approval\nPlease approve invoice #2048 by noon.\n\n---\n\nWeekly newsletter: deals inside. Unsubscribe anytime.',
    keys: [],
    date,
  })
  const withDone = {
    ...result,
    needsAction: result.needsAction.map((item) => ({ ...item, done: true })),
  }
  saveTriage(withDone)
  const loaded = loadTriage(date)
  assert.equal(loaded.needsAction[0].done, true)
  assert.equal(loaded.needsAction[0].subjectOrTitle, 'Invoice approval')
  assert.equal(loaded.noiseItems[0].category, 'Newsletter')
  assert.deepEqual(loaded.noise, loaded.noiseItems)
})

test('cloud row mapping is user-scoped and round-trips the new fields', () => {
  const triage = {
    dateKey: date,
    needsAction: [{
      id: 'local-1', sender: 'Dana', subjectOrTitle: 'Invoice approval', summary: 'Approve invoice #2048',
      suggestedAction: 'Approve or decline today', urgency: 'by noon', scheduleNote: 'Before 9:00 AM Team standup', done: true,
    }],
    fyi: [{ id: 'local-2', sender: 'Sam', summary: 'Release shipped' }],
    noiseItems: [{ id: 'local-3', sender: 'Shop', summary: 'Weekly deals', category: 'Promo' }],
  }
  const rows = buildCloudTriageRows('user-1', triage)
  assert.equal(rows.length, 3)
  assert.ok(rows.every((row) => row.user_id === 'user-1' && row.day === date))
  assert.equal(rows[0].subject_title, 'Invoice approval')
  assert.equal(rows[0].completed, true)
  assert.equal(rows[2].item_category, 'Promo')

  const stripped = stripCloudTriageRows(rows)
  assert.equal('subject_title' in stripped[0], false)
  assert.equal('item_category' in stripped[2], false)
  assert.equal(stripped[0].summary, 'Approve invoice #2048')

  const restored = cloudTriageFromRows(rows, date)
  assert.equal(restored.needsAction[0].subjectOrTitle, 'Invoice approval')
  assert.equal(restored.needsAction[0].done, true)
  assert.equal(restored.noiseItems[0].category, 'Promo')
  assert.equal(restored.noiseCount, 1)
})
