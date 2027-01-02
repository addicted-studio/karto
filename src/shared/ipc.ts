import type { PdfProblem } from '../domain/pdf-link'
import type { RelayStatus } from './relay'
import type { PinnedPages, PinResult, SharedLink, ShareStatus } from './share'
import type { PlaceTarget } from './place'
import type { ProjectRight } from './project-rights'
import type { HistoryEntry } from './workspace'
import type { LinkPreview } from '../domain/link-preview'
import type { PageNode } from '../domain/pages'
import type { MachineView, StopBuildsResult } from './machine'
import type { PocketOpenResult, PocketResult } from './pocket'
import type { SyncPairingResult, SyncStatus } from './sync'
import type { BaseDefinition, BaseLayout, BaseNote } from '../domain/bases'
import type { AgentActionRow, AgentClientCard, AgentClientKind } from './agents'
import type { HelperInput, ZoneMode } from './helpers'
import type { MeetingsSnapshot } from './meetings'
import type { ActivitySnapshot, ProposalRecord, RunDetail } from './runs'
import type { BoardView, RevisionStamp } from './tasks'
import type {
  CreateBoardInput,
  DeleteProjectInput,
  MoveTaskInput,
  MutationResult,
  ProjectNameInput,
  ProjectPlaceInput,
  ProjectUpdateInput,
  ReorderInput,
  TaskInput,
  TaskUpdateInput,
  WorkspaceResult,
} from './workspace'

export interface FlowVersions {
  app: string
  electron: string
  chrome: string
  node: string
}

export type VaultState = 'none' | 'ready' | 'missing' | 'denied' | 'not_directory' | 'error'

export interface VaultSession {
  state: VaultState
  path: string | null
  name: string | null
  message: string | null
  settingsDirectory: string
  settingsReadable: boolean
  onboardingDone: boolean
  /** Light, dark, or follow the system. */
  theme: ThemeChoice
  /** The 09:00 "tasks for today" notice and the 15:00 "still open" one. */
  reminders: { morning: boolean; afternoon: boolean }
}

/** One line captured: a note in inbox/ or a task in the Inbox. */
export interface CaptureContext {
  projectId: string | null
  area: 'work' | 'personal' | null
}

export interface CaptureResult {
  ok: boolean
  kind: 'note' | 'task' | null
  relativePath: string | null
  taskId: string | null
  message: string | null
  /** Where a task went, in words: "Atlas · Personal · Codex", or "the Inbox". */
  place?: string | null
}

export type ThemeChoice = 'system' | 'light' | 'dark'

export type MenuAction =
  | 'open-folder' | 'settings' | 'find' | 'about' | 'new-task'
  | 'go-to' | 'new-tab' | 'close-tab' | 'reopen-tab' | 'next-tab' | 'previous-tab'
  | `tab-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`

export type CloseChoice = 'keep' | 'quit' | 'cancel'

export interface ClosePrompt {
  id: string
  reason: 'window' | 'quit'
  helperName: string
  taskTitle: string
  title: string
  message: string
  detail: string
  choices: Array<{ id: CloseChoice; label: string; primary: boolean }>
}

export interface AssetLookup {
  status: 'found' | 'missing' | 'denied' | 'not_image'
  src: string | null
  message: string
}

/** Where a `[[wiki link]]` points. `created` when the note did not exist and `create` was asked for. */
export interface NoteLinkResult {
  status: 'found' | 'created' | 'missing' | 'not_ready' | 'error'
  /** Vault-relative path of the note, for `found` and `created`; for `missing`, where a new note would go. */
  relativePath: string | null
  heading: string | null
  message: string | null
}

/** What Go to… looks through: notes with their other names, canvases, bases and PDFs. */
export interface QuickItemsResult {
  ok: boolean
  files: Array<{ path: string; kind: 'note' | 'canvas' | 'base' | 'pdf'; aliases: string[] }>
}

export interface PdfInfoResult {
  ok: boolean
  size: number
  /** Changes when the file does. */
  stamp: string | null
  code: 'ok' | PdfProblem
  message: string | null
}

export interface PdfPartResult {
  ok: boolean
  bytes: Uint8Array | null
  code: 'ok' | PdfProblem
  message: string | null
}

/** Today's daily note: `created` the first time, `found` after. */
export interface DailyNoteResult {
  status: 'found' | 'created' | 'not_ready' | 'error'
  relativePath: string | null
  message: string | null
}

/** A `.canvas` file read, saved or made. `conflict` carries the text on disk. */
export interface CanvasResult {
  ok: boolean
  code: 'ok' | 'saved' | 'unchanged' | 'created' | 'conflict' | 'missing' | 'invalid' | 'read_only' | 'too_large' | 'exists' | 'error' | 'not_ready'
  relativePath: string
  text: string | null
  revision: RevisionStamp | null
  message: string | null
}

export interface CanvasSaveInput {
  relativePath: string
  text: string
  expected: RevisionStamp
}

export interface TemplateListResult {
  ok: boolean
  /** Names without `.md`, from `templates/`. */
  templates: string[]
}

