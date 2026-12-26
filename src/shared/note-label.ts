import type { TreeKind } from './ipc'

export function entryLabel(name: string, kind: TreeKind): string {
  if (kind !== 'note') return name
  return stripMarkdownExtension(name)
}

export function entryPathLabel(relativePath: string, kind: TreeKind): string {
  if (kind !== 'note') return relativePath
  const slash = relativePath.lastIndexOf('/')
  if (slash < 0) return stripMarkdownExtension(relativePath)
  return `${relativePath.slice(0, slash + 1)}${stripMarkdownExtension(relativePath.slice(slash + 1))}`
}

function stripMarkdownExtension(name: string): string {
  const stripped = name.replace(/\.md$/i, '')
  return stripped.length > 0 ? stripped : name
}
