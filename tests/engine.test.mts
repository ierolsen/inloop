// The engine as Claude Code drives it through the plugin: hooks for prompts, edits, shell commands
// and the end of a turn, the note and recap tools, and the /inloop:* commands, over a project held
// in memory (world.mts).
import { test } from 'node:test'
import { expect } from './expect.mts'
import { worldOf, started, ROOT, DATA, SESSION_ID, LOG, type Git } from './world.mts'
import * as engine from '../plugins/inloop/server/engine.mts'
import { serverInstructions } from '../plugins/inloop/server/instructions.mts'
import { fileId } from '../plugins/inloop/server/review/explorer.mts'
import { parse } from '../plugins/inloop/server/log.mts'

const edits = (w: { records: () => any[] }) => w.records().filter((r) => r.kind === 'edit')
const VERSION = engine.VERSION

test('a session writes nothing until it records something; then .inloop/ keeps itself out of git', async () => {
  const w = await started()
  expect(w.tools().map((t) => t.name)).toEqual(['note', 'recap'])
  // a session that only talks leaves no trace
  await w.prompt('t1')
  expect(await w.stop()).toBe(undefined)
  expect([...w.files.keys()]).toEqual([])
  await w.note({ title: 'First', files: ['a.py'], what: 'w', why: 'y' })
  expect(w.files.get(ROOT + '/.inloop/.gitignore')).toBe('*\n')
  expect(w.records().map((r) => r.kind)).toEqual(['session', 'baseline', 'note'])
  expect(w.records()[0]).toMatchObject({ v: 1, session: SESSION_ID, root: ROOT, language: 'English', language_code: 'en', tags: ['review'], version: VERSION })
  expect(w.records()[1]).toMatchObject({ git: false, head: null, dirty: [] })
  expect(w.records()[2]).toMatchObject({ turn: 't1', n: 1 })
})

test('the server\'s instructions never change; the note tool says the language chosen for all projects', async () => {
  const w = await started({ store: { language: 'tr' } })
  const said = serverInstructions()
  expect(said).not.toContain('Turkish')
  expect(Buffer.byteLength(said)).toBeLessThan(3500)
  expect(w.instructions()).toContain('Turkish (Türkçe)')
  expect(w.tools().map((t) => t._meta)).toEqual([{ 'anthropic/alwaysLoad': true }, { 'anthropic/alwaysLoad': true }])
  expect(w.tools()[1].description).toContain('Write it in Turkish (Türkçe), like the notes')
})

test('edits pair with the note before them; after a new prompt, an edit with no note is unexplained', async () => {
  const w = await started({ files: { [ROOT + '/util.py']: 'x = 1\n' } })
  await w.prompt('t1')
  expect(await w.note({ title: 'Add greet()', files: ['greet.py'], what: 'A function that greets.', why: 'The CLI needs it.' }, { id: 'n1' })).toBe('inloop: note 1 saved.')
  await w.write(ROOT + '/greet.py', 'def greet(name):\n    return "hi " + name\n', { id: 'w1' })
  await w.edit(ROOT + '/util.py', 'x = 1', 'x = 2', { id: 'e1' })
  // a subagent's note pairs with that subagent's edits only
  await w.note({ title: 'Tidy util', files: ['util.py'], what: 'w', why: 'y' }, { id: 'n2', agent: 'sub-1' })
  await w.edit(ROOT + '/util.py', 'x = 2', 'x = 3', { id: 'e2', agent: 'sub-1' })
  expect(await w.stop()).toBe('inloop: 2 notes, 3 edits. /inloop:review shows them.')

  await w.prompt('t2')
  await w.edit(ROOT + '/greet.py', 'hi', 'hello', { id: 'e3' })
  expect(await w.stop()).toBe('inloop: 0 notes, 1 edit, 1 without a note. /inloop:review shows them.')
  // a second end of the same turn adds nothing
  expect(await w.stop()).toBe(undefined)

  expect(edits(w).map((r) => [r.id, r.note, r.listed, r.agent, r.turn])).toEqual([
    ['w1', 'n1', true, null, 't1'],
    ['e1', 'n1', false, null, 't1'],
    ['e2', 'n2', true, 'sub-1', 't1'],
    ['e3', null, false, null, 't2'],
  ])
  expect(edits(w)[0]).toMatchObject({ tool: 'Write', path: 'greet.py', status: 'ok', created: true, added: 2, removed: 0, skipped: null })
  expect(edits(w)[0].diff).toContain('+def greet(name):\n+    return "hi " + name')
  expect(edits(w)[1]).toMatchObject({ tool: 'Edit', path: 'util.py', created: false, added: 1, removed: 1 })
  expect(edits(w)[1].diff).toContain('-x = 1\n+x = 2')
  const notes = w.records().filter((r) => r.kind === 'note')
  expect(notes.map((r) => [r.n, r.agent, r.source, r.note.title])).toEqual([[1, null, 'live', 'Add greet()'], [2, 'sub-1', 'live', 'Tidy util']])
})

test('a note with a gap is saved and says what is missing; a recap is saved', async () => {
  const w = await started()
  expect(await w.note({ title: 'Rename', files: ['a.py'], what: 'Renames x.' })).toBe('inloop: note 1 saved. Missing: why is empty. Include them in the next note.')
  expect(await w.recap({ overview: 'Renamed x.', reading_order: [{ file: 'a.py', why: 'the only change' }] })).toBe('inloop: recap saved.')
  expect(w.records().find((r) => r.kind === 'recap').recap).toMatchObject({ overview: 'Renamed x.', reading_order: [{ file: 'a.py', why: 'the only change' }] })
})

test('an explanation of existing code is marked and never pairs with an edit', async () => {
  const w = await started()
  await w.prompt('t1')
  await w.note({ title: 'What util.py is for', files: ['util.py'], what: 'w', why: 'Likely a helper.', source: 'reconstructed' })
  await w.write(ROOT + '/util.py', 'x = 1\n')
  expect(w.records().find((r) => r.kind === 'note').source).toBe('reconstructed')
  expect(edits(w)[0].note).toBe(null)
  expect(await w.stop()).toBe('inloop: 1 note, 1 edit, 1 without a note. /inloop:review shows them.')
})

test('a failed edit is logged as failed and counts for nothing; a refused one leaves no record', async () => {
  const w = await started()
  await w.prompt('t1')
  await w.write(ROOT + '/a.py', 'a\n', { fail: true })
  expect(edits(w)).toEqual([expect.objectContaining({ path: 'a.py', status: 'failed', created: false, diff: null })])
  await w.write(ROOT + '/b.py', 'b\n', { refuse: true })
  expect(edits(w)).toHaveLength(1)
  expect(await w.stop()).toBe(undefined)
})

