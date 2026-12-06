// One deadline per request, kept armed until the response body is consumed,
// so a stalled leg cannot hang the whole morning run forever.
export async function fetchWithTimeout(url, options = {}, timeoutMs = 10_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetch(url, { ...options, signal: controller.signal })
  } catch (error) {
    clearTimeout(timer)
    if (error?.name === 'AbortError') throw new Error('Request timed out')
    throw error
  }
  const finish = () => clearTimeout(timer)
  if (typeof response.json === 'function') {
    const originalJson = response.json.bind(response)
    response.json = async () => {
      try {
        return await originalJson()
      } finally {
        finish()
      }
    }
  }
  if (typeof response.text === 'function') {
    const originalText = response.text.bind(response)
    response.text = async () => {
      try {
        return await originalText()
      } finally {
        finish()
      }
    }
  }
  return response
}
