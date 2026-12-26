/**
 * Asks the linked site what the link is, for the cards in notes: one request for the page (or the site's own
 * answer about it), one for the picture, both bounded in time and size, with no cookies. The answer is kept
 * beside the settings for a month, so a note asks once and reads the same offline.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ago, fetchable, githubTarget, kindOf, oembedEndpoint, readPageMeta, shortCount, siteName, youtubeId, type GitHubTarget, type LinkPreview } from '../domain/link-preview'

const KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** A site that did not answer is asked again sooner. */
const RETRY_MS = 60 * 60 * 1000
const PAGE_BYTES = 600_000
const IMAGE_BYTES = 700_000
const TIMEOUT_MS = 7_000
const AGENT = 'Mozilla/5.0 (compatible; FlowLinkPreview/1.0)'

const inFlight = new Map<string, Promise<LinkPreview | null>>()

export interface LinkPreviewOptions {
  cacheDirectory: string
  fetch?: typeof fetch
  now?: () => number
}

export function linkPreview(options: LinkPreviewOptions, rawUrl: string): Promise<LinkPreview | null> {
  const url = fetchable(rawUrl)
  if (!url) return Promise.resolve(null)
  const key = createHash('sha256').update(url.toString()).digest('hex')
  const file = join(options.cacheDirectory, `${key}.json`)
  const now = (options.now ?? Date.now)()
  if (existsSync(file)) {
    try {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as { preview: LinkPreview | null; keepMs?: number; at?: number }
      const age = now - (kept.at ?? statSync(file).mtimeMs)
      if (age < (kept.preview ? kept.keepMs ?? KEEP_MS : RETRY_MS)) return Promise.resolve(kept.preview)
    } catch {
      // An unreadable answer is asked for again.
    }
  }
  const running = inFlight.get(key)
  if (running) return running
  const http = options.fetch ?? fetch
  const github = githubTarget(url)
  const work = (github ? askGitHub(http, url, github, now).catch(() => null) : Promise.resolve(null)).then((known) => known ?? ask(http, url).then((preview) => (preview ? { preview, keepMs: KEEP_MS } : null))).catch(() => null).then((answer) => {
    const preview = answer?.preview ?? null
    try {
      mkdirSync(options.cacheDirectory, { recursive: true })
      writeFileSync(file, JSON.stringify({ preview, keepMs: answer?.keepMs, at: now }))
    } catch {
      // Not kept; it will be asked again.
    }
    inFlight.delete(key)
    return preview
  })
  inFlight.set(key, work)
  return work
}

async function ask(http: typeof fetch, url: URL): Promise<LinkPreview | null> {
  const kind = kindOf(url)
  let title: string | null = null
  let description: string | null = null
  let site: string | null = null
  let imageUrl: string | null = null
  const endpoint = oembedEndpoint(url)
  if (endpoint) {
    const answer = await getText(http, endpoint, 100_000)
    if (answer) {
      try {
        const data = JSON.parse(answer.text) as Record<string, unknown>
        title = typeof data.title === 'string' ? data.title.slice(0, 160) : null
        description = typeof data.author_name === 'string' ? data.author_name.slice(0, 120) : null
        site = typeof data.provider_name === 'string' ? data.provider_name.slice(0, 60) : null
        imageUrl = typeof data.thumbnail_url === 'string' ? data.thumbnail_url : null
      } catch {
        // Not JSON: fall back to the page.
      }
    }
  }
  if (!title) {
    const page = await getText(http, url.toString(), PAGE_BYTES)
    if (page) {
      const meta = readPageMeta(page.text, page.final)
      title = meta.title
      description = description ?? meta.description
      site = site ?? meta.site
      imageUrl = imageUrl ?? meta.image
    }
  }
  const video = youtubeId(url)
  if (video) imageUrl = imageUrl ?? `https://i.ytimg.com/vi/${video}/hqdefault.jpg`
  if (!title) return null
  return { url: url.toString(), kind, site: site ?? siteName(url), title, description, image: imageUrl ? await getImage(http, imageUrl) : null }
}

/** Something that changes is asked again soon; something settled is kept like any other page. */
const OPEN_MS = 15 * 60 * 1000
const REPO_MS = 6 * 60 * 60 * 1000

