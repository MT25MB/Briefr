// Pure ICS parsing shared by the browser adapter and the Cloudflare Pages Function.
const DAY_MS = 86_400_000
const MAX_TEXT = 2_000_000
const WEEKDAY_CODES = { Sun: 'SU', Mon: 'MO', Tue: 'TU', Wed: 'WE', Thu: 'TH', Fri: 'FR', Sat: 'SA' }

export function validateIcsUrl(raw) {
  if (!raw) throw Object.assign(new Error('Missing url parameter'), { status: 400 })
  let parsed
  try {
    parsed = new URL(raw)
  } catch {
    throw Object.assign(new Error('Invalid URL'), { status: 400 })
  }
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Only https calendar links are allowed'), { status: 400 })
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const blocked =
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost') ||
    host === 'local' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    // Literal numeric aliases: 2130706433 = 127.0.0.1, 0x7f000001, 0177.0.0.1.
    /^[0-9]+$/.test(host) ||
    /^0[xX][0-9a-fA-F]+$/.test(host) ||
    // Any IPv6 literal (loopback, ULA fc00::/7, link-local fe80::/10, or a
    // public literal Workers cannot verify here) is rejected.
    host.includes(':') ||
    // Wildcard-DNS services that resolve embedded addresses to loopback or
    // private ranges (lvh.me, nip.io, sslip.io, xip.io).
    host === 'lvh.me' ||
    host.endsWith('.lvh.me') ||
    host.endsWith('.nip.io') ||
    host.endsWith('.sslip.io') ||
    host.endsWith('.xip.io') ||
    (() => {
      const embedded = host.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/)
      return embedded ? isPrivateAddress(embedded[1]) : false
    })()
  if (blocked) throw Object.assign(new Error('Private addresses are not allowed'), { status: 400 })
  return parsed
}

// Pure address classification shared with the Node adapter, which resolves
// hostnames with DNS before fetching. Workers cannot do that check here.
export function isPrivateAddress(address) {
  const value = String(address ?? '').toLowerCase()
  if (value.includes(':')) {
    if (value === '::1' || value === '::') return true
    const mapped = value.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1])
    return /^(fc|fd|fe[89ab])/.test(value)
  }
  const parts = value.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

// Re-validate every redirect hop; a public link must not reach a private host.
async function fetchIcsSafely(target, options, maxHops = 3) {
  let current = target
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const response = await fetch(current, { ...options, redirect: 'manual' })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location')
      if (!location || hop === maxHops) {
        throw Object.assign(new Error('Too many redirects'), { status: 400 })
      }
      current = validateIcsUrl(new URL(location, current).href)
      continue
    }
    return response
  }
  throw Object.assign(new Error('Too many redirects'), { status: 400 })
}

async function readCappedText(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length') ?? 0)
  if (declared > maxBytes) return null
  if (!response.body?.getReader) {
    const text = await response.text()
    return text.length <= maxBytes ? text : null
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel?.().catch(() => {})
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock?.()
  }
  return text.length <= maxBytes ? text : null
}

function partsInZone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .reduce((acc, part) => ({ ...acc, [part.type]: part.value }), {})
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
      second: Number(parts.second),
      weekday: WEEKDAY_CODES[parts.weekday] ?? 'SU',
    }
  } catch {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      weekday: ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][date.getUTCDay()],
    }
  }
}

function timeZoneOffsetMs(date, timeZone) {
  const p = partsInZone(date, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - date.getTime()
}

function zonedMidnight(dateKey, timeZone) {
  const [year, month, day] = String(dateKey).split('-').map(Number)
  const wall = Date.UTC(year, month - 1, day)
  let guess = new Date(wall)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = new Date(wall - timeZoneOffsetMs(guess, timeZone))
    if (next.getTime() === guess.getTime()) break
    guess = next
  }
  return guess
}

export function zonedDayBounds(dateKey, timeZone = 'UTC') {
  const [year, month, day] = String(dateKey).split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + 1))
  const nextKey = next.toISOString().slice(0, 10)
  return { start: zonedMidnight(dateKey, timeZone), end: zonedMidnight(nextKey, timeZone) }
}

function unfoldIcs(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .reduce((lines, line) => {
      if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1)
      else lines.push(line)
      return lines
    }, [])
}

