export function expandSpokenUrl(input: string): string {
  return input
    .replace(/\blocal\s*host\b/gi, 'localhost')
    .replace(/\bcolon\b/gi, ':')
    .replace(/\bslash\b/gi, '/')
    .replace(/\bdot\b/gi, '.')
    .replace(/\bport\s+(\d{1,5})\b/gi, ':$1')
    .replace(/\s*([:./])\s*/g, '$1')
    .replace(/^(localhost|127(?:\.\d{1,3}){3})\s+(\d{1,5})(?=\/|$)/i, '$1:$2')
    .trim()
}

export function normalizeHttpUrl(raw: string): string | null {
  const input = expandSpokenUrl(raw.trim())
  if (!input || input.length > 2_048 || /\s/.test(input)) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) && !/^https?:\/\//i.test(input)) return null

  let candidate = input
  const isLocalHost = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(input)
  if (isLocalHost) candidate = `http://${input}`
  else if (!/^https?:\/\//i.test(input)) {
    if (!/^(?:www\.)?(?:[a-z0-9-]+\.)+[a-z0-9-]+(?::\d{1,5})?(?:[/?#].*)?$/i.test(input)) return null
    candidate = `https://${input}`
  }

  try {
    const url = new URL(candidate)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}
