/**
 * A link on a line of its own draws as a card: the page's title, a line about it, its picture and its site.
 * This file is the part with no network in it: which lines are such links, which addresses Karto will ask,
 * and how a page's own description is read. The asking is in `src/main/link-preview.ts`.
 */
export interface LinkPreview {
  url: string
  /** A known kind gets a fitting shape: a wide picture with a play mark for a video, a square one for a track. */
  kind: 'video' | 'audio' | 'code' | 'page'
  site: string
  title: string
  description: string | null
  /** The picture as a data URL, already fetched and bounded; null when there is none. */
  image: string | null
  /** Where the thing stands, when the site says: an issue open or closed, a pull request merged, its checks. */
  state?: { label: string; tone: 'ok' | 'info' | 'warn' | 'danger' | 'neutral' } | null
  /** Short facts under the title: stars, language, who opened it. */
  details?: string[]
}

/** What a GitHub address points at, for asking GitHub's own API about it. */
export type GitHubTarget = { kind: 'repo'; owner: string; repo: string } | { kind: 'issue' | 'pull'; owner: string; repo: string; number: number }

export function githubTarget(url: URL): GitHubTarget | null {
  if (siteName(url) !== 'github.com') return null
  const parts = url.pathname.split('/').filter((part) => part.length > 0)
  const [owner, repo, section, number] = parts
  if (!owner || !repo || !/^[\w.-]{1,100}$/.test(owner) || !/^[\w.-]{1,100}$/.test(repo)) return null
  if (['settings', 'orgs', 'marketplace', 'features', 'sponsors', 'topics', 'collections', 'notifications', 'login'].includes(owner)) return null
  if (parts.length === 2) return { kind: 'repo', owner, repo: repo.replace(/\.git$/, '') }
  if ((section === 'issues' || section === 'pull') && /^\d{1,9}$/.test(number ?? '') && parts.length === 4) return { kind: section === 'pull' ? 'pull' : 'issue', owner, repo, number: Number(number) }
  return null
}

/** `8.1k`, `1.2M`: a count short enough for a card. */
export function shortCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`
  return String(value)
}

/** `today`, `3 days ago`, `5 months ago`: how long since something moved. */
export function ago(iso: string, now: number): string {
  const days = Math.floor((now - Date.parse(iso)) / 86_400_000)
  if (!Number.isFinite(days) || days < 0) return ''
  if (days === 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 60) return `${days} days ago`
  if (days < 730) return `${Math.round(days / 30)} months ago`
  return `${Math.round(days / 365)} years ago`
}

/** The address when the line is nothing but a link (`https://…` or `<https://…>`); null otherwise. */
export function bareLinkLine(line: string): string | null {
  const match = /^[ \t]*<?(https?:\/\/[^\s<>]+)>?[ \t]*$/.exec(line)
  return match ? match[1]! : null
}

/**
 * Whether Karto will fetch this address by itself. Only https, only a public host name: a note that came from
 * somewhere else must not make Karto knock on the router or a service on this Mac.
 */
export function fetchable(url: string): URL | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase()
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) return null
  // A bare address, v4 or v6, is not a site with a page to describe.
  if (/^[0-9.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null
  return parsed
}

export function siteName(url: URL): string {
  return url.hostname.replace(/^www\./, '')
}

export function kindOf(url: URL): LinkPreview['kind'] {
  const host = siteName(url)
  if (/(^|\.)youtube\.com$|^youtu\.be$|(^|\.)vimeo\.com$|(^|\.)twitch\.tv$/.test(host)) return 'video'
  if (/(^|\.)spotify\.com$|(^|\.)soundcloud\.com$|^music\.apple\.com$|(^|\.)bandcamp\.com$/.test(host)) return 'audio'
  if (/^github\.com$|^gitlab\.com$|^gist\.github\.com$/.test(host)) return 'code'
  return 'page'
}

/** The id of a YouTube video, for its picture; null for anything else. */
export function youtubeId(url: URL): string | null {
  const host = siteName(url)
  if (host === 'youtu.be') return /^\/([\w-]{6,20})/.exec(url.pathname)?.[1] ?? null
  if (!/(^|\.)youtube\.com$/.test(host)) return null
  if (url.pathname === '/watch') return /^[\w-]{6,20}$/.test(url.searchParams.get('v') ?? '') ? url.searchParams.get('v') : null
  return /^\/(?:shorts|embed|live)\/([\w-]{6,20})/.exec(url.pathname)?.[1] ?? null
}

/** Where a site answers "what is at this address" in JSON, for the sites whose pages do not say it in their HTML. */
export function oembedEndpoint(url: URL): string | null {
  const host = siteName(url)
  const target = encodeURIComponent(url.toString())
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(host)) return `https://www.youtube.com/oembed?format=json&url=${target}`
  if (/(^|\.)spotify\.com$/.test(host)) return `https://open.spotify.com/oembed?url=${target}`
  if (/(^|\.)vimeo\.com$/.test(host)) return `https://vimeo.com/api/oembed.json?url=${target}`
  if (/(^|\.)soundcloud\.com$/.test(host)) return `https://soundcloud.com/oembed?format=json&url=${target}`
  return null
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_all, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
}

function tidy(text: string | null | undefined, limit: number): string | null {
  if (!text) return null
  const clean = decodeEntities(text).replace(/\s+/g, ' ').trim()
  if (clean.length === 0) return null
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean
}

/** What a page says about itself in its head: Open Graph first, then Twitter cards, then the plain title and description. */
export function readPageMeta(html: string, base: URL): { title: string | null; description: string | null; image: string | null; site: string | null } {
  const head = html.slice(0, 400_000)
  const metas = new Map<string, string>()
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = /\b(?:property|name)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase()
    const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? /\bcontent\s*=\s*'([^']*)'/i.exec(tag)?.[1]
    if (name && content !== undefined && !metas.has(name)) metas.set(name, content)
  }
  const pick = (...names: string[]): string | null => {
    for (const name of names) {
      const value = metas.get(name)
      if (value && value.trim().length > 0) return value
    }
    return null
  }
  let image: string | null = null
  const rawImage = pick('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src')
  if (rawImage) {
    try {
      image = new URL(decodeEntities(rawImage), base).toString()
    } catch {
      image = null
    }
  }
  return {
    title: tidy(pick('og:title', 'twitter:title') ?? /<title[^>]*>([^<]*)<\/title>/i.exec(head)?.[1], 160),
    description: tidy(pick('og:description', 'twitter:description', 'description'), 240),
    image,
    site: tidy(pick('og:site_name', 'application-name'), 60),
  }
}
