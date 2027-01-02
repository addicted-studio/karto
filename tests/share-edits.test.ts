import { describe, expect, it } from 'vitest'
import { readEdit, sameValue, withEdits } from '../src/share/edits'
import { HOSTED_SHARE_SERVER, readShareLink } from '../src/shared/share'
import { parseTabs, serializeTabs, newTabs } from '../src/domain/tabs'
import type { ShareBundle } from '../src/share/bundle'

describe('changes through a link', () => {
  it('reads only what the link lets through', () => {
    const edit = (value: unknown, key = 'status'): unknown => readEdit(JSON.stringify({ path: 'a.md', key, value, was: 'idea' }), ['status'])?.value
    expect([edit('done'), edit(['a', 'b']), edit(true), edit(3), edit(null)]).toEqual(['done', ['a', 'b'], true, 3, null])
    expect([edit({ a: 1 }), edit('a\nb: c'), edit([['a']]), edit('done', 'title'), readEdit('{', ['status']), readEdit('null', ['status'])]).toEqual([undefined, undefined, undefined, undefined, null, null])
  })

  it('knows a missing value from a changed one', () => {
    expect(sameValue(undefined, null) && sameValue('', null) && sameValue([], undefined) && sameValue(new Date('2027-01-02'), '2027-01-02')).toBe(true)
    expect(sameValue('a', 'b') || sameValue(['a'], 'a') || sameValue(false, null)).toBe(false)
  })

  it('lays waiting changes over the page and every table it is in', () => {
    const note = { path: 'a.md', name: 'a', folder: '', ext: 'md', tags: [], properties: { status: 'idea', date: '2027-01-02' }, links: [], embeds: [] }
    const bundle = { v: 1, title: '', kind: 'base', root: 'p.base', files: {}, pages: [{ path: 'a.md', title: 'a', text: '', properties: note.properties, children: [] }], bases: [{ path: 'p.base', title: '', base: {}, notes: [note] }] } as unknown as ShareBundle
    const made = withEdits(bundle, [{ v: 1, path: 'a.md', key: 'status', value: 'done', was: 'idea' }, { v: 1, path: 'a.md', key: 'date', value: null, was: '2027-01-02' }])
    expect([made.pages[0]!.properties, made.bases[0]!.notes[0]!.properties]).toEqual([{ status: 'done' }, { status: 'done' }])
    expect(note.properties.status).toBe('idea')
  })
})

describe('a page kept from a link', () => {
  const id = 'abcdefghijklmnop'
  const key = 'ABCDEFGHIJKLMNOPQRSTUV'
  it('finds the link in a message and takes it only from Karto', () => {
    const servers = [HOSTED_SHARE_SERVER]
    expect(readShareLink(`Look: https://karto.my/s/${id}#${key} ok?`, servers)).toEqual({ server: HOSTED_SHARE_SERVER, id, key })
    expect(readShareLink(`https://karto.my/s/${id}#${key}/plan%2FOne.md`, servers)?.id).toBe(id)
    for (const wrong of [`https://karto.my/s/${id}`, `https://karto.my/s/${id}#${key}x`, `https://evil.example/s/${id}#${key}`, `https://karto.my.evil.example/s/${id}#${key}`]) expect(readShareLink(wrong, servers)).toBeNull()
  })
  it('stays in its tab between runs', () => {
    const tabs = newTabs()
    tabs.tabs[0]!.stack[0]!.at = { kind: 'shared', id, title: 'Plan' }
    expect(parseTabs(serializeTabs(tabs))!.tabs[0]!.stack[0]!.at).toEqual({ kind: 'shared', id, title: 'Plan' })
  })
})
