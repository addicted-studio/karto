import { recordAuthor, YOU } from '../domain/authors'
import { readVaultId } from '../domain/flow-store'
import { projectFiles, slugOf } from '../domain/project-files'
import { moveItem as moveItemFiles } from '../domain/move-item'
import { inOrder, readFolderOrders, renameInFolderOrders, writeFolderOrder } from '../domain/folder-order'
import { parsePlace, placed } from '../shared/place'
import { createPage as createPageFile, placePage as placePageFile, projectPageTree, projectsPages, renamePage as renamePageFile } from '../domain/page-files'
import { projectRoot } from '../domain/pages'
import { sourceOwning } from '../domain/note-save'
import { isProjectRight } from '../shared/project-rights'
import { projectRights, setProjectRight } from '../storage/project-rights'
import type { IndexEngine } from '../indexer/engine'
import { localIndexEngine } from '../indexer/engine'
import {
  dismissNoteConflicts,
  holdNoteConflict,
  listNoteVersions,
  readNoteVersionText,
  renameNote as renameNoteFile,
  restoreNoteVersion,
  saveNote,
} from '../domain/note-save'
import { errorCode, errorMessage } from '../domain/fs-error'
import { watchIndexPlan } from '../domain/watch-plan'
import {
  parseBoard,
  parseCreateBoard,
  parseDeleteProject,
  parseMoveTask,
  parseProjectName,
  parseProjectUpdate,
  parseReorder,
  parseTaskInput,
  parseTaskUpdate,
} from '../domain/workspace-input'
import {
  appendTaskTrail,
  createBoard,
  createProject,
  createTask,
  deleteBoard,
  deleteProject,
  dismissConflict,
  loadWorkspace,
  moveTask,
  placeProject,
  reorderColumn,
  updateBoard,
  updateProject,
  updateTask,
  archiveFinished,
} from '../domain/workspace'
import {
  listRecentVaultNotes,
  listVaultDirectory,
  listVaultNotePaths,
  existingVaultPaths,
  listVaultFilePaths,
  listVaultPaths,
  readVaultNote,
  resolveVaultRelative,
  searchVaultNames,
  VaultPathError,
} from '../domain/vault-tree'
import type {
  DirectoryResult,
  ItemMoveResult,
  IndexRebuildResult,
  NoteResult,
  NoteSaveInput,
  NoteVersionsResult,
  BackupStatus,
  NoteVersionTextResult,
  NoteWriteResult,
  AssetLookup,
  NoteLinkResult,
  RecentNotesResult,
  PdfInfoResult,
  PdfPartResult,
  QuickItemsResult,
  TagListResult,
  BacklinksResult,
  BaseResult,
  ImportResult,
  SearchResult,
  VaultChangeEvent,
  VaultChoiceAction,
  VaultOpenResult,
  VaultPrompt,
  VaultSession,
  ThemeChoice,
  GraphResult,
  CaptureResult,
  DailyNoteResult,
  TemplateListResult,
  CanvasResult,
  ProjectsFilesResult,
  PageCreateResult,
} from '../shared/ipc'
import type { RevisionStamp } from '../shared/tasks'
import { isFinished } from '../shared/tasks'
import { watchDirectory, type WatchedChange } from '../storage/watcher'
import { realpath } from 'node:fs/promises'
import { relative, sep } from 'node:path'
import { isSkippedDirectoryName } from '../domain/vault-ignore'
import type { MutationResult, WorkspaceResult } from '../shared/workspace'
import { resolveVaultImage } from '../domain/vault-asset'
import { newNotePath, parseWikiTarget, resolveWikiPath } from '../domain/wiki-link'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ICON_MAX_BYTES, ICON_RULES, iconFileName, iconFileProblem, iconMime, isIconFileName } from '../domain/project-icon'
import { trailStamp } from '../domain/trail'
import { BASE_LAYOUTS, parseBase } from '../domain/bases'
import { baseNotes } from '../domain/base-notes'
import { AGENT_GUIDE_NAME, agentGuideText, isNotionContentFile, notionDestination, notionLinkIndex, rewriteNotionLinks } from '../domain/onboarding'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { parse as parseYaml } from 'yaml'
import { vaultImageSrc } from '../shared/images'
import { isThemeChoice, readLocalSettings, writeOnboardingDone, writeReminders, writeTheme, writeVaultPath } from '../storage/settings'
import { captureNotePath, captureNoteText, parseCapture, todayTasks } from '../domain/capture'
import { setNoteProperty } from '../domain/properties'
import { setBaseView, type BaseViewPatch } from '../domain/base-edit'
import { contentPlanFiles, folderBase } from '../domain/content-plan'
import { splitFrontmatter } from '../domain/frontmatter-split'
import { readFileRevision } from '../domain/revision'
import { CLIENT_TEMPLATE, CLIENT_TEMPLATE_NAME, CLIENTS_BASE, CLIENTS_BASE_TEXT, CLIENTS_FOLDER } from '../domain/clients'
import { CHATGPT_FOLDER, conversationFileName, conversationNote, MEMORY_NOTE, memoryItems, memoryNote, parseConversations } from '../domain/chatgpt-import'
import { buildGraph, withProjects } from '../domain/graph'
import { createCanvasFile, ensureProjectMap, findCanvasFile, findVaultFile, readCanvasFile, saveCanvasFile } from '../domain/canvas-file'
import { markdownTarget } from '../domain/tags'
import { PdfFileError, readPdfPart, statPdf } from '../domain/pdf-file'
import { isPdfPath, pdfProblemText, type PdfProblem } from '../domain/pdf-link'
import { dayNotePath, newNoteFolder, readVaultHabits } from '../domain/obsidian-settings'
import { defaultDailyNote, renderDailyTemplate, renderTemplate, templateName } from '../domain/daily'
import { inspectVaultPath } from '../storage/vault-access'
import { gitAvailable, historyDir, historyStatus, mirror, mirrorLastAt, snapshot } from '../domain/history'
import { readBackupSettings, writeBackupSettings } from '../storage/backup-settings'
import { homedir } from 'node:os'
import { createFlowFolder, noticeForChild, noticeForChosen, noticeForStart, planVaultFolder } from '../storage/vault-resolve'

export interface VaultController {
  getSession: () => Promise<VaultSession>
  chooseVault: () => Promise<VaultOpenResult>
  startVault: () => Promise<VaultOpenResult>
  confirmVault: (action: unknown) => Promise<VaultOpenResult>
  cancelVaultPrompt: () => Promise<VaultOpenResult>
  forgetVault: () => Promise<VaultSession>
  retryVault: () => Promise<VaultSession>
  listDirectory: (relativePath: string) => Promise<DirectoryResult>
  readNote: (relativePath: string) => Promise<NoteResult>
  saveNote: (input: unknown) => Promise<NoteWriteResult>
  renameNote: (input: unknown) => Promise<NoteWriteResult>
  holdNoteConflict: (input: unknown) => Promise<NoteWriteResult>
  listVersions: (relativePath: string) => Promise<NoteVersionsResult>
  readVersion: (relativePath: string, versionId: string) => Promise<NoteVersionTextResult>
  restoreVersion: (input: unknown) => Promise<NoteWriteResult>
  dismissNoteConflicts: (relativePath: string) => Promise<NoteWriteResult>
  rebuildIndex: () => Promise<IndexRebuildResult>
  searchNames: (query: string) => Promise<SearchResult>
  quickItems: () => Promise<QuickItemsResult>
  existingPaths: (paths: unknown) => Promise<string[] | null>
  pdfInfo: (relativePath: unknown) => Promise<PdfInfoResult>
  pdfPart: (relativePath: unknown, start: unknown, end: unknown, stamp: unknown) => Promise<PdfPartResult>
  startWatching: (notify: (event: VaultChangeEvent) => void) => void
  recentNotes: () => Promise<RecentNotesResult>
  getWorkspace: () => Promise<WorkspaceResult>
  createTask: (input: unknown) => Promise<MutationResult>
  updateTask: (input: unknown) => Promise<MutationResult>
  moveTask: (input: unknown) => Promise<MutationResult>
  reorderColumn: (input: unknown) => Promise<MutationResult>
  createProject: (input: unknown) => Promise<MutationResult>
  updateProject: (input: unknown) => Promise<MutationResult>
  placeProject: (input: unknown) => Promise<MutationResult>
  deleteProject: (input: unknown) => Promise<MutationResult>
  updateBoard: (input: unknown) => Promise<MutationResult>
  createBoard: (input: unknown) => Promise<MutationResult>
  deleteBoard: (boardId: unknown) => Promise<MutationResult>
  dismissConflict: (conflictId: unknown) => Promise<MutationResult>
  finishOnboarding: () => Promise<VaultSession>
  resetOnboarding: () => Promise<VaultSession>
  setTheme: (theme: unknown) => Promise<VaultSession>
  setReminders: (input: unknown) => Promise<VaultSession>
  capture: (line: unknown, context?: unknown) => Promise<CaptureResult>
  /** For the reminders: how many tasks the day's list holds and the first few titles. */
  todaySummary: () => Promise<{ count: number; open: number; titles: string[] }>
  resolveAsset: (target: unknown, notePath: unknown) => AssetLookup
  resolveNoteLink: (target: string, notePath: string, create: boolean) => Promise<NoteLinkResult>
  chooseProjectIcon: (projectId: string) => Promise<MutationResult>
  attachTaskLink: (input: unknown) => Promise<MutationResult>
  listTags: () => Promise<TagListResult>
  readBase: (relativePath: string, source?: string) => Promise<BaseResult>
  importNotionExport: () => Promise<ImportResult>
  importChatGptExport: () => Promise<ImportResult>
  backupStatus: () => Promise<BackupStatus>
  /** A snapshot of the folder now, and the backup folder brought up to date when there is one. */
  snapshotNow: () => Promise<BackupStatus>
  /** The timed pass: a snapshot when history is on and something changed, then the mirror. Quiet. */
  snapshotTick: () => Promise<void>
  setHistoryEnabled: (enabled: unknown) => Promise<BackupStatus>
  chooseBackupFolder: () => Promise<BackupStatus>
  clearBackupFolder: () => Promise<BackupStatus>
  writeAgentGuide: () => Promise<{ ok: boolean; relativePath: string | null; absolutePath: string | null; message: string | null }>
  backlinks: (relativePath: string) => Promise<BacklinksResult>
  vaultGraph: () => Promise<GraphResult>
  setNoteProperty: (input: unknown, who?: string) => Promise<NoteWriteResult>
  setBaseView: (input: unknown) => Promise<NoteWriteResult>
  ensureClients: () => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  ensureContentPlan: (input: unknown) => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  ensureFolderBase: (input: unknown) => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  dailyNote: () => Promise<DailyNoteResult>
  dailyPath: () => Promise<string | null>
  readCanvas: (relativePath: unknown) => Promise<CanvasResult>
  saveCanvas: (input: unknown) => Promise<CanvasResult>
  createCanvas: (input: unknown) => Promise<CanvasResult>
  resolveCanvasLink: (target: unknown, notePath: unknown) => Promise<{ relativePath: string | null }>
  projectMap: (projectId: unknown) => Promise<CanvasResult>
  projectsFiles: () => Promise<ProjectsFilesResult>
  setProjectRight: (projectId: unknown, right: unknown) => Promise<{ ok: boolean; message: string | null }>
  listTemplates: () => Promise<TemplateListResult>
  createNote: (input: unknown) => Promise<DailyNoteResult>
  createPage: (input: unknown) => Promise<PageCreateResult>
  placePage: (input: unknown) => Promise<{ ok: boolean; message: string | null }>
  placeEntry: (input: unknown) => Promise<DirectoryResult>
  moveItem: (input: unknown) => Promise<ItemMoveResult>
  renamePage: (input: unknown) => Promise<NoteWriteResult>
  projectIconSrc: (projectId: string) => Promise<string | null>
}

