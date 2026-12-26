export { sameSelection, selectionPath, type Selection } from '../../../shared/selection'

export function storageStatus(state: string, settingsReadable: boolean): string {
  if (!settingsReadable) return 'Settings could not be read'
  switch (state) {
    case 'ready':
      return 'Saved outside the vault'
    case 'missing':
      return 'Saved folder is missing'
    case 'denied':
      return 'Saved folder is not readable'
    case 'not_directory':
      return 'Saved path is not a folder'
    case 'error':
      return 'Saved folder could not be opened'
    default:
      return 'No folder saved'
  }
}
