import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { githubTarget } from '../src/domain/link-preview'
import { parseInlines } from '../src/domain/markdown-view'
import { saveNoteImage } from '../src/domain/note-image'
import { noteOutline } from '../src/domain/outline'
import { linkPreview } from '../src/main/link-preview'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'flow-tools-'))
  roots.push(root)
  return root
}

describe('the highlighter', () => {
  it('reads ==text== as marked, and leaves lone equals signs alone', () => {
    expect(parseInlines('a ==key phrase== b')).toEqual([{ type: 'text', value: 'a ' }, { type: 'mark', value: 'key phrase', children: [{ type: 'text', value: 'key phrase' }] }, { type: 'text', value: ' b' }])
    expect(parseInlines('x == y and a === b')).toEqual([{ type: 'text', value: 'x == y and a === b' }])
    expect(parseInlines('`==code==`')).toEqual([{ type: 'code', value: '==code==' }])
  })
})

describe('the outline', () => {
  it('lists headings outside properties and code, with their marks taken off', () => {
    const text = '---\ntitle: # not a heading\n---\n## Plan **now**\ntext\n```\n# in code\n```\n### [[Notes/a|Linked]] part ^id1\n#### Deep ==one==\n#nota heading\n## Done ##\n'
    expect(noteOutline(text)).toEqual([
      { level: 1, title: 'Plan now', line: 3 },
      { level: 2, title: 'Linked part', line: 8 },
      { level: 3, title: 'Deep one', line: 9 },
      { level: 1, title: 'Done', line: 11 },
    ])
    expect(noteOutline('no headings')).toEqual([])
  })
})

describe('a picture put into a note', () => {
  it('is kept beside the note under a name of its own and never over another file', () => {
    const vaultRoot = temp()
    mkdirSync(join(vaultRoot, 'Notes'))
    const bytes = new Uint8Array([1, 2, 3])
    const now = new Date(2026, 10, 17, 15, 30, 12)
    const first = saveNoteImage({ vaultRoot, notePath: 'Notes/plan.md', name: null, mime: 'image/png', bytes, now })
    expect(first).toEqual({ ok: true, embed: '![[assets/Pasted 2026-11-17 153012.png]]', relativePath: 'Notes/assets/Pasted 2026-11-17 153012.png' })
    const second = saveNoteImage({ vaultRoot, notePath: 'Notes/plan.md', name: 'image.png', mime: 'image/png', bytes: new Uint8Array([9]), now })
    expect(second).toMatchObject({ ok: true, relativePath: 'Notes/assets/Pasted 2026-11-17 153012 2.png' })
    expect([...readFileSync(join(vaultRoot, 'Notes/assets/Pasted 2026-11-17 153012.png'))]).toEqual([1, 2, 3])
    // A dropped file keeps its name, without the parts a link would trip on; a note at the top gets `assets` at the top.
    expect(saveNoteImage({ vaultRoot, notePath: 'top.md', name: '/Users/x/Screen [1] | a#b.JPG', mime: 'image/jpeg', bytes, now })).toMatchObject({ ok: true, embed: '![[assets/Screen 1 a b.jpg]]', relativePath: 'assets/Screen 1 a b.jpg' })
    expect(saveNoteImage({ vaultRoot, notePath: 'top.md', name: 'x.svg', mime: 'image/svg+xml', bytes, now }).ok).toBe(false)
    expect(saveNoteImage({ vaultRoot, notePath: '../outside.md', name: 'x', mime: 'image/png', bytes, now }).ok).toBe(false)
    expect(existsSync(join(vaultRoot, '..', 'assets'))).toBe(false)
    expect(saveNoteImage({ vaultRoot, notePath: 'top.md', name: 'x', mime: 'image/png', bytes: new Uint8Array(0), now }).ok).toBe(false)
  })
})

describe('GitHub cards', () => {
  it('knows a repository, an issue and a pull request from their addresses', () => {
    expect(githubTarget(new URL('https://github.com/codemirror/dev'))).toEqual({ kind: 'repo', owner: 'codemirror', repo: 'dev' })
    expect(githubTarget(new URL('https://github.com/a/b/pull/12'))).toEqual({ kind: 'pull', owner: 'a', repo: 'b', number: 12 })
    expect(githubTarget(new URL('https://github.com/a/b/issues/7'))).toEqual({ kind: 'issue', owner: 'a', repo: 'b', number: 7 })
    expect(githubTarget(new URL('https://github.com/a/b/tree/main/src'))).toBeNull()
    expect(githubTarget(new URL('https://gitlab.com/a/b'))).toBeNull()
  })

  it('says where a pull request stands and how its checks went, and asks again soon while it is open', async () => {
    const sha = 'a'.repeat(40)
    const api: Record<string, unknown> = {
      'https://api.github.com/repos/a/b/issues/12': { title: 'Add the thing', state: 'open', pull_request: {}, user: { login: 'octocat' } },
      'https://api.github.com/repos/a/b/pulls/12': { state: 'open', merged: false, draft: false, head: { sha } },
      [`https://api.github.com/repos/a/b/commits/${sha}/check-runs?per_page=100`]: { check_runs: [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure' }] },
      'https://api.github.com/repos/a/b/issues/7': { title: 'A bug', state: 'closed', state_reason: 'completed', user: { login: 'someone' } },
      'https://api.github.com/repos/a/b': { full_name: 'a/b', description: 'A repository', stargazers_count: 8123, language: 'TypeScript', pushed_at: '2026-11-14T10:00:00Z', archived: false },
    }
    const asked: string[] = []
    const fake = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      return url in api ? new Response(JSON.stringify(api[url]), { headers: { 'content-type': 'application/json' } }) : new Response('no', { status: 404 })
    }) as typeof fetch
    let clock = Date.parse('2026-11-17T10:00:00Z')
    const options = { cacheDirectory: temp(), fetch: fake, now: () => clock }
    const pull = await linkPreview(options, 'https://github.com/a/b/pull/12')
    expect(pull).toMatchObject({ kind: 'code', site: 'GitHub', title: 'Add the thing', state: { label: 'Open · checks failed', tone: 'danger' }, details: ['a/b #12', 'by octocat', '1 of 2 checks failed'] })
    expect(await linkPreview(options, 'https://github.com/a/b/issues/7')).toMatchObject({ title: 'A bug', state: { label: 'Closed', tone: 'info' }, details: ['a/b #7', 'by someone'] })
    expect(await linkPreview(options, 'https://github.com/a/b')).toMatchObject({ title: 'a/b', description: 'A repository', state: null, details: ['★ 8.1k', 'TypeScript', 'updated 3 days ago'] })
    // Inside the quarter hour the open pull request is read from what was kept; after it, GitHub is asked again.
    const count = asked.length
    await linkPreview(options, 'https://github.com/a/b/pull/12')
    expect(asked.length).toBe(count)
    clock += 16 * 60 * 1000
    api['https://api.github.com/repos/a/b/pulls/12'] = { state: 'closed', merged: true, draft: false, head: { sha } }
    api['https://api.github.com/repos/a/b/issues/12'] = { title: 'Add the thing', state: 'closed', pull_request: {}, user: { login: 'octocat' } }
    expect((await linkPreview(options, 'https://github.com/a/b/pull/12'))?.state).toEqual({ label: 'Merged', tone: 'info' })
  })
})
