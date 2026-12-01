import { MAX_RECORDING_MS } from '../../../shared/contracts'
import type {
  AudioCaptureService,
  CaptureCallbacks,
  CaptureSession,
  RecordedAudio,
} from './types'

const SUPPORTED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const

function microphoneError(error: unknown): Error {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return new Error('Microphone access was denied. Allow microphone access for Jarvis in Windows Settings and try again.')
      case 'NotFoundError':
      case 'OverconstrainedError':
        return new Error('No usable microphone was found. Connect or enable a microphone and try again.')
      case 'NotReadableError':
        return new Error('Windows could not read from the microphone. Close other apps using it and try again.')
      default:
        break
    }
  }

  return error instanceof Error ? error : new Error('The microphone could not be started.')
}

class BrowserCaptureSession implements CaptureSession {
  private chunks: Blob[] = []
  private startedAt = Date.now()
  private stopped = false
  private cancelled = false
  private cleanedUp = false
  private rejectStop: ((error: Error) => void) | null = null

  constructor(
    private readonly recorder: MediaRecorder,
    private readonly stream: MediaStream,
    private readonly mimeType: RecordedAudio['mimeType'],
    private readonly timeout: ReturnType<typeof setTimeout>,
  ) {
    this.recorder.addEventListener('dataavailable', (event) => {
      if (!this.cancelled && event.data.size > 0) this.chunks.push(event.data)
    })
  }

  stop(): Promise<RecordedAudio> {
    if (this.cancelled) return Promise.reject(new Error('Recording canceled.'))
    if (this.stopped) return Promise.reject(new Error('This recording has already stopped.'))

    this.stopped = true
    clearTimeout(this.timeout)
    if (this.recorder.state === 'inactive') {
      this.cleanup()
      return Promise.reject(new Error('The recorder stopped before audio could be finished.'))
    }

    return new Promise((resolve, reject) => {
      this.rejectStop = reject

      this.recorder.addEventListener(
        'error',
        () => {
          this.rejectStop = null
          this.cleanup()
          reject(new Error('The microphone recording failed. Please try again.'))
        },
        { once: true },
      )

      this.recorder.addEventListener(
        'stop',
        () => {
          this.rejectStop = null
          this.cleanup()
          if (this.cancelled) {
            reject(new Error('Recording canceled.'))
            return
          }

          const blob = new Blob(this.chunks, { type: this.mimeType })
          const durationMs = Math.max(1, Date.now() - this.startedAt)
          if (blob.size === 0) {
            reject(new Error('No audio was captured. Check your microphone and try again.'))
            return
          }

          resolve({ blob, mimeType: this.mimeType, durationMs })
        },
        { once: true },
      )

      try {
        this.recorder.stop()
      } catch {
        this.rejectStop = null
        this.cleanup()
        reject(new Error('The recording could not be finished. Please try again.'))
      }
    })
  }

  cancel(): void {
    this.cancelled = true
    this.stopped = true
    this.chunks = []
    this.cleanup()

    const reject = this.rejectStop
    this.rejectStop = null
    reject?.(new Error('Recording canceled.'))

    if (this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop()
      } catch {
        // Tracks have already been stopped; there is nothing else to release.
      }
    }
  }

  private cleanup(): void {
    if (this.cleanedUp) return
    this.cleanedUp = true
    clearTimeout(this.timeout)
    this.stream.getTracks().forEach((track) => track.stop())
  }
}

export class BrowserAudioCapture implements AudioCaptureService {
  async start(callbacks: CaptureCallbacks): Promise<CaptureSession> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('This system does not support microphone recording in Electron.')
    }

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          autoGainControl: true,
          echoCancellation: true,
          noiseSuppression: true,
        },
        video: false,
      })
    } catch (error) {
      throw microphoneError(error)
    }

    const mimeType = SUPPORTED_MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type))
    if (!mimeType) {
      stream.getTracks().forEach((track) => track.stop())
      throw new Error('No supported audio recording format is available.')
    }

    let session: BrowserCaptureSession
    const timeout = setTimeout(() => {
      if (session) callbacks.onMaxDuration()
    }, MAX_RECORDING_MS)

    try {
      const recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 64_000,
      })
      session = new BrowserCaptureSession(recorder, stream, mimeType, timeout)
      recorder.addEventListener(
        'error',
        () => {
          callbacks.onError(new Error('The microphone recording failed. Please try again.'))
          session.cancel()
        },
        { once: true },
      )
      recorder.start(250)
      return session
    } catch (error) {
      clearTimeout(timeout)
      stream.getTracks().forEach((track) => track.stop())
      throw microphoneError(error)
    }
  }
}