export interface CreateNoteInput {
  /** A template's name from `templates/`, or null for an empty note. */
  template: string | null
  /** Vault-relative folder, '' for the root. */
  folder: string
  name: string
}

export type VaultChoiceAction = 'use-chosen' | 'use-child'

export interface VaultPromptAction {
  id: VaultChoiceAction
  label: string
  path: string
  detail: string
  primary: boolean
}

export interface VaultPrompt {
  summary: string
  detail: string
  chosenPath: string
  defaultAction: VaultChoiceAction
  actions: VaultPromptAction[]
}

export interface VaultOpenResult {
  session: VaultSession
  prompt: VaultPrompt | null
  notice: string | null
  error: string | null
}

export type TreeKind = 'directory' | 'note' | 'file'

export interface ProjectsFilesResult {
  ok: boolean
  files: Record<string, { home: TreeEntry[]; related: TreeEntry[] }>
  rights: Record<string, ProjectRight>
  /** Each project's pages: its root page and the pages inside, by project id. */
  pages?: Record<string, PageNode>
}

export interface PageCreateInput {
  projectId: string
  /** The page to add inside, by its note path; null for the project's own page. */
  parent: string | null
  /** The name wanted; Untitled when left out. Made free when taken. */
  name?: string | null
}

export interface ItemMoveInput {
  /** The note, file or folder that moves; for a page, its note path: the pages inside go with it. */
  item: string
  page: boolean
  /** The folder it goes into; empty for the top. */
  folder: string
  /** The folder is a project's or a page's, where only notes show. */
  intoPage: boolean
}

export interface ItemMoveResult {
  ok: boolean
  /** Old and new paths of what moved, the item first. */
  moved: Array<[string, string]>
  /** Why it did not move, or what could not follow it. */
  message: string | null
}

/** `parent`, `page` and `target` are note paths. */
export interface PagePlaceInput extends PlaceTarget {
  projectId: string
  parent: string
  page: string
}

/** `name` and `target` are names inside the folder `parent`. */
export interface EntryPlaceInput extends PlaceTarget {
  parent: string
  name: string
}

export interface PageCreateResult {
  ok: boolean
  relativePath: string | null
  title: string | null
  message: string | null
}

export interface TreeEntry {
  name: string
  relativePath: string
  kind: TreeKind
}

export type DirectoryCode = 'ok' | 'denied' | 'missing' | 'not_ready' | 'invalid_path' | 'error'

export interface DirectoryResult {
  ok: boolean
  relativePath: string
  entries: TreeEntry[]
  code: DirectoryCode
  message: string | null
}

export type NoteCode =
  | 'ok'
  | 'too_large'
  | 'read_only'
  | 'icloud'
  | 'not_text'
  | 'not_utf8'
  | 'denied'
  | 'missing'
  | 'not_ready'
  | 'invalid_path'
  | 'directory'
  | 'error'

export interface NoteResult {
  ok: boolean
  relativePath: string
  bytes: number | null
  text: string | null
  revision: RevisionStamp | null
  code: NoteCode
  message: string | null
}

export interface NoteSaveInput {
  relativePath: string
  text: string
  expected: RevisionStamp
}

export interface NoteRenameInput {
  relativePath: string
  nextTitle: string
  expected: RevisionStamp
}

export interface NoteVersionInfo {
  id: string
  bytes: number
  savedAtMs: number
  /** Who wrote this version, when Karto knows: You, or the agent and its app. */
  who?: string | null
}

export interface NoteVersionsResult {
  ok: boolean
  relativePath: string
  versions: NoteVersionInfo[]
  message: string | null
}

export interface NoteVersionTextResult {
  ok: boolean
  relativePath: string
  versionId: string
  text: string | null
  message: string | null
}

export interface NoteWriteResult {
  ok: boolean
  code: string
  message: string | null
  relativePath: string
  revision: RevisionStamp | null
  text: string | null
  versionId: string | null
  conflict: {
    id: string
    path: string
    message: string
    disk: string
    attemptedTitle: string
    attemptedBody: string
  } | null
}

export interface IndexRebuildResult {
  ok: boolean
  notes: number
  milliseconds: number
  message: string | null
}

export interface VaultChangeEvent {
  relativePaths: string[]
}

export interface SearchMatch {
  name: string
  relativePath: string
  kind: TreeKind
  title: string | null
  snippet: string | null
}

/** The folder's history and its backup, for Settings → Backups. */
export interface BackupStatus {
  git: { ok: true; version: string } | { ok: false; message: string }
  history: boolean
  snapshots: number
  lastSnapshotAt: number | null
  historyBytes: number
  historyPath: string | null
  folder: string | null
  lastBackupAt: number | null
  message: string | null
}

export interface ImportResult {
  ok: boolean
  /** `cancelled` when the dialog was closed. */
  code: 'ok' | 'cancelled' | 'not_ready' | 'error'
  imported: number
  skipped: number
  /** Links inside imported pages that now point at imported files. */
  links: number
  folder: string | null
  message: string | null
}

