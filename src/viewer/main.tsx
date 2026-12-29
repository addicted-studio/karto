import { StrictMode, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { headingLine } from '../domain/wiki-link'
import { displayValue, pieceOf, toneOf } from '../domain/bases'
import { BaseScreen } from '../renderer/src/bases/BaseScreen'
import { MarkdownPreview } from '../renderer/src/editor/preview'
import { NoteIcon } from '../renderer/src/shell/icons'
import { ReadOnly } from '../renderer/src/shell/read-only'
import { setImageSource } from '../shared/images'
import type { SharedPage } from '../share/bundle'
import { SharedStore, type Problem } from './store'
import '@fontsource-variable/golos-text'
import '@fontsource-variable/piazzolla/opsz.css'
import '@fontsource-variable/piazzolla/opsz-italic.css'
import '../renderer/src/styles.css'
import './viewer.css'

const CHECK_MS = 60_000
const PROBLEMS: Record<Problem, { title: string; text: string }> = {
  off: { title: 'This link does not work', text: 'The page is no longer shared, or the address is wrong. Ask whoever sent it for a new link' },
  key: { title: 'The link is not complete', text: 'Part of the address after # is missing. Copy the whole link and open it again' },
  offline: { title: 'The page could not be loaded', text: 'Check your connection and reload the page' },
}

/** The address holds the key, then the open page: `#key` or `#key/plan/One.md`. */
function readAddress(): { key: string; path: string | null } {
  const text = location.hash.slice(1)
  const slash = text.indexOf('/')
  if (slash < 0) return { key: text, path: null }
  try {
    return { key: text.slice(0, slash), path: decodeURIComponent(text.slice(slash + 1)) }
  } catch {
    return { key: text.slice(0, slash), path: null }
  }
}

function Viewer() {
  const [address, setAddress] = useState(readAddress)
  const [heading, setHeading] = useState<string | null>(null)
  const store = useMemo(() => SharedStore.from(location.pathname, address.key), [address.key])
  const [problem, setProblem] = useState<Problem | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const move = (): void => {
      setHeading(null)
      setAddress(readAddress())
    }
    window.addEventListener('popstate', move)
    window.addEventListener('hashchange', move)
    return () => {
      window.removeEventListener('popstate', move)
      window.removeEventListener('hashchange', move)
    }
  }, [])
  useEffect(() => {
    if (!store) {
      setProblem('key')
      return
    }
    setProblem(null)
    window.flow = store.bridge()
    setImageSource(store.cover)
    const stop = store.subscribe(() => setTick((value) => value + 1))
    const check = (): void => {
      if (document.hidden && store.bundle) return
      void store.load().then(() => setProblem(null)).catch((found: unknown) => {
        // A page already open stays while the connection is away, and goes when the link is turned off.
        const what: Problem = found === 'off' || found === 'key' ? found : 'offline'
        if (what !== 'offline' || !store.bundle) setProblem(what)
      })
    }
    check()
    const timer = window.setInterval(check, CHECK_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      stop()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [store])

  const bundle = store?.bundle ?? null
  const path = address.path ?? bundle?.root ?? ''
  const page = store?.page(path) ?? null
  const base = store?.base(path) ?? null
  const title = page?.title ?? base?.title ?? bundle?.title ?? 'Karto'
  useEffect(() => {
    document.title = problem ? 'Karto' : title
  }, [title, problem])

  if (problem) return <main className="shared shared-message"><h1>{PROBLEMS[problem].title}</h1><p>{PROBLEMS[problem].text}</p></main>
  if (!store || !bundle) return <main className="shared shared-message"><p className="muted">Loading…</p></main>
  const go = (next: string, at: string | null = null): void => {
    setHeading(at)
    if (next === path) return
    const root = next === bundle.root
    history.pushState(null, '', `#${address.key}${root ? '' : `/${encodeURIComponent(next)}`}`)
    setAddress({ key: address.key, path: root ? null : next })
    if (!at) window.scrollTo(0, 0)
  }
  const openLink = (target: string, from: string): void => {
    const found = store.resolve(target, from)
    if (!found.relativePath) return
    if (!bundle.files[found.relativePath]) return go(found.relativePath, found.heading)
    // The window is asked for in the click itself; the file comes into it a moment later.
    const view = window.open('', '_blank')
    void store.url(found.relativePath).then((url) => {
      if (url && view) view.location.href = url
      else view?.close()
    })
  }
  const trail = trailTo(path, bundle.root, bundle.pages, (name) => store.base(name)?.title ?? store.page(name)?.title ?? name)
  return (
    <main className={`shared ${base ? 'shared-wide' : ''}`}>
      {trail.length > 0 ? (
        <nav className="page-crumbs" aria-label="Path">
          {trail.map((item) => <span key={item.path} className="page-crumb"><button type="button" onClick={() => go(item.path)}>{item.title}</button><span className="sep" aria-hidden="true">/</span></span>)}
          <span className="page-crumb shared-here">{title}</span>
        </nav>
      ) : null}
      {base ? <BaseScreen key={path} relativePath={path} tick={tick} onOpenNote={(next) => { if (store.page(next)) go(next) }} onOpenLink={openLink} />
        : page ? <Page key={path} page={page} heading={heading} titleOf={(name) => store.page(name)?.title ?? name} onOpen={go} onOpenLink={(target) => openLink(target, path)} />
          : <><h1>This page is not here any more</h1><p className="shared-back"><button type="button" className="button-secondary" onClick={() => go(bundle.root)}>Open {bundle.title}</button></p></>}
    </main>
  )
}

/** The way from the shared page down to the one before this. A base has every page it shows right under it. */
function trailTo(path: string, root: string, pages: readonly SharedPage[], titleOf: (path: string) => string): Array<{ path: string; title: string }> {
  const up: string[] = []
  let at = path
  while (at !== root) {
    const parent = pages.find((page) => page.children.includes(at))?.path ?? root
    if (up.includes(parent)) break
    up.unshift(parent)
    at = parent
  }
  return up.map((item) => ({ path: item, title: titleOf(item) }))
}

function Page(props: { page: SharedPage; heading: string | null; titleOf: (path: string) => string; onOpen: (path: string) => void; onOpenLink: (target: string) => void }) {
  const { page, heading } = props
  useEffect(() => {
    if (!heading || heading.startsWith('^') || headingLine(page.text, heading) === null) return
    const wanted = heading.split('#').pop()!.trim().toLowerCase()
    const found = [...document.querySelectorAll('.shared .note-page :is(h1,h2,h3,h4,h5,h6)')].find((item) => item.textContent?.trim().toLowerCase() === wanted)
    found?.scrollIntoView({ block: 'start' })
  }, [heading, page])
  const shown = Object.entries(page.properties).filter(([, value]) => displayValue(value).length > 0)
  return (
    <article className="shared-page">
      <h1 className="note-title-static">{page.title}</h1>
      {shown.length > 0 ? (
        <dl className="shared-properties">
          {shown.map(([name, value]) => <div key={name}><dt>{name}</dt><dd><Value value={value} onOpenLink={props.onOpenLink} /></dd></div>)}
        </dl>
      ) : null}
      {page.text.trim().length > 0 ? <MarkdownPreview text={page.text} notePath={page.path} onOpenLink={props.onOpenLink} /> : page.children.length === 0 ? <p className="muted">This page is empty</p> : null}
      {page.children.length > 0 ? (
        <section className="page-kids">
          <h2>Pages inside</h2>
          {page.children.map((child) => <button key={child} type="button" className="page-kid" onClick={() => props.onOpen(child)}><NoteIcon /><span>{props.titleOf(child)}</span></button>)}
        </section>
      ) : null}
    </article>
  )
}

function Value(props: { value: unknown; onOpenLink: (target: string) => void }): ReactNode {
  if (Array.isArray(props.value)) {
    return <span className="base-chips">{props.value.map((item, index) => {
      const piece = pieceOf(item)
      return piece.kind === 'text' ? <span key={index} className="base-chip" data-tone={toneOf(piece.text)}>{piece.text}</span> : <Value key={index} value={item} onOpenLink={props.onOpenLink} />
    })}</span>
  }
  if (typeof props.value === 'boolean') return props.value ? 'Yes' : 'No'
  const piece = pieceOf(props.value)
  if (piece.kind === 'link') {
    return piece.external && /^https?:/i.test(piece.target)
      ? <a href={piece.target} target="_blank" rel="noopener noreferrer">{piece.text}</a>
      : <button type="button" className="base-open base-link" onClick={() => props.onOpenLink(piece.target)}>{piece.text}</button>
  }
  return displayValue(props.value)
}

const dark = window.matchMedia('(prefers-color-scheme: dark)')
const paint = (): void => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light' }
paint()
dark.addEventListener('change', paint)

createRoot(document.getElementById('root')!).render(<StrictMode><ReadOnly value={true}><Viewer /></ReadOnly></StrictMode>)
