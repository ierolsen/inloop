// Unit tests of inloop's plain modules: values in, values out, no files and no programs.
import { test } from 'node:test'
import { expect } from './expect.mts'
import { language, resolve, tags, languageName, fold, TAGS, type Tag } from '../plugins/inloop/server/config.mts'
import { serverInstructions, noteSpec, recapSpec, NOTE_SPEC, RECAP_SPEC, NOTE_NAME, RECAP_NAME } from '../plugins/inloop/server/instructions.mts'
import { partsOf, tagsShowing } from '../plugins/inloop/server/parts.mts'
import { cleanNote, cleanRecap, relative, inside, sameFile, Pairing } from '../plugins/inloop/server/note.mts'
import { diff, lines, isBinary } from '../plugins/inloop/server/diff.mts'
import { redact, redactDeep, sensitive, REDACTED } from '../plugins/inloop/server/redact.mts'
import { parse, line, sessionsOf, partPath } from '../plugins/inloop/server/log.mts'
import { porcelain, nul, unaccounted, hunks, counts, state } from '../plugins/inloop/server/outside.mts'
import { labels, say, hasLabels, count } from '../plugins/inloop/server/i18n/index.mts'
import { literals, sendBack } from '../plugins/inloop/server/jargon.mts'

// Settings as the person chose them for all projects
const set = (chosen: Tag[], lang = 'en', adhd = false) => resolve({ user: { language: lang, tags: chosen.join(','), adhd: adhd ? 'on' : 'off' } })
// Everything a tool tells Claude: its description and the description of every field in it
const told = (spec: any): string => {
  const out: string[] = [spec.description ?? '']
  const walk = (v: any) => {
    if (!v || typeof v !== 'object') return
    if (typeof v.description === 'string') out.push(v.description)
    for (const p of Object.values(v.properties ?? {})) walk(p)
    if (v.items) walk(v.items)
  }
  walk(spec.inputSchema)
  return out.join('\n')
}

test('a language is found by code, English name, native name or another spelling', async () => {
  for (const typed of ['tr', 'TR', 'Turkish', 'Türkçe', 'TÜRKÇE', 'turkce']) expect(language(typed)?.code).toBe('tr')
  for (const typed of ['nl', 'Dutch', 'Nederlands', 'nederlands']) expect(language(typed)?.code).toBe('nl')
  for (const typed of ['de', 'German', 'Deutsch']) expect(language(typed)?.code).toBe('de')
  expect(language('pt-BR')?.code).toBe('pt')
  expect(language('zh_TW')?.code).toBe('zh')
  expect(language('Klingon')).toEqual({ code: null, english: 'Klingon', native: 'Klingon' })
  expect(language('  ')).toBe(null)
  expect(fold('İngilizce')).toBe('ingilizce')
})

test('settings come from the project, then the user, then the plugin, then the default', async () => {
  expect(resolve({})).toEqual({ language: { code: 'en', english: 'English', native: 'English', source: 'default' }, tags: { value: ['review'], source: 'default' }, adhd: { value: false, source: 'default' } })
  expect(resolve({ project: { adhd: 'on' }, user: { adhd: false } }).adhd).toEqual({ value: true, source: 'project' })
  expect(resolve({ user: { adhd: false }, plugin: { adhd: 'on' } }).adhd).toEqual({ value: false, source: 'user' })
  // a layer may still hold the "level" or "detail" of an earlier version; "tags" wins where set
  const s = resolve({ project: { detail: 'deep' }, user: { language: 'tr', level: 'design', detail: 'brief' }, plugin: { language: 'German', tags: 'summary' } })
  expect(s.language.code).toBe('tr')
  expect(s.language.source).toBe('user')
  expect(s.tags).toEqual({ value: ['all'], source: 'project' })
  expect(resolve({ user: { tags: 'learn', level: 'design' } }).tags).toEqual({ value: ['learn'], source: 'user' })
  expect(resolve({ project: { language: 'nl' }, user: { language: 'tr' } }).language.source).toBe('project')
  expect(resolve({ plugin: { language: '', tags: 'loud' } })).toEqual(resolve({}))
  // tags combine in any spelling, keep their own order, and "all" covers the rest
  expect(tags('learn, Review')).toEqual(['review', 'learn'])
  expect(tags('review+decisions')).toEqual(['review', 'decisions'])
  expect(tags(['architecture', 'summary'])).toEqual(['summary', 'architecture'])
  expect(tags('review, all')).toEqual(['all'])
  expect(['full', 'big picture', 'Big-Picture', 'standard', 'brief', 'deep', 'key points', 'design', 'onboard'].map((x) => tags(x)?.join(','))).toEqual(
    ['all', 'architecture', 'architecture', 'review,learn', 'review', 'all', 'review', 'decisions', 'onboarding'])
  expect(tags('loud')).toBe(null)
  expect(tags('review, loud')).toBe(null)
  expect(tags('review learn')).toEqual(['review', 'learn'])
  expect(tags('')).toBe(null)
  expect(languageName(language('tr')!)).toBe('Turkish (Türkçe)')
  expect(languageName(language('en')!)).toBe('English')
})