test('/inloop:lang and /inloop:tags change the note tool\'s description, for all projects or for this one', async () => {
  const w = await started()
  expect(w.instructions()).toContain('English')

  // the reply comes in the new language, which has labels of its own
  expect(await w.command('lang Türkçe')).toBe('inloop notlarının dili bundan sonra tüm projelerde: Türkçe.\nDaha önce yazılmış notlar yazıldıkları dilde kalır; inloop onları çevirmez.')
  expect(w.instructions()).toContain('Turkish (Türkçe)')
  expect(JSON.parse(w.files.get(DATA + '/settings.json') ?? '{}')).toEqual({ language: 'tr' })
  // Claude Code is told the tools changed, and fetches them again
  expect(w.changes).toBe(1)
  // the same choice again changes nothing, so Claude Code is not told
  await w.command('lang tr')
  expect(w.changes).toBe(1)

  expect(await w.command('lang de --project')).toBe('Sprache der inloop-Notizen ab jetzt, in diesem Projekt: Deutsch.\nSchon geschriebene Notizen bleiben in ihrer Sprache; inloop übersetzt sie nicht.')
  expect(JSON.parse(w.files.get(ROOT + '/.inloop/config.json') ?? '{}')).toEqual({ language: 'de' })
  expect(w.instructions()).toContain('German (Deutsch)')

  // the project's own choice comes first, and the command says so
  expect(await w.command('lang nl')).toBe('Sprache der inloop-Notizen ab jetzt, in allen Projekten: Niederländisch (Nederlands).\n' +
    'Dieses Projekt hat eine eigene Wahl, Deutsch, die hier Vorrang hat; /inloop:lang reset --project entfernt sie.\nSchon geschriebene Notizen bleiben in ihrer Sprache; inloop übersetzt sie nicht.')
  expect(await w.command('lang reset --project')).toBe('De inloop-notities zijn weer in Nederlands (je instelling voor alle projecten).')
  expect(await w.command('lang reset')).toBe('inloop notes are in English again (default).')
  expect(await w.command('lang')).toBe('Name a language, as in /inloop:lang Turkish or /inloop:lang de.')
  // a language with no labels: the notes are in it, inloop's own messages stay English
  expect(await w.command('lang Japanese')).toBe('From now on inloop notes are in Japanese (日本語), in all your projects.\n' +
    'inloop has no labels in Japanese (日本語) yet, so its own messages stay in English; the notes themselves are in Japanese (日本語).\nNotes already written keep the language they were written in; inloop does not translate them.')
  expect(w.instructions()).toContain('Japanese (日本語)')
  await w.command('lang reset')

  // by default the notes hold what a reviewer needs; the note tool describes those fields in full
  expect(w.instructions()).toContain('Tags: the user chose review for these notes.')
  expect(w.instructions()).toContain('Tag "review"')
  const field = (name: string) => w.tools()[0].inputSchema.properties[name].description as string
  const OFF = 'Only when an inloop skill asks.'
  expect(field('lines')).not.toBe(OFF)
  expect(field('terms')).toBe(OFF)
  const before = w.changes
  expect(await w.command('tags learn, review')).toBe('From now on inloop notes hold: review, learn, in all your projects.')
  expect(w.instructions()).toContain('Tags: the user chose review, learn for these notes.')
  expect(field('terms')).not.toBe(OFF)
  expect(w.changes).toBe(before + 1)
  expect(await w.command('tags summary')).toBe('From now on inloop notes hold: summary, in all your projects.')
  expect(w.instructions()).toContain('Tag "summary": keep each note to `tldr`, `what` and `why`')
  // a field the tags leave out is one short line, for the skills that fill it
  expect(field('lines')).toBe(OFF)
  expect(await w.command('tags loud')).toStartWith('That is no tag inloop knows. Tags combine, as in /inloop:tags review,learn:\n  summary       The point of each change: what changed and why')
  // each setting says where it comes from and how to change it, or how to go back to the default
  expect(await w.command('status')).toContain([
    'Language: English (default). To change: /inloop:lang <language>, for example /inloop:lang tr',
    'Tags: summary (your setting for all projects). To change: /inloop:tags <tags>, for example /inloop:tags review. Every tag: /inloop:tags. Back to the default: /inloop:tags reset',
    'ADHD-friendly notes: off (default). To change: /inloop:adhd on',
  ].join('\n'))
  expect(await w.command('tags')).toStartWith('inloop notes hold: summary (your setting for all projects).')
  // the values of earlier versions still work
  expect(await w.command('tags full')).toBe('From now on inloop notes hold: all, in all your projects.')
  expect(await w.command('tags standard')).toBe('From now on inloop notes hold: review, learn, in all your projects.')
  expect(await w.command('tags reset')).toBe('inloop notes hold review again (default).')
  expect(await w.command('fly')).toStartWith('inloop has no command "fly".\ninloop commands:')
})

test('with no data folder, a setting for all projects says it was not saved; one for the project is kept', async () => {
  const w = await started({ data: '' })
  expect(await w.command('lang de')).toBe('Not saved: inloop has nowhere to keep a setting for all your projects, as Claude Code gave it no data folder. Add --project to keep it for this project.')
  expect(await w.command('tags summary')).toStartWith('Not saved:')
  expect(await w.command('adhd on')).toStartWith('Not saved:')
  expect(w.instructions()).toContain('Language: write every text field in English')
  expect(w.changes).toBe(0)
  expect(await w.command('lang de --project')).toStartWith('Sprache der inloop-Notizen ab jetzt, in diesem Projekt: Deutsch.')
  expect(await w.command('lang reset')).toBe('inloop notes are in English again (default).')
  expect([...w.files.keys()].sort()).toEqual([ROOT + '/.inloop/.gitignore', ROOT + '/.inloop/config.json'])
})

test('/inloop:off takes the tools away and stops the capture for this session; /inloop:on brings them back', async () => {
  const w = await started()
  // while inloop is on, each prompt gets one line beside it that asks for the note
  const REMINDER = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'inloop is on: before each change to files, call `mcp__plugin_inloop_inloop__note` once for that change, then make it.' } }
  expect(await w.prompt('t1')).toEqual(REMINDER)
  expect(await w.command('off')).toStartWith('inloop is off for this session')
  expect(await w.prompt('t2')).toEqual({})
  expect(w.tools()).toEqual([])
  expect(w.changes).toBe(1)
  await w.write(ROOT + '/a.py', 'a\n')
  expect(w.files.get(ROOT + '/a.py')).toBe('a\n')
  expect(edits(w)).toEqual([])
  // a call made from an older tool list saves nothing
  expect(await w.note({ title: 't', files: ['a.py'], what: 'w', why: 'y' })).toBe('inloop is off in this session: no note is needed. Carry on with the change.')
  expect(await w.stop()).toBe(undefined)

  expect(await w.command('on')).toBe('inloop is on: Claude writes a note before each change.')
  expect(w.tools().map((t) => t.name)).toEqual(['note', 'recap'])
  expect(w.changes).toBe(2)
  expect(await w.prompt('t3')).toEqual(REMINDER)
  await w.write(ROOT + '/b.py', 'b\n')
  expect(edits(w).map((r) => r.path)).toEqual(['b.py'])
  expect(w.records().filter((r) => r.kind === 'switch').map((r) => r.on)).toEqual([false, true])
})

