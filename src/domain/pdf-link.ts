/** A link to a PDF: `[[report.pdf#page=3]]`, `![[report.pdf#page=3&height=400]]`, `[text](report.pdf#page=3)`. */
export interface PdfTarget {
  page: number | null
  /** How tall the PDF stands in a note, in pixels. */
  height: number | null
}

export function isPdfPath(path: string): boolean {
  return /\.pdf$/i.test(path)
}

/** Is this link, as written, to a PDF? */
export function isPdfTarget(target: string): boolean {
  return isPdfPath((target.split('|')[0] ?? '').split('#')[0]!.replace(/\\$/, '').trim())
}

export function parsePdfTarget(target: string): PdfTarget {
  const link = (target.split('|')[0] ?? '').replace(/\\$/, '')
  const hash = link.indexOf('#')
  const parts = hash < 0 ? [] : link.slice(hash + 1).split(/[&#]/)
  const read = (name: string): number | null => {
    for (const part of parts) {
      const match = new RegExp(`^\\s*${name}\\s*=\\s*(\\d{1,6})\\s*$`, 'i').exec(part)
      if (match && Number(match[1]) > 0) return Number(match[1])
    }
    return null
  }
  const height = read('height')
  return { page: read('page'), height: height === null ? null : Math.min(2000, Math.max(160, height)) }
}

/** Why a PDF is not shown. */
export type PdfProblem = 'missing' | 'denied' | 'link' | 'not_pdf' | 'icloud' | 'changed' | 'invalid_path' | 'not_ready' | 'error'

export function pdfProblemText(problem: PdfProblem): string {
  switch (problem) {
    case 'missing': return 'This PDF is no longer in the folder'
    case 'denied': return 'Karto does not have permission to read this PDF'
    case 'link': return 'Karto does not open symbolic links'
    case 'not_pdf': return 'This is not a PDF file'
    case 'icloud': return 'This PDF is still in iCloud. Download it in Finder, then open it again'
    case 'changed': return 'This PDF changed while it was being read'
    case 'invalid_path': return 'The path is not valid'
    case 'not_ready': return 'Open a folder first'
    case 'error': return 'This PDF could not be read'
  }
}
