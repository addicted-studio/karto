import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeTheme, Notification, safeStorage, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { interruptRun } from '../agents/run-flow'
import { closePrompt } from '../domain/lifecycle'
import { IPC, type CloseChoice, type ClosePrompt, type NoteWriteResult } from '../shared/ipc'
import { FLOW_VERSION } from '../shared/version'
import { isKeepFree, readLocalSettings, resolveSettingsDirectory, type ThemeChoice, writeKeepFree } from '../storage/settings'
import { reminderDue } from '../domain/capture'
import { handleAssetProtocol, registerAssetScheme } from './asset-protocol'
import { findActiveWork, type ActiveWorkHit } from './active-work'
import { dialogDefaultPath, folderDialogOptions } from './folder-dialog'
import { ICON_EXTENSIONS, ICON_RULES } from '../domain/project-icon'
import { execFile } from 'node:child_process'
import { installAppMenu } from './menu'
import { moduleDirectory } from './module-path'
import { runSmoke } from './smoke'
import { createUpdates, readyNotice, type Updates, type UpdateState } from './updates'
import { localIndexEngine } from '../indexer/engine'
import { workerIndexEngine } from './index-client'
import { createVaultController, type VaultController } from './vault-controller'
import { registerRunIpc } from './run-ipc'
import { registerAgentsIpc } from './agents-ipc'
import { registerRelayIpc } from './relay-ipc'
import { registerMeetingsIpc } from './meetings-ipc'
import { pickPocketFiles, registerPocketIpc } from './pocket-ipc'
import { registerPinnedIpc } from './pinned-ipc'
import { registerShareIpc, type ShareController } from './share-ipc'
import { registerSyncIpc, type SyncController } from './sync-ipc'
import { importVoiceNotes } from '../sources/voice-notes'
import { saveNoteImage } from '../domain/note-image'
import { linkPreview } from './link-preview'
import { observedLog, observeTasks } from './task-observer'
import { loadWorkspace } from '../domain/workspace'
import { sampleMachine, stopBuilds } from './machine'
import { itemText } from '../sources/scan'
import { startMcpServer, type McpServerHandle } from '../mcp/server'
import { applyShellPath } from './shell-path'
import { bundleOf, isReadOnlyPlace, leaveDiskImage } from './one-copy'
import { oldKeychainPassword, OLD_NAMES, renameFromOldNames, resealFiles } from './renamed'

// Karto was Flow: its folder, the notes folder named Flow and the `.flow` inside move once, before anything opens them.
const renamed = app.isPackaged && process.platform === 'darwin' && !process.env.FLOW_SETTINGS_DIR ? (() => {
  try {
    return renameFromOldNames(join(app.getPath('home'), 'Library', 'Application Support'))
  } catch (error) {
    console.error('Karto could not move what Flow left', error)
    return null
  }
})() : null

registerAssetScheme()

const smokeMode = process.argv.includes('--smoke') || process.env.FLOW_SMOKE === '1'

// Before any Codex lookup or utility process: Finder gives the app a PATH without Homebrew, npm, or nvm.
if (app.isPackaged && process.platform === 'darwin') void applyShellPath()

app.commandLine.appendSwitch('enable-features', 'OverlayScrollbar')

if (smokeMode) {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
}

// out/main → resources/icon.png. A packaged Mac app takes its icon from build/icon.icns instead.
function appIconPath(): string {
  return join(moduleDirectory(), '../../resources/icon.png')
}

/** The native theme drives `prefers-color-scheme` in the renderer and the look of dialogs and menus. */
function applyTheme(theme: ThemeChoice): void {
  nativeTheme.themeSource = theme
  for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1b1917' : '#f6f4f1')
}

function createWindow(): BrowserWindow {
  const directory = moduleDirectory()
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Karto',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1917' : '#f6f4f1',
    autoHideMenuBar: true,
    // macOS: no title bar; the traffic lights sit on the app's own background and the top strip drags the window.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    ...(process.platform === 'linux' ? { icon: appIconPath() } : {}),
    webPreferences: {
      preload: join(directory, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })
  // A link never opens a window of its own: the web goes to the browser, a file to a tab.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.once('ready-to-show', () => window.show())
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false)
  return window
}

function loadWindow(window: BrowserWindow): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    void window.loadURL(devUrl)
    return
  }
  void window.loadFile(join(moduleDirectory(), '../renderer/index.html'))
}

/** A shared page that took a new name keeps its link. */
function followRename(input: unknown, result: NoteWriteResult): NoteWriteResult {
  const from = typeof input === 'object' && input !== null ? (input as { relativePath?: unknown }).relativePath : null
  if (result.ok && typeof from === 'string' && result.relativePath !== from) shares?.moved([[from, result.relativePath]])
  return result
}

