import { entryLabel } from '../../../shared/note-label'
import { selectionPath, type Selection } from '../../../shared/selection'
import { projectBoardId } from '../../../shared/tasks'
import type { WorkspaceSnapshot } from '../../../shared/workspace'

const NAMES: Partial<Record<Selection['kind'], string>> = {
  home: 'Home', today: 'Home', inbox: 'Inbox', reviews: 'Review', agents: 'Agents', meetings: 'Meetings', settings: 'Settings', graph: 'Universe',
}

/** What a screen is called on its tab. */
export function selectionLabel(selection: Selection, workspace: WorkspaceSnapshot | null): string {
  if (selection.kind === 'board') {
    const project = workspace?.projects.find((item) => projectBoardId(item.id) === selection.boardId)
    return project?.name ?? workspace?.boards.find((item) => item.id === selection.boardId)?.name ?? 'Tasks'
  }
  if (selection.kind === 'task') return workspace?.tasks.find((item) => item.id === selection.taskId)?.title || 'Task'
  if (selection.kind === 'helper') return workspace?.helpers.find((item) => item.id === selection.helperId)?.name ?? 'Agent'
  if (selection.kind === 'shared') return selection.title
  const path = selectionPath(selection)
  if (path === null) return NAMES[selection.kind] ?? 'Karto'
  const name = path.split('/').pop() ?? path
  return entryLabel(name, selection.kind === 'folder' ? 'directory' : selection.kind === 'note' ? 'note' : 'file').normalize('NFC') || 'Karto'
}

/** What the last opened are remembered by; null for a screen that is not worth it. */
export function recentKey(selection: Selection): string | null {
  switch (selection.kind) {
    case 'note': case 'canvas': case 'base': case 'pdf': return selection.relativePath
    case 'task': return `task:${selection.taskId}`
    case 'board': return selection.boardId.startsWith('project:') ? selection.boardId : null
    default: return null
  }
}
