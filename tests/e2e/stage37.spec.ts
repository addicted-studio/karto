/**
 * Stage 37: sync in Karto. A folder is set up against a sync server from Settings → Sync and goes up encrypted;
 * a second device joins by the pairing code and its edits arrive in the folder; edits apart merge on their own;
 * edits to the same line wait in Settings for the person to choose; turning sync off leaves the folder alone.
 * The server and the second device run inside this test.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { SyncClient } from '../../src/sync/client'
import { parsePairing } from '../../src/sync/crypto'
import { createSyncServer } from '../../src/sync/server'
import { MemoryStore } from '../../src/sync/store'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-37')
const SERVER_KEY = 'stage-37-server-key'

async function until(what: string, check: () => boolean, timeout = 20_000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`Timed out waiting for: ${what}`)
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage37-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const phoneRoot = join(root, 'phone')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(phoneRoot)
  const base = 'First line.\nSecond line.\nThird line.\nFourth line.\nFifth line.\n'
  writeFileSync(join(vault, 'Notes', 'plan.md'), base)
  writeFileSync(join(vault, 'Notes', 'secret.md'), 'The password is apricot.\n')
  writeFileSync(join(vault, 'Notes', 'clip.m4a'), Buffer.alloc(512, 1))
  const store = new MemoryStore()
  const server = createSyncServer({ store, serverKey: SERVER_KEY, openSeats: 5 })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_SYNC_HOSTED: url })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })

    // Settings → Sync: a wrong server key is refused in words; the right one sets sync up and sends the folder.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('sync').scrollIntoViewIfNeeded()
    await page.getByTestId('sync-own-toggle').click()
    await page.getByTestId('sync-server-input').fill('http://example.com')
    await page.getByTestId('sync-server-key-input').fill(SERVER_KEY)
    await page.getByTestId('sync-set-up').click()
    await page.getByTestId('sync-message').filter({ hasText: 'https://' }).waitFor({ timeout: 10_000 })
    await page.getByTestId('sync-server-input').fill(url)
    await page.getByTestId('sync-server-key-input').fill('not the key')
    await page.getByTestId('sync-set-up').click()
    await page.getByTestId('sync-message').filter({ hasText: 'server key' }).waitFor({ timeout: 10_000 })
    await capture(app, page, 'sync-setup-1600x900.png')
    await page.getByTestId('sync-server-key-input').fill(SERVER_KEY)
    await page.getByTestId('sync-set-up').click()
    await page.getByTestId('sync-state').filter({ hasText: 'Up to date' }).waitFor({ timeout: 20_000 })
    await page.getByTestId('sync-state').filter({ hasText: 'sent' }).waitFor({ timeout: 10_000 })

    const settings = JSON.parse(readFileSync(join(support, 'sync.json'), 'utf8')) as { server: string; vault: string; root: string }
    if (settings.server !== url || settings.root !== vault) throw new Error(`sync.json: ${JSON.stringify(settings)}`)
    const held = JSON.stringify(store.since(settings.vault, 0, 1000))
    for (const word of ['apricot', 'plan.md', 'secret', 'Notes', 'First line']) if (held.includes(word)) throw new Error(`The server holds "${word}" in the clear.`)
    if (store.since(settings.vault, 0, 1000).length < 2) throw new Error('The folder did not go up.')
    if (readFileSync(join(vault, 'Notes', 'plan.md'), 'utf8') !== base) throw new Error('Setting up changed a note.')

    // Another device joins by the pairing code and gets the notes, not the audio.
    await page.getByTestId('sync-show-pairing').click()
    const code = await page.getByTestId('sync-pairing-code').inputValue()
    const pairing = parsePairing(code)
    if (!pairing || pairing.server !== url || pairing.vault !== settings.vault) throw new Error('The pairing code is off.')
    await capture(app, page, 'sync-pairing-1600x900.png')
    await page.getByTestId('sync-show-pairing').click()
    const phone = new SyncClient({ root: phoneRoot, stateDirectory: join(root, 'phone-state'), server: pairing.server, vault: pairing.vault, vaultKey: pairing.key, device: 'phone' })
    const first = await phone.syncOnce()
    if (!first.pulled.includes('Notes/plan.md') || !first.pulled.includes('Notes/secret.md')) throw new Error(`The phone got: ${first.pulled.join(', ')}`)
    if (existsSync(join(phoneRoot, 'Notes', 'clip.m4a'))) throw new Error('Audio went to the phone.')

    // A note written on the phone arrives in the folder on its own: the server tells Karto, nobody presses anything.
    mkdirSync(join(phoneRoot, 'inbox'), { recursive: true })
    writeFileSync(join(phoneRoot, 'inbox', 'from the phone.md'), 'Written on the road.\n')
    await phone.syncOnce()
    await until('the phone note in the folder', () => existsSync(join(vault, 'inbox', 'from the phone.md')))

    // A note edited in the folder goes out on its own.
    writeFileSync(join(vault, 'Notes', 'secret.md'), 'The password is apricot.\nChanged on the Mac.\n')
    let got = false
    const end = Date.now() + 20_000
    while (!got && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 500))
      await phone.syncOnce()
      got = readFileSync(join(phoneRoot, 'Notes', 'secret.md'), 'utf8').includes('Changed on the Mac.')
    }
    if (!got) throw new Error('The edit made in the folder did not reach the phone.')

    // Edits apart, made on both before either synced, merge without anyone choosing.
    writeFileSync(join(phoneRoot, 'Notes', 'plan.md'), base.replace('Fifth line.', 'Fifth line, from the phone.'))
    await phone.syncOnce()
    writeFileSync(join(vault, 'Notes', 'plan.md'), base.replace('First line.', 'First line, from the Mac.'))
    const mergedText = base.replace('First line.', 'First line, from the Mac.').replace('Fifth line.', 'Fifth line, from the phone.')
    await until('the merge in the folder', () => readFileSync(join(vault, 'Notes', 'plan.md'), 'utf8') === mergedText, 30_000)
    await page.getByTestId('sync-state').filter({ hasText: 'merged' }).waitFor({ timeout: 20_000 })
    if ((await page.getByTestId('sync-conflict').count()) !== 0) throw new Error('A clean merge was listed as a conflict.')

    // Edits to the same line do not merge: the folder keeps its version and Settings asks.
    await until('the merge on the phone', () => {
      void phone.syncOnce()
      return readFileSync(join(phoneRoot, 'Notes', 'plan.md'), 'utf8') === mergedText
    })
    await phone.syncOnce()
    writeFileSync(join(phoneRoot, 'Notes', 'plan.md'), mergedText.replace('Third line.', 'Third line, says the phone.'))
    await phone.syncOnce()
    writeFileSync(join(vault, 'Notes', 'plan.md'), mergedText.replace('Third line.', 'Third line, says the Mac.'))
    await page.locator('[data-testid="sync-conflict"][data-path="Notes/plan.md"]').waitFor({ timeout: 30_000 })
    if (!readFileSync(join(vault, 'Notes', 'plan.md'), 'utf8').includes('says the Mac.')) throw new Error('The conflict overwrote the folder.')
    await page.getByTestId('sync-conflicts').scrollIntoViewIfNeeded()
    await capture(app, page, 'sync-conflict-1600x900.png')
    await page.getByTestId('sync-keep-remote').click()
    await page.locator('[data-testid="sync-conflict"]').waitFor({ state: 'detached', timeout: 20_000 })
    if (!readFileSync(join(vault, 'Notes', 'plan.md'), 'utf8').includes('says the phone.')) throw new Error("Taking the other device's version did not write it.")

    // Turning sync off leaves the folder and forgets the key.
    await page.getByTestId('sync-disconnect').click()
    await page.getByTestId('sync-turn-on').waitFor({ timeout: 10_000 })
    if (existsSync(join(support, 'sync.json')) || existsSync(join(support, 'sync-key.e2e'))) throw new Error('Sync settings were left behind.')
    if (!existsSync(join(vault, 'Notes', 'plan.md')) || !existsSync(join(vault, 'inbox', 'from the phone.md'))) throw new Error('Turning sync off removed notes.')

    // Joining by code from the window: the same folder comes back level, with nothing to choose.
    await page.getByTestId('sync-join-input').fill('not a code')
    await page.getByTestId('sync-join').click()
    await page.getByTestId('sync-message').filter({ hasText: 'pairing code' }).waitFor({ timeout: 10_000 })
    await page.getByTestId('sync-join-input').fill(code)
    await page.getByTestId('sync-join').click()
    await page.getByTestId('sync-state').filter({ hasText: 'Up to date' }).waitFor({ timeout: 20_000 })
    if ((await page.getByTestId('sync-conflict').count()) !== 0) throw new Error('Joining with the same files listed conflicts.')

    // One button and no address or key: Karto's own server gives the folder a seat and takes it.
    await page.getByTestId('sync-disconnect').click()
    await page.getByTestId('sync-turn-on').click()
    await page.getByTestId('sync-state').filter({ hasText: 'Up to date' }).waitFor({ timeout: 20_000 })
    if ((await page.getByTestId('sync-server').getAttribute('data-hosted')) !== 'true') throw new Error('Turn on sync did not use Karto\'s own server.')
    await page.getByTestId('sync-usage').filter({ hasText: 'On the server' }).waitFor({ timeout: 10_000 })
    const hostedSettings = JSON.parse(readFileSync(join(support, 'sync.json'), 'utf8')) as { server: string; vault: string }
    if (hostedSettings.server !== url || store.since(hostedSettings.vault, 0, 1000).length === 0) throw new Error('The folder did not reach the server through Turn on sync.')
    await capture(app, page, 'sync-hosted-1600x900.png')
    console.log('stage 37 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    server.closeAllConnections()
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
}

async function launch(env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  Object.assign(processEnv, env)
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, name: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    win.setContentSize(1600, 900)
  })
  await page.waitForTimeout(150)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  writeFileSync(join(screenshotDir, name), Buffer.from(png, 'base64'))
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