function parseLine(line) {
  const colon = line.indexOf(':')
  if (colon < 0) return null
  const left = line.slice(0, colon)
  const value = line.slice(colon + 1).trim()
  const [name, ...params] = left.split(';')
  return {
    name: name.toUpperCase(),
    value,
    params: Object.fromEntries(params.map((part) => part.split('=').map((item) => item.toUpperCase()))),
  }
}

function pad(value) {
  return String(value).padStart(2, '0')
}

function utcParts(date) {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  }
}

// Step by calendar day, not a fixed 24 hours, so a 9 AM recurrence stays at
// 9 AM local time across a daylight saving change.
function addCalendarDays(date, days, timeZone, allDay) {
  const p = allDay ? utcParts(date) : partsInZone(date, timeZone)
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day + days))
  if (allDay) return day
  const stamp = `${day.getUTCFullYear()}${pad(day.getUTCMonth() + 1)}${pad(day.getUTCDate())}T${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`
  return zonedWallTimeToDate(stamp, timeZone)
}

function zonedWallTimeToDate(text, timeZone) {
  // Accept both RFC 5545 basic format (20261127T090000) and extended
  // separator format (2026-11-27T09:00:00). JavaScript's Date parser rejects
  // the basic UTC form, so components are read explicitly.
  const match = String(text).match(/^(\d{4})-?(\d{2})-?(\d{2})T(\d{2}):?(\d{2})(?::?(\d{2}))?(?:\.\d+)?/)
  if (!match) return new Date(text)
  const [, year, month, day, hour, minute, second = '00'] = match
  const wall = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second)
  let guess = new Date(wall)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = new Date(wall - timeZoneOffsetMs(guess, timeZone))
    if (next.getTime() === guess.getTime()) break
    guess = next
  }
  return guess
}

function parseIcsDate(value, params = {}, timeZone = 'UTC') {
  const text = String(value ?? '').trim()
  if (/^\d{8}$/.test(text) || params.VALUE === 'DATE') {
    return {
      date: new Date(`${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}T00:00:00Z`),
      allDay: true,
    }
  }
  if (text.endsWith('Z')) {
    return { date: zonedWallTimeToDate(text.replace(/Z$/, ''), 'UTC'), allDay: false }
  }
  return {
    date: zonedWallTimeToDate(text, params.TZID || timeZone),
    allDay: false,
  }
}

function parseDurationMs(value) {
  const match = String(value ?? '').trim().toUpperCase().match(/^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/)
  if (!match) return null
  const [, sign, weeks, days, hours, minutes, seconds] = match
  const total =
    (Number(weeks ?? 0) * 7 * DAY_MS) +
    (Number(days ?? 0) * DAY_MS) +
    (Number(hours ?? 0) * 3_600_000) +
    (Number(minutes ?? 0) * 60_000) +
    (Number(seconds ?? 0) * 1000)
  return sign === '-' ? -total : total
}

function unescapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\\\/g, '\u0000')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\u0000/g, '\\')
}

// Step by whole calendar months from the original date, clamping the day to
// the target month. Anchoring on the original avoids drift (Jan 31 -> Feb 28
// -> Mar 28) that cursor-relative stepping would introduce.
function addCalendarMonths(date, months, timeZone, allDay) {
  const p = allDay ? utcParts(date) : partsInZone(date, timeZone)
  const total = p.year * 12 + (p.month - 1) + months
  const year = Math.floor(total / 12)
  const month = (total % 12) + 1
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const day = Math.min(p.day, daysInMonth)
  if (allDay) return new Date(Date.UTC(year, month - 1, day))
  const stamp = `${year}${pad(month)}${pad(day)}T${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`
  return zonedWallTimeToDate(stamp, timeZone)
}

function rruleMatches(rule, original, candidate, timeZone, cachedOriginalParts) {
  const frequency = rule.FREQ ?? ''
  const interval = Math.max(1, Number(rule.INTERVAL) || 1)
  const days = new Set((rule.BYDAY ?? '').split(',').filter(Boolean))
  const candidateParts = partsInZone(candidate, timeZone)
  const originalParts = cachedOriginalParts ?? partsInZone(original, timeZone)
  const dayDiff = Math.round((candidate - original) / DAY_MS)
  const monthDiff = (candidateParts.year - originalParts.year) * 12 + candidateParts.month - originalParts.month

  if (frequency === 'DAILY') return dayDiff % interval === 0 && (!days.size || days.has(candidateParts.weekday))
  if (frequency === 'WEEKLY') {
    if (days.size) return days.has(candidateParts.weekday) && Math.floor(dayDiff / 7) % interval === 0
    return candidateParts.weekday === originalParts.weekday && dayDiff % (7 * interval) === 0
  }
  if (frequency === 'MONTHLY') return candidateParts.day === originalParts.day && monthDiff % interval === 0
  if (frequency === 'YEARLY') {
    return (
      candidateParts.month === originalParts.month &&
      candidateParts.day === originalParts.day &&
      (candidateParts.year - originalParts.year) % interval === 0
    )
  }
  return false
}