test('the note tool names the language, the tags and the terminology rule, and depends only on them', async () => {
  // no example comes from the bench's fixture, or Claude would echo it in the tasks measured there
  for (const t of TAGS) expect(told(noteSpec(set([t], 'en', true)))).not.toMatch(/households|AveOccup|Population|income_per_room|bedroom/)
  const tr = told(noteSpec(set(['all'], 'tr')))
  expect(tr).toContain('Turkish (Türkçe)')
  expect(told(noteSpec(set(['all'], 'tr')))).toBe(tr)
  expect(tr).toContain('Never replace a technical word with an everyday Turkish paraphrase or a word-for-word translation')
  expect(tr).toContain('not "rastgele ve tekrarlanabilir bölme"')
  expect(told(noteSpec(set(['all'], 'de')))).toContain('not "Zufallssamen"')
  // a language inloop has no examples for gets the rule alone
  const fr = told(noteSpec(set(['all'], 'fr')))
  expect(fr).toContain('Never replace a technical word with an everyday French paraphrase')
  expect(fr).not.toContain('In Turkish')
  expect(fr).not.toContain('In German')
  expect(tr).toContain('every technical term, abbreviation and formula in `terms`')
  expect(tr).toContain('`removed` comments on lines you delete')
  // each tag asks only for its own parts
  const summary = told(noteSpec(set(['summary'])))
  expect(summary).toContain('Tag "summary": keep each note to `tldr`, `what` and `why`')
  for (const part of ['`lines` are comments', '`removed` comments', '`terms` explains', '`parameters` explains', 'add it to `symbols`', 'add it to `uses`']) expect(summary, part).not.toContain(part)
  expect(told(recapSpec(set(['summary'])))).toContain("summarize it for the reader once: an overview, what the user should check by hand (`check_by_hand`), what you learned after a note's change")
  const decisions = told(noteSpec(set(['decisions'], 'de')))
  expect(decisions).toContain('fill `impact`')
  expect(decisions).not.toContain('`lines` are comments')
  expect(told(noteSpec(set(['architecture'])))).not.toContain('`terms` explains')
  expect(tr).not.toContain('\u2014')
})

test('the server\'s own instructions name both tools by their full name, and nothing a setting changes', async () => {
  const said = serverInstructions()
  expect(said).toContain('`' + NOTE_NAME + '`')
  expect(said).toContain('`' + RECAP_NAME + '`')
  expect(NOTE_NAME).toBe('mcp__plugin_inloop_inloop__note')
  expect(RECAP_NAME).toBe('mcp__plugin_inloop_inloop__recap')
  for (const word of ['English', 'Turkish', 'Tag "', 'ADHD']) expect(said, word).not.toContain(word)
  expect(said).not.toContain('\u2014')
})

test('every note tool description fits in what Claude Code shows of it, for every language, tag and ADHD setting', async () => {
  // Claude Code cuts a tool's description at 4096 characters; the fields' descriptions are not cut
  let longest = ''
  for (const lang of ['en', 'tr', 'de', 'nl', 'fr', 'ja']) {
    for (const chosen of [...TAGS.map((t) => [t]), ['review', 'learn'], ['summary', 'review', 'learn', 'decisions', 'architecture']] as Tag[][]) {
      for (const adhd of [false, true]) {
        for (const spec of [noteSpec(set(chosen, lang, adhd)), recapSpec(set(chosen, lang, adhd))]) {
          if (spec.description.length > longest.length) longest = spec.description
        }
      }
    }
  }
  expect(Buffer.byteLength(longest)).toBeLessThan(4096)
})