async function githubJson(http: typeof fetch, path: string): Promise<Record<string, unknown> | null> {
  const answer = await getText(http, `https://api.github.com${path}`, 400_000, 'application/vnd.github+json')
  if (!answer) return null
  try {
    const data = JSON.parse(answer.text) as unknown
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * A repository, an issue or a pull request, asked of GitHub's public API without signing in: what it is called
 * and where it stands. Null when GitHub does not answer (a private repository, or too many questions this
 * hour); the page itself is asked then, like any other link.
 */
async function askGitHub(http: typeof fetch, url: URL, target: GitHubTarget, now: number): Promise<{ preview: LinkPreview; keepMs: number } | null> {
  const base = `/repos/${target.owner}/${target.repo}`
  const picture = (path: string): Promise<string | null> => getImage(http, `https://opengraph.githubassets.com/1/${path}`)
  if (target.kind === 'repo') {
    const repo = await githubJson(http, base)
    if (!repo || typeof repo.full_name !== 'string') return null
    const details: string[] = []
    if (typeof repo.stargazers_count === 'number') details.push(`★ ${shortCount(repo.stargazers_count)}`)
    if (typeof repo.language === 'string') details.push(repo.language)
    if (typeof repo.pushed_at === 'string' && ago(repo.pushed_at, now)) details.push(`updated ${ago(repo.pushed_at, now)}`)
    return {
      keepMs: REPO_MS,
      preview: { url: url.toString(), kind: 'code', site: 'GitHub', title: repo.full_name, description: typeof repo.description === 'string' ? repo.description.slice(0, 240) : null, image: await picture(`${target.owner}/${target.repo}`), state: repo.archived === true ? { label: 'Archived', tone: 'neutral' } : null, details },
    }
  }
  const issue = await githubJson(http, `${base}/issues/${target.number}`)
  if (!issue || typeof issue.title !== 'string') return null
  const isPull = typeof issue.pull_request === 'object' && issue.pull_request !== null
  const author = typeof issue.user === 'object' && issue.user !== null && typeof (issue.user as Record<string, unknown>).login === 'string' ? String((issue.user as Record<string, unknown>).login) : null
  const details = [`${target.owner}/${target.repo} #${target.number}`]
  if (author) details.push(`by ${author}`)
  let state: LinkPreview['state'] = issue.state === 'open' ? { label: 'Open', tone: 'ok' } : { label: issue.state_reason === 'not_planned' ? 'Closed as not planned' : 'Closed', tone: isPull ? 'danger' : 'info' }
  let settled = issue.state !== 'open'
  if (isPull) {
    const pull = await githubJson(http, `${base}/pulls/${target.number}`)
    if (pull) {
      if (pull.merged === true) state = { label: 'Merged', tone: 'info' }
      else if (pull.state === 'open' && pull.draft === true) state = { label: 'Draft', tone: 'neutral' }
      const sha = typeof pull.head === 'object' && pull.head !== null ? (pull.head as Record<string, unknown>).sha : null
      if (pull.state === 'open' && typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha)) {
        const checks = await githubJson(http, `${base}/commits/${sha}/check-runs?per_page=100`)
        const runs = Array.isArray(checks?.check_runs) ? checks.check_runs as Array<Record<string, unknown>> : []
        if (runs.length > 0) {
          const failed = runs.filter((run) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(String(run.conclusion))).length
          const running = runs.filter((run) => run.status !== 'completed').length
          details.push(failed > 0 ? `${failed} of ${runs.length} checks failed` : running > 0 ? `${running} of ${runs.length} checks running` : `${runs.length} checks passed`)
          if (failed > 0 && state?.label === 'Open') state = { label: 'Open · checks failed', tone: 'danger' }
        }
      }
      settled = pull.state !== 'open'
    }
  }
  return {
    keepMs: settled ? KEEP_MS : OPEN_MS,
    preview: { url: url.toString(), kind: 'code', site: 'GitHub', title: issue.title.slice(0, 160), description: null, image: await picture(`${target.owner}/${target.repo}/${isPull ? 'pull' : 'issues'}/${target.number}`), state, details },
  }
}

/** One GET that follows redirects by hand, so every hop is an address Karto would have asked by itself. */
async function get(http: typeof fetch, address: string, accept: string): Promise<{ response: Response; final: URL } | null> {
  let current = fetchable(address)
  for (let hop = 0; hop < 5 && current; hop += 1) {
    const response = await http(current.toString(), { redirect: 'manual', credentials: 'omit', headers: { 'user-agent': AGENT, accept }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!next) return null
      try {
        current = fetchable(new URL(next, current).toString())
      } catch {
        return null
      }
      continue
    }
    return response.ok ? { response, final: current } : null
  }
  return null
}

async function readBounded(response: Response, limit: number): Promise<Buffer | null> {
  if (!response.body) return null
  const chunks: Buffer[] = []
  let size = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    chunks.push(Buffer.from(value))
    if (size >= limit) {
      await reader.cancel().catch(() => undefined)
      break
    }
  }
  return Buffer.concat(chunks)
}

async function getText(http: typeof fetch, address: string, limit: number, accept = 'text/html,application/json;q=0.9,*/*;q=0.5'): Promise<{ text: string; final: URL } | null> {
  const got = await get(http, address, accept)
  if (!got) return null
  const type = got.response.headers.get('content-type') ?? ''
  if (type && !/html|json|xml|text/i.test(type)) return null
  const bytes = await readBounded(got.response, limit)
  return bytes ? { text: bytes.toString('utf8'), final: got.final } : null
}

/** The picture as a data URL, or null when it is not a picture, too large, or does not come. */
async function getImage(http: typeof fetch, address: string): Promise<string | null> {
  try {
    const got = await get(http, address, 'image/*')
    if (!got) return null
    const type = (got.response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(type)) return null
    const bytes = await readBounded(got.response, IMAGE_BYTES + 1)
    if (!bytes || bytes.length > IMAGE_BYTES) return null
    return `data:${type};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