test('files changed outside the edit tools are listed when the turn ends, once', async () => {
  const HEAD = 'abc123'
  const git: Git = {
    'git rev-parse --show-toplevel': ROOT + '\n',
    'git rev-parse --verify --quiet HEAD': HEAD + '\n',
    'git status --porcelain=v1 -z --untracked-files=all': ' M notes.txt\0',
  }
  const w = await started({ git, files: { [ROOT + '/greet.py']: 'def greet():\n    pass\n' } })
  await w.prompt('t1')
  await w.note({ title: 'Greeting', files: ['greet.py'], what: 'w', why: 'y' })
  expect(w.records()[1]).toMatchObject({ kind: 'baseline', git: true, head: HEAD, dirty: ['notes.txt'] })
  await w.edit(ROOT + '/greet.py', 'pass', 'return "hi"')
  // meanwhile a shell command rewrote run.sh and made gen.py; notes.txt was dirty before the session
  w.files.set(ROOT + '/gen.py', 'print("generated")\n')
  Object.assign(git, {
    ['git diff --name-only -z ' + HEAD]: 'greet.py\0notes.txt\0run.sh\0',
    'git ls-files --others --exclude-standard -z': 'gen.py\0.inloop/log/sess-1.jsonl\0',
    ['git diff --name-only --diff-filter=D -z ' + HEAD]: '',
    ['git diff --no-color --no-ext-diff ' + HEAD + ' -- run.sh']: 'diff --git a/run.sh b/run.sh\nindex 1..2 100644\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-echo old\n+echo new\n',
  })
  expect(await w.stop()).toBe('inloop: 1 note, 1 edit, 2 files changed outside the edit tools. /inloop:review shows them.')
  const outside = w.records().filter((r) => r.kind === 'outside')
  expect(outside).toHaveLength(1)
  expect(outside[0].more).toBe(0)
  expect(outside[0].entries.map((x: any) => [x.path, x.state, x.added, x.removed])).toEqual([['gen.py', 'added', 1, 0], ['run.sh', 'modified', 1, 1]])
  expect(outside[0].entries[0].diff).toContain('+print("generated")')
  expect(outside[0].entries[1].diff).toBe('@@ -1 +1 @@\n-echo old\n+echo new')

  // nothing new: no second record, and no line under the answer
  await w.prompt('t2')
  expect(await w.stop()).toBe(undefined)
  expect(w.records().filter((r) => r.kind === 'outside')).toHaveLength(1)
})

test('a hook never fails the tool call, even when inloop can no longer read or write anything', async () => {
  const w = await started()
  await w.prompt('t1')
  w.broken.fs = true
  expect(await engine.hook({ event: 'pre-edit', session: SESSION_ID, id: 'e1', tool: 'Write', path: ROOT + '/a.py' })).toEqual({})
  w.files.set(ROOT + '/a.py', 'a\n')
  expect(await engine.hook({ event: 'post-edit', session: SESSION_ID, id: 'e1' })).toEqual({})
  expect(w.files.get(ROOT + '/a.py')).toBe('a\n')
  expect(await w.note({ title: 't', files: ['a.py'], what: 'w', why: 'y' })).toBe('inloop: note 1 saved.')
  expect(await w.stop()).toBe('inloop: 1 note, 1 edit, 1 without a note. /inloop:review shows them.')
})

test('a session that could not start says so, and records nothing', async (t) => {
  const said: string[] = []
  t.mock.method(console, 'error', (line: string) => said.push(line))
  const w = worldOf()
  w.broken.fs = true
  await engine.prepare()
  expect(await w.command('status')).toBe('inloop has not started in this session yet.')
  expect(await w.note({ title: 't', files: ['a.py'], what: 'w', why: 'y' })).toBe('inloop: the note could not be saved; carry on with the change.')
  await w.write(ROOT + '/a.py', 'a\n')
  expect(w.files.get(ROOT + '/a.py')).toBe('a\n')
  expect(await w.stop()).toBe(undefined)
  // why goes to stderr, which Claude Code keeps in its debug log; stdout carries only the protocol
  expect(said[0]).toBe('inloop could not start the session: Error: disk on fire')
})

test('a resumed session continues the log it finds, also after a line cut short', async () => {
  const base = { v: 1, session: SESSION_ID, agent: null }
  const earlier = [
    { ...base, kind: 'session', ts: 1, turn: null, root: ROOT, language: 'English', language_code: 'en', detail: 'standard', version: '0.1.0' },
    { ...base, kind: 'baseline', ts: 1, turn: null, git: false, head: null, dirty: [] },
    { ...base, kind: 'note', ts: 2, turn: 't1', id: 'n1', n: 2, source: 'live', note: { title: 'x' }, problems: [] },
    { ...base, kind: 'edit', ts: 3, turn: 't1', id: 'e1', tool: 'Write', path: 'a.py', note: null, listed: false, status: 'ok', created: true, diff: '+a', added: 1, removed: 0, truncated: false, skipped: null, redactions: 0 },
  ]
  const w = await started({ files: { [LOG]: earlier.map((r) => JSON.stringify(r) + '\n').join('') + '{"v":1,"kind":"no' } })
  await w.prompt('t2')
  // no second session record; a new baseline, so the outside check starts from the project as it is now
  const kinds = () => parse(w.files.get(LOG) ?? '').map((r) => r.kind)
  expect(kinds()).toEqual(['session', 'baseline', 'note', 'edit', 'baseline'])
  expect(await w.command('status')).toContain('This session: 2 notes, 1 edit (1 without a note), 0 files changed outside the edit tools.')
  expect(await w.note({ title: 't', files: ['a.py'], what: 'w', why: 'y' })).toBe('inloop: note 3 saved.')
  expect(kinds()).toEqual(['session', 'baseline', 'note', 'edit', 'baseline', 'note'])
})