test('a note is cleaned: strings trimmed, lists coerced, bad URLs dropped, gaps named', async () => {
  const { note, problems } = cleanNote({
    title: '  Add a greeter ', tldr: 'greet() says hello.', files: 'greet.py', what: 'Adds greet()', why: '',
    uses: [{ name: 'format', from: 'string', why: 'pads the name' }, { from: 'no name' }], lines: [{ anchor: 'def greet', says: 'the entry' }, { anchor: 'x' }], commit: 'ABC1234',
    basis: 'maybe', alternatives: ['a dict', 7],
    parameters: [{ name: 'timeout', meaning: 'seconds', doc_url: 'javascript:alert(1)' }, { meaning: 'no name' }],
    symbols: [{ name: 'Greeter', kind: 'class', why_exists: 'holds the name' }, { name: 'x', kind: 'gizmo', why_exists: 'y' }],
  })
  expect(note.title).toBe('Add a greeter')
  expect(note.files).toEqual(['greet.py'])
  expect(note.basis).toBe(null)
  expect(note.alternatives).toEqual(['a dict', '7'])
  expect(note.parameters).toEqual([{ name: 'timeout', meaning: 'seconds', value: null, default: null, why_this_value: null, doc_url: null }])
  expect(note.symbols.map((s) => s.kind)).toEqual(['class', 'other'])
  expect(note.uses).toEqual([{ name: 'format', from: 'string', why: 'pads the name', doc_url: null }])
  expect(note.lines).toEqual([{ anchor: 'def greet', says: 'the entry' }])
  expect(note.commit).toBe('abc1234')
  expect(cleanNote({ commit: 'HEAD~1' }).note.commit).toBe(null)
  expect(problems).toEqual(['why is empty'])
  expect(cleanNote({}).problems).toEqual(['title is empty', 'tldr is empty', 'what is empty', 'why is empty', 'files is empty'])
  expect(cleanRecap({ overview: 'Done', reading_order: [{ file: 'a.py', why: 'start' }, { why: 'no file' }] }).recap.reading_order).toEqual([{ file: 'a.py', why: 'start' }])
})

test('paths become relative to the project, and a note names a file by any suffix of its path', async () => {
  expect(relative('/repo/src/a.ts', '/repo')).toBe('src/a.ts')
  expect(relative('/repo/src/a.ts', '/repo/')).toBe('src/a.ts')
  expect(relative('./src/a.ts', '/repo')).toBe('src/a.ts')
  expect(relative('C:\\repo\\src\\a.ts', 'C:\\repo')).toBe('src/a.ts')
  expect(relative('/elsewhere/a.ts', '/repo')).toBe('/elsewhere/a.ts')
  expect(inside('/repo/src/a.ts', '/repo')).toBe(true)
  expect(inside('src/a.ts', '/repo')).toBe(true)
  expect(inside('/repo2/a.ts', '/repo')).toBe(false)
  expect(inside('/home/me/.claude/plans/plan.md', '/repo')).toBe(false)
  expect(inside('../a.ts', '/repo')).toBe(false)
  expect(inside('c:\\Repo\\a.ts', 'C:/repo')).toBe(true)
  expect(sameFile('a.ts', 'src/a.ts')).toBe(true)
  expect(sameFile('src/a.ts', 'src/a.ts')).toBe(true)
  expect(sameFile('ba.ts', 'src/a.ts')).toBe(false)
})

test('an edit pairs with the agent\'s note that lists its file, else its latest note, else none', async () => {
  const p = new Pairing()
  expect(p.match('main', 'a.py')).toBe(null)
  p.addNote('main', 'n1', ['a.py', 'b.py'])
  p.addNote('main', 'n2', ['c.py'])
  p.addNote('sub-1', 'n3', ['a.py'])
  expect(p.match('main', 'a.py')).toEqual({ id: 'n1', listed: true })
  expect(p.match('main', 'c.py')).toEqual({ id: 'n2', listed: true })
  expect(p.match('main', 'z.py')).toEqual({ id: 'n2', listed: false })
  expect(p.match('sub-1', 'a.py')).toEqual({ id: 'n3', listed: true })
  expect(p.match('sub-2', 'a.py')).toBe(null)
  p.newTurn()
  expect(p.match('main', 'a.py')).toBe(null)
})