export interface BaseResult {
  ok: boolean
  relativePath: string
  base: BaseDefinition | null
  notes: BaseNote[]
  message: string | null
}

export interface TagListResult {
  ok: boolean
  tags: Array<{ tag: string; count: number }>
}

export interface BacklinksResult {
  ok: boolean
  relativePath: string
  links: Array<{ path: string; title: string; context: string }>
}

/** The notes graph: every note and every resolved link between two notes. */
export interface GraphResult {
  ok: boolean
  nodes: Array<{ path: string; title: string; degree: number; group?: string | null; kind?: 'note' | 'project' }>
  edges: Array<{ from: string; to: string }>
  dangling: number
  message: string | null
}

export interface SearchResult {
  ok: boolean
  query: string
  matches: SearchMatch[]
  truncated: boolean
  code: 'ok' | 'not_ready' | 'error'
  message: string | null
}

export interface RecentNote {
  name: string
  relativePath: string
  modifiedAtMs: number
}

export interface RecentNotesResult {
  ok: boolean
  notes: RecentNote[]
  truncated: boolean
  code: 'ok' | 'not_ready' | 'error'
  message: string | null
}

export interface ContextFileList {
  ok: boolean
  files: Array<{ path: string; name: string }>
  message: string | null
}

/** Whether a Claude API key is saved. The key itself never reaches the window. */
export interface ClaudeKeyStatus {
  saved: boolean
  available: boolean
  message: string | null
}

/** Whether a Grok helper's routine webhook is saved. Only the host is shown; the key never reaches the window. */
export interface GrokWebhookStatus {
  saved: boolean
  host: string | null
  available: boolean
  message: string | null
}

/** The files Karto would write for a helper's AGENTS.md block, shown before anything is written. */
export interface AgentsMdPlanView {
  changes: Array<{ path: string; isNew: boolean; diff: string; reason: string }>
  notes: string[]
}

/** Everything the Agents screen shows. */
export interface AgentsSnapshot {
  ready: boolean
  /** Whether this Karto offers Claude on the web and phone. The beta does not. */
  online: boolean
  cards: AgentClientCard[]
  /** The user's rules for agents (AGENTS.md at the top of the folder), without Karto's block. Null when there are none. */
  rules: string | null
  helpers: Array<{ id: string; name: string; mode: ZoneMode; folders: string[] }>
  projects: Array<{ id: string; name: string; journalPath: string; journalExists: boolean }>
  actions: AgentActionRow[]
}

export interface RunActionResult {
  ok: boolean
  code: string
  message: string | null
  runId: string | null
}

export interface ReviewActionResult {
  ok: boolean
  code: string
  message: string | null
}