test('a resumed session keeps inloop off when the log says it was turned off', async () => {
  const base = { v: 1, session: SESSION_ID, agent: null, turn: null }
  const earlier = [
    { ...base, kind: 'session', ts: 1, root: ROOT, language: 'English', language_code: 'en', detail: 'standard', version: '0.1.0' },
    { ...base, kind: 'baseline', ts: 1, git: false, head: null, dirty: [] },
    { ...base, kind: 'switch', ts: 2, on: false },
  ]
  const w = await started({ files: { [LOG]: earlier.map((r) => JSON.stringify(r) + '\n').join('') } })
  await w.prompt('t1')
  expect(w.tools()).toEqual([])
  expect(w.changes).toBe(1)
  expect(await w.command('status')).toStartWith('inloop is off for this session')
  await w.write(ROOT + '/a.py', 'a\n')
  expect(edits(w)).toEqual([])
})

test('a new session id starts a new log; a tool call belongs to the session of the last hook', async () => {
  const w = await started()
  await w.prompt('t1')
  await w.note({ title: 'One', files: ['a.py'], what: 'w', why: 'y' })
  // /clear: the same server, a new session
  await engine.hook({ event: 'prompt', session: 'sess-2', turn: 't9' })
  expect(await engine.note({ tldr: 'x', title: 'Two', files: ['b.py'], what: 'w', why: 'y' }, 'n9')).toBe('inloop: note 1 saved.')
  const second = parse(w.files.get(ROOT + '/.inloop/log/sess-2.jsonl') ?? '')
  expect(second.map((r) => r.kind)).toEqual(['session', 'baseline', 'note'])
  expect(second[2]).toMatchObject({ session: 'sess-2', turn: 't9', id: 'n9' })
  expect(w.records().filter((r) => r.kind === 'note')).toHaveLength(1)
})

test('files outside the project and inloop\'s own files are not recorded as edits', async () => {
  const w = await started()
  await w.prompt('t1')
  await w.write('/home/me/.claude/plans/plan.md', '# Plan\n')
  await w.write(ROOT + '/.inloop/config.json', '{}\n')
  expect(w.files.get('/home/me/.claude/plans/plan.md')).toBe('# Plan\n')
  expect(edits(w)).toEqual([])
  expect(await w.stop()).toBe(undefined)
})

test('a project setting writes .inloop/ with its .gitignore', async () => {
  const w = await started()
  await w.command('tags decisions --project')
  expect(JSON.parse(w.files.get(ROOT + '/.inloop/config.json') ?? '{}')).toEqual({ tags: 'decisions' })
  expect(w.files.get(ROOT + '/.inloop/.gitignore')).toBe('*\n')
  expect(w.files.has(LOG)).toBe(false)
})

test('/inloop:adhd changes how the next notes are written, not how much they say', async () => {
  const w = await started()
  expect(w.instructions()).not.toContain('How to write for this user')
  expect(await w.command('adhd on')).toStartWith('From now on inloop notes are written for easy reading, in all your projects')
  const rules = w.instructions()
  expect(rules).toContain('How to write for this user')
  // with the review tag there is no glossary, so terms are explained where they first appear
  expect(rules).toContain('Keep technical words as developers say them, in every field, and explain one in a few words the first time it appears.')
  expect(rules).toContain('Tags: the user chose review') // the tags are unchanged
  await w.command('tags learn')
  expect(w.instructions()).toContain('Explain each term the first time it appears, in `terms`')
  await w.command('tags reset')
  expect(await w.command('adhd off --project')).toBe('From now on inloop notes are written in the usual form, in this project.')
  expect(JSON.parse(w.files.get(ROOT + '/.inloop/config.json') ?? '{}')).toEqual({ adhd: 'off' })
  expect(w.instructions()).not.toContain('How to write for this user')
  expect(await w.command('adhd on')).toContain('This project has its own choice, off, which comes first here')
  expect(await w.command('adhd maybe')).toBe('Use /inloop:adhd on or /inloop:adhd off.')
  expect(await w.command('adhd reset')).toBe('ADHD-friendly notes are off again (default).')
})

test('the plugin\'s own settings apply when the person and the project chose nothing', async () => {
  const w = await started({ store: { language: 'tr' }, options: { language: 'de', tags: 'learn', adhd: 'on' } })
  // the person's own choice comes first
  expect(w.instructions()).toContain('Turkish (Türkçe)')
  expect(w.instructions()).toContain('Tags: the user chose learn')
  expect(w.instructions()).toContain('How to write for this user')
  await w.command('lang reset')
  expect(w.instructions()).toContain('German (Deutsch)')
  expect(await w.command('status')).toContain('Sprache: Deutsch (Standard).')
})

test('commits made through the shell are recorded with the edits and notes that went into them', async () => {
  const git: Git = {
    'git rev-parse --show-toplevel': ROOT + '\n',
    'git rev-parse --verify --quiet HEAD': 'aaa\n',
    'git status --porcelain=v1 -z --untracked-files=all': '',
  }
  const w = await started({ git })
  const commit = (sha: string, parent: string, subject: string, files: string[]) => () => {
    git['git rev-parse --verify --quiet HEAD'] = sha + '\n'
    git['git rev-list --reverse --max-count=50 ' + parent + '..' + sha] = sha + '\n'
    git['git show -s --format=%P%x00%s ' + sha] = parent + '\u0000' + subject + '\n'
    git['git diff-tree --no-commit-id --name-only -r -z --root ' + sha] = files.join('\u0000') + '\u0000'
  }
  await w.prompt('t1')
  await w.note({ title: 'a', files: ['a.py'], what: 'w', why: 'y' }, { id: 'n1' })
  await w.write(ROOT + '/a.py', 'a\n', { id: 'w1' })
  await w.note({ title: 'b', files: ['b.py'], what: 'w', why: 'y' }, { id: 'n2' })
  await w.write(ROOT + '/b.py', 'b\n', { id: 'w2' })
  await w.note({ title: 'notes.txt by printf', files: ['notes.txt'], what: 'w', why: 'y' }, { id: 'n3' })
  // a command that makes no commit records nothing
  await w.bash('ls')
  w.shell = commit('bbb', 'aaa', 'feat: add a', ['a.py', 'notes.txt'])
  await w.bash('git commit -am a')
  w.shell = commit('ccc', 'bbb', 'feat: add b', ['b.py'])
  await w.bash('git commit -am b')
  const commits = w.records().filter((r) => r.kind === 'commit')
  expect(commits.map((c) => [c.sha, c.parents, c.subject, c.files, c.edits, c.notes])).toEqual([
    ['bbb', ['aaa'], 'feat: add a', ['a.py', 'notes.txt'], ['w1'], ['n1', 'n3']],
    ['ccc', ['bbb'], 'feat: add b', ['b.py'], ['w2'], ['n2']],
  ])
  // nothing new at the end of the turn
  await w.stop()
  expect(w.records().filter((r) => r.kind === 'commit')).toHaveLength(2)
})