test('a diff counts lines and writes unified hunks with three lines of context', async () => {
  expect(diff('a\nb\n', 'a\nb\n')).toEqual({ text: '', added: 0, removed: 0, truncated: false })
  expect(diff('', 'x\ny\n')).toEqual({ text: '@@ -0,0 +1,2 @@\n+x\n+y', added: 2, removed: 0, truncated: false })
  expect(diff('x\ny\n', '').text).toBe('@@ -1,2 +0,0 @@\n-x\n-y')
  const before = Array.from({ length: 20 }, (_, i) => 'line ' + (i + 1)).join('\n') + '\n'
  const after = before.replace('line 10\n', 'line ten\n')
  const d = diff(before, after)
  expect(d.added).toBe(1)
  expect(d.removed).toBe(1)
  expect(d.text.split('\n')).toEqual(['@@ -7,7 +7,7 @@', ' line 7', ' line 8', ' line 9', '-line 10', '+line ten', ' line 11', ' line 12', ' line 13'])
  // two changes far apart make two hunks; close ones share one
  const two = diff(before, before.replace('line 2\n', 'two\n').replace('line 19\n', 'nineteen\n'))
  expect(two.text.split('\n').filter((l) => l.startsWith('@@')).length).toBe(2)
  const one = diff(before, before.replace('line 2\n', 'two\n').replace('line 6\n', 'six\n'))
  expect(one.text.split('\n').filter((l) => l.startsWith('@@')).length).toBe(1)
  const big = diff('', Array.from({ length: 50 }, (_, i) => String(i)).join('\n'), 10)
  expect(big.truncated).toBe(true)
  expect(big.added).toBe(50)
  expect(big.text.split('\n').length).toBe(10)
  expect(lines('a\r\nb\r\n')).toEqual(['a', 'b'])
  expect(isBinary('PNG\u0000\u0001')).toBe(true)
})

test('secrets are redacted and secret files are named only', async () => {
  const text = 'token = "ghp_' + 'a'.repeat(36) + '"\nkey: sk-ant-' + 'b'.repeat(30) + '\nAWS AKIA' + 'ABCDEFGHIJKLMNOP' + '\npassword = "hunter2-hunter2"\nport = 8080'
  const r = redact(text)
  expect(r.text).not.toContain('ghp_')
  expect(r.text).not.toContain('sk-ant-')
  expect(r.text).not.toContain('AKIA')
  expect(r.text).not.toContain('hunter2')
  expect(r.text).toContain('password = "' + REDACTED + '"')
  expect(r.text).toContain('port = 8080')
  expect(r.count).toBe(4)
  // every value of a secret's name goes, references included: a reference's shape can hide a secret
  const shaped = 'Xx.' + 'X'.repeat(8) // made up here: a value shaped like Name.CONSTANT
  for (const gone of ['api_key = settings.OPENAI_API_KEY', 'token = vault.read(', 'password: ' + shaped, 'token=' + shaped, 'password = "settings.API_KEY"']) expect([gone, redact(gone).count]).toEqual([gone, 1])
  expect(redact('api_token = undefined').count).toBe(0)
  expect(redact('-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----').text).toBe(REDACTED)
  expect(redactDeep({ a: ['sk-' + 'c'.repeat(30)], b: 2 })).toEqual({ value: { a: [REDACTED], b: 2 }, count: 1 })
  for (const p of ['.env', 'app/.env.local', 'id_rsa', 'server.pem', 'secrets.json', '.npmrc']) expect(sensitive(p)).toBe(true)
  for (const p of ['.env.example', 'main.py', 'keys.ts', 'environment.ts']) expect(sensitive(p)).toBe(false)
})

test('a log reads back its records and skips broken or foreign lines', async () => {
  const rec = { v: 1, kind: 'note', ts: 1, session: 's', agent: null, turn: null, id: 'n', n: 1, source: 'live', note: cleanNote({ title: 't', files: ['a.py'] }).note, problems: [] } as any
  expect(parse(line(rec) + '{"v":2,"kind":"note"}\nnot json\n\n' + line(rec))).toEqual([rec, rec])
  // a note an earlier inloop wrote, before `terms`, `impact` and `removed` existed, reads back with them empty
  const { terms, impact, removed, ...old } = rec.note
  const back = parse(line({ ...rec, note: old }))[0] as any
  expect([back.note.terms, back.note.impact, back.note.removed, back.note.title]).toEqual([[], [], [], 't'])
  expect(partPath('/r', 'abc', 1)).toBe('/r/.inloop/log/abc.jsonl')
  expect(partPath('/r', 'abc', 3)).toBe('/r/.inloop/log/abc.3.jsonl')
  expect([...sessionsOf(['b.jsonl', 'a.2.jsonl', 'a.jsonl', 'notes.txt'])]).toEqual([['a', ['a.jsonl', 'a.2.jsonl']], ['b', ['b.jsonl']]])
})