function occurrencesFor(event, bounds, timeZone, budget) {
  const original = parseIcsDate(event.start, event.params, timeZone)
  if (Number.isNaN(original.date.getTime())) return []
  const declaredDuration = event.duration ? parseDurationMs(event.duration) : null
  const fallbackDuration = original.allDay ? DAY_MS : 3_600_000
  const originalEnd = event.end
    ? parseIcsDate(event.end, event.params, timeZone).date
    : new Date(original.date.getTime() + (declaredDuration ?? fallbackDuration))
  const duration = Math.max(0, originalEnd - original.date)
  if (!event.rrule) {
    return original.date <= bounds.end && originalEnd >= bounds.start
      ? [{ start: original.date, end: originalEnd, allDay: original.allDay }]
      : []
  }
  const rule = Object.fromEntries(
    String(event.rrule)
      .replace(/^RRULE:/i, '')
      .split(';')
      .filter(Boolean)
      .map((part) => part.split('=')),
  )
  const until = rule.UNTIL ? parseIcsDate(rule.UNTIL, {}, timeZone).date : null
  const count = Number(rule.COUNT) || Infinity
  const dayKey = (date, allDay) => {
    const parts = allDay ? utcParts(date) : partsInZone(date, timeZone)
    return `${parts.year}-${parts.month}-${parts.day}`
  }
  const exdates = new Set()
  ;(event.exdates ?? []).forEach((entry) => {
    const value = typeof entry === 'string' ? entry : entry.value
    const params = typeof entry === 'string' ? {} : entry.params ?? {}
    String(value)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item) => {
        const date = parseIcsDate(item, params, timeZone).date
        if (!Number.isNaN(date.getTime())) {
          exdates.add(dayKey(date, params.VALUE === 'DATE' || /^\d{8}$/.test(item)))
        }
      })
  })
  const found = []
  let seen = 0
  let iterations = 0
  // Hard budgets: one event may never loop unboundedly, and one feed may not
  // multiply a slow rule across hundreds of events.
  const MAX_EVENT_ITERATIONS = 10_000
  const originalParts = partsInZone(original.date, timeZone)
  const interval = Math.max(1, Number(rule.INTERVAL) || 1)
  const byDay = new Set((rule.BYDAY ?? '').split(',').filter(Boolean))
  const anchored =
    (rule.FREQ === 'YEARLY' && !rule.BYDAY && !rule.BYMONTHDAY && !rule.BYMONTH) ||
    (rule.FREQ === 'MONTHLY' && !rule.BYDAY && !rule.BYMONTHDAY)
  let stepIndex = 0
  const advance = (cursor) => {
    if (daysBack > 0) return addCalendarDays(cursor, 1, timeZone, original.allDay)
    if (anchored) {
      stepIndex += 1
      const months = rule.FREQ === 'YEARLY' ? stepIndex * interval * 12 : stepIndex * interval
      return addCalendarMonths(original.date, months, timeZone, original.allDay)
    }
    if (rule.FREQ === 'DAILY') return addCalendarDays(cursor, interval, timeZone, original.allDay)
    if (rule.FREQ === 'WEEKLY' && !byDay.size) {
      return addCalendarDays(cursor, 7 * interval, timeZone, original.allDay)
    }
    return addCalendarDays(cursor, 1, timeZone, original.allDay)
  }
  // Unbounded rules can start years ago. Jump close to today without changing
  // COUNT semantics for rules that use COUNT.
  const daysBack =
    count === Infinity ? Math.max(0, Math.floor((bounds.start - original.date) / DAY_MS) - 1) : 0
  const initial = daysBack
    ? addCalendarDays(original.date, daysBack, timeZone, original.allDay)
    : new Date(original.date)
  for (
    let cursor = initial;
    cursor <= bounds.end && seen < 800 && iterations < MAX_EVENT_ITERATIONS;
    cursor = advance(cursor)
  ) {
    iterations += 1
    if (budget) {
      if (budget.remaining <= 0) break
      budget.remaining -= 1
    }
    if (until && cursor > until) break
    if (cursor < original.date || !rruleMatches(rule, original.date, cursor, timeZone, originalParts)) continue
    seen += 1
    if (seen > count) break
    if (exdates.has(dayKey(cursor, original.allDay))) continue
    const end = new Date(cursor.getTime() + duration)
    if (cursor <= bounds.end && end >= bounds.start) found.push({ start: cursor, end, allDay: original.allDay })
  }
  return found
}

