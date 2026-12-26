/// <reference types="vite/client" />
import type { FlowBridge } from '../../shared/bridge'

declare global {
  interface Window {
    flow?: FlowBridge
  }
}

export {}
