import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('karto wordmark', () => {
  it('uses the same SVG bytes in resources and the renderer', () => {
    const resource = readFileSync('resources/karto-logo.svg')
    const renderer = readFileSync('src/renderer/public/karto-logo.svg')
    expect(renderer.equals(resource)).toBe(true)
    expect(resource.subarray(0, 4).toString('utf8')).toBe('<svg')
    expect(resource.toString('utf8')).toContain('fill="#000"')
    expect(resource.toString('utf8')).toContain('>karto</text>')
  })
})
