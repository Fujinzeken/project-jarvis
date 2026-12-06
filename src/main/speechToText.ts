import { spawn } from 'node:child_process'
import { join } from 'node:path'

import { app } from 'electron'
import { z } from 'zod'

import type {
  ProviderStatus,
  TranscriptionErrorCode,
  TranscriptionRequest,
} from '../shared/contracts'
import { OPENAI_TRANSCRIPTION_MODEL } from './credentials'

const probeSchema = z.object({ culture: z.string(), description: z.string() })
const recognitionSchema = z.object({ text: z.string(), confidence: z.number() })

export class SttProviderError extends Error {
  constructor(readonly code: TranscriptionErrorCode, message: string) {
    super(message)
    this.name = 'SttProviderError'
  }
}

interface SpeechProcessOptions {
  probe: boolean
  input?: string
  signal: AbortSignal
}

export type SpeechProcessRunner = (options: SpeechProcessOptions) => Promise<{ stdout: string }>

export interface SpeechToTextProvider {
  initialize(): Promise<void>
  getStatus(): ProviderStatus
  transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<string>
  setVocabulary?(terms: string[]): void
}

const runPowerShell: SpeechProcessRunner = ({ probe, input, signal }) => {
  if (signal.aborted) {
    return Promise.reject(new SttProviderError('cancelled', 'Transcription canceled.'))
  }

  const scriptPath = join(app.getAppPath(), 'resources', 'windows', 'recognize-speech.ps1')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
  if (probe) args.push('-Probe')
  const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })

  return new Promise((resolve, reject) => {
    let stdout = ''
    let settled = false
    const timeoutMs = probe ? 8_000 : 45_000
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      callback()
    }
    const abort = () => {
      child.kill()
      finish(() => reject(new SttProviderError('cancelled', 'Transcription canceled.')))
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish(() =>
        reject(
          new SttProviderError(
            'timeout',
            probe ? 'Windows speech recognition did not respond.' : 'Windows transcription timed out. Try a shorter recording.',
          ),
        ),
      )
    }, timeoutMs)

    signal.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < 64_000) stdout += chunk
    })
    child.stderr.resume()
    child.on('error', () => {
      finish(() =>
        reject(
          new SttProviderError(
            'unavailable',
            'Windows PowerShell could not start the system speech recognizer.',
          ),
        ),
      )
    })
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) {
          resolve({ stdout })
          return
        }
        reject(
          new SttProviderError(
            code === 2 ? 'not_configured' : 'invalid_audio',
            code === 2
              ? 'No Windows desktop speech recognizer is installed. Add an English speech language in Windows Settings.'
              : 'Windows could not recognize this recording. Try again with clearer speech.',
          ),
        )
      })
    })
    child.stdin.on('error', () => {
      child.kill()
      finish(() => reject(new SttProviderError('unavailable', 'Audio could not be passed to Windows speech recognition.')))
    })
    child.stdin.end(input ?? '', 'utf8')
  })
}

export class WindowsSpeechToTextProvider implements SpeechToTextProvider {
  private status: ProviderStatus = {
    id: 'windows-system',
    label: 'Windows system speech',
    model: 'System default',
    configured: false,
    message: 'Checking the installed Windows speech recognizer…',
  }

  constructor(private readonly runner: SpeechProcessRunner = runPowerShell) {}

  async initialize(): Promise<void> {
    if (process.platform !== 'win32') {
      this.status = {
        ...this.status,
        message: 'The system speech provider currently supports Windows only.',
      }
      return
    }

    try {
      const { stdout } = await this.runner({ probe: true, signal: new AbortController().signal })
      const probe = probeSchema.parse(JSON.parse(stdout))
      this.status = {
        id: 'windows-system',
        label: 'Windows system speech',
        model: `${probe.description} (${probe.culture})`,
        configured: true,
        message: 'Uses the installed Windows desktop recognizer. No provider API or network request is used.',
      }
    } catch {
      this.status = {
        ...this.status,
        configured: false,
        message:
          'Windows speech recognition is unavailable. Install the English speech language under Settings > Time & language > Speech, then restart Jarvis.',
      }
    }
  }

  getStatus(): ProviderStatus {
    return { ...this.status }
  }

  async transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<string> {
    if (!this.status.configured) {
      throw new SttProviderError(
        'not_configured',
        this.status.message ?? 'Windows speech recognition is not configured.',
      )
    }

    try {
      const input = Buffer.from(request.audio).toString('base64')
      const { stdout } = await this.runner({ probe: false, input, signal })
      const result = recognitionSchema.parse(JSON.parse(stdout))
      if (!result.text.trim()) {
        throw new SttProviderError(
          'empty',
          'No speech was detected. Hold Ctrl a little longer and speak closer to the microphone.',
        )
      }
      return result.text.trim()
    } catch (error) {
      if (error instanceof SttProviderError) throw error
      if (signal.aborted) throw new SttProviderError('cancelled', 'Transcription canceled.')
      throw new SttProviderError(
        'unavailable',
        'Windows speech recognition returned an unreadable response. Restart Jarvis and try again.',
      )
    }
  }
}

