// inloop's engine: a session's notes, edits and commits, and the commands that show them. It reaches
// the computer only through the Host (host.mts). The MCP server (main.mts) calls it for the note and
// recap tools Claude uses, for the hooks that capture edits and commits, and for the /inloop:*
// commands. Every other module under server/ is plain code that takes values and returns values.

import { resolve as resolveSettings, language as parseLanguage, tags as parseTags, adhd as parseAdhd, languageName, TAGS, type Settings, type Tag } from './config.mts'
import { NOTE_NAME, RECAP_NAME, TURN_REMINDER, noteSpec, recapSpec } from './instructions.mts'
import { tagsShowing } from './parts.mts'
import { cleanNote, cleanRecap, relative, inside, sameFile, Pairing } from './note.mts'
import { diff, isBinary } from './diff.mts'
import { redact, redactDeep, sensitive } from './redact.mts'
import { SCHEMA, LOG_DIR, REVIEW_DIR, SHARE_DIR, CONFIG, PART_BYTES, line, parse, partPath, bytes, sessionsOf, type LogRecord, type OutsideEntry, type Skipped } from './log.mts'
import { nul, porcelain, unaccounted, state, hunks, counts, inloopOwn, OUTSIDE_MAX } from './outside.mts'
import { labels, hasLabels, say, count, nameOf, shownIn } from './i18n/index.mts'
import type { Labels } from './i18n/en.mts'
import { build as buildReview, type GitCommit, type FileData, type Review } from './review/review.mts'
import { fit as fitReview, type Mode } from './review/page.mts'
import { explore, parseBlame, covers, fileId, dirId, UNCOMMITTED, type FileState, type BlameInfo } from './review/explorer.mts'
import { markdown, MARKER, COMMENT_MAX } from './review/markdown.mts'
import { parsePatch, added, clip, lineCount } from './review/patch.mts'
import type { Theme } from './review/html.mts'
import { literals, recapLiterals, sendBack } from './jargon.mts'
import type { Host } from './host.mts'

export const VERSION = '0.2.0'
// The commands, as Claude Code names them: the plugin's name, a colon, the command file's name
export const COMMANDS = ['status', 'review', 'explain', 'share', 'tags', 'lang', 'adhd', 'on', 'off', 'help']

const READ_MAX = 1_000_000 // bytes of a file read for a diff; larger files are logged without one
const DIFF_LINES = 400
const REVIEW_COMMITS = 30 // commits on one review page; older ones in the range are counted, not shown
const FILE_LINES = 400 // a file's diff past this many lines is fetched again with less context
const UNTRACKED_MAX = 30 // files not in git yet that a review reads
const COMMITS_MAX = 50 // commits recorded from one move of HEAD
const EXPLORE_FILES = 40 // files a page shows the code of, with who wrote each line
const EXPLORE_LINES = 2000 // a longer file is shown by its changes only
const SHARE_MD_MAX = 1_000_000 // characters of the Markdown beside a shared page
const SEND_BACKS = 3 // notes sent back for their wording in one turn, at most
const REMEMBER = 500 // tool calls seen by a hook and not answered yet, at most
const NOTHING_OUTSIDE = '[[],0]' // fingerprint() of an empty list: where every baseline starts

type Snapshot = { text: string; exists: boolean; skipped: Skipped | null }
// An edit seen before it ran: the file as it was, and who is making it
type Seen = { path: string; snap: Snapshot; agent: string | null; tool: string }
type Status = 'ok' | 'failed' | 'denied'

let host: Host
let options: Record<string, unknown> = {}
let changed: () => void = () => undefined // the tools' list or descriptions changed

// What this session holds. A new session clears it and builds it again from the log, so a
// resumed session carries on where it was.
let ready = false
let enabled = true
let session = ''
let root = ''
let settings: Settings = resolveSettings({})
let records: LogRecord[] = [] // the log part being written
let part = 1
let partSize = 0
let writing: Promise<unknown> = Promise.resolve()
let stored = false // the log is on disk; a session that records nothing writes nothing
let ignored = false // .inloop/.gitignore is in place
let broken = false // the last part on disk ends in a line cut short
let pairing = new Pairing()
let turn: string | null = null
let git = false
let head: string | null = null
let dirty = new Set<string>()
let firstHead: string | null = null // HEAD when the session began: where its own commits start
let knownHead: string | null = null // HEAD as last seen; a move means new commits
let waiting: { id: string; path: string }[] = [] // edits not in a commit yet
let waitingNotes: { id: string; files: string[] }[] = [] // live notes not in a commit yet
let logged = new Set<string>() // files with an edit in this session's log
let lastOutside = NOTHING_OUTSIDE
let tally = { notes: 0, edits: 0, unexplained: 0, outside: 0 }
let turnTally = { notes: 0, edits: 0, unexplained: 0 }
let resent = new Set<string>() // the agents and files of notes sent back this turn: the next try is saved
let seen = new Map<string, Seen>() // tool_use_id of an edit to the file as it was before
let agents = new Map<string, string | null>() // tool_use_id of a note or recap to the agent that calls it
let starting: Promise<unknown> = Promise.resolve()

function clear() {
  ready = false
  enabled = true
  session = ''
  records = []
  part = 1
  partSize = 0
  writing = Promise.resolve()
  stored = false
  ignored = false
  broken = false
  pairing = new Pairing()
  turn = null
  git = false
  head = null
  dirty = new Set()
  firstHead = null
  knownHead = null
  waiting = []
  waitingNotes = []
  logged = new Set()
  lastOutside = NOTHING_OUTSIDE
  tally = { notes: 0, edits: 0, unexplained: 0, outside: 0 }
  turnTally = { notes: 0, edits: 0, unexplained: 0 }
  resent = new Set()
  seen = new Map()
  agents = new Map()
}

// The engine for one server: the host it works through, the plugin's settings (language, tags and
// adhd from the plugin's configuration), and what to call when the tools change.
export function setup(given: Host, pluginOptions: Record<string, unknown> = {}, onChange: () => void = () => undefined) {
  host = given
  options = pluginOptions
  changed = onChange
  clear()
  root = ''
  settings = resolveSettings({ plugin: options })
  starting = Promise.resolve()
}

const now = () => Date.now()
const text = (value: unknown) => (typeof value === 'string' ? value : '')
// A value a hook passes; a field the event does not have comes as an empty string
const field = (value: unknown): string | null => {
  const v = text(value).trim()
  return v && !/^\$\{[^}]*\}$/.test(v) ? v : null
}
const remember = <T,>(map: Map<string, T>, key: string, value: T) => {
  map.set(key, value)
  if (map.size > REMEMBER) map.delete(map.keys().next().value as string)
}

// The log's writes so far, done: the server waits for them before it stops
export const settled = () => writing.then(() => undefined, () => undefined)

// ---- the log ----------------------------------------------------------------------------------

// What makes a session worth a log on disk: a note, an edit, a recap, or files changed outside
// the edit tools. Until one comes, the session's records stay in memory, so a session that only
// talks leaves no .inloop/ folder behind.
const recordsSomething = (r: LogRecord) =>
  r.kind === 'note' || r.kind === 'edit' || r.kind === 'recap' || (r.kind === 'outside' && (r.entries.length > 0 || r.more > 0)) ||
  (r.kind === 'commit' && (r.edits.length > 0 || r.notes.length > 0))

// .inloop/ keeps itself out of git, so nothing inloop writes is committed by accident. Runs before
// inloop first writes anything there. The file holds one line, "*": git then ignores the folder.
async function keepOutOfGit() {
  if (ignored) return
  try {
    if (!(await host.exists(root + '/.inloop/.gitignore'))) await host.write(root + '/.inloop/.gitignore', '*\n')
  } catch {
    // a read-only project still gets its notes in this session's memory
  }
  ignored = true
}

// Adds one record to the session's current part. The first record worth keeping brings the ones
// held in memory before it to disk with it.
async function append(record: LogRecord) {
  const size = bytes(line(record))
  if (records.length && partSize + size > PART_BYTES) {
    part += 1
    records = []
    partSize = 0
    broken = false
  }
  records.push(record)
  partSize += size
  if (!stored && !recordsSomething(record)) return
  const content = (broken ? '\n' : '') + (stored ? line(record) : records.map(line).join(''))
  broken = false
  if (!stored) {
    await keepOutOfGit()
    stored = true
  }
  const path = partPath(root, session, part)
  writing = writing.then(() => host.append(path, content)).catch(() => undefined)
  await writing
}

