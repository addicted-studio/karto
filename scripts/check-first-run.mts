/**
 * The first run of a new person, in the real app with a home folder of its own: create the folder, connect an app,
 * let it call through the config Karto wrote, save rules, and see each step tick. Nothing outside the
 * temporary home is touched. Needs `npm run build`. Screenshots go to the folder given as the argument.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import electronPath from 'electron'
import { _electron } from 'playwright'

const shots = resolve(process.argv[2] ?? 'first-run')
mkdirSync(shots, { recursive: true })
const home = mkdtempSync('/tmp/karto-')
const { CODEX_HOME: _codexHome, ...inherited } = process.env
const app = await _electron.launch({
  executablePath: electronPath as unknown as string,
  args: [resolve('out/main/index.js')],
  env: { ...inherited, HOME: home, CLAUDE_CONFIG_DIR: '', FLOW_SETTINGS_DIR: join(home, 'support'), FLOW_E2E: '1', FLOW_E2E_TOUR: '1' } as Record<string, string>,
})
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  let count = 0
  const shot = async (name: string): Promise<void> => {
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(shots, `${(count += 1)}-${name}.png`) })
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 900))
  await page.getByTestId('start-folder').waitFor()
  await shot('welcome')
  if (await page.locator('.main button:visible').count() !== 2 || await page.getByTestId('nav-home').isVisible()) throw new Error('The first screen offers more than the start and the folder link')
  await page.getByTestId('start-folder').click()
  await page.getByTestId('setup').waitFor()
  if (!existsSync(join(home, 'Karto'))) throw new Error('No Karto folder was made')
  // One button on the first screen, and connecting an app is what follows it: nothing on top, nothing above.
  await page.locator('[data-testid="setup-step"][data-step="agent"] [aria-expanded="true"]').waitFor()
  await page.waitForTimeout(1500)
  if (await page.getByTestId('tour').count()) throw new Error('The tour covers the first step')
  await shot('home')
  const claude = page.locator('[data-testid="setup-app"][data-client="claude-desktop"]')
  await claude.waitFor()
  await shot('apps')
  await claude.getByTestId('setup-connect').click()
  await claude.getByTestId('agent-finish').waitFor()
  await shot('connected')

  // Karto wrote this config; run exactly what it says, as Claude would.
  const config = JSON.parse(readFileSync(join(home, 'Library/Application Support/Claude/claude_desktop_config.json'), 'utf8')) as { mcpServers: { karto: { command: string; args: string[] } } }
  const client = new Client({ name: 'first-run', version: '1.0.0' })
  await client.connect(new StdioClientTransport(config.mcpServers.karto))
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean }
    if (result.isError) throw new Error(`${name}: ${result.content[0]?.text}`)
    return result.content[0]!.text
  }
  console.log(await call('karto_ping'))
  await page.locator('[data-step="agent"][data-done="true"]').waitFor()
  await page.getByTestId('rules-about').fill('I am a photographer in Lisbon. Now: a photo book and two weddings')
  await shot('rules')
  await page.getByTestId('setup-open-notes').click()
  await shot('notes')
  await page.getByTestId('setup-open-rules').click()
  await page.getByTestId('rules-full').click()
  await page.getByTestId('rules-full').scrollIntoViewIfNeeded()
  await shot('rules-full')
  await page.getByTestId('rules-save').click()
  await page.locator('[data-step="rules"][data-done="true"]').waitFor()
  await shot('rules-saved')

  // The agent reads the rules and writes the first note into a folder that did not exist when it was connected.
  if (!(await call('vault_read', { path: 'AGENTS.md' })).includes('photographer')) throw new Error('The rules did not reach the agent')
  console.log(await call('propose_note', { path: 'Ideas/First.md', content: '# First\n', reason: 'The first note' }))
  if (!existsSync(join(home, 'Karto/Ideas/First.md'))) throw new Error('The note was not written')
  await page.getByTestId('setup-drag').waitFor()
  await page.locator('[data-testid="pocket-item"][data-name^="AGENTS"]').waitFor()
  await shot('first-project')
  const made = JSON.parse(await call('project_create', { name: 'Photo book', overview: 'Goal: a printed book of forty photos by spring\n\n## Decisions\n\n- Square format' })) as { project_id: string }
  for (const title of ['Choose forty photos', 'Ask two printers for prices', 'Lay out the first ten pages']) await call('task_create', { title, project_id: made.project_id })
  await client.close()
  // The tour comes up by itself once the last step is done: every stop lights a place that is really there.
  await page.getByTestId('tour-card').waitFor()
  await page.getByTestId('machine').waitFor()
  for (const place of ['Home', 'Tasks', 'Universe', 'Projects', 'Other notes', 'Pocket', 'This Mac']) {
    await page.locator('#tour-title', { hasText: place }).waitFor()
    await page.waitForTimeout(300)
    const light = await page.locator('.tour-light').boundingBox()
    const card = await page.getByTestId('tour-card').boundingBox()
    if (!light || light.width < 40 || light.height < 20) throw new Error(`The tour lights nothing for ${place}`)
    if (!card || (card.x < light.x + light.width && light.x < card.x + card.width && card.y < light.y + light.height && light.y < card.y + card.height)) throw new Error(`The card covers ${place}`)
    await shot(`tour-${place.toLowerCase().replace(' ', '-')}`)
    await page.getByTestId('tour-next').click()
  }
  await page.getByTestId('tour').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Photo book' }).first().click()
  await page.getByText('Choose forty photos').first().waitFor()
  await shot('project')
  await page.getByTestId('nav-settings').click()
  await page.getByTestId('side-mac').scrollIntoViewIfNeeded()
  await shot('settings-side')
  await page.getByTestId('side-mac').click()
  await page.getByTestId('machine').waitFor({ state: 'detached' })
  await shot('settings-mac-hidden')
  await page.getByTestId('take-tour').click()
  await page.getByTestId('tour-card').getByText('1 of 6').waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('tour').waitFor({ state: 'detached' })
  await page.reload()
  await page.getByTestId('pocket').waitFor()
  await page.waitForTimeout(1500)
  if (await page.getByTestId('machine').count()) throw new Error('This Mac came back after a restart')
  if (await page.getByTestId('tour').count()) throw new Error('The tour came back by itself')
  await page.getByTestId('nav-settings').click()
  await page.getByTestId('side-mac').click()
  await page.getByTestId('machine').waitFor()
  await page.getByTestId('theme-dark').click()
  await page.getByTestId('take-tour').click()
  await page.getByTestId('tour-next').click()
  await shot('tour-dark')
  await page.getByTestId('tour-skip').click()
  await page.getByTestId('nav-settings').click()
  await page.getByTestId('theme-light').click()
  await page.getByTestId('nav-agents').click()
  await page.getByTestId('agents-rules').waitFor()
  await shot('agents')
  await page.getByTestId('rules-limits').scrollIntoViewIfNeeded()
  await shot('agents-rules')

  // Codex takes the entry through its own CLI, into the temporary home, where ~/.codex does not exist yet.
  const codex = page.locator('[data-testid="agent-card"][data-client="codex"]')
  if (await codex.getByTestId('agent-connect').count()) {
    await codex.getByTestId('agent-connect').click()
    await page.locator('[data-testid="agent-card"][data-client="codex"][data-state="connected"]').waitFor()
    if (!readFileSync(join(home, '.codex/config.toml'), 'utf8').includes('[mcp_servers.karto]')) throw new Error('Codex did not get Karto')
    console.log('codex connected')
  }
  writeFileSync(join(shots, 'ok.txt'), 'ok\n')
  console.log('first run ok')
} catch (error) {
  await app.windows()[0]?.screenshot({ path: join(shots, 'failure.png') }).catch(() => undefined)
  throw error
} finally {
  await app.close().catch(() => undefined)
  rmSync(home, { recursive: true, force: true })
}