function registerVaultIpc(controller: VaultController): void {
  ipcMain.handle(IPC.getSession, () => controller.getSession())
  ipcMain.handle(IPC.chooseVault, () => controller.chooseVault())
  ipcMain.handle(IPC.startVault, () => controller.startVault())
  ipcMain.handle(IPC.confirmVault, (_event, action: unknown) => controller.confirmVault(action))
  ipcMain.handle(IPC.cancelVaultPrompt, () => controller.cancelVaultPrompt())
  ipcMain.handle(IPC.forgetVault, () => controller.forgetVault())
  ipcMain.handle(IPC.retryVault, () => controller.retryVault())
  ipcMain.handle(IPC.listDirectory, (_event, relativePath: unknown) => {
    if (typeof relativePath !== 'string') {
      return { ok: false, relativePath: '', entries: [], code: 'invalid_path', message: 'The path is not valid' }
    }
    return controller.listDirectory(relativePath)
  })
  ipcMain.handle(IPC.readNote, (_event, relativePath: unknown) => {
    if (typeof relativePath !== 'string') {
      return { ok: false, relativePath: '', bytes: null, text: null, revision: null, code: 'invalid_path', message: 'The path is not valid' }
    }
    return controller.readNote(relativePath)
  })
  ipcMain.handle(IPC.saveNote, (_event, input: unknown) => controller.saveNote(input))
  ipcMain.handle(IPC.renameNote, async (_event, input: unknown) => followRename(input, await controller.renameNote(input)))
  ipcMain.handle(IPC.holdNoteConflict, (_event, input: unknown) => controller.holdNoteConflict(input))
  ipcMain.handle(IPC.listVersions, (_event, relativePath: unknown) => controller.listVersions(typeof relativePath === 'string' ? relativePath : ''))
  ipcMain.handle(IPC.readVersion, (_event, relativePath: unknown, versionId: unknown) => (
    controller.readVersion(typeof relativePath === 'string' ? relativePath : '', typeof versionId === 'string' ? versionId : '')
  ))
  ipcMain.handle(IPC.restoreVersion, (_event, input: unknown) => controller.restoreVersion(input))
  ipcMain.handle(IPC.dismissNoteConflicts, (_event, relativePath: unknown) => controller.dismissNoteConflicts(typeof relativePath === 'string' ? relativePath : ''))
  ipcMain.handle(IPC.quickItems, () => controller.quickItems())
  ipcMain.handle(IPC.existingPaths, (_event, paths: unknown) => controller.existingPaths(paths))
  ipcMain.handle(IPC.pdfInfo, (_event, relativePath: unknown) => controller.pdfInfo(relativePath))
  ipcMain.handle(IPC.pdfPart, (_event, relativePath: unknown, start: unknown, end: unknown, stamp: unknown) => controller.pdfPart(relativePath, start, end, stamp))
  ipcMain.on(IPC.closeWindow, (event) => BrowserWindow.fromWebContents(event.sender)?.close())
  ipcMain.handle(IPC.rebuildIndex, () => controller.rebuildIndex())
  ipcMain.handle(IPC.searchNames, (_event, query: unknown) => {
    if (typeof query !== 'string') {
      return { ok: false, query: '', matches: [], truncated: false, code: 'error', message: 'The search text is not valid' }
    }
    return controller.searchNames(query)
  })
  ipcMain.handle(IPC.recentNotes, () => controller.recentNotes())
  ipcMain.handle(IPC.getWorkspace, () => controller.getWorkspace())
  ipcMain.handle(IPC.createTask, (_event, input: unknown) => controller.createTask(input))
  ipcMain.handle(IPC.updateTask, (_event, input: unknown) => controller.updateTask(input))
  ipcMain.handle(IPC.moveTask, (_event, input: unknown) => controller.moveTask(input))
  ipcMain.handle(IPC.reorderColumn, (_event, input: unknown) => controller.reorderColumn(input))
  ipcMain.handle(IPC.createProject, (_event, input: unknown) => controller.createProject(input))
  ipcMain.handle(IPC.updateProject, (_event, input: unknown) => controller.updateProject(input))
  ipcMain.handle(IPC.placeProject, (_event, input: unknown) => controller.placeProject(input))
  ipcMain.handle(IPC.deleteProject, (_event, input: unknown) => controller.deleteProject(input))
  ipcMain.handle(IPC.updateBoard, (_event, input: unknown) => controller.updateBoard(input))
  ipcMain.handle(IPC.createBoard, (_event, input: unknown) => controller.createBoard(input))
  ipcMain.handle(IPC.deleteBoard, (_event, boardId: unknown) => controller.deleteBoard(boardId))
  ipcMain.handle(IPC.dismissConflict, (_event, conflictId: unknown) => controller.dismissConflict(conflictId))
  ipcMain.handle(IPC.finishOnboarding, () => controller.finishOnboarding())
  ipcMain.handle(IPC.resetOnboarding, () => controller.resetOnboarding())
  ipcMain.handle(IPC.setReminders, (_event, input: unknown) => controller.setReminders(input))
  ipcMain.handle(IPC.capture, (_event, line: unknown, context: unknown) => controller.capture(line, context))
  ipcMain.handle(IPC.setTheme, async (_event, theme: unknown) => {
    const session = await controller.setTheme(theme)
    applyTheme(session.theme)
    return session
  })
  ipcMain.handle(IPC.resolveAsset, (_event, target: unknown, notePath: unknown) => controller.resolveAsset(target, notePath))
  ipcMain.handle(IPC.resolveNoteLink, (_event, target: unknown, notePath: unknown, create: unknown) => (
    controller.resolveNoteLink(typeof target === 'string' ? target : '', typeof notePath === 'string' ? notePath : '', create === true)
  ))
  ipcMain.handle(IPC.revealPath, (_event, target: unknown) => revealStoredPath(target))
  ipcMain.handle(IPC.chooseProjectIcon, (_event, projectId: unknown) => controller.chooseProjectIcon(typeof projectId === 'string' ? projectId : ''))
  ipcMain.handle(IPC.projectIconSrc, (_event, projectId: unknown) => controller.projectIconSrc(typeof projectId === 'string' ? projectId : ''))
  ipcMain.handle(IPC.attachTaskLink, (_event, input: unknown) => controller.attachTaskLink(input))
  ipcMain.handle(IPC.listTags, () => controller.listTags())
  ipcMain.handle(IPC.readBase, (_event, relativePath: unknown, source: unknown) => controller.readBase(typeof relativePath === 'string' ? relativePath : '', typeof source === 'string' ? source : undefined))
  ipcMain.handle(IPC.importNotionExport, () => controller.importNotionExport())
  ipcMain.handle(IPC.importChatGptExport, () => controller.importChatGptExport())
  ipcMain.handle(IPC.backupStatus, () => controller.backupStatus())
  ipcMain.handle(IPC.snapshotNow, () => controller.snapshotNow())
  ipcMain.handle(IPC.setHistoryEnabled, (_event, enabled: unknown) => controller.setHistoryEnabled(enabled))
  ipcMain.handle(IPC.chooseBackupFolder, () => controller.chooseBackupFolder())
  ipcMain.handle(IPC.clearBackupFolder, () => controller.clearBackupFolder())
  // "This Mac" beside the chat: sampled while the panel asks, never on a timer of its own.
  ipcMain.handle(IPC.machineSnapshot, async () => {
    const { vaultPath, keepFree } = readLocalSettings(settingsDirectory).settings
    return { ...await sampleMachine(vaultPath ?? homedir()), keepFree }
  })
  ipcMain.handle(IPC.setKeepFree, (_event, share: unknown) => {
    if (isKeepFree(share)) writeKeepFree(settingsDirectory, share)
  })
  ipcMain.handle(IPC.stopBuilds, () => stopBuilds(readLocalSettings(settingsDirectory).settings.vaultPath ?? homedir()))
  ipcMain.handle(IPC.writeAgentGuide, async () => {
    const written = await controller.writeAgentGuide()
    if (written.ok && written.absolutePath && process.env.FLOW_E2E !== '1') shell.showItemInFolder(written.absolutePath)
    return { ok: written.ok, relativePath: written.relativePath, message: written.message }
  })
  ipcMain.handle(IPC.vaultGraph, () => controller.vaultGraph())
  ipcMain.handle(IPC.setNoteProperty, (_event, input: unknown) => controller.setNoteProperty(input))
  ipcMain.handle(IPC.setBaseView, (_event, input: unknown) => controller.setBaseView(input))
  ipcMain.handle(IPC.ensureContentPlan, (_event, input: unknown) => controller.ensureContentPlan(input))
  ipcMain.handle(IPC.ensureFolderBase, (_event, input: unknown) => controller.ensureFolderBase(input))
  ipcMain.handle(IPC.ensureClients, () => controller.ensureClients())
  ipcMain.handle(IPC.dailyPath, () => controller.dailyPath())
  ipcMain.handle(IPC.dailyNote, () => controller.dailyNote())
  ipcMain.handle(IPC.readCanvas, (_event, relativePath: unknown) => controller.readCanvas(relativePath))
  ipcMain.handle(IPC.saveCanvas, (_event, input: unknown) => controller.saveCanvas(input))
  ipcMain.handle(IPC.createCanvas, (_event, input: unknown) => controller.createCanvas(input))
  ipcMain.handle(IPC.resolveCanvasLink, (_event, target: unknown, notePath: unknown) => controller.resolveCanvasLink(target, notePath))
  ipcMain.handle(IPC.projectMap, (_event, projectId: unknown) => controller.projectMap(projectId))
  ipcMain.handle(IPC.projectsFiles, () => controller.projectsFiles())
  ipcMain.handle(IPC.setProjectRight, (_event, projectId: unknown, right: unknown) => controller.setProjectRight(projectId, right))
  ipcMain.handle(IPC.listTemplates, () => controller.listTemplates())
  ipcMain.handle(IPC.createNote, (_event, input: unknown) => controller.createNote(input))
  ipcMain.handle(IPC.createPage, (_event, input: unknown) => controller.createPage(input))
  ipcMain.handle(IPC.placePage, (_event, input: unknown) => controller.placePage(input))
  ipcMain.handle(IPC.placeEntry, (_event, input: unknown) => controller.placeEntry(input))
  ipcMain.handle(IPC.moveItem, async (_event, input: unknown) => {
    const result = await controller.moveItem(input)
    if (result.moved.length > 0) shares?.moved(result.moved)
    return result
  })
  ipcMain.handle(IPC.renamePage, async (_event, input: unknown) => followRename(input, await controller.renamePage(input)))
  ipcMain.handle(IPC.backlinks, (_event, relativePath: unknown) => controller.backlinks(typeof relativePath === 'string' ? relativePath : ''))
  ipcMain.handle(IPC.openTrailTarget, (_event, target: unknown) => openTrailTarget(target))
  ipcMain.handle(IPC.taskObserved, () => {
    const read = readLocalSettings(settingsDirectory)
    const vaultRoot = read.readable ? read.settings.vaultPath : null
    return vaultRoot ? observedLog(settingsDirectory, vaultRoot) : {}
  })
  ipcMain.handle(IPC.saveNoteImage, (_event, input: unknown) => {
    const record = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
    const read = readLocalSettings(settingsDirectory)
    const vaultRoot = read.readable ? read.settings.vaultPath : null
    if (!vaultRoot) return { ok: false, message: 'Open a folder first' }
    if (typeof record.notePath !== 'string' || typeof record.mime !== 'string' || !(record.bytes instanceof Uint8Array)) return { ok: false, message: 'That picture could not be read' }
    return saveNoteImage({ vaultRoot, notePath: record.notePath, name: typeof record.name === 'string' ? record.name : null, mime: record.mime, bytes: record.bytes })
  })
  ipcMain.handle(IPC.linkPreview, (_event, url: unknown) => typeof url === 'string' && url.length <= 2000 && (process.env.FLOW_E2E !== '1' || process.env.FLOW_E2E_LINKS === '1') ? linkPreview({ cacheDirectory: join(settingsDirectory, 'link-previews') }, url) : null)
}