test('a commit with none of Claude\'s work, made in a session that recorded nothing, writes nothing', async () => {
  const git: Git = { 'git rev-parse --show-toplevel': ROOT + '\n', 'git rev-parse --verify --quiet HEAD': 'aaa\n', 'git status --porcelain=v1 -z --untracked-files=all': '' }
  const w = await started({ git })
  await w.prompt('t1')
  Object.assign(git, {
    'git rev-parse --verify --quiet HEAD': 'bbb\n',
    'git rev-list --reverse --max-count=50 aaa..bbb': 'bbb\n',
    'git show -s --format=%P%x00%s bbb': 'aaa\u0000docs: by hand\n',
    'git diff-tree --no-commit-id --name-only -r -z --root bbb': 'README.md\u0000',
  })
  await w.stop()
  expect([...w.files.keys()]).toEqual([])
})

test('/inloop:review writes the session\'s commits and what is not committed yet, explained beside the code', async () => {
  const A = 'a1'.repeat(20)
  const B = 'b2'.repeat(20)
  const SHAPES = 'class Rectangle:\n    def area(self):\n        return self.w * self.h\n'
  const git: Git = { 'git rev-parse --show-toplevel': ROOT + '\n', 'git rev-parse --verify --quiet HEAD': A + '\n', 'git status --porcelain=v1 -z --untracked-files=all': '' }
  const w = await started({ git })
  await w.prompt('t1')
  await w.note({ title: 'Shapes', files: ['shapes.py'], symbols: [{ name: 'Rectangle', kind: 'class', why_exists: 'holds sizes' }], lines: [{ anchor: 'return self.w * self.h', says: 'area is width times height' }] }, { id: 'n1' })
  await w.write(ROOT + '/shapes.py', SHAPES, { id: 'w1' })
  w.shell = () => Object.assign(git, {
    'git rev-parse --verify --quiet HEAD': B + '\n',
    ['git rev-list --reverse --max-count=50 ' + A + '..' + B]: B + '\n',
    ['git show -s --format=%P%x00%s ' + B]: A + '\u0000feat: add shapes\n',
    ['git diff-tree --no-commit-id --name-only -r -z --root ' + B]: 'shapes.py\u0000',
  })
  await w.bash('git commit -am shapes')
  await w.note({ title: 'Use it', files: ['app.py'], uses: [{ name: 'largest', from: 'shapes.py', why: 'picks the biggest' }] }, { id: 'n2' })
  await w.write(ROOT + '/app.py', 'from shapes import Rectangle, largest\n', { id: 'w2' })
  // what git says when the review asks
  Object.assign(git, {
    ['git rev-list --count ' + A + '..HEAD --']: '1\n',
    ['git log --reverse --max-count=30 --format=%H%x00%P%x00%an%x00%at%x00%s%x00%b%x1e ' + A + '..HEAD --']: B + '\u0000' + A + '\u0000Erol\u00001700000000\u0000feat: add shapes\u0000\u001e\n',
    ['git -c core.quotePath=false show --format= --no-color --no-ext-diff ' + B + ' -W']: 'diff --git a/shapes.py b/shapes.py\nnew file mode 100644\n--- /dev/null\n+++ b/shapes.py\n@@ -0,0 +1,3 @@\n' + SHAPES.trimEnd().split('\n').map((l) => '+' + l).join('\n') + '\n',
    'git -c core.quotePath=false diff --no-color --no-ext-diff HEAD -W': '',
    'git ls-files --others --exclude-standard -z': 'app.py\u0000',
    // who wrote each line of shapes.py; app.py is not tracked, so git has no blame for it
    'git blame --porcelain -- shapes.py': SHAPES.trimEnd().split('\n').map((l, i) => B + ' ' + (i + 1) + ' ' + (i + 1) + (i ? '' : ' 3\nsummary feat: add shapes\ncommitter-time 1700000000') + '\n\t' + l).join('\n') + '\n',
  })
  const page = ROOT + '/.inloop/review/review.html'
  // the page opens in the browser, where the person can see it
  git['xdg-open ' + page] = ''
  expect(await w.command('review')).toBe('Opened the review: ' + page)
  expect(w.ran).toContain('xdg-open ' + page)
  const html = w.files.get(page) ?? ''
  for (const word of ['Commit 1 of 1', 'feat: add shapes', 'Not committed yet', 'area is width times height', 'from shapes.py', 'picks the biggest']) expect(html, word).toContain(word)
  // the class named in the uncommitted file links to where shapes.py defines it, as the file stands
  const shapes = fileId('shapes.py')
  expect(html).toContain('<a class="xref" href="#' + shapes + '_1" title="holds sizes">Rectangle</a>')
  expect(html).toContain('<section class="view" id="' + shapes + '_why"')
  expect(html).toContain('<a class="t" href="#c-' + B.slice(0, 12) + '">Shapes</a>')
  expect(html).toContain('<code>/inloop:review</code>')
  // the explanation of the code as it stands opens on the file it names
  expect(await w.command('explain shapes.py')).toBe('The explanation is at ' + ROOT + '/.inloop/review/explain-shapes.py.html')
  expect(w.files.get(ROOT + '/.inloop/review/explain-shapes.py.html')).toContain('data-start="' + shapes + '"')
  expect(await w.command('explain nowhere.py')).toBe('"nowhere.py" is not a file in this project.')
  // with no path it opens on the overview, where an onboarding guide is
  await w.command('explain')
  expect(w.files.get(ROOT + '/.inloop/review/explain.html')).toContain('data-start="overview"')
  await w.command('review --theme dark')
  expect(w.files.get(ROOT + '/.inloop/review/review-dark.html')).toContain('data-theme="dark" data-fixed')
  expect(await w.command('review nosuch..')).toBe('git does not know "nosuch..". Try a range such as main.. or HEAD~5.., or a commit hash.')
  expect(await w.command('review --output=x')).toStartWith('git does not know')
})

