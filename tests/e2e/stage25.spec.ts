/**
 * Stage 25: canvases. A `.canvas` file (the JSON Canvas format Obsidian writes) opens as a board of cards and
 * lines on Karto's own engine. Double-click makes a card, Tab a child, Enter a sibling; Tidy lays the tree out;
 * a note becomes a card from the picker and opens on a double-click; Backspace removes, ⌘Z undoes; every
 * change lands in the file, what Karto does not know in the file survives, and a new canvas is made from + .
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-25')

interface CanvasFile {
  nodes: Array<{ id: string; type: string; x: number; y: number; width: number; height: number; text?: string; file?: string; color?: string; custom?: string }>
  edges: Array<{ id: string; fromNode: string; toNode: string; label?: string }>
  viewport?: unknown
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage25-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n\nA note.\n')
  const canvasPath = join(vault, 'Map.canvas')
  // What Obsidian would have written: two cards, a labelled edge, and fields Karto does not use.
  writeFileSync(canvasPath, JSON.stringify({
    nodes: [
      { id: 'aaaaaaaaaaaaaaaa', type: 'text', x: 0, y: 0, width: 220, height: 60, text: '**From Obsidian**', custom: 'kept' },
      { id: 'bbbbbbbbbbbbbbbb', type: 'text', x: 320, y: 0, width: 220, height: 60, text: 'Second', color: '4' },
    ],
    edges: [{ id: 'cccccccccccccccc', fromNode: 'aaaaaaaaaaaaaaaa', fromSide: 'right', toNode: 'bbbbbbbbbbbbbbbb', toSide: 'left', label: 'then' }],
    viewport: { zoom: 2 },
  }, null, '\t'))
  const read = (): CanvasFile => JSON.parse(readFileSync(canvasPath, 'utf8')) as CanvasFile
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Map.canvas"]').waitFor({ timeout: 20_000 })
    await page.locator('[data-entry="Map.canvas"]').click()
    const stage = page.getByTestId('canvas-stage')
    await stage.waitFor()
    await count(page, 2, 1)
    if (!(await page.locator('[data-node-id="aaaaaaaaaaaaaaaa"]').innerText()).includes('From Obsidian')) throw new Error('The Obsidian card did not render its Markdown.')
    if ((await page.locator('[data-node-id="aaaaaaaaaaaaaaaa"]').innerText()).includes('**')) throw new Error('The card shows Markdown marks.')

    // Double-click on empty board: a card with its editor; Tab a child, Enter a sibling.
    const box = await stage.boundingBox()
    if (!box) throw new Error('No stage box.')
    await page.mouse.dblclick(box.x + 120, box.y + box.height - 120)
    await page.getByTestId('canvas-node-editor').waitFor()
    await page.keyboard.type('Root idea')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Child A')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Child B')
    await page.keyboard.press('Escape')
    await count(page, 5, 3)
    await saved(page)
    let file = read()
    const rootNode = file.nodes.find((node) => node.text === 'Root idea')
    const childA = file.nodes.find((node) => node.text === 'Child A')
    const childB = file.nodes.find((node) => node.text === 'Child B')
    if (!rootNode || !childA || !childB) throw new Error(`The typed cards are not in the file: ${file.nodes.map((node) => node.text).join(' | ')}`)
    if (!file.edges.some((edge) => edge.fromNode === rootNode.id && edge.toNode === childA.id) || !file.edges.some((edge) => edge.fromNode === rootNode.id && edge.toNode === childB.id)) throw new Error('The children are not connected to the root.')
    if (childA.x <= rootNode.x + rootNode.width || childB.y <= childA.y) throw new Error('The children are not to the right of the root, one under the other.')
    // What Karto does not use survived the save.
    if (file.nodes[0]?.custom !== 'kept' || file.edges[0]?.label !== 'then' || JSON.stringify(file.viewport) !== '{"zoom":2}') throw new Error('Fields from the other app were lost.')
    if (!readFileSync(canvasPath, 'utf8').includes('\n\t"nodes"')) throw new Error('The file is not tab-indented.')
    await capture(app, page, 'mindmap-1600x900.png')

    // Tidy centres the root on its children.
    await page.getByTestId('canvas-tidy').click()
    await saved(page)
    file = read()
    const tidyRoot = file.nodes.find((node) => node.text === 'Root idea')!
    const tidyA = file.nodes.find((node) => node.text === 'Child A')!
    const tidyB = file.nodes.find((node) => node.text === 'Child B')!
    if (Math.abs(tidyRoot.y + tidyRoot.height / 2 - (tidyA.y + tidyB.y + tidyB.height) / 2) > 1) throw new Error('Tidy did not centre the root on its children.')

    // A note from the picker becomes a file card.
    await page.getByTestId('canvas-add-note').click()
    await page.getByTestId('canvas-picker-input').fill('Hello')
    await page.getByTestId('canvas-picker-item').first().click()
    await count(page, 6, 3)
    await saved(page)
    file = read()
    if (!file.nodes.some((node) => node.type === 'file' && node.file === 'Hello.md')) throw new Error('The note card is not in the file.')
    await page.getByTestId('canvas-fit').click()
    await page.waitForTimeout(200)
    await capture(app, page, 'canvas-1600x900.png')

    // Backspace removes the selected card and its edge; ⌘Z brings both back.
    await page.locator('[data-testid="canvas-node"]', { hasText: 'Child B' }).click()
    await page.keyboard.press('Backspace')
    await count(page, 5, 2)
    await page.keyboard.press('Meta+z')
    await count(page, 6, 3)

    // The file changed by another app: the board takes it when nothing here is unsaved.
    await saved(page)
    file = read()
    file.nodes.push({ id: 'dddddddddddddddd', type: 'text', x: 900, y: 400, width: 220, height: 60, text: 'From outside' })
    writeFileSync(canvasPath, JSON.stringify(file, null, '\t'))
    await page.locator('[data-node-id="dddddddddddddddd"]').waitFor({ timeout: 15_000 })

    // A double-click on the note card opens the note.
    await page.getByTestId('canvas-fit').click()
    await page.waitForTimeout(200)
    await page.locator('[data-testid="canvas-node"][data-type="file"]').dblclick()
    await page.getByTestId('note').waitFor({ timeout: 10_000 })

    // A new canvas from + beside Knowledge.
    await page.getByTestId('new-note').click()
    await page.getByTestId('template-canvas').click()
    await page.getByTestId('new-note-name').fill('Ideas')
    await page.getByTestId('new-note-folder').fill('boards')
    await page.getByTestId('new-note-submit').click()
    await page.getByTestId('canvas-stage').waitFor({ timeout: 10_000 })
    if (!existsSync(join(vault, 'boards', 'Ideas.canvas'))) throw new Error('The new canvas file was not made.')
    await count(page, 0, 0)
    console.log('stage 25 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function count(page: Page, nodes: number, edges: number): Promise<void> {
  await page.waitForFunction(`(() => { const s = document.querySelector('[data-testid="canvas-stage"]'); return s && s.getAttribute('data-nodes') === '${nodes}' && s.getAttribute('data-edges') === '${edges}' })()`, undefined, { timeout: 10_000 })
}

async function saved(page: Page): Promise<void> {
  // The save waits for a quiet half second after the last change, so give it time to start before looking.
  await page.waitForTimeout(800)
  await page.getByTestId('canvas-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(200)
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
