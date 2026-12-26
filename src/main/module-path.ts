import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function moduleDirectory(): string {
  return dirname(fileURLToPath(import.meta.url))
}

export function siblingModule(name: string): string {
  return join(moduleDirectory(), name)
}
