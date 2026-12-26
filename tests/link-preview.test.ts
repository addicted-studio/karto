import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bareLinkLine, fetchable, kindOf, oembedEndpoint, readPageMeta, youtubeId } from '../src/domain/link-preview'
import { linkPreview } from '../src/main/link-preview'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

function site(pages: Record<string, { status?: number; type?: string; body?: string | Buffer; location?: string }>): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = []
  const fake = (async (input: string | URL | Request) => {
    const url = String(input)
    asked.push(url)
    const page = pages[url]
    if (!page) return new Response('no', { status: 404 })
    const headers = new Headers()
    if (page.type) headers.set('content-type', page.type)
    if (page.location) headers.set('location', page.location)
    return new Response(page.body ?? null, { status: page.status ?? 200, headers })
  }) as typeof fetch
  return { fetch: fake, asked }
}

describe('link cards', () => {
  it('takes a line that is only a link, and asks only public https sites', () => {
    expect(bareLinkLine('  https://example.com/a?b=1  ')).toBe('https://example.com/a?b=1')
    expect(bareLinkLine('<https://example.com/>')).toBe('https://example.com/')
    expect(bareLinkLine('see https://example.com')).toBeNull()
    expect(bareLinkLine('[label](https://example.com)')).toBeNull()
    for (const refused of ['http://example.com', 'https://localhost/x', 'https://192.168.1.1/', 'https://[::1]/', 'https://printer.local/', 'https://user:pw@example.com/', 'file:///etc/passwd', 'https://intranet/']) expect(fetchable(refused)).toBeNull()
    expect(fetchable('https://example.com/a')?.hostname).toBe('example.com')
    expect(youtubeId(new URL('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3'))).toBe('dQw4w9WgXcQ')
    expect(youtubeId(new URL('https://youtu.be/dQw4w9WgXcQ'))).toBe('dQw4w9WgXcQ')
    expect(youtubeId(new URL('https://example.com/watch?v=dQw4w9WgXcQ'))).toBeNull()
    expect(kindOf(new URL('https://open.spotify.com/track/1'))).toBe('audio')
    expect(kindOf(new URL('https://github.com/a/b'))).toBe('code')
    expect(oembedEndpoint(new URL('https://example.com/'))).toBeNull()
  })

  it('reads what a page says about itself', () => {
    const html = `<html><head><title>Plain &amp; simple</title><meta name="description" content="Fallback text"><meta property="og:title" content="The &quot;real&quot; title"><meta property='og:image' content='/pic.png'><meta property="og:site_name" content="Example"></head>`
    expect(readPageMeta(html, new URL('https://example.com/post/1'))).toEqual({ title: 'The "real" title', description: 'Fallback text', image: 'https://example.com/pic.png', site: 'Example' })
    expect(readPageMeta('<title> Only a title </title>', new URL('https://example.com/')).title).toBe('Only a title')
  })

  it('asks the page and its picture once, follows a redirect only to a public site, and keeps the answer', async () => {
    const cache = mkdtempSync(join(tmpdir(), 'flow-links-'))
    roots.push(cache)
    const pages = {
      'https://example.com/post': { status: 302, location: 'https://www.example.com/post' },
      'https://www.example.com/post': { type: 'text/html; charset=utf-8', body: '<head><meta property="og:title" content="A post"><meta property="og:description" content="About it"><meta property="og:image" content="https://cdn.example.com/p.png"></head>' },
      'https://cdn.example.com/p.png': { type: 'image/png', body: PNG },
      'https://example.com/inside': { status: 302, location: 'https://192.168.0.1/admin' },
      'https://example.com/huge': { type: 'text/html', body: '<title>Huge</title><meta property="og:image" content="https://cdn.example.com/huge.png">' },
      'https://cdn.example.com/huge.png': { type: 'image/png', body: Buffer.alloc(900_000, 1) },
      'https://example.com/script': { type: 'text/html', body: '<title>S</title><meta property="og:image" content="https://cdn.example.com/x.svg">' },
      'https://cdn.example.com/x.svg': { type: 'image/svg+xml', body: '<svg/>' },
    }
    const { fetch, asked } = site(pages)
    const first = await linkPreview({ cacheDirectory: cache, fetch }, 'https://example.com/post')
    expect(first).toEqual({ url: 'https://example.com/post', kind: 'page', site: 'example.com', title: 'A post', description: 'About it', image: `data:image/png;base64,${PNG.toString('base64')}` })
    const count = asked.length
    expect(await linkPreview({ cacheDirectory: cache, fetch }, 'https://example.com/post')).toEqual(first)
    expect(asked.length).toBe(count)
    // A redirect to a private address is not followed; a picture too large or not a plain image is left out.
    expect(await linkPreview({ cacheDirectory: cache, fetch }, 'https://example.com/inside')).toBeNull()
    expect(asked).not.toContain('https://192.168.0.1/admin')
    expect((await linkPreview({ cacheDirectory: cache, fetch }, 'https://example.com/huge'))?.image).toBeNull()
    expect((await linkPreview({ cacheDirectory: cache, fetch }, 'https://example.com/script'))?.image).toBeNull()
    expect(await linkPreview({ cacheDirectory: cache, fetch }, 'http://example.com/post')).toBeNull()
  })

  it('asks a video site for its own answer and falls back to the video picture', async () => {
    const cache = mkdtempSync(join(tmpdir(), 'flow-links-'))
    roots.push(cache)
    const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    const { fetch } = site({
      [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`]: { type: 'application/json', body: JSON.stringify({ title: 'A video', author_name: 'A channel', provider_name: 'YouTube' }) },
      'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg': { type: 'image/jpeg', body: PNG },
    })
    expect(await linkPreview({ cacheDirectory: cache, fetch }, watch)).toMatchObject({ kind: 'video', site: 'YouTube', title: 'A video', description: 'A channel', image: expect.stringMatching(/^data:image\/jpeg;base64,/) })
  })
})
