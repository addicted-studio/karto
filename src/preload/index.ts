import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { FlowBridge } from '../shared/bridge'
import { IPC } from '../shared/ipc'
import { FLOW_VERSION } from '../shared/version'

const bridge: FlowBridge = {
  versions: {
    app: FLOW_VERSION,
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node ?? '',
  },
  getSession: () => ipcRenderer.invoke(IPC.getSession),
  chooseVault: () => ipcRenderer.invoke(IPC.chooseVault),
  startVault: () => ipcRenderer.invoke(IPC.startVault),
  confirmVault: (action) => ipcRenderer.invoke(IPC.confirmVault, action),
  cancelVaultPrompt: () => ipcRenderer.invoke(IPC.cancelVaultPrompt),
  forgetVault: () => ipcRenderer.invoke(IPC.forgetVault),
  retryVault: () => ipcRenderer.invoke(IPC.retryVault),
  listDirectory: (relativePath) => ipcRenderer.invoke(IPC.listDirectory, relativePath),
  readNote: (relativePath) => ipcRenderer.invoke(IPC.readNote, relativePath),
  saveNote: (input) => ipcRenderer.invoke(IPC.saveNote, input),
  renameNote: (input) => ipcRenderer.invoke(IPC.renameNote, input),
  holdNoteConflict: (input) => ipcRenderer.invoke(IPC.holdNoteConflict, input),
  listVersions: (relativePath) => ipcRenderer.invoke(IPC.listVersions, relativePath),
  readVersion: (relativePath, versionId) => ipcRenderer.invoke(IPC.readVersion, relativePath, versionId),
  restoreVersion: (input) => ipcRenderer.invoke(IPC.restoreVersion, input),
  dismissNoteConflicts: (relativePath) => ipcRenderer.invoke(IPC.dismissNoteConflicts, relativePath),
  rebuildIndex: () => ipcRenderer.invoke(IPC.rebuildIndex),
  onVaultChanged: (listener) => {
    const wrapped = (_event: unknown, payload: { relativePaths: string[] }): void => listener(payload)
    ipcRenderer.on(IPC.vaultChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.vaultChanged, wrapped)
  },
  searchNames: (query) => ipcRenderer.invoke(IPC.searchNames, query),
  recentNotes: () => ipcRenderer.invoke(IPC.recentNotes),
  quickItems: () => ipcRenderer.invoke(IPC.quickItems),
  existingPaths: (paths) => ipcRenderer.invoke(IPC.existingPaths, paths),
  pdfInfo: (relativePath) => ipcRenderer.invoke(IPC.pdfInfo, relativePath),
  pdfPart: (relativePath, start, end, stamp) => ipcRenderer.invoke(IPC.pdfPart, relativePath, start, end, stamp),
  closeWindow: () => ipcRenderer.send(IPC.closeWindow),
  getWorkspace: () => ipcRenderer.invoke(IPC.getWorkspace),
  createTask: (input) => ipcRenderer.invoke(IPC.createTask, input),
  updateTask: (input) => ipcRenderer.invoke(IPC.updateTask, input),
  moveTask: (input) => ipcRenderer.invoke(IPC.moveTask, input),
  reorderColumn: (input) => ipcRenderer.invoke(IPC.reorderColumn, input),
  createProject: (input) => ipcRenderer.invoke(IPC.createProject, input),
  updateProject: (input) => ipcRenderer.invoke(IPC.updateProject, input),
  placeProject: (input) => ipcRenderer.invoke(IPC.placeProject, input),
  deleteProject: (input) => ipcRenderer.invoke(IPC.deleteProject, input),
  updateBoard: (board) => ipcRenderer.invoke(IPC.updateBoard, board),
  createBoard: (input) => ipcRenderer.invoke(IPC.createBoard, input),
  deleteBoard: (boardId) => ipcRenderer.invoke(IPC.deleteBoard, boardId),
  dismissConflict: (conflictId) => ipcRenderer.invoke(IPC.dismissConflict, conflictId),
  finishOnboarding: () => ipcRenderer.invoke(IPC.finishOnboarding),
  resetOnboarding: () => ipcRenderer.invoke(IPC.resetOnboarding),
  setTheme: (theme) => ipcRenderer.invoke(IPC.setTheme, theme),
  setReminders: (reminders) => ipcRenderer.invoke(IPC.setReminders, reminders),
  capture: (line, context) => ipcRenderer.invoke(IPC.capture, line, context ?? null),
  onShowToday: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.showToday, wrapped)
    return () => ipcRenderer.removeListener(IPC.showToday, wrapped)
  },
  onCaptureRequest: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.captureRequest, wrapped)
    return () => ipcRenderer.removeListener(IPC.captureRequest, wrapped)
  },
  resolveAsset: (target, notePath) => ipcRenderer.invoke(IPC.resolveAsset, target, notePath),
  resolveNoteLink: (target, notePath, create) => ipcRenderer.invoke(IPC.resolveNoteLink, target, notePath, create),
  revealPath: (path) => ipcRenderer.invoke(IPC.revealPath, path),
  chooseProjectIcon: (projectId) => ipcRenderer.invoke(IPC.chooseProjectIcon, projectId),
  projectIconSrc: (projectId) => ipcRenderer.invoke(IPC.projectIconSrc, projectId),
  attachTaskLink: (input) => ipcRenderer.invoke(IPC.attachTaskLink, input),
  listTags: () => ipcRenderer.invoke(IPC.listTags),
  readBase: (relativePath, source) => ipcRenderer.invoke(IPC.readBase, relativePath, source),
  importNotionExport: () => ipcRenderer.invoke(IPC.importNotionExport),
  importChatGptExport: () => ipcRenderer.invoke(IPC.importChatGptExport),
  backupStatus: () => ipcRenderer.invoke(IPC.backupStatus),
  snapshotNow: () => ipcRenderer.invoke(IPC.snapshotNow),
  setHistoryEnabled: (enabled) => ipcRenderer.invoke(IPC.setHistoryEnabled, enabled),
  chooseBackupFolder: () => ipcRenderer.invoke(IPC.chooseBackupFolder),
  clearBackupFolder: () => ipcRenderer.invoke(IPC.clearBackupFolder),
  machineSnapshot: () => ipcRenderer.invoke(IPC.machineSnapshot),
  setKeepFree: (share) => ipcRenderer.invoke(IPC.setKeepFree, share),
  stopBuilds: () => ipcRenderer.invoke(IPC.stopBuilds),
  pocketList: () => ipcRenderer.invoke(IPC.pocketList),
  pocketAdd: (input) => ipcRenderer.invoke(IPC.pocketAdd, input),
  pocketPick: (pocketId) => ipcRenderer.invoke(IPC.pocketPick, pocketId),
  pocketRemove: (itemId) => ipcRenderer.invoke(IPC.pocketRemove, itemId),
  pocketMove: (input) => ipcRenderer.invoke(IPC.pocketMove, input),
  pocketCreate: (name) => ipcRenderer.invoke(IPC.pocketCreate, name),
  pocketRename: (input) => ipcRenderer.invoke(IPC.pocketRename, input),
  pocketDelete: (pocketId) => ipcRenderer.invoke(IPC.pocketDelete, pocketId),
  pocketAgents: (input) => ipcRenderer.invoke(IPC.pocketAgents, input),
  syncStatus: () => ipcRenderer.invoke(IPC.syncStatus),
  syncSetUp: (input) => ipcRenderer.invoke(IPC.syncSetUp, input),
  syncJoin: (code) => ipcRenderer.invoke(IPC.syncJoin, code),
  syncNow: () => ipcRenderer.invoke(IPC.syncNow),
  syncResolve: (input) => ipcRenderer.invoke(IPC.syncResolve, input),
  syncPairing: () => ipcRenderer.invoke(IPC.syncPairing),
  syncDisconnect: () => ipcRenderer.invoke(IPC.syncDisconnect),
  pocketCopy: (itemId) => ipcRenderer.invoke(IPC.pocketCopy, itemId),
  pocketDrag: (itemId) => ipcRenderer.send(IPC.pocketDrag, itemId),
  pocketOpen: (itemId) => ipcRenderer.invoke(IPC.pocketOpen, itemId),
  pocketReveal: (itemId) => ipcRenderer.invoke(IPC.pocketReveal, itemId),
  filePath: (file) => {
    try {
      const path = webUtils.getPathForFile(file)
      return path.length > 0 ? path : null
    } catch {
      return null
    }
  },
  writeAgentGuide: () => ipcRenderer.invoke(IPC.writeAgentGuide),
  backlinks: (relativePath) => ipcRenderer.invoke(IPC.backlinks, relativePath),
  vaultGraph: () => ipcRenderer.invoke(IPC.vaultGraph),
  setNoteProperty: (input) => ipcRenderer.invoke(IPC.setNoteProperty, input),
  setBaseView: (input) => ipcRenderer.invoke(IPC.setBaseView, input),
  ensureContentPlan: (input) => ipcRenderer.invoke(IPC.ensureContentPlan, input),
  ensureFolderBase: (input) => ipcRenderer.invoke(IPC.ensureFolderBase, input),
  ensureClients: () => ipcRenderer.invoke(IPC.ensureClients),
  dailyPath: () => ipcRenderer.invoke(IPC.dailyPath),
  dailyNote: () => ipcRenderer.invoke(IPC.dailyNote),
  readCanvas: (relativePath) => ipcRenderer.invoke(IPC.readCanvas, relativePath),
  saveCanvas: (input) => ipcRenderer.invoke(IPC.saveCanvas, input),
  createCanvas: (input) => ipcRenderer.invoke(IPC.createCanvas, input),
  resolveCanvasLink: (target, notePath) => ipcRenderer.invoke(IPC.resolveCanvasLink, target, notePath),
  projectMap: (projectId) => ipcRenderer.invoke(IPC.projectMap, projectId),
  projectsFiles: () => ipcRenderer.invoke(IPC.projectsFiles),
  setProjectRight: (projectId, right) => ipcRenderer.invoke(IPC.setProjectRight, projectId, right),
  listTemplates: () => ipcRenderer.invoke(IPC.listTemplates),
  createNote: (input) => ipcRenderer.invoke(IPC.createNote, input),
  createPage: (input) => ipcRenderer.invoke(IPC.createPage, input),
  placePage: (input) => ipcRenderer.invoke(IPC.placePage, input),
  placeEntry: (input) => ipcRenderer.invoke(IPC.placeEntry, input),
  moveItem: (input) => ipcRenderer.invoke(IPC.moveItem, input),
  renamePage: (input) => ipcRenderer.invoke(IPC.renamePage, input),
  openTrailTarget: (target) => ipcRenderer.invoke(IPC.openTrailTarget, target),
  linkPreview: (url) => ipcRenderer.invoke(IPC.linkPreview, url),
  saveNoteImage: (input) => ipcRenderer.invoke(IPC.saveNoteImage, input),
  taskObserved: () => ipcRenderer.invoke(IPC.taskObserved),
  createHelper: (input) => ipcRenderer.invoke(IPC.createHelper, input),
  updateHelper: (id, input) => ipcRenderer.invoke(IPC.updateHelper, id, input),
  deleteHelper: (id) => ipcRenderer.invoke(IPC.deleteHelper, id),
  listContextFiles: () => ipcRenderer.invoke(IPC.listContextFiles),
  getActivity: () => ipcRenderer.invoke(IPC.getActivity),
  getRun: (runId) => ipcRenderer.invoke(IPC.getRun, runId),
  startRun: (input) => ipcRenderer.invoke(IPC.startRun, input),
  answerRun: (input) => ipcRenderer.invoke(IPC.answerRun, input),
  interruptRun: (runId) => ipcRenderer.invoke(IPC.interruptRun, runId),
  leaveRun: (runId) => ipcRenderer.invoke(IPC.leaveRun, runId),
  claudeKeyStatus: () => ipcRenderer.invoke(IPC.claudeKeyStatus),
  saveClaudeKey: (key) => ipcRenderer.invoke(IPC.saveClaudeKey, key),
  clearClaudeKey: () => ipcRenderer.invoke(IPC.clearClaudeKey),
  grokWebhookStatus: (helperId) => ipcRenderer.invoke(IPC.grokWebhookStatus, helperId),
  saveGrokWebhook: (helperId, url, key) => ipcRenderer.invoke(IPC.saveGrokWebhook, helperId, url, key),
  clearGrokWebhook: (helperId) => ipcRenderer.invoke(IPC.clearGrokWebhook, helperId),
  attachResult: (runId, text) => ipcRenderer.invoke(IPC.attachResult, runId, text),
  agentsSnapshot: () => ipcRenderer.invoke(IPC.agentsSnapshot),
  connectAgentClient: (kind, helperId) => ipcRenderer.invoke(IPC.connectAgentClient, kind, helperId),
  disconnectAgentClient: (kind) => ipcRenderer.invoke(IPC.disconnectAgentClient, kind),
  setConnectionHelper: (kind, helperId) => ipcRenderer.invoke(IPC.setConnectionHelper, kind, helperId),
  agentConfig: (helperId, kind) => ipcRenderer.invoke(IPC.agentConfig, helperId, kind),
  agentProposals: () => ipcRenderer.invoke(IPC.agentProposals),
  createProjectJournal: (projectId) => ipcRenderer.invoke(IPC.createProjectJournal, projectId),
  hookPreview: (kind, on) => ipcRenderer.invoke(IPC.hookPreview, kind, on),
  setHook: (kind, on) => ipcRenderer.invoke(IPC.setHook, kind, on),
  createAgentRules: (text) => ipcRenderer.invoke(IPC.createAgentRules, text),
  agentsMdPlan: (helperId) => ipcRenderer.invoke(IPC.agentsMdPlan, helperId),
  agentsMdApply: (helperId) => ipcRenderer.invoke(IPC.agentsMdApply, helperId),
  meetingsSnapshot: () => ipcRenderer.invoke(IPC.meetingsSnapshot),
  linkSource: (input) => ipcRenderer.invoke(IPC.linkSource, input),
  unlinkSource: (linkId) => ipcRenderer.invoke(IPC.unlinkSource, linkId),
  dismissSourceSuggestion: (input) => ipcRenderer.invoke(IPC.dismissSourceSuggestion, input),
  acknowledgeSourceRename: (input) => ipcRenderer.invoke(IPC.acknowledgeSourceRename, input),
  setMeetingProject: (input) => ipcRenderer.invoke(IPC.setMeetingProject, input),
  readMeeting: (sourceId, meetingId) => ipcRenderer.invoke(IPC.readMeeting, sourceId, meetingId),
  openMeeting: (sourceId, meetingId) => ipcRenderer.invoke(IPC.openMeeting, sourceId, meetingId),
  createTaskFromMeeting: (input) => ipcRenderer.invoke(IPC.createTaskFromMeeting, input),
  openBotChat: (helperId) => ipcRenderer.invoke(IPC.openBotChat, helperId),
  acceptProposal: (proposalId) => ipcRenderer.invoke(IPC.acceptProposal, proposalId),
  rejectProposal: (proposalId) => ipcRenderer.invoke(IPC.rejectProposal, proposalId),
  onRunsChanged: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.runsChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.runsChanged, wrapped)
  },
  shareStatus: (relativePath) => ipcRenderer.invoke(IPC.shareStatus, relativePath),
  shareCreate: (relativePath) => ipcRenderer.invoke(IPC.shareCreate, relativePath),
  shareStop: (relativePath) => ipcRenderer.invoke(IPC.shareStop, relativePath),
  shareSetEdit: (relativePath, edit) => ipcRenderer.invoke(IPC.shareSetEdit, relativePath, edit),
  pinnedPages: () => ipcRenderer.invoke(IPC.pinnedPages),
  pinPage: (text) => ipcRenderer.invoke(IPC.pinPage, text),
  unpinPage: (id) => ipcRenderer.invoke(IPC.unpinPage, id),
  copiedShareLink: () => ipcRenderer.invoke(IPC.copiedShareLink),
  onPinnedChanged: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.pinnedChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.pinnedChanged, wrapped)
  },
  shareList: () => ipcRenderer.invoke(IPC.shareList),
  shareStopLink: (id) => ipcRenderer.invoke(IPC.shareStopLink, id),
  onShareChanged: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.shareChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.shareChanged, wrapped)
  },
  relayStatus: () => ipcRenderer.invoke(IPC.relayStatus),
  relayEnable: (helperId) => ipcRenderer.invoke(IPC.relayEnable, helperId),
  relayDisable: () => ipcRenderer.invoke(IPC.relayDisable),
  relayRevoke: () => ipcRenderer.invoke(IPC.relayRevoke),
  relayConnect: () => ipcRenderer.invoke(IPC.relayConnect),
  relayAnswer: (input) => ipcRenderer.invoke(IPC.relayAnswer, input),
  onRelayChanged: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.relayChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.relayChanged, wrapped)
  },
  onMenu: (listener) => {
    const wrapped = (_event: unknown, action: 'open-folder' | 'settings' | 'find' | 'about' | 'new-task'): void => listener(action)
    ipcRenderer.on(IPC.menu, wrapped)
    return () => ipcRenderer.removeListener(IPC.menu, wrapped)
  },
  onClosePrompt: (listener) => {
    const wrapped = (_event: unknown, prompt: Parameters<typeof listener>[0]): void => listener(prompt)
    ipcRenderer.on(IPC.closePrompt, wrapped)
    return () => ipcRenderer.removeListener(IPC.closePrompt, wrapped)
  },
  respondClose: (id, choice) => ipcRenderer.send(IPC.respondClose, id, choice),
  onSessionChanged: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC.sessionChanged, wrapped)
    return () => ipcRenderer.removeListener(IPC.sessionChanged, wrapped)
  },
  readyUpdate: () => ipcRenderer.invoke(IPC.readyUpdate),
  onUpdateReady: (listener) => {
    const wrapped = (_event: unknown, version: string): void => listener(version)
    ipcRenderer.on(IPC.updateReady, wrapped)
    return () => ipcRenderer.removeListener(IPC.updateReady, wrapped)
  },
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
}

contextBridge.exposeInMainWorld('flow', bridge)
