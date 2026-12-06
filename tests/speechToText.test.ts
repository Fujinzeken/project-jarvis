import { describe, expect, it, vi } from 'vitest'

import type { TranscriptionRequest } from '../src/shared/contracts'
import {
  HybridSpeechToTextProvider,
  OpenAiSpeechToTextProvider,
  WindowsSpeechToTextProvider,
  SttProviderError,
  type SpeechProcessRunner,
  type SpeechToTextProvider,
} from '../src/main/speechToText'

const REQUEST: TranscriptionRequest = {
  requestId: '6d28f90f-37b1-4f3b-a767-f49f79195c72',
  audio: new Uint8Array(48).fill(7),
  mimeType: 'audio/wav',
  durationMs: 1500,
}

const PROBE = JSON.stringify({
  culture: 'en-US',
  description: 'Microsoft Speech Recognizer',
})

describe('Windows system speech-to-text adapter', () => {
  it('uses the installed system recognizer and passes WAV audio in memory', async () => {
    const runner = vi.fn<SpeechProcessRunner>()
      .mockResolvedValueOnce({ stdout: PROBE })
      .mockResolvedValueOnce({ stdout: JSON.stringify({ text: '  hello jarvis  ', confidence: 0.9 }) })
    const provider = new WindowsSpeechToTextProvider(runner)
    await provider.initialize()

    await expect(provider.transcribe(REQUEST, new AbortController().signal)).resolves.toBe('hello jarvis')
    expect(provider.getStatus()).toMatchObject({ configured: true, id: 'windows-system' })
    expect(runner.mock.calls[1][0]).toMatchObject({
      probe: false,
      input: Buffer.from(REQUEST.audio).toString('base64'),
    })
  })

  it('maps silence to an actionable empty result', async () => {
    const runner = vi.fn<SpeechProcessRunner>()
      .mockResolvedValueOnce({ stdout: PROBE })
      .mockResolvedValueOnce({ stdout: JSON.stringify({ text: '', confidence: 0 }) })
    const provider = new WindowsSpeechToTextProvider(runner)
    await provider.initialize()

    await expect(provider.transcribe(REQUEST, new AbortController().signal)).rejects.toMatchObject({
      code: 'empty',
    })
  })

  it('fails without spawning recognition when no system recognizer is available', async () => {
    const runner = vi.fn<SpeechProcessRunner>().mockRejectedValue(new Error('No recognizer'))
    const provider = new WindowsSpeechToTextProvider(runner)
    await provider.initialize()

    expect(provider.getStatus().configured).toBe(false)
    await expect(provider.transcribe(REQUEST, new AbortController().signal)).rejects.toMatchObject({
      code: 'not_configured',
    })
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('preserves cancellation from the process runner', async () => {
    const runner = vi.fn<SpeechProcessRunner>()
      .mockResolvedValueOnce({ stdout: PROBE })
      .mockRejectedValueOnce(new SttProviderError('cancelled', 'Transcription canceled.'))
    const provider = new WindowsSpeechToTextProvider(runner)
    await provider.initialize()

    await expect(provider.transcribe(REQUEST, new AbortController().signal)).rejects.toMatchObject({
      code: 'cancelled',
    })
  })
})

describe('OpenAI transcription adapter', () => {
  it('uploads WAV audio to the current file model without exposing the key', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ text: '  hello jarvis  ' }), { status: 200 }),
    )
    const provider = new OpenAiSpeechToTextProvider('sk-secret-key', fetchImpl)
    await expect(provider.transcribe(REQUEST, new AbortController().signal)).resolves.toBe('hello jarvis')

    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions')
    expect(init?.headers).toEqual({ Authorization: 'Bearer sk-secret-key' })
    expect(init?.body).toBeInstanceOf(FormData)
    expect((init?.body as FormData).get('model')).toBe('gpt-transcribe')
  })

  it('includes user-managed technical vocabulary in the transcription prompt', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ text: 'hello' }), { status: 200 }),
    )
    const provider = new OpenAiSpeechToTextProvider('sk-secret-key', fetchImpl)
    provider.setVocabulary(['OpenCode', 'AudioNarrator', 'FFmpeg'])

    await provider.transcribe(REQUEST, new AbortController().signal)

    const form = fetchImpl.mock.calls[0][1]?.body as FormData
    expect(String(form.get('prompt'))).toContain('OpenCode, AudioNarrator, FFmpeg')
  })

  it('maps an invalid key to a safe actionable error', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 }))
    const provider = new OpenAiSpeechToTextProvider('sk-secret-key', fetchImpl)

    const error = await provider.transcribe(REQUEST, new AbortController().signal).catch((value) => value)
    expect(error).toBeInstanceOf(SttProviderError)
    expect(error).toMatchObject({ code: 'authentication' })
    expect(error.message).not.toContain('sk-secret-key')
  })
})

describe('automatic provider fallback', () => {
  it('uses Windows with no key and OpenAI after a key is applied', async () => {
    const localTranscribe = vi.fn<SpeechToTextProvider['transcribe']>().mockResolvedValue('windows text')
    const cloudTranscribe = vi.fn().mockResolvedValue('cloud text')
    const local: SpeechToTextProvider = {
      initialize: vi.fn().mockResolvedValue(undefined),
      getStatus: () => ({
        id: 'windows-system',
        label: 'Windows system speech',
        model: 'System default',
        configured: true,
      }),
      transcribe: localTranscribe,
    }
    const cloudSetVocabulary = vi.fn()
    const cloud = {
      getStatus: () => ({
        id: 'openai',
        label: 'OpenAI transcription',
        model: 'gpt-transcribe',
        configured: true,
      }),
      transcribe: cloudTranscribe,
      setVocabulary: cloudSetVocabulary,
    } as unknown as OpenAiSpeechToTextProvider
    const factory = vi.fn().mockReturnValue(cloud)
    const provider = new HybridSpeechToTextProvider(local, factory)

    await provider.initialize()
    provider.setApiKey(null)
    await expect(provider.transcribe(REQUEST, new AbortController().signal)).resolves.toBe('windows text')
    expect(provider.getStatus().id).toBe('windows-system')

    provider.setVocabulary(['OpenCode'])
    provider.setApiKey('sk-test-key-long-enough')
    await expect(provider.transcribe(REQUEST, new AbortController().signal)).resolves.toBe('cloud text')
    expect(factory).toHaveBeenCalledWith('sk-test-key-long-enough')
    expect(cloudSetVocabulary).toHaveBeenCalledWith(['OpenCode'])
    expect(provider.getStatus().id).toBe('openai')
  })
})
