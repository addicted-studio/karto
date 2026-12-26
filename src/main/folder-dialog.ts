import { existsSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Options for the native folder dialog.
 *
 * On macOS, Electron 45.2.1 shows New Folder only when `createDirectory` is
 * set. That property is `OPEN_DIALOG_CREATE_DIRECTORY`, and
 * `SetupOpenDialogForProperties` in `shell/browser/ui/file_dialog_mac.mm`
 * turns it into `[NSOpenPanel setCanCreateDirectories:YES]`.
 *
 * `promptToCreate` does not do that. Electron documents it as Windows-only
 * ("prompt for creation if the file path entered in the dialog does not
 * exist"), and the macOS dialog code never reads the flag. Including it would
 * not add a New Folder button on macOS, so it is left out on purpose.
 */
export interface FolderDialogOptions {
  title: string
  buttonLabel: string
  defaultPath: string
  message: string
  properties: Array<'openDirectory' | 'createDirectory'>
}

export function folderDialogOptions(defaultPath: string): FolderDialogOptions {
  return {
    title: 'Choose a folder',
    buttonLabel: 'Choose',
    defaultPath,
    message: 'Choose a folder for your notes, or create a new folder',
    properties: ['openDirectory', 'createDirectory'],
  }
}

export function dialogDefaultPath(input: {
  currentVault: string | null
  documentsPath: string | null
  homePath: string
}): string {
  if (input.currentVault) {
    const parent = dirname(input.currentVault)
    if (parent.length > 0 && parent !== input.currentVault && existsSync(parent)) return parent
  }
  if (input.documentsPath && existsSync(input.documentsPath)) return input.documentsPath
  return input.homePath
}