// A session that is resumed, or a server that started again, continues the log it had instead of
// starting it over.
async function loadLog() {
  records = []
  part = 1
  partSize = 0
  tally = { notes: 0, edits: 0, unexplained: 0, outside: 0 }
  for (let p = 1; p < 1000; p++) {
    const path = partPath(root, session, p)
    if (!(await host.exists(path))) break
    const content = await host.read(path)
    const parsed = parse(content)
    stored = true
    part = p
    records = parsed
    partSize = bytes(content)
    broken = content.length > 0 && !content.endsWith('\n')
    for (const r of parsed) {
      if (r.kind === 'note') tally.notes = Math.max(tally.notes, r.n)
      if (r.kind === 'edit' && r.status === 'ok') { tally.edits++; logged.add(r.path); if (!r.note) tally.unexplained++ }
      if (r.kind === 'baseline') { git = r.git; head = r.head; dirty = new Set(r.dirty); tally.outside = 0; lastOutside = NOTHING_OUTSIDE; knownHead = r.head; if (firstHead === null) firstHead = r.head }
      if (r.kind === 'edit' && r.status === 'ok') waiting.push({ id: r.id, path: r.path })
      if (r.kind === 'note' && r.source === 'live') waitingNotes.push({ id: r.id, files: r.note.files })
      if (r.kind === 'commit') {
        knownHead = r.sha
        waiting = waiting.filter((x) => !r.edits.includes(x.id))
        waitingNotes = waitingNotes.filter((x) => !r.notes.includes(x.id))
      }
      if (r.kind === 'switch') enabled = r.on
      if (r.kind === 'outside') { tally.outside = r.entries.length + r.more; lastOutside = fingerprint(r.entries, r.more) }
    }
  }
  return records.some((r) => r.kind === 'baseline')
}

// ---- settings ---------------------------------------------------------------------------------

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    if (!path || !(await host.exists(path))) return {}
    return asObject(JSON.parse(await host.read(path)))
  } catch {
    return {}
  }
}

// The person's settings for all projects, in the plugin's data folder
const userFile = () => (host.data ? host.data.replace(/\\/g, '/').replace(/\/+$/, '') + '/settings.json' : '')

async function loadSettings() {
  settings = resolveSettings({ project: await readJson(root + '/' + CONFIG), user: await readJson(userFile()), plugin: options })
}

// Sets (or, with null, removes) one setting for this project or across projects, then reloads them.
// Tags replaced the "level" and "detail" of earlier versions: setting or clearing tags clears those.
// False when a setting across projects has nowhere to go: Claude Code passed no data folder.
async function setSetting(key: 'language' | 'tags' | 'adhd', value: string | null, project: boolean): Promise<boolean> {
  const before = JSON.stringify(tools())
  const keys = key === 'tags' ? ['tags', 'level', 'detail'] : [key]
  const path = project ? root + '/' + CONFIG : userFile()
  if (!path) return value === null
  const current = await readJson(path)
  if (value !== null || keys.some((k) => k in current)) {
    for (const k of keys) delete current[k]
    if (value !== null) current[key] = value
    if (project) await keepOutOfGit()
    if (path) await host.write(path, JSON.stringify(current, null, 2) + '\n')
  }
  await loadSettings()
  // Claude Code fetches the tools again only when what they say changed
  if (JSON.stringify(tools()) !== before) changed()
  return true
}

// ---- git: the baseline and the changes outside the edit tools ---------------------------------

async function gitRun(args: string[], timeoutMs = 15000): Promise<{ ok: boolean; out: string; err: string }> {
  try {
    const r = await host.git(root, args, timeoutMs)
    return { ok: r.code === 0, out: r.stdout, err: r.stderr }
  } catch (err) {
    return { ok: false, out: '', err: String(err) }
  }
}

