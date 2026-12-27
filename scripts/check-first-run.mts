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
  await page.getByTestId('start-folder').click()
  await page.getByTestId('setup').waitFor()
  if (!existsSync(join(home, 'Karto'))) throw new Error('No Karto folder was made')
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
  await page.getByRole('button', { name: 'Photo book' }).first().click()
  await page.getByText('Choose forty photos').first().waitFor()
  await shot('project')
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