function pickBackupFolder(parent: BrowserWindow): () => Promise<string | null> {
  return async () => {
    if (process.env.FLOW_E2E === '1') {
      const picked = process.env.FLOW_E2E_PICK_BACKUP
      return typeof picked === 'string' && picked.trim().length > 0 ? picked : null
    }
    const result = await dialog.showOpenDialog(parent, {
      title: 'Choose a backup folder',
      buttonLabel: 'Back up here',
      message: 'iCloud Drive, an external disk, a shared folder: Karto keeps a copy of the notes and their history there after every snapshot',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  }
}

function pickZipFile(parent: BrowserWindow): () => Promise<string | null> {
  return async () => {
    if (process.env.FLOW_E2E === '1') {
      const picked = process.env.FLOW_E2E_PICK_ZIP
      return typeof picked === 'string' && picked.trim().length > 0 ? picked : null
    }
    const result = await dialog.showOpenDialog(parent, {
      title: 'Choose a Notion export',
      buttonLabel: 'Import',
      message: 'In Notion: Settings → Export → Markdown & CSV. Pick the .zip it gives you',
      properties: ['openFile'],
      filters: [{ name: 'Zip archives', extensions: ['zip'] }],
    })
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  }
}

function pickIconFile(parent: BrowserWindow): () => Promise<string | null> {
  return async () => {
    // Test hook, like the folder dialog's: a normal launch always shows the system file dialog.
    if (process.env.FLOW_E2E === '1') {
      const picked = process.env.FLOW_E2E_PICK_ICON
      return typeof picked === 'string' && picked.trim().length > 0 ? picked : null
    }
    const result = await dialog.showOpenDialog(parent, {
      title: 'Choose an icon',
      buttonLabel: 'Use as icon',
      message: ICON_RULES,
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...ICON_EXTENSIONS] }],
    })
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  }
}

