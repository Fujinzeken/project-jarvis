export interface AgentOption {
  label: string | null
  text: string
}

export interface ResolvedAgentOption {
  option: AgentOption
  sendText: string
}

const OPTION_PATTERN =
  /^(?:(\d{1,2})[.)\]]|([A-Za-z])[.)\]]|([-*•\u0007]))\s+(.+)$/

const UI_NOISE = new Set([
  'copy response',
  'more actions',
  'working',
  'send',
  'stop',
  'updates',
  'add follow-up',
  'add images and files',
])

const ORDINALS: Record<string, number> = {
  first: 0,
  one: 0,
  '1': 0,
  second: 1,
  two: 1,
  '2': 1,
  third: 2,
  three: 2,
  '3': 2,
  fourth: 3,
  four: 3,
  '4': 3,
  fifth: 4,
  five: 4,
  '5': 4,
  sixth: 5,
  six: 5,
  '6': 5,
  seventh: 6,
  seven: 6,
  '7': 6,
  eighth: 7,
  eight: 7,
  '8': 7,
  ninth: 8,
  nine: 8,
  '9': 8,
  tenth: 9,
  ten: 9,
  '10': 9,
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function parseOptionLine(line: string): AgentOption | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (UI_NOISE.has(lower)) return null

  const match = trimmed.match(OPTION_PATTERN)
  if (!match) return null

  const text = match[4].trim()
  if (text.length < 2 || text.length > 300) return null
  if (text.endsWith('?')) return null
  if (UI_NOISE.has(text.toLowerCase())) return null

  const label = (match[1] ?? match[2] ?? '').trim() || null
  return { label, text }
}

/**
 * Extracts the latest cluster of option-like lines from the visible OpenCode
 * transcript. It intentionally ignores numbered questions ending in "?".
 */
export function extractOptions(chatText: string): AgentOption[] {
  const lines = chatText.split(/\r?\n/)
  const candidates: Array<{ index: number; option: AgentOption }> = []

  lines.forEach((line, index) => {
    const option = parseOptionLine(line)
    if (option) candidates.push({ index, option })
  })

  if (candidates.length === 0) return []

  const last = candidates[candidates.length - 1]
  const cluster = candidates.filter((candidate) => last.index - candidate.index <= 12)
  const seen = new Set<string>()
  const options: AgentOption[] = []

  for (const candidate of cluster) {
    const key = compact(candidate.option.text)
    if (!key || seen.has(key)) continue
    seen.add(key)
    options.push(candidate.option)
  }

  return options.slice(-10)
}

export function resolveOption(request: string, options: AgentOption[]): ResolvedAgentOption {
  if (options.length === 0) {
    throw new Error('OpenCode does not currently show a numbered or lettered option list.')
  }

  const normalized = request
    .trim()
    .toLowerCase()
    .replace(/^option\s+/, '')
    .replace(/\s+(?:option|one)$/, '')
    .replace(/[.?!]+$/, '')
    .trim()

  const ordinal = ORDINALS[normalized]
  if (ordinal !== undefined) {
    const option = options[ordinal]
    if (!option) {
      throw new Error(`OpenCode only shows ${options.length} option${options.length === 1 ? '' : 's'}.`)
    }
    return { option, sendText: formatSendText(option) }
  }

  if (/^[a-z]$/.test(normalized)) {
    const index = normalized.charCodeAt(0) - 97
    const option = options[index]
    if (option) return { option, sendText: formatSendText(option) }
  }

  const requestKey = compact(normalized)
  if (!requestKey) {
    throw new Error('Say which OpenCode option to choose.')
  }

  const matches = options.filter((option) => {
    const optionKey = compact(option.text)
    const labelKey = compact(option.label ?? '')
    return (
      optionKey === requestKey ||
      optionKey.includes(requestKey) ||
      requestKey.includes(optionKey) ||
      (labelKey.length > 0 && labelKey === requestKey)
    )
  })

  if (matches.length === 1) {
    return { option: matches[0], sendText: formatSendText(matches[0]) }
  }
  if (matches.length > 1) {
    throw new Error(
      `Multiple OpenCode options match “${request}”: ${matches.map((option) => option.text).join('; ')}.`,
    )
  }
  throw new Error(
    `No OpenCode option matches “${request}”. Available options: ${options
      .map((option) => option.text)
      .join('; ')}.`,
  )
}

function formatSendText(option: AgentOption): string {
  if (!option.label) return option.text
  if (/^\d+$/.test(option.label) || /^[A-Za-z]$/.test(option.label)) {
    return `${option.label}. ${option.text}`
  }
  return option.text
}
