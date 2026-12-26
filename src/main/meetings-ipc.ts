import { join } from 'node:path'
import { ipcMain, shell } from 'electron'
import { createTask } from '../domain/workspace'
import { IPC } from '../shared/ipc'
import type { MeetingsSnapshot } from '../shared/meetings'
import { acknowledgeRename, addLink, dismissSuggestion, loadSources, meetingsSnapshot, removeLink, setItemProject } from '../sources/meetings'
import { itemText } from '../sources/scan'
import { readLocalSettings } from '../storage/settings'

export function registerMeetingsIpc(settingsDirectory: string, notify: () => void): void {
  const vault = (): string | null => {
    const read = readLocalSettings(settingsDirectory)
    return read.readable ? read.settings.vaultPath : null
  }
  const empty: MeetingsSnapshot = { sources: [], meetings: [], suggestions: [], links: [], renames: [] }

  ipcMain.handle(IPC.acknowledgeSourceRename, (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.sourceId !== 'string' || typeof input.from !== 'string') return { ok: false, message: 'That could not be read' }
    const result = acknowledgeRename(root, settingsDirectory, { sourceId: input.sourceId, from: input.from, keep: input.keep === true })
    notify()
    return result
  })

  ipcMain.handle(IPC.meetingsSnapshot, () => {
    const root = vault()
    return root ? meetingsSnapshot(root, settingsDirectory) : empty
  })

  ipcMain.handle(IPC.linkSource, (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.sourceId !== 'string' || typeof input.flowProjectId !== 'string') return { ok: false, message: 'That could not be read' }
    const result = addLink(root, settingsDirectory, { sourceId: input.sourceId, project: text(input.project), company: text(input.company), flowProjectId: input.flowProjectId })
    notify()
    return result
  })

  ipcMain.handle(IPC.unlinkSource, (_event, linkId: unknown) => {
    const root = vault()
    if (!root || typeof linkId !== 'string') return { ok: false, message: 'That could not be read' }
    const result = removeLink(root, settingsDirectory, linkId)
    notify()
    return result
  })

  ipcMain.handle(IPC.dismissSourceSuggestion, (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.sourceId !== 'string' || typeof input.flowProjectId !== 'string') return { ok: false, message: 'That could not be read' }
    const result = dismissSuggestion(root, settingsDirectory, { sourceId: input.sourceId, project: text(input.project), company: text(input.company), flowProjectId: input.flowProjectId })
    notify()
    return result
  })

  ipcMain.handle(IPC.setMeetingProject, (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.sourceId !== 'string' || typeof input.meetingId !== 'string') return { ok: false, message: 'That could not be read' }
    const result = setItemProject(root, settingsDirectory, { sourceId: input.sourceId, itemId: input.meetingId, flowProjectId: text(input.flowProjectId) })
    notify()
    return result
  })

  ipcMain.handle(IPC.readMeeting, (_event, sourceId: unknown, meetingId: unknown) => {
    const root = vault()
    if (!root || typeof sourceId !== 'string' || typeof meetingId !== 'string') return null
    const { sources } = loadSources(root, settingsDirectory)
    const source = sources.find((item) => item.id === sourceId)
    const item = source?.items.find((entry) => entry.id === meetingId)
    if (!source || !item) return null
    return { text: itemText(root, item, source.manifest) }
  })

  // Opens the meeting in its app when the source gives a link, else shows its folder in Finder.
  ipcMain.handle(IPC.openMeeting, async (_event, sourceId: unknown, meetingId: unknown) => {
    const root = vault()
    if (!root || typeof sourceId !== 'string' || typeof meetingId !== 'string') return { ok: false, message: 'That could not be read' }
    const snapshot = meetingsSnapshot(root, settingsDirectory)
    const meeting = snapshot.meetings.find((item) => item.sourceId === sourceId && item.id === meetingId)
    if (!meeting) return { ok: false, message: 'That meeting is not in this vault any more' }
    if (meeting.openUrl) {
      await shell.openExternal(meeting.openUrl)
      return { ok: true, message: null }
    }
    shell.showItemInFolder(join(root, meeting.path))
    return { ok: true, message: null }
  })

  ipcMain.handle(IPC.createTaskFromMeeting, (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.sourceId !== 'string' || typeof input.meetingId !== 'string' || typeof input.title !== 'string') {
      return { ok: false, code: 'invalid', message: 'That could not be read', workspace: null }
    }
    const snapshot = meetingsSnapshot(root, settingsDirectory)
    const meeting = snapshot.meetings.find((item) => item.sourceId === input.sourceId && item.id === input.meetingId)
    if (!meeting) return { ok: false, code: 'missing_meeting', message: 'That meeting is not in this vault any more', workspace: null }
    const result = createTask({ vaultRoot: root, supportDirectory: settingsDirectory, actor: 'Me' }, {
      title: input.title,
      body: typeof input.body === 'string' ? input.body : `From the meeting “${meeting.title}”${meeting.date ? ` (${meeting.date.slice(0, 10)})` : ''}`,
      area: 'work',
      projectId: meeting.flowProjectId,
      status: 'backlog',
      priority: 'p2',
      dueDate: null,
      inbox: meeting.flowProjectId === null,
      sources: [{ kind: 'meeting', sourceId: meeting.sourceId, itemId: meeting.id, title: meeting.title }],
    })
    notify()
    return result
  })
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
