// Local/Vercel-compatible adapter. Shared parsing lives in rssShared.js.
// The Cloudflare Pages Function is functions/api/rss.js.
import { fetchFeed, validateFeedUrl } from './rssShared.js'
import { assertPublicDns } from './dnsGuard.js'

export { parseFeed, validateFeedUrl } from './rssShared.js'

async function guardedFetch(rawUrl) {
  const parsed = validateFeedUrl(rawUrl)
  await assertPublicDns(parsed.hostname)
  return fetchFeed(parsed.href)
}

// Vercel / Node request handler, also used by the Vite dev middleware.
export default async function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  let status
  let body
  try {
    ;({ status, body } = await guardedFetch(url.searchParams.get('url')))
  } catch (error) {
    status = error.status ?? 400
    body = { error: error.message ?? 'Invalid feed URL', items: [] }
  }
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

// Legacy Web-standard handler for environments that import this file directly.
export async function onRequest({ request }) {
  const url = new URL(request.url)
  try {
    const { status, body } = await guardedFetch(url.searchParams.get('url'))
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message ?? 'Invalid feed URL', items: [] }),
      {
        status: error.status ?? 400,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      },
    )
  }
}