async function takeBaseline() {
  git = (await gitRun(['rev-parse', '--show-toplevel'])).ok
  head = null
  dirty = new Set()
  if (git) {
    const h = await gitRun(['rev-parse', '--verify', '--quiet', 'HEAD'])
    head = h.ok ? h.out.trim() || null : null
    const s = await gitRun(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    dirty = new Set(porcelain(s.out).filter((p) => !inloopOwn(p)))
  }
  knownHead = head
  if (firstHead === null) firstHead = head
  await append({ v: SCHEMA, kind: 'baseline', ts: now(), session, agent: null, turn, git, head, dirty: [...dirty] })
  tally.outside = 0
  lastOutside = NOTHING_OUTSIDE
}

function fingerprint(entries: OutsideEntry[], more: number): string {
  return JSON.stringify([entries.map((x) => [x.path, x.state, x.added, x.removed]), more])
}

// Records the files changed since the baseline that have no logged edit, when that list changed.
// True when it recorded a list that is not empty.
async function checkOutside(): Promise<boolean> {
  if (!git) return false
  const changedFiles = head ? nul((await gitRun(['diff', '--name-only', '-z', head])).out) : porcelain((await gitRun(['status', '--porcelain=v1', '-z', '--untracked-files=no'])).out)
  const untrackedList = nul((await gitRun(['ls-files', '--others', '--exclude-standard', '-z'])).out)
  const deleted = new Set(head ? nul((await gitRun(['diff', '--name-only', '--diff-filter=D', '-z', head])).out) : [])
  const untracked = new Set(untrackedList)
  const paths = unaccounted(changedFiles, untrackedList, logged, dirty)
  const entries: OutsideEntry[] = []
  for (const path of paths.slice(0, OUTSIDE_MAX)) {
    const kind = state(path, untracked, deleted)
    const entry: OutsideEntry = { path, state: kind, diff: null, added: 0, removed: 0, truncated: false, skipped: null, redactions: 0 }
    if (sensitive(path)) entry.skipped = 'sensitive'
    else if (kind === 'added') {
      const snap = await snapshot(root + '/' + path)
      if (snap.skipped) entry.skipped = snap.skipped
      else Object.assign(entry, diffed('', snap.text))
    } else if (head) {
      const patch = hunks((await gitRun(['diff', '--no-color', '--no-ext-diff', head, '--', path])).out)
      if (patch.indexOf('Binary files') === 0) entry.skipped = 'binary'
      else {
        const r = redact(patch.split('\n').slice(0, DIFF_LINES).join('\n'))
        Object.assign(entry, { diff: r.text, redactions: r.count, truncated: patch.split('\n').length > DIFF_LINES }, counts(patch))
      }
    }
    entries.push(entry)
  }
  const more = Math.max(0, paths.length - OUTSIDE_MAX)
  tally.outside = paths.length
  const print = fingerprint(entries, more)
  if (print === lastOutside) return false
  lastOutside = print
  await append({ v: SCHEMA, kind: 'outside', ts: now(), session, agent: null, turn, entries, more })
  return paths.length > 0
}

// Records the commits made since HEAD was last seen, each with the edits and notes it took in:
// an edit goes with the first commit that contains its file, a note without edits with the first
// commit that contains a file it names. Amended or rebased commits are matched again on the page.
async function checkHead() {
  if (!git) return
  const h = await gitRun(['rev-parse', '--verify', '--quiet', 'HEAD'])
  const current = h.ok ? h.out.trim() : ''
  if (!current || current === knownHead) return
  const range = knownHead ? knownHead + '..' + current : current
  const shas = (await gitRun(['rev-list', '--reverse', '--max-count=' + COMMITS_MAX, range])).out.split('\n').filter(Boolean)
  knownHead = current
  for (const sha of shas) {
    const [parents = '', subject = ''] = (await gitRun(['show', '-s', '--format=%P%x00%s', sha])).out.replace(/\n$/, '').split('\u0000')
    const files = nul((await gitRun(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', sha])).out)
    const touched = new Set(files)
    const edits = waiting.filter((x) => touched.has(x.path)).map((x) => x.id)
    waiting = waiting.filter((x) => !touched.has(x.path))
    const notes = waitingNotes.filter((n) => n.files.some((f) => files.some((c) => sameFile(f, c) || sameFile(c, f)))).map((n) => n.id)
    waitingNotes = waitingNotes.filter((n) => !notes.includes(n.id))
    await append({ v: SCHEMA, kind: 'commit', ts: now(), session, agent: null, turn, sha, parents: parents.split(' ').filter(Boolean), subject, files, edits, notes })
  }
}

// ---- edits ------------------------------------------------------------------------------------

// The file as it is now, or why inloop does not read it.
async function snapshot(path: string): Promise<Snapshot> {
  if (!path) return { text: '', exists: false, skipped: 'unreadable' }
  if (sensitive(path)) return { text: '', exists: true, skipped: 'sensitive' }
  try {
    if (!(await host.exists(path))) return { text: '', exists: false, skipped: null }
    const info = await host.stat(path)
    if (info.kind !== 'file') return { text: '', exists: true, skipped: 'unreadable' }
    if (info.size > READ_MAX) return { text: '', exists: true, skipped: 'too-large' }
    const content = await host.read(path)
    return isBinary(content) ? { text: '', exists: true, skipped: 'binary' } : { text: content, exists: true, skipped: null }
  } catch {
    return { text: '', exists: false, skipped: 'unreadable' }
  }
}

function diffed(before: string, after: string) {
  const d = diff(before, after, DIFF_LINES)
  const r = redact(d.text)
  return { diff: d.text ? r.text : null, added: d.added, removed: d.removed, truncated: d.truncated, redactions: r.count, skipped: (d.added || d.removed ? null : 'unchanged') as Skipped | null }
}

// Before an edit runs: the file as it is, kept until the edit is done
async function beforeEdit(id: string, path: string, agent: string | null, tool: string) {
  if (!id || !path || !inside(path, root) || inloopOwn(relative(path, root))) return
  let snap: Snapshot = { text: '', exists: false, skipped: 'unreadable' }
  try {
    snap = await snapshot(path)
  } catch {
    // read nothing; the edit is still logged after it runs
  }
  remember(seen, id, { path, snap, agent, tool })
}

// After an edit ran, or failed: its record, with the diff against the file as it was
async function afterEdit(id: string, status: Status) {
  const edit = seen.get(id)
  if (!edit) return // inloop was off, or the file is not the project's
  seen.delete(id)
  const rel = relative(edit.path, root)
  const match = status === 'ok' ? pairing.match(edit.agent ?? 'main', rel) : null
  let content = { diff: null as string | null, added: 0, removed: 0, truncated: false, redactions: 0, skipped: edit.snap.skipped as Skipped | null }
  if (status === 'ok') {
    const after = await snapshot(edit.path)
    if (!edit.snap.skipped && !after.skipped) content = diffed(edit.snap.text, after.text)
    else content.skipped = edit.snap.skipped ?? after.skipped
    tally.edits++
    turnTally.edits++
    logged.add(rel)
    waiting.push({ id, path: rel })
    if (!match) { tally.unexplained++; turnTally.unexplained++ }
  }
  await append({
    v: SCHEMA, kind: 'edit', ts: now(), session, agent: edit.agent, turn,
    id, tool: edit.tool, path: rel,
    note: match ? match.id : null, listed: match ? match.listed : false,
    status, created: !edit.snap.exists && status === 'ok', ...content,
  })
}

// ---- the session ------------------------------------------------------------------------------

// The project: the root of its git repository, else the folder Claude Code started in. Its
// settings shape the tools' descriptions, so they are read before any session starts.
export async function prepare() {
  if (!root) {
    const top = await host.git(host.project, ['rev-parse', '--show-toplevel']).catch(() => null)
    const found = top && top.code === 0 ? top.stdout.trim() : ''
    root = (found || host.project).replace(/\\/g, '/').replace(/\/+$/, '')
    host.useRoot(root)
  }
  await loadSettings()
}

async function start(id: string) {
  const before = JSON.stringify(tools())
  clear()
  session = id
  await prepare()
  // A log that is already there is continued: the session resumed, or the server started again.
  // Either way the outside-changes check starts again from how the project is now, so work done
  // by hand while the session was closed is not put down to it.
  const continued = await loadLog()
  if (!continued) {
    await append({
      v: SCHEMA, kind: 'session', ts: now(), session, agent: null, turn: null, root,
      language: languageName(settings.language), language_code: settings.language.code, tags: settings.tags.value, adhd: settings.adhd.value, version: VERSION,
    })
  }
  await takeBaseline()
  ready = true
  if (JSON.stringify(tools()) !== before) changed()
}

// The session a hook names. Its first hook starts it, and a new id (after /clear, or a resumed
// session) starts that one. A tool call names none: it belongs to the session of the last hook,
// else to the one Claude Code started this server for.
async function sessionOf(id: string | null) {
  const wanted = id || session || host.session || 'session'
  if (ready && wanted === session) return
  const run = starting.then(async () => {
    if (!(ready && wanted === session)) await start(wanted)
  })
  starting = run.catch(() => undefined)
  try {
    await run
  } catch (err) {
    console.error('inloop could not start the session: ' + String(err))
  }
}

const tagsName = (tags: Tag[]) => tags.join(', ')
// Every tag with what it adds, in the reader's language; the tags themselves stay English
const tagList = (l: Labels) => TAGS.map((t) => '  ' + t.padEnd(14) + l[('tag_desc_' + t) as 'tag_desc_review']).join('\n')
const sourceName = (l: Labels, source: string) => l[('source_' + source) as 'source_user']

// ---- what the server offers ---------------------------------------------------------------------

// The tools Claude sees: note and recap while inloop is on, described for the session's language,
// tags and ADHD setting; none while it is off.
export function tools() {
  if (!enabled) return []
  return [noteSpec(settings), recapSpec(settings)]
}

// A hook's call. Whatever happens, the tool call or the turn goes on: a capture that fails is
// skipped. Only two answers carry anything: the reminder beside a prompt, and the line at the end
// of a turn; every other answer is empty.
export async function hook(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    await sessionOf(field(input.session))
    if (!ready) return {}
    const event = text(input.event)
    const id = field(input.id) ?? ''
    if (event === 'prompt') {
      turn = field(input.turn)
      pairing.newTurn()
      turnTally = { notes: 0, edits: 0, unexplained: 0 }
      resent = new Set()
      // a reminder beside the prompt, while inloop is on; the prompt itself is not read or changed
      if (enabled) return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: TURN_REMINDER } }
    } else if (event === 'pre-note') {
      if (id) remember(agents, id, field(input.agent))
    } else if (event === 'pre-edit') {
      if (enabled) await beforeEdit(id, field(input.path) ?? field(input.notebook) ?? '', field(input.agent), field(input.tool) ?? 'Edit')
    } else if (event === 'post-edit') {
      await afterEdit(id, 'ok')
    } else if (event === 'edit-failed') {
      await afterEdit(id, 'failed')
    } else if (event === 'shell') {
      // commits are made through the shell: a move of HEAD is recorded as the new commits
      if (enabled && git) await checkHead()
    } else if (event === 'stop') {
      return await turnEnd()
    }
  } catch (err) {
    console.error('inloop: a hook failed: ' + String(err))
  }
  return {}
}

// The end of Claude's answer: a last look at HEAD and at files changed outside the edit tools,
// and one line for the person when the turn changed something
async function turnEnd(): Promise<Record<string, unknown>> {
  if (!enabled) return {}
  let outside = false
  try {
    await checkHead()
    outside = await checkOutside()
  } catch {
    // the next turn checks again
  }
  const done = turnTally
  turnTally = { notes: 0, edits: 0, unexplained: 0 }
  if (!done.notes && !done.edits && !outside) return {}
  const code = settings.language.code
  const l = labels(code)
  const extra = (done.unexplained ? say(l.turn_unexplained, { count: done.unexplained }) : '') +
    (tally.outside ? say(l.turn_outside, { files: count(code, l.files, tally.outside) }) : '')
  return { systemMessage: say(l.turn_summary, { notes: count(code, l.notes, done.notes), edits: count(code, l.edits, done.edits), extra }) }
}

// The note tool: saved, numbered, and paired with the edits after it. A note written with
// word-for-word translations of technical terms goes back once to be reworded; the next try for
// the same files is saved whatever it says.
export async function note(input: Record<string, unknown>, toolUseId: string): Promise<string> {
  await sessionOf(null)
  if (!ready) return 'inloop: the note could not be saved; carry on with the change.'
  if (!enabled) return 'inloop is off in this session: no note is needed. Carry on with the change.'
  try {
    const agent = agents.get(toolUseId) ?? null
    const { note: cleaned, problems } = cleanNote(input)
    const words = literals(cleaned, settings.language.code)
    const who = (agent ?? 'main') + '|' + [...cleaned.files].sort().join(',')
    if (words.length && !resent.has(who) && resent.size < SEND_BACKS) {
      resent.add(who)
      return sendBack(words, languageName(settings.language), NOTE_NAME)
    }
    agents.delete(toolUseId)
    if (words.length) problems.push('technical words written as translations: ' + words.map((w) => w.said + ' -> ' + w.use).join(', '))
    const clean = redactDeep(cleaned).value
    tally.notes += 1
    turnTally.notes += 1
    const id = toolUseId || 'note-' + tally.notes
    const source = input.source === 'reconstructed' ? 'reconstructed' : 'live'
    // an explanation of code that already exists is not the reason for the next edit
    if (source === 'live') {
      pairing.addNote(agent ?? 'main', id, clean.files.map((f) => relative(f, root)))
      waitingNotes.push({ id, files: clean.files.map((f) => relative(f, root)) })
    }
    try {
      await append({ v: SCHEMA, kind: 'note', ts: now(), session, agent, turn, id, n: tally.notes, source, note: clean, problems })
    } catch {
      // the note still pairs with the edits in this session
    }
    const fix = problems.length ? ' Missing: ' + problems.join(', ') + '. Include them in the next note.' : ''
    return 'inloop: note ' + tally.notes + ' saved.' + fix
  } catch {
    return 'inloop: the note could not be saved; carry on with the change.'
  }
}

// The recap tool, read like a note: word-for-word translations go back once
export async function recap(input: Record<string, unknown>, toolUseId: string): Promise<string> {
  await sessionOf(null)
  if (!ready) return 'inloop: the recap could not be saved.'
  if (!enabled) return 'inloop is off in this session: no recap is needed.'
  try {
    const agent = agents.get(toolUseId) ?? null
    const { recap: cleaned, problems } = cleanRecap(input)
    const words = recapLiterals(cleaned, settings.language.code)
    const who = (agent ?? 'main') + '|recap'
    if (words.length && !resent.has(who) && resent.size < SEND_BACKS) {
      resent.add(who)
      return sendBack(words, languageName(settings.language), RECAP_NAME, 'recap')
    }
    agents.delete(toolUseId)
    try {
      await append({ v: SCHEMA, kind: 'recap', ts: now(), session, agent, turn, id: toolUseId || 'recap', recap: redactDeep(cleaned).value })
    } catch {
      // nothing to undo: the recap only feeds the review page
    }
    return 'inloop: recap saved.' + (problems.length ? ' Missing: ' + problems.join(', ') + '.' : '')
  } catch {
    return 'inloop: the recap could not be saved.'
  }
}

// ---- the review -------------------------------------------------------------------------------

// Every part of one session's log, in order
async function readSession(id: string): Promise<LogRecord[]> {
  const out: LogRecord[] = []
  for (let p = 1; p < 1000; p++) {
    const path = partPath(root, id, p)
    if (!(await host.exists(path))) break
    out.push(...parse(await host.read(path)))
  }
  return out
}

// Every session's log in this project, sessions in the order they began; this session's records
// come from memory while nothing of it is on disk.
async function readAll(): Promise<LogRecord[]> {
  await writing
  let names: string[] = []
  try {
    names = (await host.list(root + '/' + LOG_DIR)).filter((x) => x.kind === 'file').map((x) => x.name)
  } catch {
    names = []
  }
  const all: LogRecord[][] = []
  for (const [id] of sessionsOf(names)) all.push(await readSession(id))
  if (!stored && records.length) all.push(records)
  return all.sort((a, b) => (a[0]?.ts ?? 0) - (b[0]?.ts ?? 0)).flat()
}

// A patch from git, file by file: secret values redacted, a secret file's content left out, and a
// file whose whole-function context runs long fetched again with eight lines of context.
async function gitFiles(args: string[]): Promise<FileData[]> {
  const r = await gitRun(['-c', 'core.quotePath=false', ...args, '-W'])
  if (!r.ok) return []
  const out: FileData[] = []
  for (const chunk of r.out.split(/\n(?=diff --git )/)) {
    if (!chunk.startsWith('diff --git ')) continue
    const raw = parsePatch(chunk)[0]
    if (!raw) continue
    if (sensitive(raw.path)) { out.push({ patch: { ...raw, hunks: [] }, redactions: 0, hidden: 'sensitive', cut: false }); continue }
    if (raw.binary) { out.push({ patch: raw, redactions: 0, hidden: 'binary', cut: false }); continue }
    let patchText = chunk
    let cut = false
    if (lineCount(raw) > FILE_LINES) {
      const narrow = await gitRun(['-c', 'core.quotePath=false', ...args, '-U8', '--', raw.path])
      if (narrow.ok && narrow.out.startsWith('diff --git ')) { patchText = narrow.out; cut = true }
    }
    const red = redact(patchText)
    let patch = parsePatch(red.text)[0] ?? raw
    if (lineCount(patch) > FILE_LINES * 2) { patch = clip(patch, FILE_LINES * 2); cut = true }
    out.push({ patch, redactions: red.count, hidden: null, cut })
  }
  return out
}

// The commits git prints with this format, oldest first
const LOG_FORMAT = '--format=%H%x00%P%x00%an%x00%at%x00%s%x00%b%x1e'

async function commitsFrom(out: string): Promise<GitCommit[]> {
  const commits: GitCommit[] = []
  for (const entry of out.split('\u001e')) {
    const [sha, parents = '', author = '', at = '0', subject = '', body = ''] = entry.replace(/^\n/, '').split('\u0000')
    if (!/^[0-9a-f]{7,64}$/.test(sha ?? '')) continue
    const parentList = parents.split(' ').filter(Boolean)
    const files = await gitFiles(['show', '--format=', '--no-color', '--no-ext-diff', ...(parentList.length > 1 ? ['--diff-merges=first-parent'] : []), sha])
    commits.push({ sha, parents: parentList, author, time: Number(at) * 1000, subject, body: body.trim(), files })
  }
  return commits
}

// The commits of a range ("main..", "HEAD~5..", or "HEAD" for all of its history) or one commit
// ("a1b2c3d"): the newest REVIEW_COMMITS, oldest first, and how many more the range holds. Null
// when git does not know it.
async function commitsOf(what: string, single = !what.includes('..')): Promise<{ commits: GitCommit[]; more: number } | null> {
  if (single) {
    const one = await gitRun(['log', '--max-count=1', LOG_FORMAT, what, '--'])
    return one.ok ? { commits: await commitsFrom(one.out), more: 0 } : null
  }
  const total = await gitRun(['rev-list', '--count', what, '--'])
  if (!total.ok) return null
  const r = await gitRun(['log', '--reverse', '--max-count=' + REVIEW_COMMITS, LOG_FORMAT, what, '--'])
  return { commits: await commitsFrom(r.out), more: Math.max(0, Number(total.out.trim()) - REVIEW_COMMITS) }
}

// The commits inloop recorded in any session that git still has, oldest first
async function recordedCommits(all: LogRecord[]): Promise<{ commits: GitCommit[]; more: number }> {
  const shas = [...new Set(all.flatMap((r) => (r.kind === 'commit' ? [r.sha] : [])))]
  if (!shas.length) return { commits: [], more: 0 }
  const r = await gitRun(['log', '--no-walk=sorted', '--ignore-missing', LOG_FORMAT, ...shas.slice(-REVIEW_COMMITS)])
  const commits = await commitsFrom(r.out)
  return { commits: commits.reverse(), more: Math.max(0, shas.length - REVIEW_COMMITS) }
}

// What is not committed: changes to tracked files against HEAD, and new files git does not track
async function pendingFiles(): Promise<FileData[]> {
  const hasHead = (await gitRun(['rev-parse', '--verify', '--quiet', 'HEAD'])).ok
  const out = await gitFiles(['diff', '--no-color', '--no-ext-diff', ...(hasHead ? ['HEAD'] : ['--cached'])])
  const untracked = nul((await gitRun(['ls-files', '--others', '--exclude-standard', '-z'])).out).filter((p) => !inloopOwn(p))
  for (const path of untracked.slice(0, UNTRACKED_MAX)) {
    const empty = added(path, '')
    if (sensitive(path)) { out.push({ patch: empty, redactions: 0, hidden: 'sensitive', cut: false }); continue }
    const snap = await snapshot(root + '/' + path)
    if (snap.skipped === 'binary') { out.push({ patch: empty, redactions: 0, hidden: 'binary', cut: false }); continue }
    if (snap.skipped) { out.push({ patch: empty, redactions: 0, hidden: null, cut: true }); continue }
    const red = redact(snap.text)
    let patch = added(path, red.text)
    const long = lineCount(patch) > FILE_LINES * 2
    if (long) patch = clip(patch, FILE_LINES * 2)
    out.push({ patch, redactions: red.count, hidden: null, cut: long })
  }
  return out
}

// The files that explanations of existing code point to, as they stand now
async function explainedFiles(all: LogRecord[]): Promise<{ path: string; text: string }[]> {
  const paths = new Set<string>()
  for (const r of all) if (r.kind === 'note' && r.source === 'reconstructed' && !r.note.commit) for (const f of r.note.files) paths.add(relative(f, root))
  const out: { path: string; text: string }[] = []
  for (const path of [...paths].slice(0, EXPLORE_FILES)) {
    if (sensitive(path) || inloopOwn(path)) continue
    const snap = await snapshot(root + '/' + path)
    if (snap.exists && !snap.skipped) out.push({ path, text: redact(snap.text).text })
  }
  return out
}

const onMac = () => host.platform === 'darwin'

// Opens a page in the browser, where a person can see one. False when it could not.
async function show(path: string): Promise<boolean> {
  if (!host.interactive) return false
  try {
    return await host.open(path)
  } catch {
    return false
  }
}

// Shows a file in the file manager (Finder on a Mac), ready to attach to an email. False when it
// could not.
async function reveal(path: string): Promise<boolean> {
  if (!host.interactive) return false
  try {
    return await host.reveal(path)
  } catch {
    return false
  }
}

// The commit a range ends at, in git's terms: the first commit it names that is not excluded
// ("^"). Null when git names none.
async function endOf(what: string): Promise<string | null> {
  const r = await gitRun(['rev-parse', '--revs-only', what])
  if (!r.ok) return null
  return r.out.split('\n').map((x) => x.trim()).find((x) => /^[0-9a-f]{7,64}$/.test(x)) ?? null
}

// The files a page covers, as they stand at its end (a commit, or the working folder when `end` is
// null), with the commit that last changed each line. The files with explanations come first when
// there are more than a page shows the code of.
async function fileStates(model: Review, end: string | null, extra: string[]): Promise<{ states: FileState[]; info: Map<string, BlameInfo> }> {
  const groups = [...model.groups, ...(model.explained ? [model.explained] : [])]
  const paths: string[] = []
  const add = (p: string) => { if (p && !paths.includes(p) && !inloopOwn(p)) paths.push(p) }
  for (const g of groups) for (const f of g.files) add(f.data.patch.path)
  extra.forEach(add)
  // what the reader asked for first, then the files with explanations
  const rank = (p: string) => (extra.includes(p) ? 2 : groups.some((g) => g.notes.some((r) => covers(r, p))) ? 1 : 0)
  const keep = new Set([...paths].sort((a, b) => rank(b) - rank(a)).slice(0, EXPLORE_FILES))
  const info = new Map<string, BlameInfo>()
  const states: FileState[] = []
  for (const path of paths) {
    const fileState: FileState = { path, text: null, hidden: null, blame: null }
    states.push(fileState)
    if (sensitive(path)) { fileState.hidden = 'sensitive'; continue }
    if (!keep.has(path)) { fileState.hidden = 'not-shown'; continue }
    let content: string | null = null
    if (end) {
      const sized = await gitRun(['cat-file', '-s', end + ':' + path])
      const size = Number(sized.out.trim())
      if (!sized.ok || !Number.isFinite(size)) fileState.hidden = 'deleted'
      else if (size > READ_MAX) fileState.hidden = 'too-large'
      else {
        const shown = await gitRun(['show', end + ':' + path])
        if (!shown.ok) fileState.hidden = 'deleted'
        else if (isBinary(shown.out)) fileState.hidden = 'binary'
        else if (bytes(shown.out) !== size) fileState.hidden = 'too-large' // cut short on the way
        else content = shown.out
      }
    } else {
      const snap = await snapshot(root + '/' + path)
      if (!snap.exists) fileState.hidden = 'deleted'
      else if (snap.skipped === 'binary') fileState.hidden = 'binary'
      else if (snap.skipped) fileState.hidden = 'too-large'
      else content = snap.text
    }
    if (content === null) continue
    const total = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
    if (total > EXPLORE_LINES) { fileState.hidden = 'too-large'; continue }
    fileState.text = redact(content).text
    if (!git) continue
    const blamed = await gitRun(['blame', '--porcelain', ...(end ? [end] : []), '--', path])
    if (blamed.ok) {
      const parsed = parseBlame(blamed.out)
      parsed.info.forEach((v, k) => info.set(k, v))
      // a blame that does not cover every line (cut short, or the text changed) is not used
      if (parsed.lines.length === total && [...parsed.lines].every(Boolean)) fileState.blame = parsed.lines
    } else if (!end) {
      // a file git does not track yet: every line is not committed
      fileState.blame = new Array(total).fill(UNCOMMITTED)
    }
  }
  return { states, info }
}

// The log as it stands, after a last look at HEAD and at files changed outside the edit tools
async function fresh(): Promise<LogRecord[]> {
  await writing
  try {
    await checkHead()
    await checkOutside()
  } catch {
    // the page shows what git shows
  }
  return readAll()
}

// What a page covers: the commits, what is not committed, and the commit the files stand at (null
// for the working folder)
type Scope = { scope: 'session' | 'range' | 'all'; range: string | null; found: { commits: GitCommit[]; more: number }; pending: FileData[] | null; end: string | null; pr?: { number: number; title: string } }

// This session's work by default, every commit inloop recorded with "all", or a git range or
// commit. A message instead when git does not know the range.
async function scopeOf(what: string, all: LogRecord[], l: Labels): Promise<Scope | string> {
  const scope: Scope['scope'] = what === 'all' ? 'all' : what ? 'range' : 'session'
  if (scope === 'range' && (!/^[\w./~^@{}:+-]+$/.test(what) || what.startsWith('-'))) return say(l.review_bad_range, { range: what })
  const out: Scope = { scope, range: scope === 'range' ? what : null, found: { commits: [], more: 0 }, pending: null, end: null }
  if (!git) return out
  if (scope === 'all') out.found = await recordedCommits(all)
  else {
    // this session's commits start where HEAD stood when it began; in a repository that had none
    // yet, every commit is the session's
    const got = scope === 'range' ? await commitsOf(what) : await commitsOf(firstHead ? firstHead + '..HEAD' : 'HEAD', false)
    if (!got && scope === 'range') return say(l.review_bad_range, { range: what })
    if (got) out.found = got
  }
  if (scope !== 'range') out.pending = await pendingFiles()
  else out.end = await endOf(what)
  return out
}

const project = () => root.split('/').pop() || root

function modelOf(s: Scope, all: LogRecord[], explained: { path: string; text: string }[]): Review {
  return buildReview({ records: all, commits: s.found.commits, more: s.found.more, pending: s.pending, explained, git, scope: s.scope, range: s.range, pr: s.pr ?? null, project: project() })
}

// The tags the notes were written with, else the setting's; and the tags a page or its Markdown
// shows: those, and the ones naming parts a skill wrote beyond them
const chosenTags = (model: Review) => model.written ?? settings.tags.value
const shownTags = (model: Review) => tagsShowing(chosenTags(model), model.present)

// command: the command as the person would type it again, for the page's footer
type Page = { theme: Theme; mode: Mode; extra: string[]; start: string | null; command: string }

// The explorer page of a model, within the size a browser opens quickly
async function pageOf(model: Review, end: string | null, page: Page): Promise<{ html: string; cut: number }> {
  const code = shownIn(settings.language.code)
  const { states, info } = await fileStates(model, end, page.extra)
  const explorer = explore(model, states, info)
  return fitReview(model, explorer, labels(code), {
    code, theme: page.theme, version: VERSION, tags: shownTags(model), chosen: chosenTags(model), written: !!model.written, mode: page.mode, start: page.start,
    command: page.command, made: now(),
  })
}

// Writes a page under .inloop/review and opens it
async function writeAndShow(name: string, theme: Theme, html: string, cut: number, explaining: boolean, l: Labels): Promise<string> {
  const path = root + '/' + REVIEW_DIR + '/' + name + (theme === 'auto' ? '' : '-' + theme) + '.html'
  await keepOutOfGit()
  await host.write(path, html)
  const opened = await show(path)
  const said = explaining ? (opened ? l.explain_opened : l.explain_written) : opened ? l.review_opened : l.review_written
  return say(said, { path }) + (cut ? '\n' + l.review_trimmed : '')
}

const nameOfRange = (what: string) => (!what ? 'review' : what === 'all' ? 'review-all' : 'review-' + what.replace(/[^\w.-]+/g, '_').slice(0, 60))

async function review(what: string, theme: Theme, l: Labels): Promise<string> {
  const all = await fresh()
  const s = await scopeOf(what, all, l)
  if (typeof s === 'string') return s
  const model = modelOf(s, all, await explainedFiles(all))
  const { html, cut } = await pageOf(model, s.end, { theme, mode: 'review', extra: [], start: null, command: ('/inloop:review ' + what).trim() })
  return writeAndShow(nameOfRange(what), theme, html, cut, false, l)
}

// The code as it stands with every explanation inloop has, opened on one file or folder when one
// is named, else on the overview, where an onboarding guide is
async function explain(target: string, theme: Theme, l: Labels): Promise<string> {
  const rel = target ? relative(target, root).replace(/^\.\//, '').replace(/\/+$/, '') : ''
  const extra: string[] = []
  let opening: string | null = null
  if (rel) {
    let kind = ''
    try {
      kind = inside(root + '/' + rel, root) && !inloopOwn(rel) ? (await host.stat(root + '/' + rel)).kind : ''
    } catch {
      kind = ''
    }
    if (kind === 'file') {
      extra.push(rel)
      opening = fileId(rel)
    } else if (kind === 'dir') {
      const listed = git ? nul((await gitRun(['ls-files', '-z', '--', rel])).out) : []
      extra.push(...listed.filter((p) => !inloopOwn(p)).slice(0, EXPLORE_FILES))
      opening = dirId(rel)
    } else return say(l.explain_missing, { path: target })
  }
  const all = await fresh()
  const s = await scopeOf('all', all, l)
  if (typeof s === 'string') return s
  const model = modelOf(s, all, await explainedFiles(all))
  const { html, cut } = await pageOf(model, s.end, { theme, mode: 'explain', extra, start: opening ?? 'overview', command: ('/inloop:explain ' + rel).trim() })
  return writeAndShow('explain' + (rel ? '-' + rel.replace(/[^\w.-]+/g, '_').slice(0, 60) : ''), theme, html, cut, true, l)
}

// ---- sharing ----------------------------------------------------------------------------------

const firstLine = (value: string) => (value.trim().split('\n').find((x) => x.trim()) ?? '').trim().slice(0, 300)

async function ghRun(args: string[], timeoutMs = 60000): Promise<{ ok: boolean; out: string; err: string }> {
  try {
    const r = await host.gh(root, args, timeoutMs)
    return { ok: r.code === 0, out: r.stdout, err: r.stderr }
  } catch (err) {
    return { ok: false, out: '', err: String(err) }
  }
}

type Pr = { number: number; title: string; url: string; head: string; host: string; owner: string; repo: string; commits: string[] }

// The pull request named (a number), or the one for the current branch, as gh sees it. Read only.
async function prOf(which: string, l: Labels): Promise<Pr | string> {
  if (!(await ghRun(['--version'], 15000)).ok) return l.share_needs_gh
  const r = await ghRun(['pr', 'view', ...(which ? [which] : []), '--json', 'number,title,url,headRefOid,commits'])
  if (!r.ok) {
    if (/no (open )?pull requests? found|could not find pull request|could not resolve to a pullrequest/i.test(r.err)) return which ? say(l.share_no_pr_named, { number: which }) : l.share_no_pr
    if (/gh auth login|not logged in|authentication/i.test(r.err)) return l.share_needs_gh
    return say(l.share_gh_failed, { error: firstLine(r.err) })
  }
  try {
    const v = JSON.parse(r.out)
    const at = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(String(v.url))
    if (!at || !/^[0-9a-f]{40}$/.test(String(v.headRefOid))) return say(l.share_gh_failed, { error: 'unexpected answer from gh pr view' })
    const commits = (Array.isArray(v.commits) ? v.commits : []).map((c: { oid?: unknown }) => String(c?.oid ?? '')).filter((x: string) => /^[0-9a-f]{40}$/.test(x))
    return { number: Number(v.number), title: String(v.title ?? ''), url: String(v.url), head: String(v.headRefOid), host: at[1], owner: at[2], repo: at[3], commits }
  } catch {
    return say(l.share_gh_failed, { error: 'unexpected answer from gh pr view' })
  }
}

// gh api for the pull request's own repository, named in full: a fork with an upstream remote could
// otherwise point gh at another one
const api = (pr: Pr, path: string) => [...(pr.host === 'github.com' ? [] : ['--hostname', pr.host]), 'repos/' + pr.owner + '/' + pr.repo + path]

// inloop's earlier comment on the pull request: the one the person wrote that starts with the
// marker. Null when there is none, or when gh cannot say who the person is.
async function ownComment(pr: Pr): Promise<string | null> {
  const who = await ghRun(['api', ...(pr.host === 'github.com' ? [] : ['--hostname', pr.host]), 'user', '--jq', '.login'])
  const login = who.out.trim()
  if (!who.ok || !/^[A-Za-z0-9-]+$/.test(login)) return null
  const filter = '.[] | select(.user.login == "' + login + '" and (.body | startswith("' + MARKER + '"))) | .id'
  const r = await ghRun(['api', '--paginate', ...api(pr, '/issues/' + pr.number + '/comments'), '--jq', filter])
  return r.ok ? r.out.split('\n').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)).pop() ?? null : null
}