function pickDirectory(parent: BrowserWindow): (currentVault: string | null) => Promise<string | null> {
  return async (currentVault) => {
    // Test hook. A normal launch always uses the system folder dialog.
    if (process.env.FLOW_E2E === '1') {
      const picked = process.env.FLOW_E2E_PICK
      if (typeof picked === 'string' && picked.trim().length > 0) return picked
    }
    let documents: string | null = null
    try {
      documents = app.getPath('documents')
    } catch {
      documents = null
    }
    const result = await dialog.showOpenDialog(parent, folderDialogOptions(dialogDefaultPath({
      currentVault,
      documentsPath: documents,
      homePath: homedir(),
    })))
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  }
}

const allowClose = new WeakSet<BrowserWindow>()
const closeWaiters = new Map<string, (choice: CloseChoice) => void>()
let quitting = false
let keepHelpers = false
let closePromptOpen = false
let settingsDirectory = ''
let sync: SyncController | null = null
let shares: ShareController | null = null
let mcpServer: McpServerHandle | null = null

function attachClose(window: BrowserWindow): void {
  window.on('close', (event) => {
    if (allowClose.has(window) || quitting) return
    event.preventDefault()
    void settleClose(window, 'window')
  })
}

async function settleClose(window: BrowserWindow, reason: 'window' | 'quit'): Promise<void> {
  if (closePromptOpen) return
  const work = findActiveWork(settingsDirectory)
  if (!work) {
    await flushWindow(window)
    allowClose.add(window)
    if (!window.isDestroyed()) window.close()
    return
  }
  closePromptOpen = true
  const choice = await askClose(window, reason, work)
  closePromptOpen = false
  if (choice === 'cancel') {
    quitting = false
    return
  }
  if (choice === 'quit') {
    await stopWork(work)
    quitting = true
    keepHelpers = false
    await flushWindow(window)
    allowClose.add(window)
    app.quit()
    return
  }
  keepHelpers = true
  await flushWindow(window)
  allowClose.add(window)
  if (!window.isDestroyed()) window.close()
}

