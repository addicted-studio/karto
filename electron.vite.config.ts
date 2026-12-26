import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['yaml'] })],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          indexer: resolve('src/indexer/worker.ts'),
          agentHost: resolve('src/agents/host.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    plugins: [react()],
  },
})