// The commits of a list, in order, the newest REVIEW_COMMITS of them, and how many of them git does
// not have here
async function commitsByOid(oids: string[]): Promise<{ commits: GitCommit[]; more: number; missing: number }> {
  const want = oids.slice(-REVIEW_COMMITS)
  if (!want.length) return { commits: [], more: 0, missing: 0 }
  const r = await gitRun(['log', '--no-walk=sorted', '--ignore-missing', LOG_FORMAT, ...want])
  const commits = (await commitsFrom(r.ok ? r.out : '')).reverse()
  return { commits, more: oids.length - want.length, missing: want.length - commits.length }
}

const shareFile = (name: string) => root + '/' + SHARE_DIR + '/' + name

// /inloop:share [mail | copy | file] [range | all]: the page with a fixed theme and its Markdown in
// .inloop/share, then the page in a new e-mail or selected in the file manager.
// The words it takes for where a review goes; a pull request has its own form.
type ShareTo = 'mail' | 'copy' | 'file'
const SHARE_TO: Record<string, ShareTo> = { mail: 'mail', email: 'mail', 'e-mail': 'mail', copy: 'copy', clipboard: 'copy', slack: 'copy', teams: 'copy', file: 'file' }

// /inloop:share with no destination: the person picks one in Claude Code's dialog. A dismissed
// question lists the commands; with nobody to ask (claude -p) the page is written as a file, with
// the commands after it.
async function chooseShare(what: string, theme: Theme, l: Labels): Promise<string> {
  if (!host.interactive) return (await share('file', what, theme, l)) + '\n\n' + l.share_menu
  const choices = [{ value: 'mail', label: l.share_opt_mail }, { value: 'copy', label: l.share_opt_copy }, { value: 'pr', label: l.share_opt_pr }, { value: 'file', label: l.share_opt_file }]
  let picked: string | null = null
  try {
    picked = await host.ask(l.share_ask, l.share_field, choices)
  } catch {
    picked = null
  }
  if (picked === 'pr') return sharePr('', false, l)
  const to = picked ? SHARE_TO[picked] : undefined
  return to ? share(to, what, theme, l) : l.share_menu
}