export interface FlowBridge {
  versions: FlowVersions
  getSession: () => Promise<VaultSession>
  chooseVault: () => Promise<VaultOpenResult>
  /** Makes a Karto folder in the home folder and opens it, or opens the one already there. */
  startVault: () => Promise<VaultOpenResult>
  confirmVault: (action: VaultChoiceAction) => Promise<VaultOpenResult>
  cancelVaultPrompt: () => Promise<VaultOpenResult>
  forgetVault: () => Promise<VaultSession>
  retryVault: () => Promise<VaultSession>
  listDirectory: (relativePath: string) => Promise<DirectoryResult>
  readNote: (relativePath: string) => Promise<NoteResult>
  saveNote: (input: NoteSaveInput) => Promise<NoteWriteResult>
  renameNote: (input: NoteRenameInput) => Promise<NoteWriteResult>
  holdNoteConflict: (input: NoteSaveInput) => Promise<NoteWriteResult>
  listVersions: (relativePath: string) => Promise<NoteVersionsResult>
  readVersion: (relativePath: string, versionId: string) => Promise<NoteVersionTextResult>
  restoreVersion: (input: NoteSaveInput & { versionId: string }) => Promise<NoteWriteResult>
  dismissNoteConflicts: (relativePath: string) => Promise<NoteWriteResult>
  rebuildIndex: () => Promise<IndexRebuildResult>
  onVaultChanged: (listener: (event: VaultChangeEvent) => void) => () => void
  searchNames: (query: string) => Promise<SearchResult>
  recentNotes: () => Promise<RecentNotesResult>
  quickItems: () => Promise<QuickItemsResult>
  /** Which of these paths are still in the folder. */
  existingPaths: (paths: string[]) => Promise<string[] | null>
  pdfInfo: (relativePath: string) => Promise<PdfInfoResult>
  /** Bytes from `start` up to `end`, one part at most; `stamp` is the one `pdfInfo` gave. */
  pdfPart: (relativePath: string, start: number, end: number, stamp: string) => Promise<PdfPartResult>
  /** Closes the window as its red button does, with the same question when agents work. */
  closeWindow: () => void
  getWorkspace: () => Promise<WorkspaceResult>
  createTask: (input: TaskInput) => Promise<MutationResult>
  updateTask: (input: TaskUpdateInput) => Promise<MutationResult>
  moveTask: (input: MoveTaskInput) => Promise<MutationResult>
  reorderColumn: (input: ReorderInput) => Promise<MutationResult>
  createProject: (input: ProjectNameInput) => Promise<MutationResult>
  updateProject: (input: ProjectUpdateInput) => Promise<MutationResult>
  /** A project put above or below another in the sidebar. */
  placeProject: (input: ProjectPlaceInput) => Promise<MutationResult>
  deleteProject: (input: DeleteProjectInput) => Promise<MutationResult>
  updateBoard: (board: BoardView) => Promise<MutationResult>
  createBoard: (input: CreateBoardInput) => Promise<MutationResult>
  deleteBoard: (boardId: string) => Promise<MutationResult>
  dismissConflict: (conflictId: string) => Promise<MutationResult>
  finishOnboarding: () => Promise<VaultSession>
  /** Shows Getting started on Home again. */
  resetOnboarding: () => Promise<VaultSession>
  /** Light, dark, or follow the system; saved in settings.json. */
  setTheme: (theme: ThemeChoice) => Promise<VaultSession>
  setReminders: (reminders: { morning: boolean; afternoon: boolean }) => Promise<VaultSession>
  /** One line from the capture box: a note in inbox/, or with a `!` a task in the Inbox. */
  /** `context` is where the box is open: a project board fills the project, a personal board the area. */
  capture: (line: string, context?: CaptureContext) => Promise<CaptureResult>
  /** Main asks the renderer to open Today (a reminder was clicked). */
  onShowToday: (listener: () => void) => () => void
  /** Main asks the renderer to open the capture box (the global shortcut). */
  onCaptureRequest: (listener: () => void) => () => void
  resolveAsset: (target: string, notePath: string) => Promise<AssetLookup>
  resolveNoteLink: (target: string, notePath: string, create: boolean) => Promise<NoteLinkResult>
  revealPath: (path: string) => Promise<{ ok: boolean; message: string | null }>
  /** Opens the file dialog, checks the image against the icon rules, copies it into `.karto/icons/`, and sets it. */
  chooseProjectIcon: (projectId: string) => Promise<MutationResult>
  /** A data URL for a project's image icon, or null. */
  projectIconSrc: (projectId: string) => Promise<string | null>
  /** Getting started: a Notion export (.zip) picked and copied into `Notion/`, names cleaned. */
  importNotionExport: () => Promise<ImportResult>
  /** Getting started: a ChatGPT data export zip → one note per chat under ChatGPT/, plus Memory.md. */
  importChatGptExport: () => Promise<ImportResult>
  backupStatus: () => Promise<BackupStatus>
  snapshotNow: () => Promise<BackupStatus>
  setHistoryEnabled: (enabled: boolean) => Promise<BackupStatus>
  chooseBackupFolder: () => Promise<BackupStatus>
  clearBackupFolder: () => Promise<BackupStatus>
  machineSnapshot: () => Promise<MachineView>
  /** How much of the disk agents are to keep free, in percent. */
  setKeepFree: (share: number) => Promise<void>
  stopBuilds: () => Promise<StopBuildsResult>
  pocketList: () => Promise<PocketResult>
  /** `beforeId` places what was dropped before that tile (null: last); left out, new files go last and the rest stay. `links` become notes in inbox/. */
  pocketAdd: (input: { pocketId: string; paths: string[]; links?: Array<{ url: string; title: string }>; beforeId?: string | null }) => Promise<PocketResult>
  pocketPick: (pocketId: string) => Promise<PocketResult>
  pocketRemove: (itemId: string) => Promise<PocketResult>
  pocketMove: (input: { pocketId: string; itemId: string; beforeId: string | null }) => Promise<PocketResult>
  pocketCreate: (name: string) => Promise<PocketResult>
  pocketRename: (input: { pocketId: string; name: string }) => Promise<PocketResult>
  pocketDelete: (pocketId: string) => Promise<PocketResult>
  pocketAgents: (input: { pocketId: string; agents: boolean }) => Promise<PocketResult>
  syncStatus: () => Promise<SyncStatus>
  /** Makes a new synced vault on a server from this folder. */
  /** With no server, Karto's own. */
  syncSetUp: (input?: { server: string; serverKey: string }) => Promise<SyncStatus>
  /** Joins a vault another device made, by its pairing code. */
  syncJoin: (code: string) => Promise<SyncStatus>
  syncNow: () => Promise<SyncStatus>
  syncResolve: (input: { path: string; keep: 'local' | 'remote' }) => Promise<SyncStatus>
  syncPairing: () => Promise<SyncPairingResult>
  syncDisconnect: () => Promise<SyncStatus>
  pocketCopy: (itemId: string) => Promise<{ ok: boolean; message: string | null }>
  pocketDrag: (itemId: string) => void
  pocketOpen: (itemId: string) => Promise<PocketOpenResult>
  pocketReveal: (itemId: string) => Promise<{ ok: boolean; message: string | null }>
  /** The absolute path of a File dropped from Finder (Electron's webUtils), or null. */
  filePath: (file: File) => string | null
  /** Getting started: writes the guide for agents into the vault and shows it in Finder. */
  writeAgentGuide: () => Promise<{ ok: boolean; relativePath: string | null; message: string | null }>
  /** A `.base` file read and the notes it can filter, for the Base screen. */
  /** With `source`, the base written in a note's own code block; `relativePath` is then that note. */
  readBase: (relativePath: string, source?: string) => Promise<BaseResult>
  /** Every tag in the vault with its note count, from the index. */
  listTags: () => Promise<TagListResult>
  /** Notes that link to a note, by path or file name, with the line each link is on. */
  backlinks: (relativePath: string) => Promise<BacklinksResult>
  /** The whole notes graph from the index. */
  vaultGraph: () => Promise<GraphResult>
  /** One frontmatter property of a note set (or cleared with null); a Base cell edit. */
  setNoteProperty: (input: { relativePath: string; key: string; value: string | number | boolean | string[] | null }) => Promise<NoteWriteResult>
  /** Changes one view of a `.base` file: its layout, what a board groups by, what a calendar places cards by. */
  setBaseView: (input: { relativePath: string; index: number; patch: { type?: BaseLayout; groupBy?: string | null; dateProperty?: string | null; calendarMode?: 'month' | 'week' } }) => Promise<NoteWriteResult>
  /** Makes Clients/ and Clients.base when they are missing; returns the base's path. */
  ensureClients: () => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  /** Makes a content plan when missing: `<folder>/<name>/` for its pages and `<folder>/<name>.base`; returns the base's path. */
  ensureContentPlan: (input: { folder: string; name: string }) => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  /** Makes `<folder>.base` beside a folder of pages when it is missing, with views read from their properties; returns its path. */
  ensureFolderBase: (input: { folder: string }) => Promise<{ ok: boolean; basePath: string | null; message: string | null }>
  /** Where today's note is, or will be: `Daily/`, or as the folder's Obsidian settings say. */
  dailyPath: () => Promise<string | null>
  /** Opens today's note under Daily/, making it from templates/daily.md when it is not there yet. */
  dailyNote: () => Promise<DailyNoteResult>
  readCanvas: (relativePath: string) => Promise<CanvasResult>
  saveCanvas: (input: CanvasSaveInput) => Promise<CanvasResult>
  createCanvas: (input: { folder: string; name: string }) => Promise<CanvasResult>
  /** The canvas a `![[Map.canvas]]` or `[[Map.canvas]]` in a note points at, or null. */
  resolveCanvasLink: (target: string, notePath: string) => Promise<{ relativePath: string | null }>
  /** A project's map, `Projects/<name>/Map.canvas`, made on first use. */
  projectMap: (projectId: string) => Promise<CanvasResult>
  /** Every project's own and related files, and what agents may do in each. */
  projectsFiles: () => Promise<ProjectsFilesResult>
  setProjectRight: (projectId: string, right: ProjectRight) => Promise<{ ok: boolean; message: string | null }>
  listTemplates: () => Promise<TemplateListResult>
  /** A new note, from a template or empty; refuses to overwrite. */
  createNote: (input: CreateNoteInput) => Promise<DailyNoteResult>
  /** A new page inside a project's page; the project's own note and folder are made when missing. */
  createPage: (input: PageCreateInput) => Promise<PageCreateResult>
  /** A page put above or below another inside the same page. */
  placePage: (input: PagePlaceInput) => Promise<{ ok: boolean; message: string | null }>
  /** A folder's row put above or below another; answers the folder as it is listed now. */
  placeEntry: (input: EntryPlaceInput) => Promise<DirectoryResult>
  /** Moves a row into another folder, with the links to it. */
  moveItem: (input: ItemMoveInput) => Promise<ItemMoveResult>
  /** A page renamed with its folder, its place in its parent's order and the links to it. */
  renamePage: (input: NoteRenameInput) => Promise<NoteWriteResult>
  /** One more line in the task's Trail, written by the user: a link with a label. */
  attachTaskLink: (input: { taskId: string; url: string; label: string }) => Promise<MutationResult>
  /** Opens a trail target: an https link in the browser, or a resume command in Terminal. */
  /** What a link is, for its card: title, a line about it, the site and a picture. Null when the site does not say or Karto will not ask it. */
  linkPreview: (url: string) => Promise<LinkPreview | null>
  /** Keeps a pasted or dropped picture beside the note and returns the line that shows it. */
  /** Changes to tasks that Karto saw happen outside it, by task id, oldest first. */
  taskObserved: () => Promise<Record<string, HistoryEntry[]>>
  saveNoteImage: (input: { notePath: string; name: string | null; mime: string; bytes: Uint8Array }) => Promise<{ ok: true; embed: string; relativePath: string } | { ok: false; message: string }>
  openTrailTarget: (target: { url: string } | { command: string }) => Promise<{ ok: boolean; message: string | null }>
  createHelper: (input: HelperInput) => Promise<MutationResult>
  updateHelper: (id: string, input: HelperInput) => Promise<MutationResult>
  deleteHelper: (id: string) => Promise<MutationResult>
  listContextFiles: () => Promise<ContextFileList>
  getActivity: () => Promise<ActivitySnapshot>
  getRun: (runId: string) => Promise<RunDetail | null>
  startRun: (input: { taskId: string; helperId: string; contextPaths: string[] }) => Promise<RunActionResult>
  answerRun: (input: { runId: string; requestId: number; decision: 'accept' | 'decline'; answers?: Record<string, string> }) => Promise<RunActionResult>
  interruptRun: (runId: string) => Promise<RunActionResult>
  leaveRun: (runId: string) => Promise<RunActionResult>
  claudeKeyStatus: () => Promise<ClaudeKeyStatus>
  saveClaudeKey: (key: string) => Promise<ClaudeKeyStatus>
  clearClaudeKey: () => Promise<ClaudeKeyStatus>
  grokWebhookStatus: (helperId: string) => Promise<GrokWebhookStatus>
  saveGrokWebhook: (helperId: string, url: string, key: string) => Promise<GrokWebhookStatus>
  clearGrokWebhook: (helperId: string) => Promise<GrokWebhookStatus>
  attachResult: (runId: string, text: string) => Promise<RunActionResult>
  agentsSnapshot: () => Promise<AgentsSnapshot>
  connectAgentClient: (kind: AgentClientKind, helperId: string) => Promise<{ ok: boolean; message: string | null }>
  disconnectAgentClient: (kind: AgentClientKind) => Promise<{ ok: boolean; message: string | null }>
  setConnectionHelper: (kind: AgentClientKind, helperId: string) => Promise<{ ok: boolean; message: string | null }>
  agentConfig: (helperId: string, kind?: 'grok-bot' | 'other') => Promise<{ json: string; toml: string; command: string } | null>
  agentProposals: () => Promise<ProposalRecord[]>
  createProjectJournal: (projectId: string) => Promise<{ ok: boolean; message: string | null }>
  hookPreview: (kind: AgentClientKind, on: boolean) => Promise<{ path: string; diff: string; note: string } | { message: string }>
  setHook: (kind: AgentClientKind, on: boolean) => Promise<{ ok: boolean; message: string | null }>
  createAgentRules: (text: string) => Promise<{ ok: boolean; message: string | null }>
  agentsMdPlan: (helperId: string) => Promise<AgentsMdPlanView | null>
  agentsMdApply: (helperId: string) => Promise<{ ok: boolean; message: string | null }>
  meetingsSnapshot: () => Promise<MeetingsSnapshot>
  linkSource: (input: { sourceId: string; project: string | null; company: string | null; flowProjectId: string }) => Promise<{ ok: boolean; message: string | null }>
  unlinkSource: (linkId: string) => Promise<{ ok: boolean; message: string | null }>
  dismissSourceSuggestion: (input: { sourceId: string; project: string | null; company: string | null; flowProjectId: string }) => Promise<{ ok: boolean; message: string | null }>
  acknowledgeSourceRename: (input: { sourceId: string; from: string; keep: boolean }) => Promise<{ ok: boolean; message: string | null }>
  setMeetingProject: (input: { sourceId: string; meetingId: string; flowProjectId: string | null }) => Promise<{ ok: boolean; message: string | null }>
  readMeeting: (sourceId: string, meetingId: string) => Promise<{ text: string | null } | null>
  openMeeting: (sourceId: string, meetingId: string) => Promise<{ ok: boolean; message: string | null }>
  createTaskFromMeeting: (input: { sourceId: string; meetingId: string; title: string; body?: string }) => Promise<MutationResult>
  openBotChat: (helperId: string) => Promise<{ ok: boolean; message: string | null }>
  acceptProposal: (proposalId: string) => Promise<ReviewActionResult>
  rejectProposal: (proposalId: string) => Promise<ReviewActionResult>
  onRunsChanged: (listener: () => void) => () => void
  /** A page or a base shared by a link, by its path. */
  shareStatus: (relativePath: string) => Promise<ShareStatus>
  shareCreate: (relativePath: string) => Promise<ShareStatus>
  shareStop: (relativePath: string) => Promise<ShareStatus>
  /** Lets whoever has the link change statuses and dates, or only read. */
  shareSetEdit: (relativePath: string, edit: boolean) => Promise<ShareStatus>
  /** Every link there is, and one turned off by its id. */
  shareList: () => Promise<SharedLink[]>
  shareStopLink: (id: string) => Promise<SharedLink[]>
  onShareChanged: (listener: () => void) => () => void
  /** Pages others shared, kept in the sidebar. */
  pinnedPages: () => Promise<PinnedPages>
  /** Takes a link, or a message with one in it. */
  pinPage: (text: string) => Promise<PinResult>
  unpinPage: (id: string) => Promise<PinnedPages>
  /** The link that was copied last, to fill the field with. */
  copiedShareLink: () => Promise<string | null>
  onPinnedChanged: (listener: () => void) => () => void
  /** Claude on the web and phone, through Karto's relay. */
  relayStatus: () => Promise<RelayStatus>
  relayEnable: (helperId: string) => Promise<RelayStatus>
  relayDisable: () => Promise<RelayStatus>
  relayRevoke: () => Promise<RelayStatus>
  /** Opens claude.ai in the browser with this Karto's connector filled in. */
  relayConnect: () => Promise<RelayStatus>
  relayAnswer: (input: { id: string; approve: boolean }) => Promise<RelayStatus>
  onRelayChanged: (listener: () => void) => () => void
  onMenu: (listener: (action: MenuAction) => void) => () => void
  onClosePrompt: (listener: (prompt: ClosePrompt) => void) => () => void
  respondClose: (id: string, choice: CloseChoice) => void
  onSessionChanged: (listener: () => void) => () => void
  /** The version that is downloaded and waits for a restart, or null. */
  readyUpdate: () => Promise<string | null>
  onUpdateReady: (listener: (version: string) => void) => () => void
  /** Resolves without a restart when an agent is still working. */
  installUpdate: () => Promise<void>
}

