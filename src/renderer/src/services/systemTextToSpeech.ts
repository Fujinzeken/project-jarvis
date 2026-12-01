import type { SpeechControlAction } from '../../../shared/contracts'
import type { TextToSpeechService } from './types'

export class SystemTextToSpeech implements TextToSpeechService {
  private activeRequestId: string | null = null

  speak(text: string): Promise<void> {
    this.stop()
    const requestId = crypto.randomUUID()
    this.activeRequestId = requestId

    return window.jarvis.speakText(requestId, text).then((result) => {
      if (this.activeRequestId === requestId) this.activeRequestId = null
      if (!result.ok && !result.cancelled) {
        throw new Error(result.message ?? 'The system voice could not play the response.')
      }
    })
  }

  stop(): void {
    const requestId = this.activeRequestId
    this.activeRequestId = null
    if (requestId) this.control(requestId, 'stop')
  }

  pause(): void {
    if (this.activeRequestId) this.control(this.activeRequestId, 'pause')
  }

  resume(): void {
    if (this.activeRequestId) this.control(this.activeRequestId, 'resume')
  }

  private control(requestId: string, action: SpeechControlAction): void {
    void window.jarvis.controlSpeech(requestId, action).catch(() => false)
  }
}