test('git output: renames, NUL lists, and the files no edit accounts for', async () => {
  expect(porcelain(' M a.py\u0000R  new.py\u0000old.py\u0000?? c.py\u0000')).toEqual(['a.py', 'new.py', 'c.py'])
  expect(nul('a\u0000b\u0000')).toEqual(['a', 'b'])
  expect(unaccounted(['a.py', 'b.py', '.inloop/log/x.jsonl'], ['c.py'], new Set(['a.py']), new Set(['b.py']))).toEqual(['c.py'])
  const gitDiff = 'diff --git a/a.py b/a.py\nindex 1..2 100644\n--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n'
  expect(hunks(gitDiff)).toBe('@@ -1 +1 @@\n-x\n+y')
  expect(counts(hunks(gitDiff))).toEqual({ added: 1, removed: 1 })
  expect(state('a', new Set(['a']), new Set())).toBe('added')
  expect(state('a', new Set(), new Set(['a']))).toBe('deleted')
})

test('labels fall back to English and fill their placeholders', async () => {
  expect(hasLabels('en')).toBe(true)
  expect(hasLabels(null)).toBe(false)
  expect(labels('xx').state_on).toBe('on')
  expect(say('{a} and {b}', { a: 1 })).toBe('1 and {b}')
  const en = labels('en')
  expect([0, 1, 2].map((n) => count('en', en.notes, n))).toEqual(['0 notes', '1 note', '2 notes'])
  // a language without labels of its own counts in English, whatever its own rules say
  expect(count('fr', en.notes, 0)).toBe('0 notes')
})

test('word-for-word translations of technical terms are found in a note\'s prose, not in its code or glossary', async () => {
  const n = cleanNote({
    title: 'Veri yükleme', what: 'Satırları karıştırıp böler; `tohum` kodda kalabilir.', why: 'Tekrarlanabilir sonuç için. Karekök ortalama kare hata ölçülür.',
    files: ['data.py'], lines: [{ anchor: 'random_state=42  # tohum', says: 'Sıfıra bölme yok.' }],
    terms: [{ term: 'random seed', means: 'Rastgele sayı üretecinin başlangıç değeri, yani tohum.' }],
  }).note
  expect(literals(n, 'tr').map((f) => [f.said, f.use])).toEqual([['karıştırıp', 'shuffle'], ['tekrarlanabilir', 'reproducible'], ['karekök ortalama kare hata', 'RMSE']])
  // the developer form passes, and so does "sıfıra bölme", which is what developers say
  const good = cleanNote({ title: 'Veri yükleme', what: 'Satırları shuffle edip split eder.', why: 'Reproducible sonuç için; RMSE ölçülür. Sıfıra bölme yok.', files: ['data.py'] }).note
  expect(literals(good, 'tr')).toEqual([])
  expect(literals(n, 'fr')).toEqual([])
  expect(literals(cleanNote({ title: 't', what: 'Die Rohrleitung nutzt einen Zufallssamen.', why: 'w', files: ['a'] }).note, 'de').map((f) => f.use)).toEqual(['Seed', 'Pipeline'])
  const said = sendBack(literals(n, 'tr'), 'Turkish', NOTE_NAME)
  expect(said).toContain('"karıştırıp" -> shuffle (when it means shuffling rows or items)')
  expect(said).toContain('Call `mcp__plugin_inloop_inloop__note` again with the same note')
})

