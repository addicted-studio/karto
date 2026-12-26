import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import type { PocketItemView, PocketResult, PocketView } from '../../../shared/pocket'

const NOTE_DRAG_TYPE = 'application/x-karto-path'

/** Links in a drop from a browser: the address and, when the drag carries it, the link's own text. */
function droppedLinks(data: DataTransfer): Array<{ url: string; title: string }> {
  const urls = data.getData('text/uri-list').split(/\r?\n/).map((line) => line.trim()).filter((line) => /^https?:\/\//i.test(line))
  const plain = data.getData('text/plain').trim()
  if (urls.length === 0 && /^https?:\/\/\S+$/i.test(plain)) urls.push(plain)
  if (urls.length === 0) return []
  let title = ''
  const html = data.getData('text/html')
  if (urls.length === 1 && html) {
    try {
      const anchor = new DOMParser().parseFromString(html, 'text/html').querySelector('a')
      title = (anchor?.textContent ?? '').replace(/\s+/g, ' ').trim()
    } catch {
      title = ''
    }
  }
  return urls.map((url) => ({ url, title }))
}

/** A captured note is named by its moment first; on a tile the words matter, so the moment is left to the tooltip. */
function tileLabel(item: PocketItemView): string {
  if (!item.note) return item.name
  const words = item.name.replace(/^\d{4}-\d{2}-\d{2} \d{2}-\d{2} /, '')
  return words.length > 3 ? words : item.name
}

/** Where a drop at this point lands among the tiles: before which one, null for last, undefined off the tiles. */
function dropPlace(event: DragEvent<HTMLElement>, items: PocketItemView[]): { id: string; side: 'before' | 'after'; beforeId: string | null } | undefined {
  const tile = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-item-id]')
  const id = tile?.dataset.itemId
  if (!tile || !id) return undefined
  const box = tile.getBoundingClientRect()
  const side = event.clientX < box.left + box.width / 2 ? 'before' : 'after'
  const at = items.findIndex((item) => item.id === id)
  return { id, side, beforeId: side === 'before' ? id : (items[at + 1]?.id ?? null) }
}

/**
 * Pockets beside the chat: files as icons, the way the desktop shows them. Click one and ⌘C puts the file
 * itself on the clipboard, so ⌘V in a chat attaches it; or drag it straight out of the window. Drop files
 * from Finder, notes from the sidebar or a link from a browser to add them, onto a tile to place them there;
 * a tile dropped on another moves. Double-click opens; ⌫ takes it out of the pocket.
 */
