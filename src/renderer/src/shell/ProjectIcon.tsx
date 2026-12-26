import { useEffect, useState } from 'react'
import type { ProjectRecord } from '../../../shared/tasks'
import { FolderIcon } from './icons'

const cache = new Map<string, string | null>()

/** A project's icon: its emoji, its image (read once per revision through the bridge), or the folder glyph. */
export function ProjectIconView(props: { project: Pick<ProjectRecord, 'id' | 'icon' | 'updatedAt'>; size?: 'nav' | 'title' }) {
  const icon = props.project.icon
  const key = icon?.kind === 'image' ? `${props.project.id}:${icon.file}:${props.project.updatedAt}` : null
  const [src, setSrc] = useState<string | null>(key ? cache.get(key) ?? null : null)
  useEffect(() => {
    if (!key || !window.flow?.projectIconSrc) return
    if (cache.has(key)) {
      setSrc(cache.get(key) ?? null)
      return
    }
    let cancelled = false
    void window.flow.projectIconSrc(props.project.id).then((result) => {
      cache.set(key, result)
      if (!cancelled) setSrc(result)
    }).catch(() => {
      if (!cancelled) setSrc(null)
    })
    return () => {
      cancelled = true
    }
  }, [key, props.project.id])
  const className = props.size === 'title' ? 'project-icon project-icon-title' : 'project-icon'
  if (icon?.kind === 'emoji') return <span className={className} data-testid="project-icon" data-kind="emoji" aria-hidden="true">{icon.value}</span>
  if (icon?.kind === 'image' && src) return <img className={className} data-testid="project-icon" data-kind="image" src={src} alt="" />
  return <FolderIcon />
}