export class OpenAiSpeechToTextProvider {
  private vocabulary: string[] = []

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  setVocabulary(terms: string[]): void {
    this.vocabulary = terms
      .map((term) => term.trim())
      .filter(Boolean)
      .slice(0, 50)
  }

  getStatus(): ProviderStatus {
    return {
      id: 'openai',
      label: 'OpenAI transcription',
      model: OPENAI_TRANSCRIPTION_MODEL,
      configured: true,
      message: 'Audio is sent to OpenAI after you release Ctrl. Transcripts are also sent for action planning when needed.',
    }
  }

  async transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<string> {
    if (signal.aborted) throw new SttProviderError('cancelled', 'Transcription canceled.')

    const audioBuffer = request.audio.buffer.slice(
      request.audio.byteOffset,
      request.audio.byteOffset + request.audio.byteLength,
    ) as ArrayBuffer
    const form = new FormData()
    form.append('file', new Blob([audioBuffer], { type: 'audio/wav' }), 'recording.wav')
    form.append('model', OPENAI_TRANSCRIPTION_MODEL)
    const vocabulary = this.vocabulary.join(', ').slice(0, 1_200)
    form.append(
      'prompt',
      'Developer dictation. Preserve technical terms, product names, file names, code identifiers, and acronyms.' +
        (vocabulary ? ` Known terms: ${vocabulary}.` : ''),
    )

    const controller = new AbortController()
    let timedOut = false
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, 45_000)

    try {
      const response = await this.fetchImpl('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: controller.signal,
      })

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new SttProviderError(
            'authentication',
            'OpenAI rejected the API key. Enter a valid key or remove it in Settings to use Windows speech.',
          )
        }
        if (response.status === 429) {
          throw new SttProviderError(
            'quota',
            'OpenAI rejected the request because of a rate limit or insufficient quota. Remove the key to use Windows speech.',
          )
        }
        if (response.status === 400 || response.status === 413 || response.status === 422) {
          throw new SttProviderError(
            'invalid_audio',
            'OpenAI could not process this recording. Try a shorter, clearer request.',
          )
        }
        throw new SttProviderError(
          'unavailable',
          `OpenAI transcription is unavailable (HTTP ${response.status}). Try again shortly.`,
        )
      }

      const payload: unknown = await response.json()
      const text =
        payload && typeof payload === 'object' && 'text' in payload && typeof payload.text === 'string'
          ? payload.text
          : null
      if (text === null) {
        throw new SttProviderError('unavailable', 'OpenAI returned an unreadable transcription response.')
      }
      if (!text.trim()) {
        throw new SttProviderError(
          'empty',
          'No speech was detected. Hold Ctrl a little longer and speak closer to the microphone.',
        )
      }
      return text.trim()
    } catch (error) {
      if (error instanceof SttProviderError) throw error
      if (signal.aborted) throw new SttProviderError('cancelled', 'Transcription canceled.')
      if (timedOut) {
        throw new SttProviderError('timeout', 'OpenAI transcription timed out. Try again shortly.')
      }
      throw new SttProviderError(
        'unavailable',
        'Could not reach OpenAI. Remove the key in Settings to use Windows speech, or try again.',
      )
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }
}

export class HybridSpeechToTextProvider implements SpeechToTextProvider {
  private cloud: OpenAiSpeechToTextProvider | null = null
  private vocabulary: string[] = []

  constructor(
    private readonly local: SpeechToTextProvider,
    private readonly cloudFactory: (apiKey: string) => OpenAiSpeechToTextProvider = (apiKey) =>
      new OpenAiSpeechToTextProvider(apiKey),
  ) {}

  setVocabulary(terms: string[]): void {
    this.vocabulary = terms
    this.cloud?.setVocabulary(terms)
  }

  setApiKey(apiKey: string | null): void {
    this.cloud = apiKey ? this.cloudFactory(apiKey) : null
    this.cloud?.setVocabulary(this.vocabulary)
  }

  initialize(): Promise<void> {
    return this.local.initialize()
  }

  getStatus(): ProviderStatus {
    if (this.cloud) return this.cloud.getStatus()
    const local = this.local.getStatus()
    return {
      ...local,
      message: `No OpenAI key configured. ${local.message ?? 'Using the installed Windows speech recognizer.'}`,
    }
  }

  transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<string> {
    return this.cloud
      ? this.cloud.transcribe(request, signal)
      : this.local.transcribe(request, signal)
  }
}

export function createSpeechToTextProvider(): HybridSpeechToTextProvider {
  return new HybridSpeechToTextProvider(new WindowsSpeechToTextProvider())
}