// Browsers a Mac may open mailto: links with, for web mail, which cannot take a file from here
const BROWSERS = new Set(['com.apple.safari', 'com.google.chrome', 'com.google.chrome.canary', 'org.mozilla.firefox', 'com.microsoft.edgemac',
  'company.thebrowser.browser', 'com.brave.browser', 'com.operasoftware.opera', 'com.vivaldi.vivaldi', 'org.chromium.chromium', 'app.zen-browser.zen'])

// The app a person chose for mailto: links, in macOS's Launch Services settings as `defaults export`
// prints them (XML). Each handler is a <dict>; the one inside it, its preferred versions, goes first.
export function mailtoHandler(xml: string): string | null {
  const flat = xml.replace(/<key>LSHandlerPreferredVersions<\/key>\s*<dict>[\s\S]*?<\/dict>/g, '')
  for (const block of flat.split('<dict>')) {
    if (!/<key>LSHandlerURLScheme<\/key>\s*<string>mailto<\/string>/i.test(block)) continue
    const app = /<key>LSHandlerRoleAll<\/key>\s*<string>([\w.-]+)<\/string>/.exec(block)?.[1]
    if (app) return app
  }
  return null
}

// The app that opens mailto: links on this Mac; Apple Mail when the person chose none
async function mailApp(): Promise<string> {
  try {
    return mailtoHandler(await host.mailSettings()) ?? 'com.apple.mail'
  } catch {
    return 'com.apple.mail'
  }
}

