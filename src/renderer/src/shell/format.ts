export function formatBytes(bytes: number): string {
  return `${new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(bytes)} bytes`
}

export function formatNoteDate(ms: number): string {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(ms))
}
