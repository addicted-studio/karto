import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** The page a shared link opens, built into the folder the share Worker serves. It draws notes and bases with the app's own parts. */
export default defineConfig({
  root: resolve('src/viewer'),
  base: '/s/',
  publicDir: resolve('src/viewer/public'),
  plugins: [react()],
  resolve: {
    alias: [
      // A PDF is a link and a canvas its name in a shared page, so their readers stay out of the bundle.
      { find: /^\.\.\/pdf\/PdfEmbed$/, replacement: resolve('src/viewer/absent.tsx') },
      { find: /^\.\.\/canvas\/CanvasPreview$/, replacement: resolve('src/viewer/absent.tsx') },
    ],
  },
  build: { outDir: resolve('cloudflare/share-dist/s'), emptyOutDir: true, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
})
