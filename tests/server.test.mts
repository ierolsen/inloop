// The server as Claude Code runs it: start.mjs over stdin and stdout in a real git repository, and
// the host's guard on where inloop may write.
import { test, type TestContext } from 'node:test'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { expect } from './expect.mts'
import { createHost } from '../plugins/inloop/server/host.mts'
import { VERSION } from '../plugins/inloop/server/engine.mts'

const SERVER = new URL('../plugins/inloop/server/start.mjs', import.meta.url).pathname
const PLUGIN = new URL('../plugins/inloop/', import.meta.url).pathname

// A folder of its own for each test, with a git repository in it
function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'inloop-test-')))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  writeFileSync(join(repo, 'util.py'), 'x = 1\n')
  git('add', '.')
  git('commit', '-qm', 'start')
  return { dir, repo, data: join(dir, 'data'), git }
}

// The server, started as .mcp.json starts it, with a way to send it requests and read its answers
function serve(t: TestContext, args: string[], env: Record<string, string> = {}, node: string[] = []) {
  // as under `claude -p`: nobody at a screen, so no page opens in a browser while the tests run
  const child = spawn(process.execPath, [...node, SERVER, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_CODE_SESSION_ID: 'sess-1', ...env } })
  // a test that fails before it ends the server stops it here, so the run goes on
  t.after(() => {
    if (child.exitCode === null) child.kill()
  })
  const waiting = new Map<number, (m: any) => void>()
  const notes: any[] = []
  let errors = ''
  child.stderr.on('data', (d) => (errors += d))
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line) // every line on stdout is a JSON-RPC message
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)!(m)
      waiting.delete(m.id)
    } else notes.push(m)
  })
  let next = 0
  const ask = (method: string, params: unknown = {}) => new Promise<any>((done) => {
    const id = ++next
    waiting.set(id, done)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name: string, args: Record<string, unknown>, toolUseId?: string) => {
    const r = await ask('tools/call', { name, arguments: args, ...(toolUseId ? { _meta: { 'claudecode/toolUseId': toolUseId } } : {}) })
    return r.result?.content?.[0]?.text as string
  }
  const end = () => new Promise<number | null>((done) => {
    child.on('exit', (code) => done(code))
    child.stdin.end()
  })
  const signal = (name: NodeJS.Signals) => new Promise<number | null>((done) => {
    child.on('exit', (code) => done(code))
    child.kill(name)
  })
  return { ask, call, end, signal, notes, errors: () => errors }
}

