// The only file that touches the computer. It reads files, writes them only under the project's
// .inloop/ folder and the plugin's data folder, and runs a fixed set of programs, each named here:
// git, gh, and the system's own opener (open on a Mac, xdg-open on Linux, explorer.exe on Windows),
// plus `defaults` on a Mac to find the mail app. Every other module takes values and returns values.

import { execFile } from 'node:child_process'
import { appendFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

export type Ran = { code: number; stdout: string; stderr: string }
export type Kind = 'file' | 'dir' | 'other'

// A question for the person in Claude Code's dialog. Null when they dismiss it, or when nobody can
// be asked (claude -p).
export type Ask = (message: string, title: string, options: { value: string; label: string }[]) => Promise<string | null>
export type Confirm = (message: string) => Promise<boolean>

export interface Host {
  readonly platform: string
  readonly interactive: boolean // a person at a screen, who can be shown a page
  readonly project: string // the folder Claude Code was started in
  readonly data: string // the plugin's data folder, for settings across projects
  readonly session: string // the session Claude Code started this server for, when it says
  useRoot(root: string): void // the project's root: where .inloop/ is written
  exists(path: string): Promise<boolean>
  read(path: string): Promise<string>
  stat(path: string): Promise<{ kind: Kind; size: number }>
  list(dir: string): Promise<{ name: string; kind: Kind }[]>
  write(path: string, text: string): Promise<void>
  append(path: string, text: string): Promise<void>
  git(cwd: string, args: string[], timeoutMs?: number): Promise<Ran>
  gh(cwd: string, args: string[], timeoutMs?: number): Promise<Ran>
  open(path: string): Promise<boolean> // a page, in the browser
  reveal(path: string): Promise<boolean> // a file, selected in the file manager
  mailSettings(): Promise<string> // a Mac's Launch Services settings, to find the mail app
  openWith(app: string, path: string): Promise<boolean> // a file handed to a Mac app, by bundle id
  ask: Ask
  confirm: Confirm
}

const BUFFER = 64 * 1024 * 1024

// The programs run with the server's own environment, which inloop does not read. .mcp.json sets
// GIT_TERMINAL_PROMPT=0 and GH_PROMPT_DISABLED=1 there, so git and gh never stop to ask for a
// password or a choice: the command fails instead, and says so.
function options(cwd: string, timeout: number) {
  return { cwd, timeout, maxBuffer: BUFFER, encoding: 'utf8' as const, windowsHide: true }
}

function settle(done: (r: Ran) => void) {
  return (err: (Error & { code?: unknown }) | null, stdout: string, stderr: string) =>
    done({
      code: !err ? 0 : typeof err.code === 'number' ? err.code : -1,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? '') || (err ? err.message : ''),
    })
}

const within = (path: string, folder: string) => {
  const p = resolve(path)
  const f = resolve(folder)
  return p === f || p.startsWith(f + sep)
}

// Where a path really leads: the real path of the nearest part of it that exists, links followed,
// and the parts not made yet after it
async function realTarget(path: string): Promise<string> {
  let dir = resolve(path)
  const rest: string[] = []
  for (;;) {
    try {
      return join(await realpath(dir), ...rest)
    } catch {
      const up = dirname(dir)
      if (up === dir) return resolve(path)
      rest.unshift(basename(dir))
      dir = up
    }
  }
}

export function createHost(given: { project: string; data: string; session: string; interactive: boolean; ask: Ask; confirm: Confirm }): Host {
  let root = ''
  const mac = process.platform === 'darwin'
  const windows = process.platform === 'win32'
  const native = (path: string) => (windows ? path.replace(/\//g, '\\') : path)

  // inloop writes in two places only: <project>/.inloop/ and the plugin's data folder. A link on the
  // way that leads out of them, such as a .inloop that links to another folder, counts as out.
  const writable = async (path: string) => {
    const real = await realTarget(path)
    if (root && within(path, root + '/.inloop') && within(real, join(await realTarget(root), '.inloop'))) return
    if (given.data && within(path, given.data) && within(real, await realTarget(given.data))) return
    throw new Error('inloop writes only under .inloop/ and its data folder, not ' + path)
  }

  return {
    platform: process.platform,
    interactive: given.interactive,
    project: given.project,
    data: given.data,
    session: given.session,
    useRoot(value: string) {
      root = value
    },
    async exists(path) {
      try {
        await stat(path)
        return true
      } catch {
        return false
      }
    },
    read: (path) => readFile(path, 'utf8'),
    async stat(path) {
      const s = await stat(path)
      return { kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', size: s.size }
    },
    async list(dir) {
      const entries = await readdir(dir, { withFileTypes: true })
      return entries.map((d) => ({ name: d.name, kind: d.isFile() ? 'file' : d.isDirectory() ? 'dir' : 'other' }))
    },
    async write(path, text) {
      await writable(path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, text, 'utf8')
    },
    async append(path, text) {
      await writable(path)
      await mkdir(dirname(path), { recursive: true })
      await appendFile(path, text, 'utf8')
    },
    git: (cwd, args, timeoutMs = 15000) => new Promise<Ran>((done) => {
      execFile('git', args, options(cwd, timeoutMs), settle(done))
    }),
    gh: (cwd, args, timeoutMs = 60000) => new Promise<Ran>((done) => {
      execFile('gh', args, options(cwd, timeoutMs), settle(done))
    }),
    open: (path) => new Promise<boolean>((done) => {
      const cwd = dirname(path)
      // explorer.exe answers 1 even when it opened the page
      if (windows) execFile('explorer.exe', [native(path)], options(cwd, 15000), (err) => done(!err || (err as { code?: unknown }).code === 1))
      else if (mac) execFile('open', [path], options(cwd, 15000), (err) => done(!err))
      else execFile('xdg-open', [path], options(cwd, 15000), (err) => done(!err))
    }),
    reveal: (path) => new Promise<boolean>((done) => {
      const cwd = dirname(path)
      if (windows) execFile('explorer.exe', ['/select,' + native(path)], options(cwd, 15000), (err) => done(!err || (err as { code?: unknown }).code === 1))
      else if (mac) execFile('open', ['-R', path], options(cwd, 15000), (err) => done(!err))
      else execFile('xdg-open', [cwd], options(cwd, 15000), (err) => done(!err))
    }),
    mailSettings: () => new Promise<string>((done) => {
      if (!mac) return done('')
      execFile('defaults', ['export', 'com.apple.LaunchServices/com.apple.launchservices.secure', '-'], options(given.project, 5000), (err, stdout) => done(err ? '' : String(stdout)))
    }),
    openWith: (app, path) => new Promise<boolean>((done) => {
      if (!mac) return done(false)
      execFile('open', ['-b', app, path], options(dirname(path), 15000), (err) => done(!err))
    }),
    ask: given.ask,
    confirm: given.confirm,
  }
}
