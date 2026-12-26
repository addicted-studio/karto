import { homedir } from 'node:os'
import { join } from 'node:path'

export function vaultServiceDirectory(vaultRoot: string): string {
  return join(vaultRoot, '.karto')
}

export function appSupportRoot(platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Karto')
  if (platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Karto')
  const xdg = process.env.XDG_DATA_HOME
  return join(xdg && xdg.length > 0 ? xdg : join(home, '.local', 'share'), 'Karto')
}

export function vaultDataDirectory(vaultId: string, platform?: NodeJS.Platform, home?: string): string {
  return join(appSupportRoot(platform, home), 'vaults', vaultId)
}