function askClose(window: BrowserWindow, reason: 'window' | 'quit', work: ActiveWorkHit): Promise<CloseChoice> {
  const prompt: ClosePrompt = { id: randomBytes(8).toString('hex'), ...closePrompt(reason, work) }
  return new Promise((resolveChoice) => {
    closeWaiters.set(prompt.id, resolveChoice)
    if (window.isDestroyed()) {
      closeWaiters.delete(prompt.id)
      resolveChoice('cancel')
      return
    }
    window.webContents.send(IPC.closePrompt, prompt)
    setTimeout(() => {
      if (!closeWaiters.has(prompt.id)) return
      closeWaiters.delete(prompt.id)
      resolveChoice('cancel')
    }, 120_000)
  })
}

async function stopWork(work: ActiveWorkHit): Promise<void> {
  await interruptRun({
    vaultRoot: work.vaultRoot,
    supportDirectory: settingsDirectory,
    onUpdate: () => {
      for (const open of BrowserWindow.getAllWindows()) {
        if (!open.isDestroyed()) open.webContents.send(IPC.runsChanged)
      }
    },
  }, work.runId).catch(() => undefined)
}

function flushWindow(window: BrowserWindow): Promise<void> {
  if (window.isDestroyed()) return Promise.resolve()
  const flush = window.webContents.executeJavaScript(
    'window.__flowFlushNote ? window.__flowFlushNote() : Promise.resolve()',
  ).catch(() => undefined)
  return Promise.race([
    flush,
    new Promise<void>((resolveFlush) => setTimeout(resolveFlush, 4000)),
  ]).then(() => undefined)
}