// A new message in the person's mail app with the page attached. On a Mac whose mail app is not a
// browser, `open -b` hands the page to the app as a file dropped on it, which starts a message; the
// person adds who it goes to and sends it. Elsewhere the page is shown in the file manager, to attach.
async function mailDraft(page: string, l: Labels): Promise<string> {
  if (host.interactive && onMac()) {
    const app = await mailApp()
    if (BROWSERS.has(app.toLowerCase())) {
      const shown = await reveal(page)
      return say(l.share_mail_web, { path: page }) + (shown ? '\n' + l.share_file_shown : '')
    }
    try {
      if (await host.openWith(app, page)) return say(l.share_mail_opened, { path: page })
    } catch {
      // the app would not take it: attach by hand
    }
  }
  const shown = await reveal(page)
  return say(l.share_mail_attach, { path: page }) + (shown ? '\n' + l.share_file_shown : '')
}

// The page for Slack, Teams or a chat: selected in the file manager, to copy and paste (Cmd+C, Cmd+V
// on a Mac) or to drag. inloop runs no script to reach the clipboard.
async function toChat(page: string, l: Labels): Promise<string> {
  const mac = host.interactive && onMac()
  const shown = await reveal(page)
  if (mac && shown) return say(l.share_copy_finder, { path: page })
  return say(l.share_copy_drag, { path: page }) + (shown ? '\n' + l.share_file_shown : '')
}