export function createVaultController(options: {
  settingsDirectory: string
  pickDirectory: (currentVault: string | null) => Promise<string | null>
  /** The native file dialog for a project icon; null when cancelled. */
  pickIconFile?: () => Promise<string | null>
  /** The native file dialog for a Notion export zip; null when cancelled. */
  pickZipFile?: () => Promise<string | null>
  pickBackupFolder?: () => Promise<string | null>
  /** Where Karto's MCP endpoint file lives, for the guide. */
  endpointFile?: string
  indexEngine?: IndexEngine
  /** Where startVault makes the Karto folder. The user's home folder unless a test says otherwise. */
  homeDirectory?: string
  onVaultLost?: () => void
}): VaultController {
  let pending: { prompt: VaultPrompt } | null = null
  const index = options.indexEngine ?? localIndexEngine(options.settingsDirectory)
  let indexQueue: Promise<void> = Promise.resolve()
  let indexedVault: string | null = null
  let watcher: { unsubscribe: () => Promise<void> } | null = null
  let watchedPath: string | null = null
  let watchNotify: ((event: VaultChangeEvent) => void) | null = null
  let watchTimer: ReturnType<typeof setTimeout> | null = null
  const watchPending = new Set<string>()

  async function openSaved(vaultPath: string, notice: string | null): Promise<VaultOpenResult> {
    writeVaultPath(options.settingsDirectory, vaultPath)
    pending = null
    indexedVault = null
    const session = await sessionFromSettings()
    if (session.state === 'ready' && session.path) {
      kickIndex(session.path)
      void refreshWatch()
    }
    return { session, prompt: null, notice, error: null }
  }

  function idle(session: VaultSession, error: string | null = null, prompt: VaultPrompt | null = null): VaultOpenResult {
    return { session, prompt, notice: null, error }
  }
  async function backupStatusFor(message: string | null): Promise<BackupStatus> {
    const settings = readBackupSettings(options.settingsDirectory)
    const session = await sessionFromSettings()
    const root = session.state === 'ready' ? session.path : null
    const status = root ? historyStatus(root) : { git: gitAvailable(), exists: false, snapshots: 0, lastAt: null, bytes: 0 }
    let lastBackupAt: number | null = null
    if (settings.folder && status.git.ok) {
      try {
        lastBackupAt = mirrorLastAt(settings.folder)
      } catch {
        lastBackupAt = null
      }
    }
    return {
      git: status.git,
      history: settings.history,
      snapshots: status.snapshots,
      lastSnapshotAt: status.lastAt,
      historyBytes: status.bytes,
      historyPath: root && status.exists ? historyDir(root) : null,
      folder: settings.folder,
      lastBackupAt,
      message,
    }
  }

  async function sessionFromSettings(): Promise<VaultSession> {
    const read = readLocalSettings(options.settingsDirectory)
    if (!read.readable) {
      return {
        state: 'none',
        path: null,
        name: null,
        message: 'Karto could not read local settings. No folder was opened',
        settingsDirectory: options.settingsDirectory,
        settingsReadable: false,
        onboardingDone: false,
        theme: 'system',
        reminders: { morning: true, afternoon: false },
      }
    }
    if (!read.settings.vaultPath) {
      return emptySession(options.settingsDirectory, read.settings.onboardingDone, read.settings.theme, { morning: read.settings.morningReminder, afternoon: read.settings.afternoonReminder })
    }
    const inspection = await inspectVaultPath(read.settings.vaultPath)
    return {
      state: inspection.state,
      path: inspection.path,
      name: inspection.name,
      message: inspection.message,
      settingsDirectory: options.settingsDirectory,
      settingsReadable: true,
      onboardingDone: onboardingVisible(read.settings.onboardingDone),
      theme: read.settings.theme,
      reminders: { morning: read.settings.morningReminder, afternoon: read.settings.afternoonReminder },
    }
  }

  async function withReady<T>(run: (vaultPath: string) => Promise<T>, failed: (code: DirectoryResult['code'], message: string) => T): Promise<T> {
    const session = await sessionFromSettings()
    if (session.state !== 'ready' || !session.path) {
      return failed('not_ready', 'Open a folder first')
    }
    try {
      return await run(session.path)
    } catch (error) {
      if (error instanceof VaultPathError) return failed('invalid_path', error.message)
      const code = errorCode(error)
      if (code === 'ENOENT') return failed('missing', 'That item is no longer in the folder')
      if (code === 'EACCES' || code === 'EPERM') return failed('denied', 'Karto does not have permission to read this item')
      return failed('error', errorMessage(error))
    }
  }

  /** A folder's entries in the order the person gave them in the sidebar, the rest as Karto sorts them. */
  async function listOrdered(vault: string, folder: string): Promise<DirectoryResult['entries']> {
    return inOrder(await listVaultDirectory(vault, folder), (entry) => entry.name, readFolderOrders(vault)(folder))
  }

  function kickIndex(vault: string): void {
    if (indexedVault === vault) return
    const run = indexQueue.then(async () => {
      if (indexedVault === vault) return
      await index.sync(vault)
      indexedVault = vault
    })
    indexQueue = run.then(() => undefined, () => undefined)
  }

  function ensureIndex(vault: string): Promise<void> {
    kickIndex(vault)
    return indexQueue
  }

  function touchIndex(vault: string, paths: readonly string[]): Promise<void> {
    const run = indexQueue.then(async () => {
      if (indexedVault !== vault) {
        await index.sync(vault)
        indexedVault = vault
        return
      }
      await index.update(vault, paths)
    })
    indexQueue = run.then(() => undefined, () => undefined)
    return indexQueue
  }

  function toVaultRelative(root: string, absolute: string): string | null {
    const rel = relative(root, absolute)
    if (!rel || rel === '' || rel.startsWith('..') || rel.startsWith(sep)) return null
    const slash = rel.split(sep).join('/')
    if (slash.split('/').some((part) => part === '.' || part === '..' || isSkippedDirectoryName(part))) return null
    if (slash.includes('.karto-tmp')) return null
    return slash
  }

  let archiveTimer: ReturnType<typeof setInterval> | null = null
  function startWatching(notify: (event: VaultChangeEvent) => void): void {
    watchNotify = notify
    void refreshWatch()
  }

  async function refreshWatch(): Promise<void> {
    if (!watchNotify) return
    const session = await sessionFromSettings()
    if (session.state !== 'ready' || !session.path) {
      await stopWatch()
      return
    }
    if (watchedPath === session.path && watcher) return
    await stopWatch()
    watchedPath = session.path
    const root = session.path
    // FSEvents reports resolved paths (/private/var/… for /var/…, the target of a symlinked vault).
    const realRoot = await realpath(root).catch(() => root)
    watcher = await watchDirectory(root, (events) => queueWatch(root, realRoot, events), (error) => {
      void onWatchError(root, error)
    })
    // Done tasks older than a week go to the Archive: a little after opening, then once an hour.
    if (archiveTimer) clearInterval(archiveTimer)
    const archive = (): void => {
      if (watchedPath !== root) return
      try { archiveFinished({ vaultRoot: root, supportDirectory: options.settingsDirectory, actor: 'Karto' }, new Date()) } catch (error) { console.error('Karto could not archive done tasks', error) }
    }
    setTimeout(archive, 5_000)
    archiveTimer = setInterval(archive, 60 * 60 * 1000)
  }

  async function onWatchError(root: string, error: Error): Promise<void> {
    if (watchedPath !== root) return
    const code = errorCode(error)
    const lost = code === 'ENOENT' || code === 'ENOTDIR' || code === 'EIO' || code === 'ENXIO' || code === 'EACCES' || code === 'EPERM'
    if (!lost) {
      try {
        const inspection = await inspectVaultPath(root)
        if (inspection.state === 'ready') return
      } catch {
        return
      }
    }
    await stopWatch()
    watchNotify?.({ relativePaths: [] })
    options.onVaultLost?.()
  }

  function queueWatch(root: string, realRoot: string, events: WatchedChange[]): void {
    for (const event of events) {
      const rel = toVaultRelative(realRoot, event.path) ?? toVaultRelative(root, event.path)
      if (rel) watchPending.add(rel)
    }
    if (watchTimer) clearTimeout(watchTimer)
    watchTimer = setTimeout(() => {
      const paths = [...watchPending]
      watchPending.clear()
      watchTimer = null
      if (paths.length === 0 || watchedPath !== root) return
      watchNotify?.({ relativePaths: paths })
      if (watchIndexPlan(paths.length) === 'sync') {
        indexedVault = null
        void kickIndex(root)
      } else {
        void touchIndex(root, paths)
      }
    }, 200)
  }

  async function stopWatch(): Promise<void> {
    watchedPath = null
    if (watchTimer) clearTimeout(watchTimer)
    watchTimer = null
    watchPending.clear()
    const current = watcher
    watcher = null
    if (current) await current.unsubscribe().catch(() => undefined)
  }

  return {
    async getSession() {
      const session = await sessionFromSettings()
      if (session.state === 'ready' && session.path) {
        kickIndex(session.path)
        void refreshWatch()
      } else {
        await stopWatch()
      }
      return session
    },
    async chooseVault() {
      const current = await sessionFromSettings()
      const picked = await options.pickDirectory(current.path)
      if (picked === null || picked.trim().length === 0) {
        pending = null
        return idle(current)
      }
      let plan
      try {
        plan = await planVaultFolder(picked)
      } catch (error) {
        pending = null
        return idle(current, error instanceof Error ? error.message : 'Karto could not use that folder')
      }
      if (plan.kind === 'use') return openSaved(plan.path, plan.notice)
      if (plan.kind === 'unavailable') {
        pending = null
        writeVaultPath(options.settingsDirectory, plan.path)
        return idle(await sessionFromSettings())
      }
      if (plan.kind === 'blocked') {
        pending = null
        return idle(current, plan.message)
      }
      pending = { prompt: plan.prompt }
      return idle(current, null, plan.prompt)
    },
    async startVault() {
      // The home folder, not Documents: iCloud may move Documents away, and macOS asks before an app reads it.
      const made = await createFlowFolder(join(options.homeDirectory ?? homedir(), 'Karto'))
      if (!made.ok) return idle(await sessionFromSettings(), made.message)
      return openSaved(made.path, noticeForStart(made.path, made.created))
    },
    async confirmVault(action: unknown) {
      const current = await sessionFromSettings()
      if (action !== 'use-chosen' && action !== 'use-child') {
        return idle(current, 'That choice is not available', pending?.prompt ?? null)
      }
      if (!pending) return idle(current, 'Choose a folder again')
      const choice = action as VaultChoiceAction
      const selected = pending.prompt.actions.find((item) => item.id === choice)
      if (!selected) return idle(current, 'That choice is not available', pending.prompt)
      if (choice === 'use-chosen') return openSaved(selected.path, noticeForChosen(selected.path))
      const created = await createFlowFolder(selected.path)
      if (!created.ok) return idle(current, created.message, pending.prompt)
      return openSaved(created.path, noticeForChild(created.path, created.created))
    },
    async cancelVaultPrompt() {
      pending = null
      return idle(await sessionFromSettings())
    },
    async forgetVault() {
      pending = null
      indexedVault = null
      writeVaultPath(options.settingsDirectory, null)
      await stopWatch()
      return sessionFromSettings()
    },
    retryVault: sessionFromSettings,
    async finishOnboarding() {
      writeOnboardingDone(options.settingsDirectory)
      return sessionFromSettings()
    },
    async resetOnboarding() {
      writeOnboardingDone(options.settingsDirectory, false)
      return sessionFromSettings()
    },
    async setReminders(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      writeReminders(options.settingsDirectory, { morning: record.morning !== false, afternoon: record.afternoon === true })
      return sessionFromSettings()
    },
    async capture(line: unknown, context?: unknown) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, kind: null, relativePath: null, taskId: null, message: 'Open a folder first' }
      const options = serviceOptions(session.path)
      const workspace = loadWorkspace(options)
      const live = workspace.projects.filter((project) => !project.archived)
      const names = { projects: live.map((project) => ({ id: project.id, name: project.name })), helpers: workspace.helpers.map((helper) => ({ id: helper.id, name: helper.name })) }
      const parsed = parseCapture(typeof line === 'string' ? line : '', names, new Date())
      if (!parsed) return { ok: false, kind: null, relativePath: null, taskId: null, message: 'Type something first' }
      if (parsed.kind === 'task') {
        const where = (context && typeof context === 'object' ? context : {}) as { projectId?: unknown; area?: unknown }
        const contextProject = typeof where.projectId === 'string' && live.some((project) => project.id === where.projectId) ? where.projectId : null
        const contextArea = where.area === 'personal' || where.area === 'work' ? where.area : null
        const projectId = parsed.projectId ?? contextProject
        const area = parsed.area ?? contextArea ?? 'work'
        // A task that already says its project goes onto that board; one that does not waits in the Inbox to be sorted.
        const inbox = projectId === null
        const result = createTask(options, { title: parsed.title, body: '', area, projectId, status: 'backlog', priority: parsed.priority, important: parsed.important, dueDate: parsed.dueDate, inbox, assigneeId: parsed.assigneeId })
        if (!result.ok) return { ok: false, kind: 'task', relativePath: null, taskId: null, message: result.message ?? 'The task could not be made' }
        const project = live.find((item) => item.id === projectId)
        const helper = workspace.helpers.find((item) => item.id === parsed.assigneeId)
        const parts = [project ? project.name : 'the Inbox', area === 'personal' ? 'Personal' : null, helper ? helper.name : null, parsed.dueDate ? `due ${parsed.dueDate}` : null].filter((part): part is string => part !== null)
        return { ok: true, kind: 'task', relativePath: null, taskId: result.createdTaskId ?? null, message: null, place: parts.join(' · ') }
      }
      const now = new Date()
      let relativePath = captureNotePath(parsed.text, now)
      try {
        const absolute = resolveVaultRelative(session.path, relativePath)
        mkdirSync(dirname(absolute), { recursive: true })
        let target = absolute
        let counter = 2
        while (existsSync(target)) {
          relativePath = captureNotePath(parsed.text, now).replace(/\.md$/, ` ${counter}.md`)
          target = resolveVaultRelative(session.path, relativePath)
          counter += 1
        }
        writeFileSync(target, captureNoteText(parsed.text, now), { flag: 'wx' })
        await touchIndex(session.path, [relativePath])
      } catch (error) {
        return { ok: false, kind: 'note', relativePath: null, taskId: null, message: errorMessage(error) }
      }
      return { ok: true, kind: 'note', relativePath, taskId: null, message: null }
    },
    async todaySummary() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { count: 0, open: 0, titles: [] }
      const items = todayTasks(loadWorkspace(serviceOptions(session.path)).tasks, new Date())
      return { count: items.length, open: items.filter((item) => !isFinished(item.task.status)).length, titles: items.slice(0, 3).map((item) => item.task.title) }
    },
    async setTheme(theme: unknown) {
      if (isThemeChoice(theme)) writeTheme(options.settingsDirectory, theme)
      return sessionFromSettings()
    },
    resolveAsset(target: unknown, notePath: unknown): AssetLookup {
      const read = readLocalSettings(options.settingsDirectory)
      const rawTarget = typeof target === 'string' ? target : ''
      const note = typeof notePath === 'string' ? notePath : ''
      if (!read.readable || !read.settings.vaultPath) {
        return { status: 'missing', src: null, message: 'Open a folder first' }
      }
      const resolved = resolveVaultImage(read.settings.vaultPath, note, rawTarget)
      if (!resolved.ok) {
        if (resolved.reason === 'denied') return { status: 'denied', src: null, message: 'Karto cannot read this image' }
        if (resolved.reason === 'not_image') return { status: 'not_image', src: null, message: 'That is not an image' }
        return { status: 'missing', src: null, message: 'Image not found' }
      }
      return { status: 'found', src: vaultImageSrc(resolved.relativePath, note), message: '' }
    },
    async chooseProjectIcon(projectId) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, code: 'not_ready', message: 'Open a folder first', workspace: null }
      const vaultPath = session.path
      const workspace = loadWorkspace(serviceOptions(vaultPath))
      const project = workspace.projects.find((item) => item.id === projectId)
      if (!project) return { ok: false, code: 'missing_project', message: 'That project is not in this folder', workspace }
      const picked = options.pickIconFile ? await options.pickIconFile() : null
      if (!picked) return { ok: true, code: 'cancelled', message: null, workspace }
      let bytes: Buffer
      try {
        bytes = readFileSync(picked)
      } catch (error) {
        return { ok: false, code: 'read_failed', message: errorMessage(error), workspace }
      }
      const sourceName = picked.split(sep).pop() ?? picked
      const problem = iconFileProblem({ name: sourceName, bytes: bytes.length })
      if (problem) return { ok: false, code: 'bad_icon', message: problem, workspace }
      const fileName = iconFileName(projectId, sourceName)
      if (!fileName) return { ok: false, code: 'bad_icon', message: ICON_RULES, workspace }
      const iconsDirectory = join(vaultPath, '.karto', 'icons')
      try {
        mkdirSync(iconsDirectory, { recursive: true })
        for (const stale of readdirSync(iconsDirectory)) {
          if (stale !== fileName && isIconFileName(stale, projectId)) unlinkSync(join(iconsDirectory, stale))
        }
        writeFileSync(join(iconsDirectory, fileName), bytes)
      } catch (error) {
        return { ok: false, code: 'write_failed', message: errorMessage(error), workspace }
      }
      return updateProject(serviceOptions(vaultPath), { id: projectId, icon: { kind: 'image', file: fileName } })
    },
    async importNotionExport() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, code: 'not_ready', imported: 0, skipped: 0, links: 0, folder: null, message: 'Open a folder first' }
      const picked = options.pickZipFile ? await options.pickZipFile() : null
      if (!picked) return { ok: true, code: 'cancelled', imported: 0, skipped: 0, links: 0, folder: null, message: null }
      const staging = mkdtempSync(join(tmpdir(), 'flow-notion-'))
      try {
        try {
          execFileSync('/usr/bin/ditto', ['-x', '-k', picked, staging], { stdio: 'ignore' })
        } catch (error) {
          return { ok: false, code: 'error', imported: 0, skipped: 0, links: 0, folder: null, message: `The zip could not be opened: ${errorMessage(error)}` }
        }
        let imported = 0
        let skipped = 0
        let links = 0
        // First every file in the export, so links between pages can be resolved; then the copy.
        const files: Array<{ relative: string; absolute: string }> = []
        const walk = (directory: string, prefix: string): void => {
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name
            if (entry.isDirectory()) {
              walk(join(directory, entry.name), relative)
              continue
            }
            if (!entry.isFile() || !isNotionContentFile(relative)) {
              skipped += 1
              continue
            }
            files.push({ relative, absolute: join(directory, entry.name) })
          }
        }
        walk(staging, '')
        const index = notionLinkIndex(files.map((file) => file.relative))
        for (const file of files) {
          const destination = notionDestination(file.relative)
          if (!destination) {
            skipped += 1
            continue
          }
          const absolute = resolveVaultRelative(session.path!, destination)
          mkdirSync(dirname(absolute), { recursive: true })
          if (existsSync(absolute)) {
            skipped += 1
            continue
          }
          if (/\.(md|markdown)$/i.test(file.relative)) {
            const rewrite = rewriteNotionLinks(readFileSync(file.absolute, 'utf8'), file.relative, index)
            writeFileSync(absolute, rewrite.text)
            links += rewrite.rewritten
          } else {
            copyFileSync(file.absolute, absolute)
          }
          imported += 1
        }
        return { ok: true, code: 'ok', imported, skipped, links, folder: 'Notion', message: null }
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    },
    async backupStatus() {
      return backupStatusFor(null)
    },
    async snapshotNow() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return backupStatusFor('Open a folder first')
      const taken = snapshot(session.path)
      if (!taken.ok) return backupStatusFor(taken.message)
      const settings = readBackupSettings(options.settingsDirectory)
      if (settings.folder) {
        const mirrored = mirror(session.path, settings.folder)
        if (!mirrored.ok) return backupStatusFor(mirrored.message)
      }
      return backupStatusFor(null)
    },
    async snapshotTick() {
      const settings = readBackupSettings(options.settingsDirectory)
      if (!settings.history) return
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return
      const taken = snapshot(session.path)
      if (!taken.ok) {
        console.warn('Karto: the snapshot failed:', taken.message)
        return
      }
      if (!settings.folder) return
      const mirrored = mirror(session.path, settings.folder)
      if (!mirrored.ok) console.warn('Karto: the backup failed:', mirrored.message)
    },
    async setHistoryEnabled(enabled) {
      const current = readBackupSettings(options.settingsDirectory)
      writeBackupSettings(options.settingsDirectory, { ...current, history: enabled !== false })
      return backupStatusFor(null)
    },
    async chooseBackupFolder() {
      const session = await sessionFromSettings()
      const picked = options.pickBackupFolder ? await options.pickBackupFolder() : null
      if (!picked) return backupStatusFor(null)
      if (session.path && (picked === session.path || picked.startsWith(`${session.path}/`) || session.path.startsWith(`${picked}/`))) {
        return backupStatusFor('The backup folder has to be outside the notes folder')
      }
      const current = readBackupSettings(options.settingsDirectory)
      writeBackupSettings(options.settingsDirectory, { ...current, folder: picked })
      if (session.state === 'ready' && session.path) {
        const taken = snapshot(session.path)
        if (!taken.ok) return backupStatusFor(taken.message)
        const mirrored = mirror(session.path, picked)
        if (!mirrored.ok) return backupStatusFor(mirrored.message)
      }
      return backupStatusFor(null)
    },
    async clearBackupFolder() {
      const current = readBackupSettings(options.settingsDirectory)
      writeBackupSettings(options.settingsDirectory, { ...current, folder: null })
      return backupStatusFor(null)
    },
    async importChatGptExport() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, code: 'not_ready', imported: 0, skipped: 0, links: 0, folder: null, message: 'Open a folder first' }
      const picked = options.pickZipFile ? await options.pickZipFile() : null
      if (!picked) return { ok: true, code: 'cancelled', imported: 0, skipped: 0, links: 0, folder: null, message: null }
      const staging = mkdtempSync(join(tmpdir(), 'flow-chatgpt-'))
      try {
        try {
          execFileSync('/usr/bin/ditto', ['-x', '-k', picked, staging], { stdio: 'ignore' })
        } catch (error) {
          return { ok: false, code: 'error', imported: 0, skipped: 0, links: 0, folder: null, message: `The zip could not be opened: ${errorMessage(error)}` }
        }
        // The files may sit at the top or one folder down.
        const found: Record<string, string> = {}
        const walk = (directory: string, depth: number): void => {
          for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (entry.name === '__MACOSX' || entry.name.startsWith('.')) continue
            const full = join(directory, entry.name)
            if (entry.isDirectory() && depth < 3) walk(full, depth + 1)
            else if (entry.isFile() && /\.json$/i.test(entry.name)) {
              const lower = entry.name.toLowerCase()
              if (lower === 'conversations.json' && !found.conversations) found.conversations = full
              if (/memor/.test(lower) && !found.memories) found.memories = full
              if (lower === 'user.json' && !found.user) found.user = full
            }
          }
        }
        walk(staging, 0)
        if (!found.conversations) return { ok: false, code: 'error', imported: 0, skipped: 0, links: 0, folder: null, message: 'No conversations.json in that zip. Export from ChatGPT → Settings → Data controls → Export data' }
        let parsed: unknown
        try {
          parsed = JSON.parse(readFileSync(found.conversations, 'utf8'))
        } catch (error) {
          return { ok: false, code: 'error', imported: 0, skipped: 0, links: 0, folder: null, message: `conversations.json could not be read: ${errorMessage(error)}` }
        }
        let imported = 0
        let skipped = 0
        const folder = resolveVaultRelative(session.path, CHATGPT_FOLDER)
        mkdirSync(folder, { recursive: true })
        const written: string[] = []
        const taken = new Set<string>()
        for (const conversation of parseConversations(parsed)) {
          let name = conversationFileName(conversation)
          let counter = 2
          while (taken.has(name.toLowerCase())) {
            name = conversationFileName(conversation).replace(/\.md$/, ` ${counter}.md`)
            counter += 1
          }
          taken.add(name.toLowerCase())
          const relativePath = `${CHATGPT_FOLDER}/${name}`
          const absolute = resolveVaultRelative(session.path, relativePath)
          if (existsSync(absolute)) {
            skipped += 1
            continue
          }
          writeFileSync(absolute, conversationNote(conversation), { flag: 'wx' })
          written.push(relativePath)
          imported += 1
        }
        let memories: string[] = []
        let instructions: string | null = null
        if (found.memories) {
          try {
            memories = memoryItems(JSON.parse(readFileSync(found.memories, 'utf8')))
          } catch {
            memories = []
          }
        }
        if (found.user) {
          try {
            const user = JSON.parse(readFileSync(found.user, 'utf8')) as Record<string, unknown>
            const text = [user.custom_instructions, user.about_user_message, user.about_model_message].filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('\n\n')
            instructions = text.length > 0 ? text : null
          } catch {
            instructions = null
          }
        }
        const memory = memoryNote(memories, instructions, new Date())
        if (memory) {
          const absolute = resolveVaultRelative(session.path, MEMORY_NOTE)
          if (existsSync(absolute)) skipped += 1
          else {
            writeFileSync(absolute, memory, { flag: 'wx' })
            written.push(MEMORY_NOTE)
            imported += 1
          }
        }
        if (written.length > 0) await touchIndex(session.path, written)
        return { ok: true, code: 'ok', imported, skipped, links: 0, folder: CHATGPT_FOLDER, message: null }
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    },
    async writeAgentGuide() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, relativePath: null, absolutePath: null, message: 'Open a folder first' }
      const absolute = resolveVaultRelative(session.path, AGENT_GUIDE_NAME)
      try {
        writeFileSync(absolute, agentGuideText({ vaultPath: session.path, endpointFile: options.endpointFile ?? join(options.settingsDirectory, 'mcp-endpoint') }))
      } catch (error) {
        return { ok: false, relativePath: null, absolutePath: null, message: errorMessage(error) }
      }
      return { ok: true, relativePath: AGENT_GUIDE_NAME, absolutePath: absolute, message: null }
    },
    async readBase(relativePath, source) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, relativePath, base: null, notes: [], message: 'Open a folder first' }
      if (source === undefined && !relativePath.toLowerCase().endsWith('.base')) return { ok: false, relativePath, base: null, notes: [], message: 'That is not a .base file' }
      let text: string
      try {
        text = source ?? readFileSync(resolveVaultRelative(session.path, relativePath), 'utf8')
      } catch (error) {
        return { ok: false, relativePath, base: null, notes: [], message: errorMessage(error) }
      }
      let parsed: unknown
      try {
        parsed = parseYaml(text)
      } catch (error) {
        return { ok: false, relativePath, base: null, notes: [], message: `The base could not be read: ${errorMessage(error)}` }
      }
      try {
        await ensureIndex(session.path)
        const notes = baseNotes(session.path, await index.notes(session.path))
        return { ok: true, relativePath, base: parseBase(parsed), notes, message: null }
      } catch (error) {
        return { ok: false, relativePath, base: null, notes: [], message: errorMessage(error) }
      }
    },
    async listTags() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, tags: [] }
      try {
        await ensureIndex(session.path)
        return { ok: true, tags: await index.tags(session.path) }
      } catch {
        return { ok: false, tags: [] }
      }
    },
    async setNoteProperty(input: unknown, who?: string) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const relativePath = typeof record.relativePath === 'string' ? record.relativePath : ''
      const key = typeof record.key === 'string' ? record.key.replace(/^note\./, '') : ''
      const value = record.value === null || typeof record.value === 'string' || typeof record.value === 'number' || typeof record.value === 'boolean'
        ? record.value
        : Array.isArray(record.value) ? record.value.filter((item): item is string => typeof item === 'string') : null
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return noteFailure(relativePath, 'not_ready', 'Open a folder first')
      let current: ReturnType<typeof readFileRevision>
      try {
        current = readFileRevision(resolveVaultRelative(session.path, relativePath))
      } catch (error) {
        return noteFailure(relativePath, 'invalid', errorMessage(error))
      }
      if (!current) return noteFailure(relativePath, 'missing', 'This note is no longer in the folder')
      const edited = setNoteProperty(current.bytes.toString('utf8'), key, value)
      if (!edited.ok) return noteFailure(relativePath, 'invalid', edited.message ?? 'The property could not be set')
      return runNoteWrite({ relativePath, text: edited.text, expected: current.revision }, (vault, parsed) => {
        const saved = saveNote({ ...parsed, vaultRoot: vault, supportDirectory: options.settingsDirectory })
        if (who && saved.ok && saved.code !== 'unchanged') recordAuthor(options.settingsDirectory, vault, relativePath, Buffer.from(edited.text, 'utf8'), who)
        return saved
      })
    },
    async setBaseView(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const relativePath = typeof record.relativePath === 'string' ? record.relativePath : ''
      const index = typeof record.index === 'number' && Number.isSafeInteger(record.index) ? record.index : -1
      const raw = typeof record.patch === 'object' && record.patch !== null ? (record.patch as Record<string, unknown>) : {}
      const patch: BaseViewPatch = {}
      const layout = BASE_LAYOUTS.find((item) => item === raw.type)
      if (layout) patch.type = layout
      if (raw.groupBy === null || typeof raw.groupBy === 'string') patch.groupBy = raw.groupBy
      if (raw.dateProperty === null || typeof raw.dateProperty === 'string') patch.dateProperty = raw.dateProperty
      if (raw.calendarMode === 'month' || raw.calendarMode === 'week') patch.calendarMode = raw.calendarMode
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return noteFailure(relativePath, 'not_ready', 'Open a folder first')
      if (!relativePath.toLowerCase().endsWith('.base')) return noteFailure(relativePath, 'invalid', 'That is not a .base file')
      let current: ReturnType<typeof readFileRevision>
      try {
        current = readFileRevision(resolveVaultRelative(session.path, relativePath))
      } catch (error) {
        return noteFailure(relativePath, 'invalid', errorMessage(error))
      }
      if (!current) return noteFailure(relativePath, 'missing', 'This base is no longer in the folder')
      const edited = setBaseView(current.bytes.toString('utf8'), index, patch)
      if (!edited.ok) return noteFailure(relativePath, 'invalid', edited.message ?? 'The view could not be changed')
      return runNoteWrite({ relativePath, text: edited.text, expected: current.revision }, (vault, parsed) => saveNote({ ...parsed, vaultRoot: vault, supportDirectory: options.settingsDirectory }), false)
    },
    async ensureContentPlan(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const parent = typeof record.folder === 'string' ? record.folder : ''
      const name = typeof record.name === 'string' ? record.name : 'Content plan'
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, basePath: null, message: 'Open a folder first' }
      try {
        const plan = contentPlanFiles(parent, name)
        mkdirSync(resolveVaultRelative(session.path, plan.folder), { recursive: true })
        const base = resolveVaultRelative(session.path, plan.basePath)
        if (!existsSync(base)) writeFileSync(base, plan.baseText, { flag: 'wx' })
        await touchIndex(session.path, [plan.basePath])
        return { ok: true, basePath: plan.basePath, message: null }
      } catch (error) {
        return { ok: false, basePath: null, message: errorMessage(error) }
      }
    },
    async ensureFolderBase(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const folder = typeof record.folder === 'string' ? record.folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : ''
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, basePath: null, message: 'Open a folder first' }
      if (folder.length === 0) return { ok: false, basePath: null, message: 'Choose a folder inside the vault' }
      try {
        const basePath = `${folder}.base`
        const base = resolveVaultRelative(session.path, basePath)
        if (!existsSync(base)) {
          // The properties of the pages inside, at most 300 of them, decide the views.
          const pages: Array<Record<string, unknown>> = []
          const walk = (relative: string, depth: number): void => {
            for (const item of readdirSync(resolveVaultRelative(session.path!, relative), { withFileTypes: true })) {
              if (pages.length >= 300 || item.name.startsWith('.')) continue
              const child = `${relative}/${item.name}`
              if (item.isDirectory() && depth < 3) walk(child, depth + 1)
              else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
                const split = splitFrontmatter(readFileSync(resolveVaultRelative(session.path!, child), 'utf8'))
                let data: unknown = null
                try { data = split ? parseYaml(split.yaml) : null } catch { data = null }
                pages.push(typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {})
              }
            }
          }
          walk(folder, 0)
          writeFileSync(base, folderBase(folder, pages), { flag: 'wx' })
          await touchIndex(session.path, [basePath])
        }
        return { ok: true, basePath, message: null }
      } catch (error) {
        return { ok: false, basePath: null, message: errorMessage(error) }
      }
    },
    async ensureClients() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, basePath: null, message: 'Open a folder first' }
      try {
        const folder = resolveVaultRelative(session.path, CLIENTS_FOLDER)
        mkdirSync(folder, { recursive: true })
        const base = resolveVaultRelative(session.path, CLIENTS_BASE)
        if (!existsSync(base)) writeFileSync(base, CLIENTS_BASE_TEXT, { flag: 'wx' })
        return { ok: true, basePath: CLIENTS_BASE, message: null }
      } catch (error) {
        return { ok: false, basePath: null, message: errorMessage(error) }
      }
    },
    async vaultGraph() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, nodes: [], edges: [], dangling: 0, message: 'Open a folder first' }
      try {
        const raw = await index.graph(session.path)
        const workspace = loadWorkspace(serviceOptions(session.path))
        const graph = withProjects(buildGraph(raw.notes, raw.links), workspace.projects.filter((project) => !project.archived), workspace.tasks)
        return { ok: true, nodes: graph.nodes, edges: graph.edges, dangling: graph.dangling, message: null }
      } catch (error) {
        return { ok: false, nodes: [], edges: [], dangling: 0, message: errorMessage(error) }
      }
    },
    async backlinks(relativePath) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, relativePath, links: [] }
      try {
        await ensureIndex(session.path)
        return { ok: true, relativePath, links: await index.backlinks(session.path, relativePath) }
      } catch {
        return { ok: false, relativePath, links: [] }
      }
    },
    async attachTaskLink(input) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, code: 'not_ready', message: 'Open a folder first', workspace: null }
      const record = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
      const taskId = typeof record.taskId === 'string' ? record.taskId : ''
      const url = typeof record.url === 'string' ? record.url.trim() : ''
      const label = typeof record.label === 'string' ? record.label.trim() : ''
      const workspace = loadWorkspace(serviceOptions(session.path))
      if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, code: 'bad_url', message: 'Paste a link that starts with http:// or https://.', workspace }
      const now = new Date()
      return appendTaskTrail(serviceOptions(session.path), taskId, { stamp: trailStamp(now), source: 'Me', text: `[${label.length > 0 ? label : url}](${url})` })
    },
    async projectIconSrc(projectId) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return null
      const project = loadWorkspace(serviceOptions(session.path)).projects.find((item) => item.id === projectId)
      if (!project?.icon || project.icon.kind !== 'image' || !isIconFileName(project.icon.file, projectId)) return null
      try {
        const bytes = readFileSync(join(session.path, '.karto', 'icons', project.icon.file))
        if (bytes.length > ICON_MAX_BYTES) return null
        return `data:${iconMime(project.icon.file)};base64,${bytes.toString('base64')}`
      } catch {
        return null
      }
    },
    async dailyPath() {
      const session = await sessionFromSettings()
      return session.state === 'ready' && session.path ? dayNotePath(readVaultHabits(session.path), new Date()) : null
    },
    dailyNote() {
      return withReady<DailyNoteResult>(async (vaultPath) => {
        const now = new Date()
        const habits = readVaultHabits(vaultPath)
        const relativePath = dayNotePath(habits, now)
        const absolute = resolveVaultRelative(vaultPath, relativePath)
        if (existsSync(absolute)) return { status: 'found', relativePath, message: null }
        let text = defaultDailyNote(now)
        try {
          if (habits.daily.template) text = renderDailyTemplate(readFileSync(resolveVaultRelative(vaultPath, habits.daily.template), 'utf8'), now, relativePath.split('/').pop()!.replace(/\.md$/, ''), habits.templates)
        } catch {
          // No template in the folder: the plain note.
        }
        mkdirSync(dirname(absolute), { recursive: true })
        writeFileSync(absolute, text, { flag: 'wx' })
        return { status: 'created', relativePath, message: null }
      }, (code, message) => ({ status: code === 'not_ready' ? 'not_ready' : 'error', relativePath: null, message }))
    },
    async readCanvas(relativePath: unknown) {
      const path = typeof relativePath === 'string' ? relativePath : ''
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return canvasNotReady(path)
      return readCanvasFile(session.path, path)
    },
    async saveCanvas(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const path = typeof record.relativePath === 'string' ? record.relativePath : ''
      const expected = record.expected as { mtimeNs?: unknown; size?: unknown; sha256?: unknown } | undefined
      if (typeof record.text !== 'string' || !expected || typeof expected.mtimeNs !== 'string' || typeof expected.size !== 'number' || typeof expected.sha256 !== 'string') {
        return { ok: false, code: 'invalid', relativePath: path, text: null, revision: null, message: 'That change could not be read' }
      }
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return canvasNotReady(path)
      return saveCanvasFile({ vaultRoot: session.path, supportDirectory: options.settingsDirectory, relativePath: path, text: record.text, expected: { mtimeNs: expected.mtimeNs, size: expected.size, sha256: expected.sha256 } })
    },
    async createCanvas(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return canvasNotReady('')
      return createCanvasFile(session.path, typeof record.folder === 'string' ? record.folder : '', typeof record.name === 'string' ? record.name : '')
    },
    async resolveCanvasLink(target: unknown, notePath: unknown) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path || typeof target !== 'string') return { relativePath: null }
      return { relativePath: findCanvasFile(session.path, target, typeof notePath === 'string' ? notePath : '') }
    },
    async projectMap(projectId: unknown) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return canvasNotReady('')
      const project = loadWorkspace({ vaultRoot: session.path, supportDirectory: options.settingsDirectory }).projects.find((item) => item.id === projectId)
      if (!project) return { ok: false, code: 'missing', relativePath: '', text: null, revision: null, message: 'That project is not in this folder' }
      return ensureProjectMap(session.path, project.name)
    },
    async projectsFiles() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, files: {}, rights: {} }
      const projects = loadWorkspace({ vaultRoot: session.path, supportDirectory: options.settingsDirectory }).projects
      const vaultId = readVaultId(session.path)
      const files = projectFiles(session.path, projects)
      const vault = session.path
      const pages = projectsPages(vault, projects, files, (path) => sourceOwning(vault, path) === null)
      return { ok: true, files, rights: vaultId ? projectRights(options.settingsDirectory, vaultId) : {}, pages }
    },
    async createPage(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const failed = (message: string): PageCreateResult => ({ ok: false, relativePath: null, title: null, message })
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return failed('Open a folder first')
      const vault = session.path
      const project = loadWorkspace({ vaultRoot: vault, supportDirectory: options.settingsDirectory }).projects.find((item) => item.id === record.projectId)
      if (!project) return failed('That project is not in this folder')
      const writable = (path: string): boolean => sourceOwning(vault, path) === null
      const home = projectFiles(vault, [project])[project.id]?.home ?? []
      const root = projectRoot(home, slugOf(project.name), writable)
      const result = createPageFile({
        vaultRoot: vault,
        supportDirectory: options.settingsDirectory,
        root,
        parent: typeof record.parent === 'string' && record.parent.length > 0 ? record.parent : null,
        name: typeof record.name === 'string' ? record.name : null,
        writable,
      })
      if (!result.ok) return failed(result.message)
      for (const item of result.written) recordAuthor(options.settingsDirectory, vault, item.path, Buffer.from(item.text, 'utf8'), YOU)
      await touchIndex(vault, result.written.map((item) => item.path))
      return { ok: true, relativePath: result.relativePath, title: result.title, message: null }
    },
    async placePage(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const at = parsePlace(input)
      if (!at || typeof record.parent !== 'string' || typeof record.page !== 'string') return { ok: false, message: 'That change could not be read' }
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, message: 'Open a folder first' }
      const vault = session.path
      const project = loadWorkspace({ vaultRoot: vault, supportDirectory: options.settingsDirectory }).projects.find((item) => item.id === record.projectId)
      if (!project) return { ok: false, message: 'That project is not in this folder' }
      const writable = (path: string): boolean => sourceOwning(vault, path) === null
      try {
        const tree = projectPageTree(vault, project, projectFiles(vault, [project])[project.id]?.home ?? [], writable)
        const result = placePageFile({ vaultRoot: vault, supportDirectory: options.settingsDirectory, tree, parent: record.parent, page: record.page, at, writable })
        if (!result.ok) return result
        for (const item of result.written) recordAuthor(options.settingsDirectory, vault, item.path, Buffer.from(item.text, 'utf8'), YOU)
        if (result.written.length > 0) await touchIndex(vault, result.written.map((item) => item.path))
        return { ok: true, message: null }
      } catch (error) {
        return { ok: false, message: errorMessage(error) }
      }
    },
    placeEntry(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const at = parsePlace(input)
      const parent = typeof record.parent === 'string' ? record.parent : ''
      const name = typeof record.name === 'string' ? record.name : ''
      const failed = (code: DirectoryResult['code'], message: string): DirectoryResult => ({ ok: false, relativePath: parent, entries: [], code, message })
      return withReady<DirectoryResult>(async (vaultPath) => {
        const entries = await listOrdered(vaultPath, parent)
        if (!at || !entries.some((entry) => entry.name === name)) return failed('missing', 'That item is no longer in the folder')
        const next = placed(entries, (entry) => entry.name, name, at)
        const problem = writeFolderOrder(vaultPath, options.settingsDirectory, parent, next.map((entry) => entry.name))
        return problem ? failed('error', problem) : { ok: true, relativePath: parent, entries: next, code: 'ok', message: null }
      }, failed)
    },
    async moveItem(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
      const failed = (message: string): ItemMoveResult => ({ ok: false, moved: [], message })
      if (typeof record.item !== 'string' || typeof record.folder !== 'string') return failed('That change could not be read')
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return failed('Open a folder first')
      const vault = session.path
      try {
        const { paths, truncated } = await listVaultPaths(vault)
        if (truncated) return failed('This folder holds too many files for Karto to keep every link, so it did not move this')
        const result = moveItemFiles({ vaultRoot: vault, supportDirectory: options.settingsDirectory, item: record.item, page: record.page === true, folder: record.folder, intoPage: record.intoPage === true, paths })
        if (!result.ok) return failed(result.message)
        for (const item of result.written) recordAuthor(options.settingsDirectory, vault, item.path, Buffer.from(item.text, 'utf8'), YOU)
        await touchIndex(vault, result.touched)
        return { ok: true, moved: result.moved, message: result.message }
      } catch (error) {
        return failed(errorMessage(error))
      }
    },
    async renamePage(input: unknown) {
      const record = typeof input === 'object' && input !== null ? (input as { relativePath?: unknown; nextTitle?: unknown; expected?: Partial<RevisionStamp> | null }) : {}
      if (typeof record.relativePath !== 'string' || typeof record.nextTitle !== 'string') return noteFailure('', 'invalid', 'That change could not be read')
      const stamp = record.expected
      const expected = stamp && typeof stamp.mtimeNs === 'string' && typeof stamp.size === 'number' && typeof stamp.sha256 === 'string' ? { mtimeNs: stamp.mtimeNs, size: stamp.size, sha256: stamp.sha256 } : null
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return noteFailure(record.relativePath, 'not_ready', 'Open a folder first')
      const vault = session.path
      if (sourceOwning(vault, record.relativePath) !== null) return noteFailure(record.relativePath, 'invalid', 'Another app keeps this page, so Karto does not rename it')
      const notePaths = await listVaultNotePaths(vault)
      let result: ReturnType<typeof renamePageFile>
      try {
        result = renamePageFile({ vaultRoot: vault, supportDirectory: options.settingsDirectory, relativePath: record.relativePath, nextTitle: record.nextTitle, expected, notePaths })
      } catch (error) {
        return noteFailure(record.relativePath, 'invalid', errorMessage(error))
      }
      if (!result.ok) return noteFailure(record.relativePath, 'invalid', result.message)
      renameInFolderOrders(vault, options.settingsDirectory, record.relativePath, result.relativePath, true)
      for (const item of result.written) recordAuthor(options.settingsDirectory, vault, item.path, Buffer.from(item.text, 'utf8'), YOU)
      await touchIndex(vault, [record.relativePath, ...result.moved.flat(), ...result.written.map((item) => item.path)])
      const read = readFileRevision(resolveVaultRelative(vault, result.relativePath))
      return {
        ok: true,
        code: result.moved.length > 0 ? 'renamed' : 'unchanged',
        message: null,
        relativePath: result.relativePath,
        revision: read?.revision ?? null,
        text: read ? read.bytes.toString('utf8') : null,
        versionId: null,
        conflict: null,
      }
    },
    async setProjectRight(projectId: unknown, right: unknown) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return { ok: false, message: 'Open a folder first' }
      const project = loadWorkspace({ vaultRoot: session.path, supportDirectory: options.settingsDirectory }).projects.find((item) => item.id === projectId)
      const vaultId = readVaultId(session.path)
      if (!project || !vaultId || !isProjectRight(right)) return { ok: false, message: 'That could not be saved' }
      setProjectRight(options.settingsDirectory, vaultId, project.id, right)
      return { ok: true, message: null }
    },
    listTemplates() {
      return withReady<TemplateListResult>(async (vaultPath) => {
        let names: string[] = []
        try {
          names = readdirSync(resolveVaultRelative(vaultPath, readVaultHabits(vaultPath).templates.folder), { recursive: true, encoding: 'utf8' }).map(templateName).filter((name): name is string => name !== null).sort((a, b) => a.localeCompare(b))
        } catch {
          names = []
        }
        return { ok: true, templates: names }
      }, () => ({ ok: false, templates: [] }))
    },
    createNote(input: unknown) {
      return withReady<DailyNoteResult>(async (vaultPath) => {
        const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
        const name = typeof record.name === 'string' ? record.name.trim() : ''
        const folder = typeof record.folder === 'string' ? record.folder.replace(/^[\/]+|[\/]+$/g, '').trim() : ''
        const template = typeof record.template === 'string' && record.template.length > 0 ? record.template : null
        if (name.length === 0) return { status: 'error', relativePath: null, message: 'Give the note a name' }
        const relativePath = newNotePath(folder ? `${folder}/${name}` : name)
        if (!relativePath) return { status: 'error', relativePath: null, message: 'That name cannot be used for a note' }
        const absolute = resolveVaultRelative(vaultPath, relativePath)
        if (existsSync(absolute)) return { status: 'error', relativePath, message: 'A note with that name is already there' }
        let text = `# ${name}\n\n`
        if (template) {
          const { templates } = readVaultHabits(vaultPath)
          const source = resolveVaultRelative(vaultPath, `${templates.folder}/${template}.md`)
          try {
            text = renderTemplate(readFileSync(source, 'utf8'), new Date(), name, templates)
          } catch {
            if (template !== CLIENT_TEMPLATE_NAME) return { status: 'error', relativePath: null, message: `There is no template named ${template}` }
            // Karto's own client template, until the folder has templates/client.md.
            text = renderTemplate(CLIENT_TEMPLATE, new Date(), name)
          }
        }
        mkdirSync(dirname(absolute), { recursive: true })
        writeFileSync(absolute, text, { flag: 'wx' })
        return { status: 'created', relativePath, message: null }
      }, (code, message) => ({ status: code === 'not_ready' ? 'not_ready' : 'error', relativePath: null, message }))
    },
    resolveNoteLink(target, notePath, create) {
      const parsed = parseWikiTarget(target)
      return withReady<NoteLinkResult>(async (vaultPath) => {
        if (parsed.path.length === 0) return { status: 'found', relativePath: notePath, heading: parsed.blockId ? `^${parsed.blockId}` : parsed.heading, message: null }
        const heading = parsed.blockId ? `^${parsed.blockId}` : parsed.heading
        const notes = await listVaultNotePaths(vaultPath)
        // An address such as ../People/Ann.md is worked out from the note's folder.
        const beside = parsed.path.includes('/') ? markdownTarget(parsed.path, notePath) : null
        const found = (beside?.includes('/') || parsed.path.startsWith('.') ? resolveWikiPath(`/${beside ?? ''}`, notePath, notes) : null) ?? resolveWikiPath(parsed.path, notePath, notes)
        if (found) return { status: 'found', relativePath: found, heading, message: null }
        // `[[Plan.base]]` or `[[report.pdf]]`: a file that is not a note.
        const file = /\.[a-z0-9]{1,8}$/i.test(parsed.path) ? findVaultFile(vaultPath, beside ?? parsed.path, notePath) ?? findVaultFile(vaultPath, parsed.path, notePath) : null
        if (file) return { status: 'found', relativePath: file, heading: null, message: null }
        const folder = parsed.path.includes('/') ? '' : newNoteFolder(readVaultHabits(vaultPath), notePath)
        const fresh = newNotePath(folder ? `${folder}/${parsed.path}` : parsed.path)
        if (!fresh) return { status: 'error', relativePath: null, heading: null, message: 'That link does not name a note Karto can create' }
        if (!create) return { status: 'missing', relativePath: fresh, heading: parsed.heading, message: null }
        const absolute = resolveVaultRelative(vaultPath, fresh)
        mkdirSync(dirname(absolute), { recursive: true })
        writeFileSync(absolute, '', { flag: 'wx' })
        return { status: 'created', relativePath: fresh, heading: null, message: null }
      }, (code, message) => ({ status: code === 'not_ready' ? 'not_ready' : 'error', relativePath: null, heading: null, message }))
    },
    listDirectory(relativePath) {
      return withReady<DirectoryResult>(async (vaultPath) => {
        const entries = await listOrdered(vaultPath, relativePath)
        return { ok: true, relativePath, entries, code: 'ok', message: null }
      }, (code, message) => ({ ok: false, relativePath, entries: [], code, message }))
    },
    readNote(relativePath) {
      return withReady<NoteResult>(async (vaultPath) => noteResult(relativePath, await readVaultNote(vaultPath, relativePath)), (code, message) => ({
        ok: false,
        relativePath,
        bytes: null,
        text: null,
        revision: null,
        code: code === 'ok' ? 'error' : code,
        message,
      }))
    },
    async saveNote(input) {
      return runNoteWrite(input, (vault, parsed) => byYou(vault, saveNote({ ...parsed, vaultRoot: vault, supportDirectory: options.settingsDirectory })))
    },
    async renameNote(input) {
      const parsed = parseRenameInput(input)
      if (!parsed) return noteFailure('', 'invalid', 'That change could not be read')
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return noteFailure(parsed.relativePath, 'not_ready', 'Open a folder first')
      let result: ReturnType<typeof renameNoteFile>
      try {
        result = renameNoteFile({
          vaultRoot: session.path,
          supportDirectory: options.settingsDirectory,
          relativePath: parsed.relativePath,
          nextTitle: parsed.nextTitle,
          text: '',
          expected: parsed.expected,
        })
      } catch (error) {
        return noteFailure(parsed.relativePath, 'invalid', errorMessage(error))
      }
      const mapped = fromDomain(result)
      if (mapped.ok && mapped.code === 'renamed') renameInFolderOrders(session.path, options.settingsDirectory, parsed.relativePath, mapped.relativePath, false)
      if (mapped.ok && mapped.code === 'renamed') await touchIndex(session.path, [parsed.relativePath, mapped.relativePath])
      return mapped
    },
    async holdNoteConflict(input) {
      return runNoteWrite(input, (vault, parsed) => holdNoteConflict({ ...parsed, vaultRoot: vault, supportDirectory: options.settingsDirectory }), false)
    },
    async listVersions(relativePath) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) {
        return { ok: false, relativePath, versions: [], message: 'Open a folder first' }
      }
      const listed = listNoteVersions(session.path, options.settingsDirectory, relativePath)
      if (!listed.ok) return { ok: false, relativePath, versions: [], message: listed.message }
      return { ok: true, relativePath, versions: listed.versions, message: null }
    },
    async readVersion(relativePath, versionId) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) {
        return { ok: false, relativePath, versionId, text: null, message: 'Open a folder first' }
      }
      const read = readNoteVersionText(session.path, options.settingsDirectory, relativePath, versionId)
      if (!read.ok) return { ok: false, relativePath, versionId, text: null, message: read.message }
      return { ok: true, relativePath, versionId, text: read.text, message: null }
    },
    async restoreVersion(input) {
      const versionId = input && typeof input === 'object' && typeof (input as { versionId?: unknown }).versionId === 'string'
        ? (input as { versionId: string }).versionId
        : null
      if (!versionId) return noteFailure('', 'invalid', 'That version could not be read')
      return runNoteWrite(input, (vault, parsed) => byYou(vault, restoreNoteVersion({
        ...parsed,
        versionId,
        vaultRoot: vault,
        supportDirectory: options.settingsDirectory,
      })))
    },
    async dismissNoteConflicts(relativePath) {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) return noteFailure(relativePath, 'not_ready', 'Open a folder first')
      dismissNoteConflicts(options.settingsDirectory, session.path, relativePath)
      return { ok: true, code: 'dismissed', message: null, relativePath, revision: null, text: null, versionId: null, conflict: null }
    },
    async rebuildIndex() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) {
        return { ok: false, notes: 0, milliseconds: 0, message: 'Open a folder first' }
      }
      try {
        const rebuilt = await index.rebuild(session.path)
        indexedVault = session.path
        return { ok: true, notes: rebuilt.notes, milliseconds: rebuilt.milliseconds, message: null }
      } catch (error) {
        return { ok: false, notes: 0, milliseconds: 0, message: errorMessage(error) }
      }
    },
    quickItems() {
      return withReady<QuickItemsResult>(async (vaultPath) => {
        const [{ files }, named] = await Promise.all([
          listVaultFilePaths(vaultPath),
          ensureIndex(vaultPath).then(() => index.aliases(vaultPath)).catch(() => []),
        ])
        const aliases = new Map(named.map((item) => [item.path, item.aliases]))
        return {
          ok: true,
          files: files.flatMap(({ path, note }) => {
            const kind = note ? 'note' as const : /\.canvas$/i.test(path) ? 'canvas' as const : /\.base$/i.test(path) ? 'base' as const : isPdfPath(path) ? 'pdf' as const : null
            return kind ? [{ path, kind, aliases: aliases.get(path) ?? [] }] : []
          }),
        }
      }, () => ({ ok: false, files: [] }))
    },
    existingPaths(paths) {
      const asked = Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string').slice(0, 20_000) : []
      // Null when the folder itself cannot be reached: then nothing is known to be gone.
      return withReady<string[] | null>((vaultPath) => existingVaultPaths(vaultPath, asked), () => null)
    },
    async pdfInfo(relativePath) {
      const failed = (code: PdfProblem): PdfInfoResult => ({ ok: false, size: 0, stamp: null, code, message: pdfProblemText(code) })
      if (typeof relativePath !== 'string') return failed('invalid_path')
      return withReady<PdfInfoResult>(async (vaultPath) => {
        try {
          return { ok: true, ...await statPdf(vaultPath, relativePath), code: 'ok', message: null }
        } catch (error) {
          if (error instanceof PdfFileError) return failed(error.problem)
          throw error
        }
      }, (code) => failed(code === 'not_ready' || code === 'invalid_path' ? code : 'error'))
    },
    async pdfPart(relativePath, start, end, stamp) {
      const failed = (code: PdfProblem): PdfPartResult => ({ ok: false, bytes: null, code, message: pdfProblemText(code) })
      if (typeof relativePath !== 'string' || typeof start !== 'number' || typeof end !== 'number' || typeof stamp !== 'string') return failed('invalid_path')
      return withReady<PdfPartResult>(async (vaultPath) => {
        try {
          return { ok: true, bytes: await readPdfPart(vaultPath, relativePath, start, end, stamp), code: 'ok', message: null }
        } catch (error) {
          if (error instanceof PdfFileError) return failed(error.problem)
          throw error
        }
      }, (code) => failed(code === 'not_ready' || code === 'invalid_path' ? code : 'error'))
    },
    async searchNames(query) {
      const trimmed = query.trim().slice(0, 200)
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) {
        return { ok: false, query: trimmed, matches: [], truncated: false, code: 'not_ready', message: 'Open a folder first' }
      }
      if (trimmed.startsWith('#') && trimmed.length > 1 && !/\s/.test(trimmed)) {
        // A tag search: the notes that carry the tag, from the index.
        try {
          await ensureIndex(session.path)
          const notes = await index.byTag(session.path, trimmed)
          return {
            ok: true,
            query: trimmed,
            matches: notes.map((note) => ({ name: note.path.split('/').pop() ?? note.path, relativePath: note.path, kind: 'note' as const, title: note.title, snippet: null })),
            truncated: notes.length >= 200,
            code: 'ok',
            message: null,
          }
        } catch {
          return { ok: false, query: trimmed, matches: [], truncated: false, code: 'error', message: 'The tag search failed' }
        }
      }
      try {
        await ensureIndex(session.path)
        const found = await searchVaultNames(session.path, trimmed)
        const text = await index.search(session.path, trimmed).catch(() => [])
        const seen = new Set<string>()
        const matches: SearchResult['matches'] = []
        for (const hit of text) {
          if (seen.has(hit.path)) continue
          seen.add(hit.path)
          matches.push({
            name: hit.path.split('/').pop() ?? hit.path,
            relativePath: hit.path,
            kind: 'note',
            title: hit.title,
            snippet: hit.snippet,
          })
        }
        for (const match of found.matches) {
          if (seen.has(match.relativePath)) continue
          seen.add(match.relativePath)
          matches.push({ ...match, title: null, snippet: null })
        }
        const limited = matches.slice(0, 100)
        return {
          ok: true,
          query: trimmed,
          matches: limited,
          truncated: found.truncated || matches.length > limited.length,
          code: 'ok',
          message: null,
        }
      } catch (error) {
        return { ok: false, query: trimmed, matches: [], truncated: false, code: 'error', message: errorMessage(error) }
      }
    },
    startWatching,
    async recentNotes() {
      const session = await sessionFromSettings()
      if (session.state !== 'ready' || !session.path) {
        return { ok: false, notes: [], truncated: false, code: 'not_ready', message: 'Open a folder first' }
      }
      try {
        const recent = await listRecentVaultNotes(session.path)
        return { ok: true, notes: recent.notes, truncated: recent.truncated, code: 'ok', message: null }
      } catch (error) {
        return { ok: false, notes: [], truncated: false, code: 'error', message: errorMessage(error) }
      }
    },
    getWorkspace() {
      return withWorkspace<WorkspaceResult>(
        (vaultPath) => ({ ok: true, code: 'ok', message: null, workspace: loadWorkspace(serviceOptions(vaultPath)) }),
        (message) => ({ ok: false, code: 'not_ready', message, workspace: null }),
      )
    },
    createTask(input) {
      const parsed = parseTaskInput(input)
      return mutate(parsed, (vaultPath) => createTask(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    updateTask(input) {
      const parsed = parseTaskUpdate(input)
      return mutate(parsed, (vaultPath) => updateTask(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    moveTask(input) {
      const parsed = parseMoveTask(input)
      return mutate(parsed, (vaultPath) => moveTask(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    reorderColumn(input) {
      const parsed = parseReorder(input)
      return mutate(parsed, (vaultPath) => reorderColumn(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    createProject(input) {
      const parsed = parseProjectName(input)
      return mutate(parsed, (vaultPath) => createProject(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    updateProject(input) {
      const parsed = parseProjectUpdate(input)
      return mutate(parsed, (vaultPath) => updateProject(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    placeProject(input) {
      const at = parsePlace(input)
      const id = (input as { id?: unknown } | null)?.id
      const parsed = at && typeof id === 'string' ? { ...at, id } : null
      return mutate(parsed, (vaultPath) => placeProject(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    deleteProject(input) {
      const parsed = parseDeleteProject(input)
      return mutate(parsed, (vaultPath) => deleteProject(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    updateBoard(input) {
      const parsed = parseBoard(input)
      return mutate(parsed, (vaultPath) => updateBoard(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    createBoard(input) {
      const parsed = parseCreateBoard(input)
      return mutate(parsed, (vaultPath) => createBoard(serviceOptions(vaultPath), parsed as NonNullable<typeof parsed>))
    },
    deleteBoard(boardId) {
      return mutate(typeof boardId === 'string' ? boardId : null, (vaultPath) => deleteBoard(serviceOptions(vaultPath), boardId as string))
    },
    dismissConflict(conflictId) {
      return mutate(typeof conflictId === 'string' ? conflictId : null, (vaultPath) => dismissConflict(serviceOptions(vaultPath), conflictId as string))
    },
  }

  /** The person's own writes in Karto, so a note's history can say who wrote what. */
  function byYou<T extends { ok: boolean }>(vaultPath: string, result: T): T {
    const written = result as unknown as { ok: boolean; code?: string; relativePath?: string; text?: string }
    if (written.ok && written.code !== 'unchanged' && typeof written.relativePath === 'string' && typeof written.text === 'string') recordAuthor(options.settingsDirectory, vaultPath, written.relativePath, Buffer.from(written.text, 'utf8'), YOU)
    return result
  }

  function serviceOptions(vaultPath: string) {
    return { vaultRoot: vaultPath, supportDirectory: options.settingsDirectory, actor: 'Me' }
  }

  function mutate<T>(parsed: T | null, run: (vaultPath: string) => MutationResult): Promise<MutationResult> {
    if (!parsed) {
      return Promise.resolve({ ok: false, code: 'invalid', message: 'That change could not be read', workspace: null })
    }
    return withWorkspace(run, (message) => ({ ok: false, code: 'not_ready', message, workspace: null }))
  }

  async function runNoteWrite(
    input: unknown,
    run: (vault: string, parsed: NoteSaveInput) => ReturnType<typeof saveNote>,
    reindex = true,
  ): Promise<NoteWriteResult> {
    const parsed = parseNoteInput(input)
    if (!parsed) return noteFailure('', 'invalid', 'That change could not be read')
    const session = await sessionFromSettings()
    if (session.state !== 'ready' || !session.path) return noteFailure(parsed.relativePath, 'not_ready', 'Open a folder first')
    let result: ReturnType<typeof saveNote>
    try {
      result = run(session.path, parsed)
    } catch (error) {
      return noteFailure(parsed.relativePath, 'invalid', errorMessage(error))
    }
      const mapped = fromDomain(result)
      if (reindex && mapped.ok && mapped.code === 'saved') await touchIndex(session.path, [parsed.relativePath])
      return mapped
  }

  function withWorkspace<T>(run: (vaultPath: string) => T, failed: (message: string) => T): Promise<T> {
    return sessionFromSettings().then((session) => {
      if (session.state !== 'ready' || !session.path) return failed('Open a folder first')
      try {
        return run(session.path)
      } catch (error) {
        return failed(errorMessage(error))
      }
    })
  }
}

function parseRenameInput(input: unknown): { relativePath: string; nextTitle: string; expected: RevisionStamp } | null {
  if (!input || typeof input !== 'object') return null
  const value = input as { relativePath?: unknown; nextTitle?: unknown; expected?: Partial<RevisionStamp> }
  if (typeof value.relativePath !== 'string' || typeof value.nextTitle !== 'string' || !value.expected) return null
  const expected = value.expected
  if (typeof expected.mtimeNs !== 'string' || typeof expected.size !== 'number' || typeof expected.sha256 !== 'string') return null
  return { relativePath: value.relativePath, nextTitle: value.nextTitle, expected: { mtimeNs: expected.mtimeNs, size: expected.size, sha256: expected.sha256 } }
}

function parseNoteInput(input: unknown): NoteSaveInput | null {
  if (!input || typeof input !== 'object') return null
  const value = input as { relativePath?: unknown; text?: unknown; expected?: Partial<RevisionStamp> }
  if (typeof value.relativePath !== 'string' || typeof value.text !== 'string' || !value.expected) return null
  const expected = value.expected
  if (typeof expected.mtimeNs !== 'string' || typeof expected.size !== 'number' || typeof expected.sha256 !== 'string') return null
  return { relativePath: value.relativePath, text: value.text, expected: { mtimeNs: expected.mtimeNs, size: expected.size, sha256: expected.sha256 } }
}

function noteFailure(relativePath: string, code: string, message: string): NoteWriteResult {
  return { ok: false, code, message, relativePath, revision: null, text: null, versionId: null, conflict: null }
}

function fromDomain(result: ReturnType<typeof saveNote>): NoteWriteResult {
  if (result.ok) {
    return {
      ok: true,
      code: result.code,
      message: null,
      relativePath: result.relativePath,
      revision: result.revision,
      text: result.text,
      versionId: result.versionId,
      conflict: null,
    }
  }
  if (result.code === 'conflict') {
    return {
      ok: false,
      code: 'conflict',
      message: result.message,
      relativePath: result.relativePath,
      revision: result.revision,
      text: null,
      versionId: null,
      conflict: {
        id: result.conflict.id,
        path: result.conflict.path,
        message: result.conflict.message,
        disk: result.conflict.disk,
        attemptedTitle: result.conflict.attemptedTitle,
        attemptedBody: result.conflict.attemptedBody,
      },
    }
  }
  return { ok: false, code: result.code, message: result.message, relativePath: result.relativePath, revision: null, text: null, versionId: null, conflict: null }
}

function canvasNotReady(relativePath: string): CanvasResult {
  return { ok: false, code: 'not_ready', relativePath, text: null, revision: null, message: 'Open a folder first' }
}

function emptySession(settingsDirectory: string, onboardingDone = false, theme: ThemeChoice = 'system', reminders = { morning: true, afternoon: false }): VaultSession {
  return {
    state: 'none',
    path: null,
    name: null,
    message: null,
    settingsDirectory,
    settingsReadable: true,
    onboardingDone: onboardingVisible(onboardingDone),
    theme,
    reminders,
  }
}

function onboardingVisible(done: boolean): boolean {
  if (process.env.FLOW_E2E === '1' && process.env.FLOW_E2E_TOUR !== '1') return true
  return done
}

function noteResult(relativePath: string, read: Awaited<ReturnType<typeof readVaultNote>>): NoteResult {
  switch (read.kind) {
    case 'text':
      return { ok: true, relativePath, bytes: read.size, text: read.text, revision: read.revision, code: 'ok', message: null }
    case 'too_large':
      return {
        ok: false,
        relativePath,
        bytes: read.size,
        text: null,
        revision: null,
        code: 'too_large',
        message: `This note is ${read.size} bytes. Karto previews notes up to 1 MB and left this file unchanged`,
      }
    case 'not_text':
      return {
        ok: false,
        relativePath,
        bytes: read.size,
        text: null,
        revision: null,
        code: 'not_text',
        message: 'Karto previews Markdown notes. This file was left unchanged',
      }
    case 'not_utf8':
      return {
        ok: false,
        relativePath,
        bytes: read.size,
        text: null,
        revision: null,
        code: 'not_utf8',
        message: 'This note is not valid UTF-8. Karto left it unchanged',
      }
    case 'missing':
      return { ok: false, relativePath, bytes: null, text: null, revision: null, code: 'missing', message: 'This item is no longer in the folder' }
    case 'denied':
      return { ok: false, relativePath, bytes: null, text: null, revision: null, code: 'denied', message: 'Karto does not have permission to read this item' }
    case 'link':
      return { ok: false, relativePath, bytes: null, text: null, revision: null, code: 'invalid_path', message: 'Karto does not open symbolic links' }
    case 'icloud':
      return {
        ok: false,
        relativePath,
        bytes: read.size,
        text: null,
        revision: null,
        code: 'icloud',
        message: 'This file is still in iCloud and has not been downloaded. Download it in Finder, then open it again. Karto left it unchanged',
      }
    case 'directory':
      return { ok: false, relativePath, bytes: null, text: null, revision: null, code: 'directory', message: 'This is a folder' }
    default: {
      const unreachable: never = read
      return unreachable
    }
  }
}
