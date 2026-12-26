import { mediaKind, imageEmbedPath } from '../../../shared/images'
import { MediaView } from '../editor/rich'

/** Pictures, sounds and films are shown on their cards; other files by name. */
export function inlineAsset(file: string | undefined): boolean {
  if (!file) return false
  const kind = mediaKind(file)
  return kind === 'audio' || kind === 'video' || imageEmbedPath(file) !== null
}

export function fileKind(file: string | undefined): string {
  const name = file?.toLowerCase() ?? ''
  if (name.endsWith('.canvas')) return '🧠 Canvas'
  if (name.endsWith('.base')) return '🗂 Base'
  if (/\.[a-z0-9]{1,5}$/.test(name) && !name.endsWith('.md')) return '📎 File'
  return '📄 Note'
}

export function CanvasMedia(props: { file: string }) {
  return <div className="canvas-media"><MediaView raw={props.file} notePath="" /></div>
}
