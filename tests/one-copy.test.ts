import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

import { bundleOf, isCurrent, isReadOnlyPlace } from '../src/main/one-copy'

const failing = (code: string) => () => { throw Object.assign(new Error(code), { code }) }

describe('one Karto at a time', () => {
  it('finds the app around its executable', () => {
    expect(bundleOf('/Volumes/Karto 0.4.2/Karto.app/Contents/MacOS/Karto')).toBe('/Volumes/Karto 0.4.2/Karto.app')
  })

  it('takes only a read-only volume for a disk image', () => {
    expect(isReadOnlyPlace('/Volumes/Karto/Karto.app', failing('EROFS'))).toBe(true)
    expect(isReadOnlyPlace('/Applications/Karto.app', failing('EACCES'))).toBe(false)
    expect(isReadOnlyPlace('/Volumes/External/Karto.app', () => undefined)).toBe(false)
  })

  it('replaces only an older copy in Applications', () => {
    expect(isCurrent('0.4.2', '0.4.2')).toBe(true)
    expect(isCurrent('0.4.10', '0.4.9')).toBe(true)
    expect(isCurrent('0.4.1', '0.4.2')).toBe(false)
    expect(isCurrent('1.0', '1.0.1')).toBe(false)
    expect(isCurrent(null, '0.4.2')).toBe(false)
    expect(isCurrent('', '0.4.2')).toBe(false)
  })
})
