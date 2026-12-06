import './helpers.mjs'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { resetStorage } from './helpers.mjs'

const { parseIcsFeed, validateIcsUrl } = await import('../api/icsShared.js')
const { fetchGoogleEvents, fetchNotionEvents, normalizeEvent } =
  await import('../src/lib/calendarService.js')
const { prepareSchedule } = await import('../src/lib/schedule.js')

const date = '2026-11-27'
const feed = (events) => ['BEGIN:VCALENDAR', ...events.flat(), 'END:VCALENDAR'].join('\r\n')
const vevent = (lines) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT']
const icsOptions = { source: 'Apple', date, timeZone: window.__tz || 'UTC' }

beforeEach(resetStorage)

test('ICS validator rejects .local, IPv6 private ranges, and numeric aliases', () => {
  assert.throws(() => validateIcsUrl('https://printer.local/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://[fc00::1]/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://[fe80::1]/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://2130706433/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('https://0x7f000001/cal.ics'), /Private/)
  assert.throws(() => validateIcsUrl('http://cal.example.com/cal.ics'), /https/)
  assert.equal(validateIcsUrl('https://cal.example.com/feed.ics').protocol, 'https:')
})

test('ICS parser skips cancelled events', () => {
  const text = feed([
    vevent([
      'UID:cancel-1',
      'DTSTART:20261127T090000Z',
      'DTEND:20261127T100000Z',
      'STATUS:CANCELLED',
      'SUMMARY:Cancelled meeting',
    ]),
  ])
  assert.equal(parseIcsFeed(text, icsOptions).length, 0)
})

test('ICS parser honors DURATION when DTEND is absent', () => {
  const text = feed([
    vevent([
      'UID:dur-1',
      'DTSTART:20261127T090000Z',
      'DURATION:PT30M',
      'SUMMARY:Short sync',
    ]),
  ])
  const events = parseIcsFeed(text, icsOptions)
  assert.equal(events.length, 1)
  assert.equal(events[0].end, '2026-11-27T09:30:00.000Z')
})

test('ICS parser applies RECURRENCE-ID overrides instead of the master instance', () => {
  const text = feed([
    vevent([
      'UID:weekly-1',
      'DTSTART:20261120T090000Z',
      'DTEND:20261120T100000Z',
      'RRULE:FREQ=WEEKLY;COUNT=3',
      'SUMMARY:Weekly sync',
    ]),
    vevent([
      'UID:weekly-1',
      'RECURRENCE-ID:20261127T090000Z',
      'DTSTART:20261127T140000Z',
      'DTEND:20261127T150000Z',
      'SUMMARY:Weekly sync moved',
    ]),
  ])
  const events = parseIcsFeed(text, icsOptions)
  assert.equal(events.length, 1)
  assert.equal(events[0].title, 'Weekly sync moved')
  assert.equal(events[0].start, '2026-11-27T14:00:00.000Z')
})

test('ICS parser unescapes text values', () => {
  const text = feed([
    vevent([
      'UID:esc-1',
      'DTSTART:20261127T090000Z',
      'DTEND:20261127T100000Z',
      'SUMMARY:Review\\, Q4\\nPlan',
      'LOCATION:Room A\\; Building 1',
    ]),
  ])
  const events = parseIcsFeed(text, icsOptions)
  assert.equal(events.length, 1)
  assert.equal(events[0].title, 'Review, Q4\nPlan')
  assert.equal(events[0].location, 'Room A; Building 1')
})

test('Notion status-typed properties map to status and filter done work', async () => {
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (!text.includes('/query')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          properties: {
            Name: { type: 'title' },
            When: { type: 'date' },
            State: { type: 'status' },
          },
        }),
      }
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        results: [
          {
            id: 'open-1',
            properties: {
              Name: { title: [{ plain_text: 'Ship release' }] },
              When: { date: { start: `${date}T09:00:00`, end: `${date}T10:00:00` } },
              State: { status: { name: 'Planned' } },
            },
          },
          {
            id: 'done-1',
            properties: {
              Name: { title: [{ plain_text: 'Old task' }] },
              When: { date: { start: `${date}T11:00:00`, end: `${date}T12:00:00` } },
              State: { status: { name: 'Done' } },
            },
          },
        ],
        has_more: false,
      }),
    }
  }
  const events = await fetchNotionEvents({ token: 'token', databaseId: 'db-1', date })
  assert.equal(events.length, 1)
  assert.equal(events[0].title, 'Ship release')
  assert.equal(events[0].status, 'Planned')
})

test('Google adapter keeps a timed event that spans into today', async () => {
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    headers: new Headers(),
    json: async () => ({
      items: [
        {
          id: 'span-1', summary: 'Overnight deploy',
          start: { dateTime: '2026-11-26T22:00:00Z' }, end: { dateTime: '2026-11-27T02:00:00Z' },
          status: 'confirmed',
        },
      ],
    }),
  })
  const events = await fetchGoogleEvents({ token: 'token', date })
  assert.equal(events.length, 1)
  assert.equal(events[0].title, 'Overnight deploy')
})

test('conflict detection compares against the longest overlapping event', () => {
  const timed = (id, start, end, location = 'Room A') =>
    normalizeEvent({
      id, title: id, source: 'Google', location,
      startTime: `${date}T${start}:00`, endTime: `${date}T${end}:00`,
    })
  const plan = prepareSchedule(
    [timed('long', '09:00', '11:00'), timed('inside', '09:30', '10:00'), timed('after', '10:30', '11:30', 'Room B')],
    new Date(`${date}T08:00:00`),
  )
  assert.match(plan.friction.after ?? '', /Overlap/)
})