// Writes the review as a light page and its Markdown in .inloop/share, then hands the page on
async function share(to: ShareTo, what: string, theme: Theme, l: Labels): Promise<string> {
  const all = await fresh()
  const s = await scopeOf(what, all, l)
  if (typeof s === 'string') return s
  const model = modelOf(s, all, await explainedFiles(all))
  const code = shownIn(settings.language.code)
  const command = ['/inloop:share', to, what].filter(Boolean).join(' ')
  const md = markdown(model, labels(code), { code, tags: shownTags(model), version: VERSION, marker: false, max: SHARE_MD_MAX, command, made: now() }).text
  const { html, cut } = await pageOf(model, s.end, { theme: theme === 'auto' ? 'light' : theme, mode: 'review', extra: [], start: null, command })
  const name = 'inloop-' + project().replace(/[^\w.-]+/g, '_').slice(0, 40) + (what ? '-' + nameOfRange(what).replace(/^review-?/, '') : '')
  const page = shareFile(name + '.html')
  const mdPath = shareFile(name + '.md')
  await keepOutOfGit()
  await host.write(page, html)
  await host.write(mdPath, md)
  const trimmed = cut ? '\n' + l.review_trimmed : ''
  if (to === 'mail') return (await mailDraft(page, l)) + trimmed
  if (to === 'copy') return (await toChat(page, l)) + trimmed
  const shown = await reveal(page)
  return say(l.share_file, { path: page, md: mdPath }) + (shown ? '\n' + l.share_file_shown : '') + trimmed
}

// Writes the comment for a pull request where the person can read it first, with what it was made
// from, and says what --yes will do
async function preview(pr: Pr, l: Labels): Promise<string> {
  const all = await fresh()
  const got = await commitsByOid(pr.commits)
  const s: Scope = { scope: 'range', range: 'pr-' + pr.number, found: got, pending: null, end: pr.head, pr: { number: pr.number, title: pr.title } }
  const model = modelOf(s, all, [])
  const code = shownIn(settings.language.code)
  const { text: md, cut } = markdown(model, labels(code), { code, tags: shownTags(model), version: VERSION, marker: true, max: COMMENT_MAX, command: '/inloop:review pr ' + pr.number, made: now() })
  const comment = await ownComment(pr)
  const path = shareFile('pr-' + pr.number + '.md')
  await keepOutOfGit()
  await host.write(path, md)
  await host.write(shareFile('pr-' + pr.number + '.json'), JSON.stringify({ number: pr.number, head: pr.head, url: pr.url, chars: md.length }) + '\n')
  const said = [say(l.share_pr_preview, {
    number: pr.number, title: pr.title, url: pr.url, path, chars: md.length, commits: count(code, l.r_commits, got.commits.length),
    action: comment ? l.share_pr_action_update : l.share_pr_action_new,
  })]
  if (got.missing) said.push(count(code, l.share_pr_missing, got.missing))
  if (cut) said.push(l.share_pr_cut)
  return said.join('\n')
}

// /inloop:share pr [n] [--yes]: a preview by default. With --yes, the previewed comment is posted,
// or inloop's earlier comment there replaced, when the pull request has not moved since and the
// person says yes in Claude Code's dialog. In a session nobody watches (claude -p) the dialog
// cannot be answered, so nothing is posted.
async function sharePr(which: string, yes: boolean, l: Labels): Promise<string> {
  if (which && !/^\d{1,9}$/.test(which)) return l.share_bad
  const pr = await prOf(which, l)
  if (typeof pr === 'string') return pr
  if (!yes) return preview(pr, l)
  const md = shareFile('pr-' + pr.number + '.md')
  let saved: { number?: unknown; head?: unknown } | null = null
  try {
    saved = JSON.parse(await host.read(shareFile('pr-' + pr.number + '.json')))
  } catch {
    saved = null
  }
  let body = ''
  try {
    body = saved && saved.number === pr.number && saved.head === pr.head ? await host.read(md) : ''
  } catch {
    body = ''
  }
  if (!body.trim()) return say(l.share_pr_stale, { number: pr.number }) + '\n' + (await preview(pr, l))
  if (body.length > COMMENT_MAX + 5000) return say(l.share_pr_too_long, { path: md })
  const comment = await ownComment(pr)
  let sure = false
  try {
    sure = await host.confirm(say(l.share_pr_confirm, { number: pr.number, title: pr.title, url: pr.url, path: md, action: comment ? l.share_pr_action_update : l.share_pr_action_new }))
  } catch {
    sure = false
  }
  if (!sure) return say(l.share_pr_unconfirmed, { path: md })
  const input = shareFile('pr-' + pr.number + '.body.json')
  await host.write(input, JSON.stringify({ body }))
  const r = comment
    ? await ghRun(['api', '-X', 'PATCH', ...api(pr, '/issues/comments/' + comment), '--input', input, '--jq', '.html_url'])
    : await ghRun(['api', '-X', 'POST', ...api(pr, '/issues/' + pr.number + '/comments'), '--input', input, '--jq', '.html_url'])
  if (!r.ok) return say(l.share_gh_failed, { error: firstLine(r.err) })
  return say(comment ? l.share_pr_updated : l.share_pr_posted, { number: pr.number, url: r.out.trim() || pr.url })
}

