// Local/Vercel-compatible adapter for /api/ics. Shared logic lives in icsShared.js.
import { fetchIcsFeed, validateIcsUrl } from './icsShared.js'
import { assertPublicDns } from './dnsGuard.js'

export { parseIcsFeed, validateIcsUrl } from './icsShared.js'

function requestOptions(searchParams) {
  return {
    url: searchParams.get('url'),
    date: /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') ?? '')
      ? searchParams.get('date')
      : new Date().toISOString().slice(0, 10),
    source: searchParams.get('source') ?? 'Calendar',
    timeZone: searchParams.get('timeZone') || 'UTC',
  }
}

async function guardedFetch(options) {
  const parsed = validateIcsUrl(options.url)
  await assertPublicDns(parsed.hostname)
  return fetchIcsFeed({ ...options, url: parsed.href })
}

export default async function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  let status
  let body
  try {
    ;({ status, body } = await guardedFetch(requestOptions(url.searchParams)))
  } catch (error) {
    status = error.status ?? 400
    body = { error: error.message ?? 'Calendar link could not be read', items: [] }
  }
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

export async function onRequest({ request }) {
  const url = new URL(request.url)
  try {
    const { status, body } = await guardedFetch(requestOptions(url.searchParams))
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message ?? 'Calendar link could not be read', items: [] }),
      {
        status: error.status ?? 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      },
    )
  }
}
