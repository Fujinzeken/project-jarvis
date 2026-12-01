import type { JarvisApi } from '../../shared/contracts'

declare global {
  interface Window {
    jarvis: JarvisApi
  }
}

export {}