test('/inloop:explain shows the code of the file asked for, even in a project with more explained files than a page holds', async () => {
  const HEAD = 'c3'.repeat(20)
  const git: Git = { 'git rev-parse --show-toplevel': ROOT + '\n', 'git rev-parse --verify --quiet HEAD': HEAD + '\n', 'git status --porcelain=v1 -z --untracked-files=all': '' }
  const files: Record<string, string> = { [ROOT + '/asked.py']: 'x = 1\n' }
  const diffs: string[] = []
  for (let i = 0; i < 41; i++) {
    files[ROOT + '/m' + i + '.py'] = 'v = ' + i + '\n'
    diffs.push('diff --git a/m' + i + '.py b/m' + i + '.py\nindex 1111111..2222222 100644\n--- a/m' + i + '.py\n+++ b/m' + i + '.py\n@@ -1 +1 @@\n-v = 0\n+v = ' + i)
  }
  const w = await started({ git, files })
  await w.prompt('t1')
  for (let i = 0; i < 41; i++) await w.note({ title: 'M' + i, files: ['m' + i + '.py'] }, { id: 'n' + i })
  git['git -c core.quotePath=false diff --no-color --no-ext-diff HEAD -W'] = diffs.join('\n') + '\n'
  const page = ROOT + '/.inloop/review/explain-asked.py.html'
  expect(await w.command('explain asked.py')).toBe('The explanation is at ' + page)
  const html = w.files.get(page) ?? ''
  const asked = html.split('<section class="view" id="' + fileId('asked.py') + '"')[1].split('</section>')[0]
  expect(asked).toContain('<td class="c">x = <span class="t-n">1</span></td>')
  // the page holds the code of 40 files: the one asked for, then the explained ones in order
  expect(html).toContain('<code>/inloop:explain m40.py</code>')
  expect(html).not.toContain('<code>/inloop:explain m38.py</code>')
})

// A session that wrote shapes.py and committed it as B on top of A, for the sharing tests
async function committedShapes(more: Record<string, unknown> = {}, interactive = true) {
  const A = 'a1'.repeat(20)
  const B = 'b2'.repeat(20)
  const SHAPES = 'class Rectangle:\n    def area(self):\n        return self.w * self.h\n'
  const git: Git = { 'git rev-parse --show-toplevel': ROOT + '\n', 'git rev-parse --verify --quiet HEAD': A + '\n', 'git status --porcelain=v1 -z --untracked-files=all': '' }
  const w = await started({ git, interactive })
  await w.prompt('t1')
  await w.note({ title: 'Shapes', files: ['shapes.py'], symbols: [{ name: 'Rectangle', kind: 'class', why_exists: 'holds sizes' }], lines: [{ anchor: 'return self.w * self.h', says: 'area is width times height, ask @erol' }], ...more }, { id: 'n1' })
  await w.write(ROOT + '/shapes.py', SHAPES, { id: 'w1' })
  w.shell = () => Object.assign(git, {
    'git rev-parse --verify --quiet HEAD': B + '\n',
    ['git rev-list --reverse --max-count=50 ' + A + '..' + B]: B + '\n',
    ['git show -s --format=%P%x00%s ' + B]: A + '\u0000feat: add shapes\n',
    ['git diff-tree --no-commit-id --name-only -r -z --root ' + B]: 'shapes.py\u0000',
  })
  await w.bash('git commit -am shapes')
  const FORMAT = '--format=%H%x00%P%x00%an%x00%at%x00%s%x00%b%x1e'
  const LOGGED = B + '\u0000' + A + '\u0000Erol\u00001700000000\u0000feat: add shapes\u0000\u001e\n'
  Object.assign(git, {
    ['git log --no-walk=sorted --ignore-missing ' + FORMAT + ' ' + B]: LOGGED,
    ['git rev-list --count ' + A + '..HEAD --']: '1\n',
    ['git log --reverse --max-count=30 ' + FORMAT + ' ' + A + '..HEAD --']: LOGGED,
    ['git -c core.quotePath=false show --format= --no-color --no-ext-diff ' + B + ' -W']: 'diff --git a/shapes.py b/shapes.py\nnew file mode 100644\n--- /dev/null\n+++ b/shapes.py\n@@ -0,0 +1,3 @@\n' + SHAPES.trimEnd().split('\n').map((l) => '+' + l).join('\n') + '\n',
    'git -c core.quotePath=false diff --no-color --no-ext-diff HEAD -W': '',
    'git ls-files --others --exclude-standard -z': '',
  })
  return { w, git, A, B, SHAPES }
}
const PR_VIEW = 'gh pr view --json number,title,url,headRefOid,commits'
const prJson = (head: string, commits: string[]) => JSON.stringify({ number: 7, title: 'Add shapes', url: 'https://github.com/erol/shop/pull/7', headRefOid: head, commits: commits.map((oid) => ({ oid })) })
const COMMENTS = 'gh api --paginate repos/erol/shop/issues/7/comments --jq .[] | select(.user.login == "erol" and (.body | startswith("<!-- inloop -->"))) | .id'

test('/inloop:share file writes a light page and its Markdown to attach to an email, and sends nothing', async () => {
  const { w } = await committedShapes()
  const text = await w.command('share file')
  expect(text).toStartWith('Page: ' + ROOT + '/.inloop/share/inloop-work.html\nMarkdown: ' + ROOT + '/.inloop/share/inloop-work.md\n')
  expect(text).toContain('share it only with people who may see that code')
  expect(w.files.get(ROOT + '/.inloop/share/inloop-work.html')).toContain('data-theme="light" data-fixed')
  const md = w.files.get(ROOT + '/.inloop/share/inloop-work.md') ?? ''
  expect(md).toStartWith('## Review: what Claude changed, and why')
  expect(md).toContain('area is width times height, ask @⁠erol')
  expect(w.ran).toContain('xdg-open ' + ROOT + '/.inloop/share')
  expect(w.ran.filter((c) => c.startsWith('gh '))).toEqual([])
  expect(await w.command('share link')).toStartWith('Sharing by link (a secret gist) comes in a later version.')
})