/** A trail entry's target: an http(s) link goes to the browser; a resume command runs in a new Terminal window. */
async function openTrailTarget(target: unknown): Promise<{ ok: boolean; message: string | null }> {
  const record = typeof target === 'object' && target !== null ? target as Record<string, unknown> : {}
  if (typeof record.url === 'string') {
    if (!/^(?:https?:\/\/|mailto:)\S+$/i.test(record.url)) return { ok: false, message: 'Karto opens only web and mail links' }
    await shell.openExternal(record.url)
    return { ok: true, message: null }
  }
  if (typeof record.command === 'string') {
    const command = record.command.trim()
    if (!/^(claude --resume|codex resume) [A-Za-z0-9._-]+$/.test(command)) return { ok: false, message: 'Karto runs only a session resume command' }
    if (process.platform !== 'darwin') return { ok: false, message: 'Opening Terminal is only wired up on macOS' }
    const escaped = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    await new Promise<void>((resolveRun, rejectRun) => {
      execFile('osascript', ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'], (error) => (error ? rejectRun(error) : resolveRun()))
    }).catch(() => undefined)
    return { ok: true, message: null }
  }
  return { ok: false, message: 'Nothing to open' }
}

function revealStoredPath(target: unknown): { ok: boolean; message: string | null } {
  if (typeof target !== 'string' || target.trim().length === 0) {
    return { ok: false, message: 'That folder could not be shown' }
  }
  const read = readLocalSettings(settingsDirectory)
  const roots = [settingsDirectory]
  if (read.settings.vaultPath) roots.push(read.settings.vaultPath)
  const inVault = read.settings.vaultPath ? resolve(read.settings.vaultPath, target) : null
  const absolute = isAbsolute(target) ? resolve(target) : inVault && existsSync(inVault) ? inVault : resolve(settingsDirectory, target)
  const allowed = roots.some((root) => {
    const back = relative(root, absolute)
    return back === '' || (!back.startsWith('..') && !isAbsolute(back))
  })
  if (!allowed) return { ok: false, message: 'Karto only opens its own folders' }
  shell.showItemInFolder(absolute)
  return { ok: true, message: null }
}

// An end-to-end run keeps its window state (localStorage and the like) in its own temporary directory,
// so one run never leaves a hidden panel or a switched-off setting for the next.
if (process.env.FLOW_E2E === '1' && typeof process.env.FLOW_SETTINGS_DIR === 'string' && process.env.FLOW_SETTINGS_DIR.trim().length > 0) {
  app.setPath('userData', join(resolveSettingsDirectory(), 'window-profile'))
}

// Asked for only after the move from Flow above, because the lock creates Karto's folder. A run with its own
// settings folder (tests, checks) may stand beside the person's Karto.
const onlyOne = app.isPackaged && !smokeMode && !process.env.FLOW_SETTINGS_DIR
const first = !onlyOne || app.requestSingleInstanceLock()
let bringForward: (() => BrowserWindow) | null = null
if (first) app.on('second-instance', () => bringForward?.())
else app.exit(0)

app.whenReady().then(() => {
  if (!first) return
  if (onlyOne && process.platform === 'darwin' && isReadOnlyPlace(bundleOf(app.getPath('exe')))) {
    // Let go, so the copy in Applications can open whichever way the person starts it.
    app.releaseSingleInstanceLock()
    return leaveDiskImage()
  }
  // Keys still sealed under Flow's Keychain entry are sealed again under Karto's; the Mac asks once to allow it.
  if (app.isPackaged && process.platform === 'darwin' && !process.env.FLOW_SETTINGS_DIR && safeStorage.isEncryptionAvailable()) {
    const directory = resolveSettingsDirectory()
    const files = ['claude-api-key.bin', 'grok-webhooks.bin', 'sync-key.bin'].map((name) => join(directory, name))
    const sealer = { seal: (plain: string) => safeStorage.encryptString(plain), open: (sealed: Buffer) => safeStorage.decryptString(sealed) }
    const carried = OLD_NAMES.reduce((sum, name) => { const step = resealFiles(files, sealer, () => oldKeychainPassword(name.toLowerCase())); return { moved: sum.moved + step.moved, left: step.left } }, { moved: 0, left: 0 })
    if (renamed || carried.moved > 0 || carried.left > 0) console.log('Karto carried over from Flow', JSON.stringify({ ...renamed, keys: carried }))
  }
  if (smokeMode) {
    void runSmoke()
      .then((report) => {
        const line = `FLOW_SMOKE ${JSON.stringify({ ...report, version: FLOW_VERSION })}\n`
        process.stdout.write(line, () => {
          app.exit(report.ok ? 0 : 1)
        })
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.stack ?? error.message : String(error)
        process.stdout.write(`FLOW_SMOKE ${JSON.stringify({ ok: false, failures: [message], version: FLOW_VERSION })}\n`, () => {
          app.exit(1)
        })
      })
    return
  }

  settingsDirectory = resolveSettingsDirectory()
  applyTheme(readLocalSettings(settingsDirectory).settings.theme)
  handleAssetProtocol(() => settingsDirectory)
  // Updates only in a signed, packaged Mac app: macOS refuses to replace an app from another developer.
  let updates: Updates | null = null
  const readyVersion = readyNotice((version) => {
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.webContents.send(IPC.updateReady, version)
    }
  })
  const updateRow = (state: UpdateState): void => {
    installAppMenu(updates && { state, check: () => void checkForUpdates(), install: () => void installUpdate() })
    readyVersion.take(state)
  }
  const installUpdate = async (): Promise<void> => {
    const work = findActiveWork(settingsDirectory)
    if (work) {
      await dialog.showMessageBox({
        type: 'info',
        message: `${work.helperName} is still working on “${work.taskTitle}”`,
        detail: 'Restart when it finishes, or quit Karto to stop it. The update installs when Karto quits',
        buttons: ['OK'],
      })
      return
    }
    await Promise.all(BrowserWindow.getAllWindows().map(flushWindow))
    quitting = true
    updates?.install()
  }
  const checkForUpdates = async (): Promise<void> => {
    if (!updates) return
    const answer = await updates.check()
    if (answer.kind === 'ready') {
      const result = await dialog.showMessageBox({ type: 'info', message: `Karto ${answer.version} is ready`, detail: 'It installs when Karto restarts', buttons: ['Restart Now', 'Later'], defaultId: 0, cancelId: 1 })
      if (result.response === 0) await installUpdate()
      return
    }
    await dialog.showMessageBox(answer.kind === 'current'
      ? { type: 'info', message: 'Karto is up to date', detail: `Version ${FLOW_VERSION}`, buttons: ['OK'] }
      : { type: 'warning', message: 'Could not check for updates', detail: 'Check your connection and try again', buttons: ['OK'] })
  }
  ipcMain.handle(IPC.readyUpdate, () => readyVersion.current())
  ipcMain.handle(IPC.installUpdate, () => installUpdate())
  installAppMenu()
  if (process.platform === 'darwin' && app.isPackaged && !process.env.FLOW_E2E) {
    void import('electron-updater').then(({ default: electronUpdater }) => {
      updates = createUpdates(electronUpdater.autoUpdater, updateRow)
      updateRow({ kind: 'idle' })
      updates.start()
    }).catch((error: unknown) => console.warn('Karto: updates are off:', error))
  }
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIconPath())
  ipcMain.on(IPC.respondClose, (_event, id: unknown, choice: unknown) => {
    if (typeof id !== 'string') return
    const resolveChoice = closeWaiters.get(id)
    if (!resolveChoice) return
    closeWaiters.delete(id)
    resolveChoice(choice === 'keep' || choice === 'quit' || choice === 'cancel' ? choice : 'cancel')
  })
  const window = createWindow()
  attachClose(window)
  const controller = createVaultController({
    settingsDirectory,
    pickDirectory: pickDirectory(window),
    pickIconFile: pickIconFile(window),
    pickZipFile: pickZipFile(window),
    pickBackupFolder: pickBackupFolder(window),
    endpointFile: join(settingsDirectory, 'mcp-endpoint'),
    indexEngine: workerIndexEngine(settingsDirectory) ?? localIndexEngine(settingsDirectory),
    onVaultLost: () => {
      for (const open of BrowserWindow.getAllWindows()) {
        if (!open.isDestroyed()) open.webContents.send(IPC.sessionChanged)
      }
    },
  })
  const wakeQueue = registerRunIpc(settingsDirectory)
  // Voice notes spoken into a linked source (Daisy) land in the inbox: on start, when the source's folder
  // changes, and once a minute in case a change went unseen.
  let importing = false
  let importTimer: ReturnType<typeof setTimeout> | null = null
  const runVoiceImport = (): void => {
    if (importing) return
    const root = readLocalSettings(settingsDirectory).settings.vaultPath
    if (!root) return
    importing = true
    try {
      const result = importVoiceNotes(root, settingsDirectory, (source, item) => itemText(root, item, source.manifest))
      if (result.message) console.warn('Karto: a voice note could not be taken:', result.message)
    } catch (error) {
      console.warn('Karto: voice notes were not checked:', error)
    } finally {
      importing = false
    }
  }
  const scheduleVoiceImport = (): void => {
    if (importTimer) clearTimeout(importTimer)
    importTimer = setTimeout(() => {
      importTimer = null
      runVoiceImport()
    }, 1_500)
  }
  // Tasks changed by an agent writing files are noticed a moment after the folder settles.
  let observeTimer: NodeJS.Timeout | null = null
  const observeNow = (): void => {
    const read = readLocalSettings(settingsDirectory)
    const vaultRoot = read.readable ? read.settings.vaultPath : null
    if (!vaultRoot) return
    try {
      observeTasks({ supportDirectory: settingsDirectory, vaultRoot, workspace: loadWorkspace({ vaultRoot, supportDirectory: settingsDirectory }) })
    } catch {
      // A folder that cannot be read right now is looked at again on the next change.
    }
  }
  const scheduleObserve = (): void => {
    if (observeTimer) clearTimeout(observeTimer)
    observeTimer = setTimeout(() => {
      observeTimer = null
      observeNow()
    }, 1_500)
  }
  setTimeout(observeNow, 4_000)
  // Lost runs and old suggestions are looked at once soon after start, not only after the folder next changes.
  setTimeout(wakeQueue, 5_000)
  controller.startWatching((event) => {
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.webContents.send(IPC.vaultChanged, event)
    }
    // A task assigned in Karto or edited in another app may be one a helper picks up on its own.
    wakeQueue()
    sync?.folderChanged()
    shares?.folderChanged()
    scheduleObserve()
    if (event.relativePaths.length === 0 || event.relativePaths.some((path) => /(^|\/)(Sessions|Projects)\/|\.linked-source\.json$/.test(path))) scheduleVoiceImport()
  })
  setTimeout(runVoiceImport, 3_000)
  setInterval(runVoiceImport, 60_000)
  // The folder's history: a snapshot of what changed every ten minutes, and the backup folder after it.
  setTimeout(() => void controller.snapshotTick(), 20_000)
  setInterval(() => void controller.snapshotTick(), 10 * 60_000)
  registerVaultIpc(controller)
  // The window may have been closed while Karto stayed in the Dock; then a new one opens.
  const forward = (): BrowserWindow => {
    let open = BrowserWindow.getAllWindows()[0]
    if (!open) {
      open = createWindow()
      attachClose(open)
      loadWindow(open)
    }
    if (open.isMinimized()) open.restore()
    open.show()
    app.focus({ steal: true })
    open.focus()
    return open
  }
  bringForward = forward
  const forwardWith = (channel: string): void => {
    const { webContents } = forward()
    if (webContents.isLoading()) webContents.once('did-finish-load', () => webContents.send(channel))
    else webContents.send(channel)
  }
  // ⌥Space anywhere on the Mac: Karto comes forward with the capture box open.
  if (!process.env.FLOW_E2E) {
    const registered = globalShortcut.register('Alt+Space', () => forwardWith(IPC.captureRequest))
    if (!registered) console.warn('Karto: the ⌥Space shortcut is taken by another app')
  }
  // The day's reminders: checked once a minute, each fired once a day, only while Karto runs.
  const fired: { morning?: string; afternoon?: string } = {}
  const tick = async (): Promise<void> => {
    const settings = readLocalSettings(settingsDirectory).settings
    const now = new Date()
    const kind = reminderDue(now, { morning: settings.morningReminder, afternoon: settings.afternoonReminder }, fired)
    if (!kind || !Notification.isSupported()) return
    fired[kind] = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const summary = await controller.todaySummary()
    const title = kind === 'morning' ? (summary.count === 0 ? 'Nothing is due today' : `Your tasks for today: ${summary.count}`) : (summary.open === 0 ? 'Today is clear' : `Still open today: ${summary.open}`)
    const notice = new Notification({ title, body: summary.titles.join(' · '), silent: false })
    notice.on('click', () => forwardWith(IPC.showToday))
    notice.show()
  }
  if (!process.env.FLOW_E2E) setInterval(() => void tick(), 60_000)
  const notifyRuns = (): void => {
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.webContents.send(IPC.runsChanged)
    }
  }
  registerAgentsIpc(settingsDirectory, notifyRuns)
  registerRelayIpc(settingsDirectory, notifyRuns)
  registerMeetingsIpc(settingsDirectory, notifyRuns)
  registerPocketIpc(settingsDirectory, pickPocketFiles(), notifyRuns)
  sync = registerSyncIpc(settingsDirectory, () => undefined)
  shares = registerShareIpc(settingsDirectory, async () => {
    // Every file as a base sees it: an empty base reads them all.
    const read = await controller.readBase('', '')
    return read.ok ? read.notes : null
  }, async (relativePath, key, value) => (await controller.setNoteProperty({ relativePath, key, value }, 'Someone with the link')).ok)
  registerPinnedIpc(settingsDirectory)
  // Agents that come to Karto (Codex, Claude, Cursor) reach it here, on 127.0.0.1 only.
  void startMcpServer({
    supportDirectory: settingsDirectory,
    vaultRoot: () => readLocalSettings(settingsDirectory).settings.vaultPath,
    onActivity: notifyRuns,
  }).then((handle) => {
    mcpServer = handle
  }, (error: unknown) => {
    console.error('Karto MCP server did not start:', error)
  })
  loadWindow(window)

  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const next = createWindow()
      attachClose(next)
      loadWindow(next)
    }
  })

  app.on('before-quit', (event) => {
    if (quitting) return
    const work = findActiveWork(settingsDirectory)
    if (!work) {
      // A window close handler that defers would cancel this quit, and on macOS closing the last
      // window does not quit. Save open notes here, then quit once.
      event.preventDefault()
      void Promise.all(BrowserWindow.getAllWindows().map(flushWindow)).then(() => {
        quitting = true
        app.quit()
      })
      return
    }
    event.preventDefault()
    const open = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!open || open.isDestroyed()) {
      void dialog.showMessageBox({
        type: 'question',
        message: `${work.helperName} is still working on “${work.taskTitle}”`,
        detail: 'Quitting stops that work. The task will not be marked Done, and Karto will not start it again when you reopen the app',
        buttons: ['Quit and stop', 'Keep Karto open'],
        defaultId: 1,
        cancelId: 1,
      }).then((result) => {
        if (result.response !== 0) return
        void stopWork(work).then(() => {
          quitting = true
          app.quit()
        })
      })
      return
    }
    void settleClose(open, 'quit')
  })
}).catch((error: unknown) => {
  console.error(error)
  app.exit(1)
})

app.on('will-quit', () => {
  void mcpServer?.close()
})

app.on('window-all-closed', () => {
  if (process.platform === 'darwin' || keepHelpers) return
  app.quit()
})
