import type { AudioEncoderService } from './types'

const TARGET_SAMPLE_RATE = 16_000

function encodePcm16Wav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const writeText = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) bytes[offset + index] = text.charCodeAt(index)
  }

  writeText(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  writeText(8, 'WAVE')
  writeText(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeText(36, 'data')
  view.setUint32(40, samples.length * 2, true)

  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  })
  return bytes
}

export class BrowserWavEncoder implements AudioEncoderService {
  async encode(blob: Blob): Promise<Uint8Array> {
    const context = new AudioContext()
    try {
      const decoded = await context.decodeAudioData(await blob.arrayBuffer())
      if (decoded.duration <= 0) throw new Error('No audio was captured. Please try again.')

      const frameCount = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE))
      const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const rendered = await offline.startRendering()
      return encodePcm16Wav(rendered.getChannelData(0), TARGET_SAMPLE_RATE)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('No audio')) throw error
      throw new Error('The recording could not be prepared for Windows speech recognition. Try a shorter request.')
    } finally {
      await context.close()
    }
  }
}