export function PocketPanel(props: { vaultPath: string | null; onOpenNote: (relativePath: string) => void }) {
  const [result, setResult] = useState<PocketResult | null>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ id: string; text: string } | null>(null)
  const [over, setOver] = useState(false)
  const [dropAt, setDropAt] = useState<{ id: string; side: 'before' | 'after' } | null>(null)
  const [naming, setNaming] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  /** The pocket whose menu is open, and where in the panel it was asked for. */
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const panel = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = (event: MouseEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-testid="pocket-menu"]')) setMenu(null)
    }
    const key = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', key)
    }
  }, [menu])
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const apply = useCallback((next: PocketResult | undefined | null) => {
    if (!next) return
    setResult(next)
    setCurrent((id) => (id && next.pockets.some((pocket) => pocket.id === id) ? id : (next.pockets[0]?.id ?? null)))
  }, [])
  // The list is read when the panel appears, again when a folder opens or changes, and whenever a pocket
  // was written (the main process says so through runsChanged, as it does for every change beside the chat).
  useEffect(() => {
    const refresh = (): void => void window.flow?.pocketList().then(apply)
    refresh()
    const offSession = window.flow?.onSessionChanged?.(refresh) ?? (() => undefined)
    const offVault = window.flow?.onVaultChanged?.((event) => {
      if (event.relativePaths.length === 0 || event.relativePaths.some((path) => path === '.karto/pocket.json' || !path.startsWith('.karto/'))) refresh()
    }) ?? (() => undefined)
    const offRuns = window.flow?.onRunsChanged?.(refresh) ?? (() => undefined)
    return () => {
      offSession()
      offVault()
      offRuns()
    }
  }, [apply, props.vaultPath])

  const pocket: PocketView | null = result?.pockets.find((entry) => entry.id === current) ?? result?.pockets[0] ?? null
  const say = (id: string, text: string): void => {
    setFlash({ id, text })
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(null), 1400)
  }

  const copy = async (item: PocketItemView): Promise<void> => {
    const done = await window.flow?.pocketCopy(item.id)
    say(item.id, done?.ok ? 'Copied' : (done?.message ?? 'Not copied'))
  }
  const open = async (item: PocketItemView): Promise<void> => {
    const done = await window.flow?.pocketOpen(item.id)
    if (done?.note) props.onOpenNote(done.note)
    else if (done && !done.ok) say(item.id, done.message ?? 'Could not open')
  }
  const remove = async (item: PocketItemView): Promise<void> => {
    apply(await window.flow?.pocketRemove(item.id))
    if (selected === item.id) setSelected(null)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // Typing in the name field is the field's own business.
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    const item = pocket?.items.find((entry) => entry.id === selected)
    if (!item) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void copy(item)
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      void remove(item)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      void open(item)
    } else if (event.key === 'Escape') {
      setSelected(null)
    }
  }

  const onDrop = async (event: DragEvent<HTMLElement>): Promise<void> => {
    event.preventDefault()
    setOver(false)
    setDropAt(null)
    if (!pocket) return
    const place = dropPlace(event, pocket.items)
    const paths: string[] = []
    const note = event.dataTransfer.getData(NOTE_DRAG_TYPE)
    if (note) paths.push(note)
    for (const file of Array.from(event.dataTransfer.files)) {
      const path = window.flow?.filePath(file)
      if (path) paths.push(path)
    }
    // A tile dragged within the window arrives as its own file, so the same call that adds also moves.
    const links = paths.length === 0 ? droppedLinks(event.dataTransfer) : []
    if (paths.length > 0 || links.length > 0) apply(await window.flow?.pocketAdd({ pocketId: pocket.id, paths, links, ...(place ? { beforeId: place.beforeId } : {}) }))
  }

  const submitName = async (): Promise<void> => {
    const clean = name.trim()
    if (clean.length > 0) {
      if (renaming && pocket) apply(await window.flow?.pocketRename({ pocketId: pocket.id, name: clean }))
      else {
        const next = await window.flow?.pocketCreate(clean)
        apply(next)
        const made = next?.pockets.find((entry) => entry.name === clean)
        if (made) setCurrent(made.id)
      }
    }
    setNaming(false)
    setRenaming(false)
    setName('')
  }

  if (!result) return null
  const menuPocket = menu ? result.pockets.find((entry) => entry.id === menu.id) ?? null : null
  return (
    <section className="pocket" data-testid="pocket" onKeyDown={onKeyDown} ref={panel}>
      <div className="pocket-head">
        <h2 className="activity-title">Pocket</h2>
        <div className="pocket-tabs" role="tablist">
          {result.pockets.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              className="pocket-tab"
              data-testid="pocket-tab"
              aria-selected={entry.id === pocket?.id}
              onClick={() => {
                setCurrent(entry.id)
                setSelected(null)
              }}
              onDoubleClick={() => {
                setRenaming(true)
                setNaming(true)
                setName(entry.name)
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                setCurrent(entry.id)
                setSelected(null)
                const box = panel.current?.getBoundingClientRect()
                setMenu({ id: entry.id, x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) })
              }}
            >
              {entry.name}
              {entry.agents ? null : <span className="pocket-tab-mark" title="Hidden from agents"> 🔒</span>}
            </button>
          ))}
          <button type="button" className="pocket-tab pocket-tab-add" data-testid="pocket-new" title="New pocket" aria-label="New pocket" onClick={() => { setRenaming(false); setNaming(true); setName('') }}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M6 1.8v8.4M1.8 6h8.4" /></svg>
          </button>
        </div>
      </div>
      {naming ? (
        <form
          className="pocket-name"
          onSubmit={(event) => {
            event.preventDefault()
            void submitName()
          }}
        >
          <input autoFocus className="text-input" data-testid="pocket-name" value={name} placeholder={renaming ? 'Rename pocket' : 'New pocket'} onChange={(event) => setName(event.target.value)} onBlur={() => void submitName()} onKeyDown={(event) => { if (event.key === 'Escape') { setNaming(false); setRenaming(false) } }} />
        </form>
      ) : null}
      <div
        className="pocket-grid"
        data-testid="pocket-grid"
        data-over={over ? 'true' : undefined}
        onDragOver={(event) => {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          if (!over) setOver(true)
          const place = pocket ? dropPlace(event, pocket.items) : undefined
          if (place?.id !== dropAt?.id || place?.side !== dropAt?.side) setDropAt(place ? { id: place.id, side: place.side } : null)
        }}
        onDragLeave={() => {
          setOver(false)
          setDropAt(null)
        }}
        onDrop={(event) => void onDrop(event)}
        onClick={(event) => {
          // A click on the zone itself, not on a file in it, asks which files to add.
          if (event.target === event.currentTarget && pocket) void window.flow?.pocketPick(pocket.id).then(apply)
        }}
      >
        {pocket?.items.map((item) => (
          <button
            key={item.id}
            type="button"
            className="pocket-tile"
            data-testid="pocket-item"
            data-name={item.name}
            data-item-id={item.id}
            data-drop={dropAt?.id === item.id ? dropAt.side : undefined}
            aria-pressed={selected === item.id}
            data-missing={item.exists ? undefined : 'true'}
            title={item.absolutePath}
            draggable
            onClick={() => setSelected(item.id)}
            onDoubleClick={() => void open(item)}
            onDragStart={(event) => {
              // The drag leaves the window as a real file; the browser's own drag would carry nothing useful.
              event.preventDefault()
              setSelected(item.id)
              window.flow?.pocketDrag(item.id)
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              setSelected(item.id)
              void window.flow?.pocketReveal(item.id)
            }}
          >
            <span className="pocket-icon">
              {item.icon ? <img src={item.icon} alt="" draggable={false} /> : <span className="pocket-icon-blank">{item.folder ? '📁' : '📄'}</span>}
            </span>
            <span className="pocket-label">{tileLabel(item)}</span>
            {flash?.id === item.id ? <span className="pocket-flash" data-testid="pocket-flash">{flash.text}</span> : null}
          </button>
        ))}
        {pocket && pocket.items.length === 0 ? (
          <button type="button" className="pocket-empty" data-testid="pocket-add" onClick={() => void window.flow?.pocketPick(pocket.id).then(apply)}>Drop files here or click to add</button>
        ) : null}
      </div>
      {menu && menuPocket ? (
        <div role="menu" className="menu-popover pocket-menu" data-testid="pocket-menu" style={{ left: Math.max(0, Math.min(menu.x, (panel.current?.clientWidth ?? 240) - 190)), top: menu.y + 6 }}>
          <button type="button" role="menuitem" className="menu-item" data-testid="pocket-rename" onClick={() => { setMenu(null); setRenaming(true); setNaming(true); setName(menuPocket.name) }}>Rename</button>
          <button type="button" role="menuitem" className="menu-item" data-testid="pocket-agents" title="Agents connected to Karto read a pocket through pocket_list and pocket_read" onClick={() => { setMenu(null); void window.flow?.pocketAgents({ pocketId: menuPocket.id, agents: !menuPocket.agents }).then(apply) }}>{menuPocket.agents ? 'Hide from agents' : 'Show to agents'}</button>
          {result.pockets.length > 1 ? (
            <button type="button" role="menuitem" className="menu-item menu-item-danger" data-testid="pocket-delete" onClick={() => { setMenu(null); void window.flow?.pocketDelete(menuPocket.id).then(apply) }}>Remove pocket</button>
          ) : null}
        </div>
      ) : null}
      {pocket && !pocket.agents ? <p className="machine-line muted" data-testid="pocket-private">Agents do not see this pocket</p> : null}
      {result.message ? <p className="machine-line muted" data-testid="pocket-message">{result.message}</p> : null}
    </section>
  )
}