export const IPC = {
  getSession: 'flow:get-session',
  chooseVault: 'flow:choose-vault',
  startVault: 'flow:start-vault',
  confirmVault: 'flow:confirm-vault',
  cancelVaultPrompt: 'flow:cancel-vault-prompt',
  forgetVault: 'flow:forget-vault',
  retryVault: 'flow:retry-vault',
  listDirectory: 'flow:list-directory',
  readNote: 'flow:read-note',
  saveNote: 'flow:save-note',
  renameNote: 'flow:rename-note',
  holdNoteConflict: 'flow:hold-note-conflict',
  listVersions: 'flow:list-versions',
  readVersion: 'flow:read-version',
  restoreVersion: 'flow:restore-version',
  dismissNoteConflicts: 'flow:dismiss-note-conflicts',
  rebuildIndex: 'flow:rebuild-index',
  vaultChanged: 'flow:vault-changed',
  searchNames: 'flow:search-names',
  recentNotes: 'flow:recent-notes',
  quickItems: 'flow:quick-items',
  existingPaths: 'flow:existing-paths',
  pdfInfo: 'flow:pdf-info',
  pdfPart: 'flow:pdf-part',
  closeWindow: 'flow:close-window',
  getWorkspace: 'flow:get-workspace',
  createTask: 'flow:create-task',
  updateTask: 'flow:update-task',
  moveTask: 'flow:move-task',
  reorderColumn: 'flow:reorder-column',
  createProject: 'flow:create-project',
  updateProject: 'flow:update-project',
  placeProject: 'flow:place-project',
  deleteProject: 'flow:delete-project',
  updateBoard: 'flow:update-board',
  createBoard: 'flow:create-board',
  deleteBoard: 'flow:delete-board',
  dismissConflict: 'flow:dismiss-conflict',
  createHelper: 'flow:create-helper',
  updateHelper: 'flow:update-helper',
  deleteHelper: 'flow:delete-helper',
  listContextFiles: 'flow:list-context-files',
  getActivity: 'flow:get-activity',
  getRun: 'flow:get-run',
  startRun: 'flow:start-run',
  answerRun: 'flow:answer-run',
  interruptRun: 'flow:interrupt-run',
  leaveRun: 'flow:leave-run',
  claudeKeyStatus: 'flow:claude-key-status',
  saveClaudeKey: 'flow:save-claude-key',
  clearClaudeKey: 'flow:clear-claude-key',
  grokWebhookStatus: 'flow:grok-webhook-status',
  saveGrokWebhook: 'flow:save-grok-webhook',
  clearGrokWebhook: 'flow:clear-grok-webhook',
  attachResult: 'flow:attach-result',
  agentsSnapshot: 'flow:agents-snapshot',
  shareStatus: 'flow:share-status',
  shareCreate: 'flow:share-create',
  shareStop: 'flow:share-stop',
  shareSetEdit: 'flow:share-set-edit',
  pinnedPages: 'flow:pinned-pages',
  pinPage: 'flow:pin-page',
  unpinPage: 'flow:unpin-page',
  copiedShareLink: 'flow:copied-share-link',
  pinnedChanged: 'flow:pinned-changed',
  shareList: 'flow:share-list',
  shareStopLink: 'flow:share-stop-link',
  shareChanged: 'flow:share-changed',
  relayStatus: 'flow:relay-status',
  relayEnable: 'flow:relay-enable',
  relayDisable: 'flow:relay-disable',
  relayRevoke: 'flow:relay-revoke',
  relayConnect: 'flow:relay-connect',
  relayAnswer: 'flow:relay-answer',
  relayChanged: 'flow:relay-changed',
  connectAgentClient: 'flow:connect-agent-client',
  disconnectAgentClient: 'flow:disconnect-agent-client',
  setConnectionHelper: 'flow:set-connection-helper',
  agentConfig: 'flow:agent-config',
  agentProposals: 'flow:agent-proposals',
  createProjectJournal: 'flow:create-project-journal',
  hookPreview: 'flow:hook-preview',
  setHook: 'flow:set-hook',
  createAgentRules: 'flow:create-agent-rules',
  agentsMdPlan: 'flow:agents-md-plan',
  agentsMdApply: 'flow:agents-md-apply',
  meetingsSnapshot: 'flow:meetings-snapshot',
  linkSource: 'flow:link-source',
  unlinkSource: 'flow:unlink-source',
  dismissSourceSuggestion: 'flow:dismiss-source-suggestion',
  acknowledgeSourceRename: 'flow:acknowledge-source-rename',
  setMeetingProject: 'flow:set-meeting-project',
  readMeeting: 'flow:read-meeting',
  openMeeting: 'flow:open-meeting',
  createTaskFromMeeting: 'flow:create-task-from-meeting',
  openBotChat: 'flow:open-bot-chat',
  acceptProposal: 'flow:accept-proposal',
  rejectProposal: 'flow:reject-proposal',
  runsChanged: 'flow:runs-changed',
  finishOnboarding: 'flow:finish-onboarding',
  resetOnboarding: 'flow:reset-onboarding',
  setTheme: 'flow:set-theme',
  setReminders: 'flow:set-reminders',
  capture: 'flow:capture',
  showToday: 'flow:show-today',
  captureRequest: 'flow:capture-request',
  resolveAsset: 'flow:resolve-asset',
  resolveNoteLink: 'flow:resolve-note-link',
  revealPath: 'flow:reveal-path',
  chooseProjectIcon: 'flow:choose-project-icon',
  projectIconSrc: 'flow:project-icon-src',
  attachTaskLink: 'flow:attach-task-link',
  listTags: 'flow:list-tags',
  readBase: 'flow:read-base',
  importNotionExport: 'flow:import-notion-export',
  importChatGptExport: 'flow:import-chatgpt-export',
  backupStatus: 'flow:backup-status',
  snapshotNow: 'flow:snapshot-now',
  setHistoryEnabled: 'flow:set-history-enabled',
  chooseBackupFolder: 'flow:choose-backup-folder',
  clearBackupFolder: 'flow:clear-backup-folder',
  machineSnapshot: 'flow:machine-snapshot',
  setKeepFree: 'flow:set-keep-free',
  stopBuilds: 'flow:stop-builds',
  pocketList: 'flow:pocket-list',
  pocketAdd: 'flow:pocket-add',
  pocketPick: 'flow:pocket-pick',
  pocketRemove: 'flow:pocket-remove',
  pocketMove: 'flow:pocket-move',
  pocketCreate: 'flow:pocket-create',
  pocketRename: 'flow:pocket-rename',
  pocketDelete: 'flow:pocket-delete',
  pocketAgents: 'flow:pocket-agents',
  syncStatus: 'flow:sync-status',
  syncSetUp: 'flow:sync-set-up',
  syncJoin: 'flow:sync-join',
  syncNow: 'flow:sync-now',
  syncResolve: 'flow:sync-resolve',
  syncPairing: 'flow:sync-pairing',
  syncDisconnect: 'flow:sync-disconnect',
  pocketCopy: 'flow:pocket-copy',
  pocketDrag: 'flow:pocket-drag',
  pocketOpen: 'flow:pocket-open',
  pocketReveal: 'flow:pocket-reveal',
  writeAgentGuide: 'flow:write-agent-guide',
  backlinks: 'flow:backlinks',
  vaultGraph: 'flow:vault-graph',
  setNoteProperty: 'flow:set-note-property',
  setBaseView: 'flow:set-base-view',
  ensureContentPlan: 'flow:ensure-content-plan',
  ensureFolderBase: 'flow:ensure-folder-base',
  ensureClients: 'flow:ensure-clients',
  dailyNote: 'flow:daily-note',
  dailyPath: 'flow:daily-path',
  readCanvas: 'flow:read-canvas',
  saveCanvas: 'flow:save-canvas',
  createCanvas: 'flow:create-canvas',
  resolveCanvasLink: 'flow:resolve-canvas-link',
  projectMap: 'flow:project-map',
  projectsFiles: 'flow:projects-files',
  setProjectRight: 'flow:set-project-right',
  listTemplates: 'flow:list-templates',
  createNote: 'flow:create-note',
  createPage: 'flow:create-page',
  placePage: 'flow:place-page',
  placeEntry: 'flow:place-entry',
  moveItem: 'flow:move-item',
  renamePage: 'flow:rename-page',
  openTrailTarget: 'flow:open-trail-target',
  linkPreview: 'flow:link-preview',
  saveNoteImage: 'flow:save-note-image',
  taskObserved: 'flow:task-observed',
  menu: 'flow:menu',
  closePrompt: 'flow:close-prompt',
  respondClose: 'flow:respond-close',
  sessionChanged: 'flow:session-changed',
  readyUpdate: 'flow:ready-update',
  updateReady: 'flow:update-ready',
  installUpdate: 'flow:install-update',
} as const