test('/inloop:share asks where the review goes; on a Mac the mail app gets the page attached, or Finder shows it to copy', async () => {
  const { w, git } = await committedShapes()
  w.platform = 'darwin'
  const PAGE = ROOT + '/.inloop/share/inloop-work.html'
  // macOS's Launch Services settings, as `defaults export` prints them: no mailto: handler chosen
  const HANDLERS = 'defaults export com.apple.LaunchServices/com.apple.launchservices.secure -'
  const plist = (scheme: string, app: string) => '<plist version="1.0">\n<dict>\n\t<key>LSHandlers</key>\n\t<array>\n\t\t<dict>\n' +
    '\t\t\t<key>LSHandlerPreferredVersions</key>\n\t\t\t<dict>\n\t\t\t\t<key>LSHandlerRoleAll</key>\n\t\t\t\t<string>-</string>\n\t\t\t</dict>\n' +
    '\t\t\t<key>LSHandlerRoleAll</key>\n\t\t\t<string>' + app + '</string>\n\t\t\t<key>LSHandlerURLScheme</key>\n\t\t\t<string>' + scheme + '</string>\n\t\t</dict>\n\t</array>\n</dict>\n</plist>\n'
  Object.assign(git, { [HANDLERS]: plist('slack', 'com.tinyspeck.slackmacgap'), ['open -b com.apple.mail ' + PAGE]: '', ['open -R ' + PAGE]: '' })
  // the person picks e-mail in the dialog: no mailto: handler chosen, so Apple Mail gets the page
  w.answer = 'mail'
  const mailed = await w.command('share')
  expect(w.asked[0].message).toBe('How do you want to share this review?')
  expect(w.asked[0].title).toBe('Share with')
  expect(w.asked[0].options).toEqual([
    { value: 'mail', label: 'E-mail: a new message with the page attached' },
    { value: 'copy', label: 'Slack, Teams or a chat: the page in your file manager, to copy or drag' },
    { value: 'pr', label: 'Pull request: a comment on this branch\'s PR, shown to you first' },
    { value: 'file', label: 'File: the page and its Markdown in .inloop/share' },
  ])
  expect(mailed).toStartWith('A new message in your mail app has the page attached (' + PAGE + '): add who it goes to and send it.')
  expect(w.ran).toContain('open -b com.apple.mail ' + PAGE)
  expect(w.files.get(PAGE)).toContain('data-theme="light" data-fixed')
  // dismissed: the commands to use instead
  w.answer = null
  expect(await w.command('share')).toStartWith('Share it with:\n  /inloop:share mail    a new e-mail with the page attached\n')
  // Finder selects the page, to copy and paste; no script runs
  w.answer = 'copy'
  expect(await w.command('share')).toStartWith('The page is selected in Finder (' + PAGE + '): press Cmd+C there, then Cmd+V in Slack, Teams, a chat or an e-mail.')
  expect(w.ran.filter((c) => c.startsWith('osascript'))).toEqual([])
  // a mail app the person chose gets the page; web mail cannot take a file, so the page is shown
  git[HANDLERS] = plist('mailto', 'com.microsoft.Outlook')
  git['open -b com.microsoft.Outlook ' + PAGE] = ''
  expect(await w.command('share mail')).toStartWith('A new message in your mail app has the page attached')
  expect(w.ran).toContain('open -b com.microsoft.Outlook ' + PAGE)
  git[HANDLERS] = plist('mailto', 'com.google.Chrome')
  expect(await w.command('share mail')).toBe('Your e-mail opens in a browser, which cannot take a file from inloop. The page is at ' + PAGE + ': attach it to the e-mail.\nShown in your file manager.')
  expect(w.ran.filter((c) => c.startsWith('gh '))).toEqual([])
})

test('with nobody to ask, /inloop:share writes the file and opens nothing', async () => {
  const { w } = await committedShapes({}, false)
  const PAGE = ROOT + '/.inloop/share/inloop-work.html'
  // claude -p: nobody to ask, so the page is written and the other ways are listed
  const text = await w.command('share')
  expect(text).toStartWith('Page: ' + PAGE + '\n')
  expect(text).toContain('\n\nShare it with:\n')
  expect(w.asked).toEqual([])
  expect(await w.command('share copy')).toStartWith('The page is at ' + PAGE + ': drag it into Slack, Teams, a chat or an e-mail.')
  expect(await w.command('share mail')).toStartWith('The page is at ' + PAGE + ': attach it to an e-mail.')
  expect(await w.command('share mail main.. extra')).toBe('Use `/inloop:share`, `/inloop:share mail|copy|file [range]` or `/inloop:share pr [number] [--yes]`.')
  // nobody would see a page opened, so none is
  expect(w.ran.filter((c) => c.startsWith('xdg-open') || c.startsWith('open'))).toEqual([])
})

test('parts a skill wrote beyond the tags are on the page and in its Markdown', async () => {
  // /inloop:onboard or /inloop:annotate under the default review tag fills terms, which learn names
  const { w } = await committedShapes({ terms: [{ term: 'dunder method', means: 'a method Python calls for an operator' }] })
  await w.command('share file')
  const html = w.files.get(ROOT + '/.inloop/share/inloop-work.html') ?? ''
  expect(html).toContain('data-tags="review,learn"')
  // the dialog marks only the session's own tag as written
  expect(html).toContain('<span class="n">review</span><span class="badge new">written</span>')
  expect(html).toContain('<span class="n">learn</span><span class="badge">partly in these notes</span>')
  expect(w.files.get(ROOT + '/.inloop/share/inloop-work.md')).toContain('dunder method')
})

test('/inloop:share pr shows a preview first, posts only when the person confirms --yes, and updates its own comment in place', async () => {
  const { w, git, B } = await committedShapes()
  const posted = () => w.ran.filter((c) => c.startsWith('gh api -X'))
  // no gh: said plainly
  expect(await w.command('share pr')).toBe('This needs the GitHub CLI (`gh`): install it, then sign in with `gh auth login`.')
  Object.assign(git, { 'gh --version': 'gh version 2.82.0\n', [PR_VIEW]: prJson(B, [B]), [PR_VIEW.replace('view', 'view 7')]: prJson(B, [B]), 'gh api user --jq .login': 'erol\n', [COMMENTS]: '' })
  const preview = await w.command('share pr')
  const MD = ROOT + '/.inloop/share/pr-7.md'
  expect(preview).toBe('Preview, nothing sent: PR #7 Add shapes\nhttps://github.com/erol/shop/pull/7\nComment: ' + MD + ' (' +
    (w.files.get(MD) ?? '').length + ' characters, 1 commit)\nTo send it: `/inloop:share pr 7 --yes` (a new comment)')
  const comment = w.files.get(MD) ?? ''
  expect(comment).toStartWith('<!-- inloop -->\n')
  expect(comment).toContain('area is width times height')
  expect(posted()).toEqual([])
  // --yes asks the person first; a no, or nobody to answer (claude -p), posts nothing
  expect(await w.command('share pr --yes')).toBe('Not sent: nothing was posted. The comment stays in ' + MD + '.')
  expect(w.confirms).toEqual(['Post the comment in ' + MD + ' on PR #7 Add shapes (a new comment)?\nhttps://github.com/erol/shop/pull/7'])
  expect(posted()).toEqual([])
  // a yes posts the previewed text as a new comment
  w.yes = true
  const POST = 'gh api -X POST repos/erol/shop/issues/7/comments --input ' + ROOT + '/.inloop/share/pr-7.body.json --jq .html_url'
  git[POST] = 'https://github.com/erol/shop/pull/7#issuecomment-1\n'
  expect(await w.command('share pr --yes')).toBe('Comment posted on PR #7: https://github.com/erol/shop/pull/7#issuecomment-1')
  expect(JSON.parse(w.files.get(ROOT + '/.inloop/share/pr-7.body.json') ?? '{}').body).toBe(comment)
  expect(posted()).toEqual([POST])
  // the next time, inloop's own comment is found (by its marker and the person's login) and replaced
  git[COMMENTS] = '555\n'
  expect(await w.command('share pr 7')).toContain('`/inloop:share pr 7 --yes` (updates inloop\'s earlier comment)')
  const PATCH = 'gh api -X PATCH repos/erol/shop/issues/comments/555 --input ' + ROOT + '/.inloop/share/pr-7.body.json --jq .html_url'
  git[PATCH] = 'https://github.com/erol/shop/pull/7#issuecomment-555\n'
  expect(await w.command('share pr 7 --yes')).toBe('Comment updated on PR #7: https://github.com/erol/shop/pull/7#issuecomment-555')
  expect(posted()).toEqual([POST, PATCH])
  // a pull request that moved since its preview gets a new preview, not a post
  git[PR_VIEW] = prJson('c3'.repeat(20), [B])
  expect(await w.command('share pr --yes')).toStartWith('Not sent: no preview for PR #7, or the PR changed since. New preview:\nPreview, nothing sent:')
  expect(posted()).toEqual([POST, PATCH])
  expect(await w.command('share pr seven')).toStartWith('Use `/inloop:share`')
})