test('the server records a session in a real repository and answers the commands, over stdio', async (t) => {
  const { repo, data, git } = scratch()
  const s = serve(t, ['--data', data, '--project', repo, '--language', '${user_config.language}', '--tags', 'review', '--adhd', 'off'])
  const init = await s.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  expect(init.result.serverInfo).toEqual({ name: 'inloop', version: VERSION })
  expect(init.result.capabilities).toEqual({ tools: { listChanged: true } })
  expect(init.result.instructions).toContain('`mcp__plugin_inloop_inloop__note`')
  const listed = await s.ask('tools/list')
  expect(listed.result.tools.map((t: any) => t.name)).toEqual(['note', 'recap'])
  // a value Claude Code could not fill in is left out: English, the default
  expect(listed.result.tools[0].description).toContain('Language: write every text field in English')

  const hook = async (input: Record<string, unknown>) => JSON.parse(await s.call('hook', { session: 'sess-1', ...input }))
  // beside the prompt, a one-line reminder to write the note; the prompt itself never reaches inloop
  expect(await hook({ event: 'prompt', turn: 'p1' })).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'inloop is on: before each change to files, call `mcp__plugin_inloop_inloop__note` once for that change, then make it.' } })
  expect(await hook({ event: 'pre-note', id: 'n1', agent: '${agent_id}' })).toEqual({})
  expect(await s.call('note', { title: 'Bump x', tldr: 'x is 2 now.', files: ['util.py'], what: 'Sets x to 2.', why: 'The test needs it.' }, 'n1')).toBe('inloop: note 1 saved.')
  expect(await hook({ event: 'pre-edit', id: 'e1', agent: '', tool: 'Edit', path: join(repo, 'util.py'), notebook: '${tool_input.notebook_path}' })).toEqual({})
  writeFileSync(join(repo, 'util.py'), 'x = 2\n')
  expect(await hook({ event: 'post-edit', id: 'e1' })).toEqual({})
  git('commit', '-qam', 'bump x')
  expect(await hook({ event: 'shell' })).toEqual({})
  expect(await hook({ event: 'stop' })).toEqual({ systemMessage: 'inloop: 1 note, 1 edit. /inloop:review shows them.' })

  const records = readFileSync(join(repo, '.inloop/log/sess-1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  expect(records.map((r) => r.kind)).toEqual(['session', 'baseline', 'note', 'edit', 'commit'])
  expect(records[3]).toMatchObject({ path: 'util.py', note: 'n1', agent: null, diff: '@@ -1,1 +1,1 @@\n-x = 1\n+x = 2' })
  expect(records[4]).toMatchObject({ subject: 'bump x', files: ['util.py'], edits: ['e1'], notes: ['n1'] })
  expect(readFileSync(join(repo, '.inloop/.gitignore'), 'utf8')).toBe('*\n')
  expect(git('status', '--porcelain')).toBe('')

  // a command answers the person and stops the turn
  const status = JSON.parse(await s.call('command', { name: 'inloop:status', args: '', session: 'sess-1' }))
  expect(status.continue).toBe(false)
  expect(status.stopReason).toContain('This session: 1 note, 1 edit (0 without a note)')
  // a setting changes the note tool, and Claude Code is told to fetch it again
  const lang = JSON.parse(await s.call('command', { name: 'inloop:lang', args: 'tr', session: 'sess-1' }))
  expect(lang.stopReason).toStartWith('inloop notlarının dili bundan sonra tüm projelerde: Türkçe.')
  expect(s.notes).toEqual([{ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }])
  expect(JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8'))).toEqual({ language: 'tr' })
  expect((await s.ask('tools/list')).result.tools[0].description).toContain('Turkish (Türkçe)')
  // the review page is written, now in Turkish; with nobody at a screen, none opens ("hazır", not "açıldı")
  const review = JSON.parse(await s.call('command', { name: 'inloop:review', args: 'all', session: 'sess-1' }))
  expect(review.stopReason).toBe('Review hazır: ' + join(repo, '.inloop/review/review-all.html'))
  expect(readFileSync(join(repo, '.inloop/review/review-all.html'), 'utf8')).toContain('lang="tr"')

  // an unknown method and an unknown tool are errors, not a crash
  expect((await s.ask('server/discover')).error.code).toBe(-32601)
  expect((await s.ask('tools/call', { name: 'nope', arguments: {} })).error.code).toBe(-32602)
  expect(await s.end()).toBe(0)
  expect(s.errors()).toBe('')
})

test('the server stops cleanly on SIGINT, as Claude Code stops it, with the log written', async (t) => {
  const { repo, data } = scratch()
  const s = serve(t, ['--data', data, '--project', repo])
  await s.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  expect(await s.call('note', { title: 'One', tldr: 'x', files: ['util.py'], what: 'w', why: 'y' }, 'n1')).toBe('inloop: note 1 saved.')
  expect(await s.signal('SIGINT')).toBe(0)
  const records = readFileSync(join(repo, '.inloop/log/sess-1.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  expect(records.map((r) => r.kind)).toEqual(['session', 'baseline', 'note'])
})

test('on a Node.js without TypeScript support the server still connects, offers no tools, and says what it needs', async (t) => {
  const { repo, data } = scratch()
  const s = serve(t, ['--data', data, '--project', repo], {}, ['--no-experimental-strip-types'])
  const init = await s.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  expect(init.result.instructions).toStartWith('inloop is not running: inloop needs Node.js 22.18 or later')
  expect(init.result.serverInfo).toEqual({ name: 'inloop', version: VERSION })
  expect((await s.ask('tools/list')).result.tools).toEqual([])
  // the hooks get an empty answer, and a command says what to install
  expect(await s.call('hook', { event: 'prompt' })).toBe('{}')
  const said = JSON.parse(await s.call('command', { name: 'inloop:status', args: '' }))
  expect(said.continue).toBe(false)
  expect(said.stopReason).toContain('Install a newer Node.js (https://nodejs.org), then restart Claude Code.')
  expect(await s.end()).toBe(0)
  expect(existsSync(join(repo, '.inloop'))).toBe(false)
})

test('the host writes only under .inloop/ and the data folder', async () => {
  const { dir, repo, data } = scratch()
  const host = createHost({ project: repo, data, session: '', interactive: false, ask: async () => null, confirm: async () => false })
  // before it knows the project's root, only the data folder
  await expect(host.write(join(repo, '.inloop/x.txt'), 'x')).rejects()
  host.useRoot(repo)
  await host.write(join(repo, '.inloop/log/a.jsonl'), 'a\n')
  await host.append(join(repo, '.inloop/log/a.jsonl'), 'b\n')
  expect(readFileSync(join(repo, '.inloop/log/a.jsonl'), 'utf8')).toBe('a\nb\n')
  await host.write(join(data, 'settings.json'), '{}\n')
  for (const outside of [join(repo, 'util.py'), join(repo, '.inloop-not/x'), join(repo, '.inloop/../util.py'), join(dir, 'elsewhere.txt'), join(data, '../escape.txt')]) {
    await expect(host.write(outside, 'no'), outside).rejects()
    await expect(host.append(outside, 'no'), outside).rejects()
  }
  expect(readFileSync(join(repo, 'util.py'), 'utf8')).toBe('x = 1\n')
  expect(existsSync(join(dir, 'elsewhere.txt'))).toBe(false)
  // a link inside .inloop/ that leads out of it is out, and so is a .inloop/ that is itself a link
  mkdirSync(join(dir, 'away'))
  symlinkSync(join(dir, 'away'), join(repo, '.inloop/review'))
  await expect(host.write(join(repo, '.inloop/review/review.html'), 'no')).rejects()
  symlinkSync(join(repo, 'util.py'), join(repo, '.inloop/log/b.jsonl'))
  await expect(host.append(join(repo, '.inloop/log/b.jsonl'), 'no')).rejects()
  rmSync(join(repo, '.inloop'), { recursive: true })
  symlinkSync(join(dir, 'away'), join(repo, '.inloop'))
  await expect(host.write(join(repo, '.inloop/.gitignore'), '*\n')).rejects()
  expect(existsSync(join(dir, 'away/.gitignore'))).toBe(false)
  expect(readFileSync(join(repo, 'util.py'), 'utf8')).toBe('x = 1\n')
  // git answers, and a program that fails says so instead of throwing
  expect((await host.git(repo, ['rev-parse', '--show-toplevel'])).stdout.trim()).toBe(repo)
  expect((await host.git(repo, ['no-such-command'])).code).not.toBe(0)
  // the plugin folder holds no test and no build output
  expect(existsSync(join(PLUGIN, 'tests'))).toBe(false)
})

// What Anthropic's plugin directory refused in 0.2.0, kept from coming back
test('the manifest, the server and its fallback give one version', async () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'))
  expect(manifest.version).toBe(VERSION)
  expect(readFileSync(SERVER, 'utf8')).toContain("version: '" + VERSION + "'")
})

test('a setting .mcp.json passes to the server is free text, with no list of allowed values', async () => {
  const manifest = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8'))
  const passed = [...readFileSync(join(PLUGIN, '.mcp.json'), 'utf8').matchAll(/\$\{user_config\.(\w+)\}/g)].map((m) => m[1])
  expect(passed).toEqual(['language', 'tags', 'adhd'])
  for (const key of passed) expect(manifest.userConfig[key].options, key).toBe(undefined)
})

test('the host reads no environment variable: the programs it runs inherit the server\'s environment', async () => {
  expect(readFileSync(new URL('../plugins/inloop/server/host.mts', import.meta.url), 'utf8')).not.toContain('process.env')
  // .mcp.json turns the password prompts off in that environment
  const env = JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers.inloop.env
  expect(env).toEqual({ GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' })
})