// /inloop:review pr [n]: the pull request fetched into refs/inloop/pr-<n>, reviewed as it stands on
// GitHub
async function reviewPr(which: string, theme: Theme, l: Labels): Promise<string> {
  if (which && !/^\d{1,9}$/.test(which)) return l.share_bad
  if (!git) return l.review_pr_no_git
  const pr = await prOf(which, l)
  if (typeof pr === 'string') return pr
  // fetch from the remote that is the pull request's repository, else from its address
  const remotes = (await gitRun(['remote', '-v'])).out.split('\n')
  const slug = (pr.owner + '/' + pr.repo).toLowerCase()
  // the owner and repository must be whole path parts: "noterol/shop" is not "erol/shop"
  const named = remotes.map((x) => x.split(/\s+/)).find(([, url = '']) => {
    const u = url.toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '')
    return u.includes(pr.host.toLowerCase()) && (u.endsWith('/' + slug) || u.endsWith(':' + slug))
  })
  const from = named?.[0] ?? 'https://' + pr.host + '/' + pr.owner + '/' + pr.repo + '.git'
  const ref = 'refs/inloop/pr-' + pr.number
  const fetched = await gitRun(['fetch', '--no-tags', '--quiet', from, '+refs/pull/' + pr.number + '/head:' + ref], 120000)
  if (!fetched.ok) return say(l.review_pr_fetch_failed, { number: pr.number, error: firstLine(fetched.err) })
  const all = await fresh()
  const got = await commitsByOid(pr.commits)
  const s: Scope = { scope: 'range', range: 'pr-' + pr.number, found: got, pending: null, end: ref, pr: { number: pr.number, title: pr.title } }
  const model = modelOf(s, all, [])
  const { html, cut } = await pageOf(model, s.end, { theme, mode: 'review', extra: [], start: null, command: '/inloop:review pr ' + pr.number })
  return writeAndShow('review-pr-' + pr.number, theme, html, cut, false, l)
}

// What inloop does now: each setting with where it comes from and the command that changes it, what
// this session recorded, and the commands to go on with
function statusText(): string {
  const code = settings.language.code
  const l = labels(code)
  const ownSource = (source: string) => source === 'user' || source === 'project'
  const setting = (said: string, source: string, change: string, reset: string) =>
    said + ' ' + change + (ownSource(source) ? '. ' + say(l.status_reset, { command: reset + (source === 'project' ? ' --project' : '') }) : '')
  const tags = settings.tags.value
  return [
    enabled ? l.on : l.off,
    setting(say(l.status_lang, { value: nameOf(settings.language, code), source: sourceName(l, settings.language.source) }), settings.language.source,
      say(l.status_lang_change, { example: settings.language.code === 'en' ? 'tr' : 'en' }), '/inloop:lang reset'),
    setting(say(l.status_tags, { value: tagsName(tags), source: sourceName(l, settings.tags.source) }), settings.tags.source,
      say(l.status_tags_change, { example: tags.length === 1 && tags[0] === 'summary' ? 'review' : 'summary' }), '/inloop:tags reset'),
    setting(say(l.status_adhd, { value: settings.adhd.value ? l.state_on : l.state_off, source: sourceName(l, settings.adhd.source) }), settings.adhd.source,
      say(l.status_adhd_change, { example: settings.adhd.value ? 'off' : 'on' }), '/inloop:adhd reset'),
    say(l.status_session, { notes: count(code, l.notes, tally.notes), edits: count(code, l.edits, tally.edits), unexplained: tally.unexplained, files: count(code, l.files, tally.outside) }),
    say(l.status_commands, { commands: ['/inloop:review', '/inloop:explain [path]', '/inloop:share', enabled ? '/inloop:off' : '/inloop:on', '/inloop:help'].join(' · ') }),
    say(l.status_log, { log: partPath(root, session, part) }),
  ].join('\n')
}

// ---- the commands -------------------------------------------------------------------------------

// One of the /inloop:* commands, as the person typed it: its name ("inloop:review") and the rest of
// the line. The answer is shown to the person; no model turn follows.
export async function command(name: string, args: string, sessionId: string | null = null): Promise<string> {
  await sessionOf(sessionId)
  if (!ready) return labels(settings.language.code).not_ready
  try {
    return await run(name.replace(/^\/?inloop:/, ''), args)
  } catch (err) {
    return 'inloop could not run that command: ' + String(err)
  }
}

async function run(command: string, argText: string): Promise<string> {
  const l = labels(settings.language.code)
  const words = argText.trim().split(/\s+/).filter(Boolean)
  const project = words.includes('--project')
  const rest = words.filter((w) => w !== '--project')
  const value = rest.join(' ')
  if (command === 'help') return l.help
  if (command === 'status') return statusText()
  if (command === 'review' || command === 'explain' || command === 'share') {
    const at = rest.indexOf('--theme')
    const wanted = at >= 0 ? rest[at + 1] : ''
    const theme: Theme = wanted === 'light' || wanted === 'dark' ? wanted : 'auto'
    const args = rest.filter((_, i) => at < 0 || (i !== at && i !== at + 1))
    try {
      if (command === 'explain') return await explain(args.join(' '), theme, l)
      if (command === 'review') return args[0] === 'pr' ? await reviewPr(args[1] ?? '', theme, l) : await review(args[0] ?? '', theme, l)
      const [first = '', ...more] = args
      const yes = more.includes('--yes')
      const plain = more.filter((w) => w !== '--yes')
      if (first === 'pr') return plain.length > 1 ? l.share_bad : await sharePr(plain[0] ?? '', yes, l)
      if (first === 'link') return l.share_link_later
      if (yes || plain.length > 1) return l.share_bad
      const to = SHARE_TO[first.toLowerCase()]
      if (to) return await share(to, plain[0] ?? '', theme, l)
      // no destination named: the first word, if any, is the range
      if (plain.length) return l.share_bad
      return await chooseShare(first, theme, l)
    } catch (err) {
      return say(l.review_failed, { error: String(err) })
    }
  }
  if (command === 'on' || command === 'off') {
    const was = enabled
    enabled = command === 'on'
    await append({ v: SCHEMA, kind: 'switch', ts: now(), session, agent: null, turn, on: enabled })
    if (was !== enabled) changed()
    return enabled ? l.on : l.off
  }
  if (command === 'lang') {
    if (value === 'reset') {
      if (!project) await setSetting('language', null, false)
      await setSetting('language', null, true)
      const after = labels(settings.language.code)
      return say(after.lang_reset, { language: nameOf(settings.language, settings.language.code), source: sourceName(after, settings.language.source) })
    }
    const lang = parseLanguage(value)
    if (!lang) return l.lang_missing
    if (!(await setSetting('language', lang.code ?? lang.english, project))) return l.no_store
    const after = labels(settings.language.code)
    const ui = settings.language.code
    const said = [say(project ? after.lang_project : after.lang_user, { language: nameOf(lang, ui) })]
    if (!project && settings.language.source === 'project') said.push(say(after.lang_project_wins, { language: nameOf(settings.language, ui) }))
    if (!hasLabels(lang.code)) said.push(say(after.lang_no_labels, { language: nameOf(lang, ui) }))
    said.push(after.lang_kept)
    return said.join('\n')
  }
  if (command === 'tags') {
    if (!value) return say(l.tags_now, { tags: tagsName(settings.tags.value), source: sourceName(l, settings.tags.source) }) + '\n' + tagList(l)
    if (value === 'reset') {
      if (!project) await setSetting('tags', null, false)
      await setSetting('tags', null, true)
      return say(l.tags_reset, { tags: tagsName(settings.tags.value), source: sourceName(l, settings.tags.source) })
    }
    const chosen = parseTags(value)
    if (!chosen) return l.tags_bad + '\n' + tagList(l)
    if (!(await setSetting('tags', chosen.join(','), project))) return l.no_store
    const said = [say(project ? l.tags_project : l.tags_user, { tags: tagsName(chosen) })]
    if (!project && settings.tags.source === 'project') said.push(say(l.tags_project_wins, { tags: tagsName(settings.tags.value) }))
    return said.join('\n')
  }
  if (command === 'adhd') {
    if (value === 'reset') {
      if (!project) await setSetting('adhd', null, false)
      await setSetting('adhd', null, true)
      const after = labels(settings.language.code)
      return say(after.adhd_reset, { state: settings.adhd.value ? after.state_on : after.state_off, source: sourceName(after, settings.adhd.source) })
    }
    const wanted = parseAdhd(value)
    if (wanted === null) return l.adhd_bad
    if (!(await setSetting('adhd', wanted ? 'on' : 'off', project))) return l.no_store
    const after = labels(settings.language.code)
    const said = [project ? (wanted ? after.adhd_on_project : after.adhd_off_project) : (wanted ? after.adhd_on_user : after.adhd_off_user)]
    if (!project && settings.adhd.source === 'project') said.push(say(after.adhd_project_wins, { state: settings.adhd.value ? after.state_on : after.state_off }))
    return said.join('\n')
  }
  return say(l.unknown, { command }) + '\n' + l.help
}