export async function fetchIcsFeed({ url, date, source = 'Calendar', timeZone = 'UTC' }) {
  let target
  try {
    target = validateIcsUrl(url)
  } catch (error) {
    return { status: error.status ?? 400, body: { error: error.message, items: [] } }
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetchIcsSafely(target, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Briefr/1.0 (+https://briefr.app) Calendar reader',
        Accept: 'text/calendar, text/plain, */*',
      },
    })
    if (!response.ok) {
      return { status: 502, body: { error: `Calendar link could not be read (${response.status})`, items: [] } }
    }
    const text = await readCappedText(response, MAX_TEXT)
    if (text === null) return { status: 413, body: { error: 'Calendar feed too large', items: [] } }
    return { status: 200, body: { items: parseIcsFeed(text, { source, date, timeZone }) } }
  } catch (error) {
    if (error.name === 'AbortError') {
      return { status: 408, body: { error: 'Calendar link timed out', items: [] } }
    }
    return { status: error.status ?? 502, body: { error: error.message ?? 'Calendar link could not be read', items: [] } }
  } finally {
    clearTimeout(timeout)
  }
}

// Returns plain JSON-safe events for one local calendar day.
export function parseIcsFeed(text, { source = 'Calendar', date, timeZone = 'UTC' } = {}) {
  const bounds = zonedDayBounds(date, timeZone)
  const blocks = unfoldIcs(text)
    .join('\n')
    .split(/BEGIN:VEVENT/i)
    .slice(1)
    .map((block) => block.split(/END:VEVENT/i)[0])

  const parsed = blocks
    .map((block, index) => {
      const fields = block.split('\n').map(parseLine).filter(Boolean)
      const get = (name) => fields.find((field) => field.name === name)
      const startField = get('DTSTART')
      if (!startField) return null
      const recurrenceField = get('RECURRENCE-ID')
      return {
        index,
        uid: get('UID')?.value ?? `${source}-${index}`,
        title: unescapeIcsText(get('SUMMARY')?.value ?? '(No title)'),
        location: unescapeIcsText(get('LOCATION')?.value ?? ''),
        start: startField.value,
        end: get('DTEND')?.value ?? '',
        duration: get('DURATION')?.value ?? '',
        params: startField.params,
        rrule: get('RRULE')?.value ?? '',
        status: get('STATUS')?.value ?? '',
        notes: unescapeIcsText(get('DESCRIPTION')?.value ?? ''),
        recurrenceId: recurrenceField
          ? { value: recurrenceField.value, params: recurrenceField.params }
          : null,
        exdates: fields
          .filter((field) => field.name === 'EXDATE')
          .map((field) => ({ value: field.value, params: field.params })),
      }
    })
    .filter(Boolean)

  // A RECURRENCE-ID block is a moved instance of a master series. Suppress
  // the master occurrence it replaces and keep the moved copy.
  const overrideExdates = new Map()
  parsed.forEach((entry) => {
    if (!entry.recurrenceId) return
    const list = overrideExdates.get(entry.uid) ?? []
    list.push(entry.recurrenceId)
    overrideExdates.set(entry.uid, list)
  })

  const feedBudget = { remaining: 50_000 }
  return parsed.flatMap((event) => {
    if (String(event.status).toUpperCase() === 'CANCELLED') return []
    const effective = event.recurrenceId
      ? event
      : {
          ...event,
          exdates: [...event.exdates, ...(overrideExdates.get(event.uid) ?? [])],
        }
    return occurrencesFor(effective, bounds, timeZone, feedBudget).map((occurrence, occurrenceIndex) => ({
      id: `${String(source).toLowerCase()}-${event.uid}-${occurrenceIndex}-${occurrence.start.toISOString()}`,
      source,
      title: event.title,
      start: occurrence.start.toISOString(),
      end: occurrence.end.toISOString(),
      allDay: occurrence.allDay,
      location: event.location,
      notes: event.notes,
      status: event.status,
    }))
  })
}
