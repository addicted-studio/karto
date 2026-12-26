const SKIP_DIRECTORY_NAMES = new Set([
  '.karto',
  '.obsidian',
  '.git',
  'node_modules',
  'dist',
  'out',
  'release',
])

export function isSkippedDirectoryName(name: string): boolean {
  return SKIP_DIRECTORY_NAMES.has(name)
}
