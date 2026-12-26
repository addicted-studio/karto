import { app, BrowserWindow, Menu } from 'electron'
import { IPC, type MenuAction } from '../shared/ipc'
import { FLOW_VERSION } from '../shared/version'
import { updateMenuItem, type UpdateState } from './updates'

const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

export interface UpdateMenu {
  state: UpdateState
  check: () => void
  install: () => void
}

/** Without `updates` (a development build) the menu has no update row. */
export function installAppMenu(updates: UpdateMenu | null = null): void {
  const send = (action: MenuAction): void => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    window?.webContents.send(IPC.menu, action)
  }
  const fileExtras: Electron.MenuItemConstructorOptions[] = process.platform === 'darwin'
    ? []
    : [
        { type: 'separator' },
        { id: 'settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { id: 'about', label: 'About Karto', click: () => send('about') },
        { type: 'separator' },
        { role: 'quit' },
      ]
  const updateRow = updates ? updateMenuItem(updates.state) : null
  const updateExtras: Electron.MenuItemConstructorOptions[] = updates && updateRow
    ? [{ id: 'updates', label: updateRow.label, enabled: updateRow.enabled, click: () => (updateRow.action === 'install' ? updates.install() : updates.check()) }]
    : []
  const template: Electron.MenuItemConstructorOptions[] = []
  if (process.platform === 'darwin') {
    template.push({
      label: app.name,
      submenu: [
        { id: 'about', label: 'About Karto', click: () => send('about') },
        ...updateExtras,
        { type: 'separator' },
        { id: 'settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  }
  template.push(
    {
      label: 'File',
      submenu: [
        { id: 'go-to', label: 'Go to…', accelerator: 'CmdOrCtrl+O', click: () => send('go-to') },
        // The same under ⌘P, for hands used to it.
        { id: 'go-to-again', label: 'Go to…', accelerator: 'CmdOrCtrl+P', visible: false, acceleratorWorksWhenHidden: true, click: () => send('go-to') },
        { id: 'new-tab', label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => send('new-tab') },
        { id: 'new-task', label: 'New Task', accelerator: 'CmdOrCtrl+N', click: () => send('new-task') },
        { type: 'separator' },
        { id: 'open-folder', label: 'Open Folder…', accelerator: 'Shift+CmdOrCtrl+O', click: () => send('open-folder') },
        { type: 'separator' },
        // Closes a tab while there are more of them, and the window with the last one.
        { id: 'close-tab', label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { id: 'reopen-tab', label: 'Reopen Closed Tab', accelerator: 'Shift+CmdOrCtrl+T', click: () => send('reopen-tab') },
        { role: 'close', label: 'Close Window', accelerator: 'Shift+CmdOrCtrl+W' },
        ...fileExtras,
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { id: 'find', label: 'Find', accelerator: 'CmdOrCtrl+F', click: () => send('find') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { id: 'next-tab', label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => send('next-tab') },
        { id: 'previous-tab', label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => send('previous-tab') },
        { id: 'next-tab-again', label: 'Next Tab', accelerator: 'Shift+CmdOrCtrl+]', visible: false, acceleratorWorksWhenHidden: true, click: () => send('next-tab') },
        { id: 'previous-tab-again', label: 'Previous Tab', accelerator: 'Shift+CmdOrCtrl+[', visible: false, acceleratorWorksWhenHidden: true, click: () => send('previous-tab') },
        ...TAB_NUMBERS.map((number): Electron.MenuItemConstructorOptions => ({
          id: `tab-${number}`,
          label: number === 9 ? 'Last Tab' : `Tab ${number}`,
          accelerator: `CmdOrCtrl+${number}`,
          visible: false,
          acceleratorWorksWhenHidden: true,
          click: () => send(`tab-${number}`),
        })),
        ...(process.platform === 'darwin'
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : []),
      ],
    },
  )
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  app.setAboutPanelOptions({
    applicationName: 'Karto',
    applicationVersion: FLOW_VERSION,
    version: FLOW_VERSION,
    copyright: 'Local notes, tasks, and one Codex agent',
  })
}
