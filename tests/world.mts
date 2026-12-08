// A project held in memory for the engine tests: its files, its git, and the programs inloop runs,
// answered by a Host that never touches the disk. The helpers drive the engine the way Claude Code
// does through the plugin's hooks and tools: a prompt, notes, edits, shell commands, the end of a
// turn, and the /inloop:* commands.

import type { Host, Ran } from '../plugins/inloop/server/host.mts'
import * as engine from '../plugins/inloop/server/engine.mts'

export const ROOT = '/work'
export const DATA = '/data'
export const SESSION_ID = 'sess-1'
export const LOG = ROOT + '/.inloop/log/' + SESSION_ID + '.jsonl'

// A command line inloop runs (git, gh, open, defaults), to what it prints; a line not listed fails.
export type Git = Record<string, string>

type Who = { id?: string; agent?: string }

export type World = {
  files: Map<string, string>
  git: Git | null
  broken: { fs: boolean }
  ran: string[] // command lines inloop ran
  platform: string
  shell: ((command: string) => void) | null // what a Bash call does in this world, such as making a commit
  asked: { message: string; title: string; options: { value: string; label: string }[] }[] // the choices put to the person
  answer: string | null // the value the person picks there; null dismisses the question
  confirms: string[] // the yes-or-no questions put to the person
  yes: boolean // the person's answer to them
  changes: number // how often the server told Claude Code that its tools changed
  records: () => any[] // this session's log as inloop wrote it
  tools: () => any[]
  instructions: () => string
  prompt: (turn: string) => Promise<Record<string, unknown>>
  note: (fields: Record<string, unknown>, who?: Who) => Promise<string>
  recap: (fields: Record<string, unknown>, who?: Who) => Promise<string>
  write: (path: string, content: string, who?: Who & { refuse?: boolean; fail?: boolean }) => Promise<void>
  edit: (path: string, from: string, to: string, who?: Who) => Promise<void>
  bash: (command: string) => Promise<void>
  stop: () => Promise<string | undefined>
  command: (line: string) => Promise<string>
}

let calls = 0

export function worldOf(given: { files?: Record<string, string>; git?: Git | null; store?: Record<string, unknown>; interactive?: boolean; options?: Record<string, unknown>; session?: string; data?: string } = {}): World {
  const files = new Map(Object.entries(given.files ?? {}))
  if (given.store) files.set(DATA + '/settings.json', JSON.stringify(given.store))
  const session = given.session ?? SESSION_ID
  const run = (line: string): Ran => {
    world.ran.push(line)
    const out = world.git ? world.git[line] : undefined
    return out === undefined ? { code: 128, stdout: '', stderr: 'fatal: ' + line } : { code: 0, stdout: out, stderr: '' }
  }
  const disk = () => {
    if (world.broken.fs) throw new Error('disk on fire')
  }
  const isDir = (path: string) => [...files.keys()].some((k) => k.startsWith(path.replace(/\/+$/, '') + '/'))
  const host: Host = {
    get platform() {
      return world.platform
    },
    interactive: given.interactive ?? true,
    project: ROOT,
    data: given.data ?? DATA,
    session,
    useRoot: () => undefined,
    exists: async (path) => (disk(), files.has(path) || isDir(path)),
    read: async (path) => {
      disk()
      if (!files.has(path)) throw new Error('ENOENT: ' + path)
      return files.get(path) ?? ''
    },
    stat: async (path) => {
      disk()
      if (files.has(path)) return { kind: 'file', size: Buffer.byteLength(files.get(path) ?? '') }
      if (isDir(path)) return { kind: 'dir', size: 0 }
      throw new Error('ENOENT: ' + path)
    },
    list: async (dir) => {
      disk()
      const prefix = dir.replace(/\/+$/, '') + '/'
      const names = [...files.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map((k) => k.slice(prefix.length))
      return names.sort().map((name) => ({ name, kind: 'file' as const }))
    },
    write: async (path, text) => {
      disk()
      files.set(path, text)
    },
    append: async (path, text) => {
      disk()
      files.set(path, (files.get(path) ?? '') + text)
    },
    git: async (_cwd, args) => run(['git', ...args].join(' ')),
    gh: async (_cwd, args) => run(['gh', ...args].join(' ')),
    // the command lines the real host runs for these (host.mts)
    open: async (path) => run((world.platform === 'darwin' ? 'open ' : 'xdg-open ') + path).code === 0,
    reveal: async (path) => run(world.platform === 'darwin' ? 'open -R ' + path : 'xdg-open ' + path.slice(0, path.lastIndexOf('/'))).code === 0,
    mailSettings: async () => (world.platform === 'darwin' ? run('defaults export com.apple.LaunchServices/com.apple.launchservices.secure -').stdout : ''),
    openWith: async (app, path) => world.platform === 'darwin' && run('open -b ' + app + ' ' + path).code === 0,
    ask: async (message, title, options) => {
      world.asked.push({ message, title, options })
      return world.answer
    },
    confirm: async (message) => {
      world.confirms.push(message)
      return world.yes
    },
  }

  const hook = (input: Record<string, unknown>) => engine.hook({ session, ...input })
  const id = (who?: Who) => who?.id ?? 'call-' + ++calls

  const world: World = {
    files,
    git: given.git ?? null,
    broken: { fs: false },
    ran: [],
    platform: 'linux',
    shell: null,
    asked: [],
    answer: null,
    confirms: [],
    yes: false,
    changes: 0,
    records: () => (files.get(LOG) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    tools: () => engine.tools(),
    instructions: () => engine.tools()[0]?.description ?? '',
    prompt: (turn) => hook({ event: 'prompt', turn }),
    note: async (fields, who) => {
      const call = id(who)
      await hook({ event: 'pre-note', id: call, agent: who?.agent ?? '' })
      return engine.note({ tldr: 'The point.', ...fields }, call)
    },
    recap: async (fields, who) => {
      const call = id(who)
      await hook({ event: 'pre-note', id: call, agent: who?.agent ?? '' })
      return engine.recap(fields, call)
    },
    // a Write as Claude Code runs it: the hook before, the file written, the hook after; a refused
    // edit runs no hook after it, and a failed one runs the failure hook
    write: async (path, content, who) => {
      const call = id(who)
      await hook({ event: 'pre-edit', id: call, agent: who?.agent ?? '', tool: 'Write', path, notebook: '' })
      if (who?.refuse) return
      if (who?.fail) {
        await hook({ event: 'edit-failed', id: call })
        return
      }
      files.set(path, content)
      await hook({ event: 'post-edit', id: call })
    },
    edit: async (path, from, to, who) => {
      const call = id(who)
      await hook({ event: 'pre-edit', id: call, agent: who?.agent ?? '', tool: 'Edit', path, notebook: '' })
      files.set(path, (files.get(path) ?? '').replace(from, to))
      await hook({ event: 'post-edit', id: call })
    },
    bash: async (command) => {
      world.shell?.(command)
      await hook({ event: 'shell' })
    },
    stop: async () => {
      const out = await hook({ event: 'stop' })
      return typeof out.systemMessage === 'string' ? out.systemMessage : undefined
    },
    command: async (line) => {
      const [name = '', ...rest] = line.trim().split(/\s+/)
      return engine.command('inloop:' + name, rest.join(' '), session)
    },
  }
  engine.setup(host, given.options ?? {}, () => {
    world.changes++
  })
  return world
}

// The engine as a server starts it: the project and its settings, before any session
export async function started(given: Parameters<typeof worldOf>[0] = {}): Promise<World> {
  const w = worldOf(given)
  await engine.prepare()
  return w
}
