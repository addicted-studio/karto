import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { resolveVaultImage } from '../domain/vault-asset'
import { streamFile } from './stream-file'
import { readLocalSettings } from '../storage/settings'

export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'flow-asset',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ])
}

export function handleAssetProtocol(settingsDirectory: () => string): void {
  protocol.handle('flow-asset', async (request) => {
    let target = ''
    let note = ''
    try {
      const url = new URL(request.url)
      target = url.searchParams.get('target') ?? ''
      note = url.searchParams.get('note') ?? ''
    } catch {
      return new Response('missing', { status: 404 })
    }
    const settings = readLocalSettings(settingsDirectory())
    if (!settings.readable || !settings.settings.vaultPath) return new Response('missing', { status: 404 })
    const resolved = resolveVaultImage(settings.settings.vaultPath, note, target)
    if (!resolved.ok) return new Response(resolved.reason, { status: resolved.reason === 'denied' ? 403 : 404 })
    if (/^(?:audio|video)\//.test(resolved.mime)) return streamFile(resolved.absolute, resolved.mime, request.headers.get('range'))
    return net.fetch(pathToFileURL(resolved.absolute).toString())
  })
}