test('a recap carries outcomes and an onboarding guide; one an earlier inloop wrote reads back with them empty', async () => {
  const { recap, problems } = cleanRecap({
    overview: 'Done.', reading_order: [{ file: 'a.py', why: 'start' }],
    outcomes: [{ note: 3, says: 'MAE fell from 30,873 to 29,877.' }, { note: 'x', says: 'dropped' }, { note: 2, says: '' }],
    setup: ['`make test` runs the tests'], conventions: ['snake_case'], questions: [{ q: 'Where does a request start?', a: 'In `app.py`.' }, { q: 'no answer' }],
    first_tasks: ['Add a field to the health check'],
  })
  expect(problems).toEqual([])
  expect(recap.outcomes).toEqual([{ note: 3, says: 'MAE fell from 30,873 to 29,877.' }])
  expect(recap.questions).toEqual([{ q: 'Where does a request start?', a: 'In `app.py`.' }])
  expect([recap.setup, recap.conventions, recap.first_tasks]).toEqual([['`make test` runs the tests'], ['snake_case'], ['Add a field to the health check']])
  const old = { v: 1, kind: 'recap', ts: 1, session: 's', agent: null, turn: null, id: 'r', recap: { overview: 'Earlier.', reading_order: [], groups: [], check_by_hand: [] } } as any
  const back = parse(line(old))[0] as any
  expect([back.recap.outcomes, back.recap.setup, back.recap.questions, back.recap.overview]).toEqual([[], [], [], 'Earlier.'])
})

test('each tag names the parts of a note it asks for; the tools describe those in full and the rest in one line', async () => {
  expect(partsOf(['summary']).note).toEqual([])
  expect(partsOf(['review']).note).toEqual(['lines', 'removed', 'symbols', 'alternatives', 'impact', 'risks'])
  expect(partsOf(['review', 'learn']).note).toEqual(['lines', 'removed', 'symbols', 'uses', 'parameters', 'terms', 'alternatives', 'impact', 'risks'])
  expect(partsOf(['onboarding']).recap).toContain('questions')
  // the summary tool keeps every field, so a skill can still fill them, but describes them in one line
  const summary = noteSpec(set(['summary'])).inputSchema.properties as any
  expect(Object.keys(summary)).toEqual(Object.keys(NOTE_SPEC.inputSchema.properties))
  expect(summary.terms).toEqual({
    type: 'array', description: 'Only when an inloop skill asks.',
    items: { type: 'object', properties: { term: { type: 'string' }, means: { type: 'string' } }, required: ['term', 'means'] },
  })
  expect((noteSpec(set(['learn'])).inputSchema.properties as any).terms.items.properties.term.description).toBeDefined()
  expect(JSON.stringify(noteSpec(set(['summary'])).inputSchema).length).toBeLessThan(JSON.stringify(noteSpec(set(['all'])).inputSchema).length * 0.7)
  expect((recapSpec(set(['summary'])).inputSchema.properties as any).setup.description).toBe('Only when an inloop skill asks.')
  expect(recapSpec(set(['summary'])).inputSchema.required).toEqual(['overview'])
})

test('whatever the tags, a skill sees the keys inloop reads in every list of a note and a recap', async () => {
  // cleanNote and cleanRecap drop an item without them, as { question, answer } for { q, a }
  const keys = (v: any) => ({ properties: Object.keys(v.items.properties ?? {}), required: v.items.required ?? [] })
  for (const chosen of [...TAGS.map((t) => [t]), ['review', 'learn']] as Tag[][]) {
    for (const [spec, full] of [[noteSpec(set(chosen)), NOTE_SPEC], [recapSpec(set(chosen)), RECAP_SPEC]] as any[]) {
      for (const [field, v] of Object.entries(full.inputSchema.properties) as [string, any][]) {
        if (v.type !== 'array' || v.items.type !== 'object') continue
        const got = spec.inputSchema.properties[field]
        expect([chosen.join(','), field, keys(got)]).toEqual([chosen.join(','), field, keys(v)])
        // a field the tags leave out has no description but its one line
        if (got.description === 'Only when an inloop skill asks.') expect(JSON.stringify(got.items)).not.toContain('description')
      }
    }
  }
})

test('the page and the Markdown show the tags the notes were written with, and those naming parts a skill added', async () => {
  expect(tagsShowing(['review'])).toEqual(['review'])
  expect(tagsShowing(['review'], ['lines', 'symbols', 'risks'])).toEqual(['review'])
  // /inloop:onboard under review writes uses, parameters and terms, which learn names
  expect(tagsShowing(['review'], ['lines', 'uses', 'parameters', 'terms'])).toEqual(['review', 'learn'])
  // a tie goes to the tag with fewer parts: architecture (impact, risks) before review
  expect(tagsShowing(['summary'], ['impact'])).toEqual(['summary', 'architecture'])
  expect(tagsShowing(['summary'], ['lines', 'symbols', 'uses', 'parameters', 'terms', 'impact', 'risks'])).toEqual(['summary', 'architecture', 'onboarding'])
  expect(tagsShowing(['all'], ['terms'])).toEqual(['all'])
})
