/**
 * PDF.js as Karto runs it: everything it needs lies in the app, nothing is asked of the network, and nothing in a
 * PDF is run. The worker is started from text in the bundle because a page opened from a file may not start one
 * from another file. The library is loaded with the first PDF opened.
 */
import type * as Pdfjs from 'pdfjs-dist'
import type * as Viewer from 'pdfjs-dist/web/pdf_viewer.mjs'
import type { PdfProblem } from '../../../domain/pdf-link'

export interface PdfEngine {
  lib: typeof Pdfjs
  view: typeof Viewer
}

type Loader = () => Promise<string>

const DATA: Record<string, Record<string, Loader>> = {
  cMapUrl: import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', { query: '?url&inline', import: 'default' }),
  standardFontDataUrl: import.meta.glob<string>('/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', { query: '?url&inline', import: 'default' }),
  // Not quickjs-eval: that one runs the scripts of a PDF.
  wasmUrl: import.meta.glob<string>('/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg,qcms_bg}.wasm', { query: '?url&inline', import: 'default' }),
}

/** The character maps, fonts and decoders PDF.js asks for by name, out of the bundle. */
class BundledData {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const loader = Object.entries(DATA[kind] ?? {}).find(([path]) => path.endsWith(`/${filename}`))?.[1]
    if (!loader) throw new Error(`Karto has no ${filename}`)
    const encoded = (await loader()).split(',')[1] ?? ''
    return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
  }
}

let engine: Promise<PdfEngine> | null = null
let workerUrl: string | null = null

export function loadPdfEngine(): Promise<PdfEngine> {
  engine ??= (async () => {
    const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?raw')])
    workerUrl = URL.createObjectURL(new Blob([worker.default], { type: 'text/javascript' }))
    // The viewer reads the library from here.
    ;(globalThis as { pdfjsLib?: unknown }).pdfjsLib = lib
    return { lib, view: await import('pdfjs-dist/web/pdf_viewer.mjs') }
  })()
  engine.catch(() => { engine = null })
  return engine
}

export interface OpenPdf {
  document: Promise<Pdfjs.PDFDocumentProxy>
  close: () => void
}

/** Opens a PDF of the folder; its bytes come in parts as the pages in sight need them. */
export function openPdf({ lib }: PdfEngine, relativePath: string, file: { size: number; stamp: string }, failed: (problem: PdfProblem) => void): OpenPdf {
  let closed = false
  class FolderParts extends lib.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number): void {
      void (async () => {
        const bytes = new Uint8Array(end - begin)
        let at = begin
        while (at < end) {
          const part = await window.flow!.pdfPart(relativePath, at, end, file.stamp)
          if (closed) return
          if (!part.ok || !part.bytes || part.bytes.length === 0) { failed(part.code === 'ok' ? 'error' : part.code); return }
          bytes.set(part.bytes, at - begin)
          at += part.bytes.length
        }
        this.onDataRange(begin, bytes)
      })().catch(() => { if (!closed) failed('error') })
    }
  }
  const port = new Worker(workerUrl!, { type: 'module', name: 'karto-pdf' })
  const worker = lib.PDFWorker.create({ port })
  const task = lib.getDocument({
    range: new FolderParts(file.size, null),
    worker,
    rangeChunkSize: 256 * 1024,
    disableStream: true,
    disableAutoFetch: true,
    enableXfa: false,
    useWorkerFetch: false,
    cMapUrl: 'cmaps/',
    standardFontDataUrl: 'fonts/',
    wasmUrl: 'wasm/',
    BinaryDataFactory: BundledData,
    verbosity: lib.VerbosityLevel.ERRORS,
  })
  return {
    document: task.promise,
    close: () => {
      closed = true
      void task.destroy().catch(() => undefined).finally(() => {
        worker.destroy()
        port.terminate()
      })
    },
  }
}