test('/inloop:review pr fetches the pull request into its own ref and reviews it as it stands there', async () => {
  const { w, git, B, SHAPES } = await committedShapes()
  const REF = 'refs/inloop/pr-7'
  Object.assign(git, {
    'gh --version': 'gh version 2.82.0\n', [PR_VIEW]: prJson(B, [B]), ['gh pr view 7 --json number,title,url,headRefOid,commits']: prJson(B, [B]),
    // a remote whose path only ends like the pull request's repository is not it
    'git remote -v': 'fork\thttps://github.com/noterol/shop.git (fetch)\nfork\thttps://github.com/noterol/shop.git (push)\norigin\tgit@github.com:erol/shop.git (fetch)\norigin\tgit@github.com:erol/shop.git (push)\n',
    ['git fetch --no-tags --quiet origin +refs/pull/7/head:' + REF]: '',
    ['git cat-file -s ' + REF + ':shapes.py']: SHAPES.length + '\n',
    ['git show ' + REF + ':shapes.py']: SHAPES,
  })
  const page = ROOT + '/.inloop/review/review-pr-7.html'
  expect(await w.command('review pr 7')).toBe('The review is at ' + page)
  expect(w.ran.filter((c) => c.startsWith('git fetch'))).toEqual(['git fetch --no-tags --quiet origin +refs/pull/7/head:' + REF])
  const html = w.files.get(page) ?? ''
  expect(html).toContain('Pull request #7: Add shapes')
  expect(html).toContain('<footer>inloop ' + VERSION + ' &middot; <code>/inloop:review pr 7</code> &middot; ')
  expect(html).toContain('area is width times height')
  expect(html).toContain('<section class="view" id="' + fileId('shapes.py') + '"')
  expect(await w.command('review pr x')).toStartWith('Use `/inloop:share`')
})

test('a note that translates technical terms word for word goes back once; the reworded note is saved', async () => {
  const w = await started({ store: { language: 'tr' } })
  await w.prompt('t1')
  const first = await w.note({ title: 'Split', files: ['data.py'], what: 'Satırları karıştırıp böler.', why: 'Tekrarlanabilir sonuç için.' }, { id: 'n1' })
  expect(first).toStartWith('inloop: the note is not saved yet. Developers who write Turkish (Türkçe) use the technical term for these words: "karıştırıp" -> shuffle')
  expect(first).toContain('mcp__plugin_inloop_inloop__note')
  expect(w.records().filter((r) => r.kind === 'note')).toEqual([])
  // the reworded note is saved
  expect(await w.note({ title: 'Split', files: ['data.py'], what: 'Satırları shuffle edip split eder.', why: 'Sonuç reproducible olsun diye.' }, { id: 'n2' })).toBe('inloop: note 1 saved.')
  // a second try that still translates is saved too, with the words named: never a loop
  await w.note({ title: 'Model', files: ['model.py'], what: 'Erken durdurma kullanır.', why: 'w' }, { id: 'n3' })
  expect(await w.note({ title: 'Model', files: ['model.py'], what: 'Erken durdurma kullanır.', why: 'w' }, { id: 'n4' })).toContain('saved')
  expect(w.records().filter((r) => r.kind === 'note').map((r) => r.problems)).toEqual([[], ['technical words written as translations: erken durdurma -> early stopping']])
  // English notes are never sent back
  await w.command('lang en')
  expect(await w.note({ title: 'X', files: ['x.py'], what: 'Erken durdurma.', why: 'w' }, { id: 'n5' })).toBe('inloop: note 3 saved.')
})

test('the onboarding tag, set for a project, writes notes for someone new here; a recap is checked for its wording like a note', async () => {
  const w = await started({ store: { language: 'tr' } })
  expect(await w.command('tags onboarding --project')).toBe('inloop notları bundan sonra bu projede şunları içerecek: onboarding.')
  expect(JSON.parse(w.files.get(ROOT + '/.inloop/config.json') ?? '{}').tags).toBe('onboarding')
  expect(w.instructions()).toContain('Tag "onboarding": write for a developer who just joined')
  expect(await w.command('status')).toContain('onboarding (bu proje)')
  // a recap with a word-for-word translation goes back once, then the reworded one is saved
  await w.prompt('t1')
  const first = await w.recap({ overview: 'Veri tekrarlanabilir biçimde bölünür.', reading_order: [] }, { id: 'r1' })
  expect(first).toStartWith('inloop: the recap is not saved yet.')
  expect(first).toContain('mcp__plugin_inloop_inloop__recap')
  expect(w.records().filter((r) => r.kind === 'recap')).toEqual([])
  expect(await w.recap({ overview: 'Veri reproducible şekilde split edilir.', reading_order: [], outcomes: [{ note: 1, says: 'Testler geçti.' }] }, { id: 'r2' })).toBe('inloop: recap saved.')
  expect(w.records().filter((r) => r.kind === 'recap').map((r) => r.recap.outcomes)).toEqual([[{ note: 1, says: 'Testler geçti.' }]])
})

test('/inloop:help lists the commands with their plugin prefix', async () => {
  const w = await started()
  const help = await w.command('help')
  for (const name of engine.COMMANDS) if (name !== 'help') expect(help, name).toContain('/inloop:' + name)
  expect(help).toContain('/inloop:onboard')
  expect(help).toContain('/inloop:annotate')
  expect(help).not.toContain('/inloop ')
})
