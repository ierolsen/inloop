// What inloop tells Claude: the server's instructions, which never change, and the note and recap
// tools, whose descriptions follow the settings (the language, the tags, the ADHD-friendly form).
// When a setting changes, the server sends the tools again; the instructions stay as they are.

import { type Tag, type Language, type Settings, languageName } from './config.mts'
import { example } from './jargon.mts'
import { partsOf, type Part, type RecapPart } from './parts.mts'

export const NOTE_TOOL = 'note'
export const RECAP_TOOL = 'recap'
// The names Claude Code gives them: the plugin's name, then the server's, then the tool's
const PREFIX = 'mcp__plugin_inloop_inloop__'
export const NOTE_NAME = PREFIX + NOTE_TOOL
export const RECAP_NAME = PREFIX + RECAP_TOOL

// One line beside each of the user's prompts while inloop is on. The server's instructions sit among
// every other server's in the system prompt; this keeps the note where Claude reads the request.
export const TURN_REMINDER = 'inloop is on: before each change to files, call `' + NOTE_NAME + '` once for that change, then make it.'

// What each tag asks Claude to focus on. The parts each tag adds to a note are in parts.mts; these
// sentences say how to write them.
export const TAG_RULES: Record<Tag, string> = {
  summary: 'Tag "summary": keep each note to `tldr`, `what` and `why`, one or two sentences each.',
  review: 'Tag "review": write what a reviewer needs to accept the change: why each new class or function exists, the reason for every deleted line, the options you rejected, what else the change touches and what could break. Add `lines` comments only for the lines a reviewer would stop at.',
  learn: 'Tag "learn": write for someone learning this code. Add `lines` comments for the lines that carry the logic (a tricky expression, a magic number, a call whose effect is not obvious), name the pattern the code follows, explain in `terms` the terms such a reader may not know, and in `parameters` every argument whose meaning or value is not obvious.',
  decisions: 'Tag "decisions": focus `why` on the decision and its trade-offs, list in `alternatives` the options you weighed and why you rejected them, and fill `impact` with what the change affects, depends on or makes harder to change.',
  architecture: 'Tag "architecture": keep to the architectural meaning of the change: how it fits the system, what it commits the project to, long-term consequences and risks.',
  onboarding: 'Tag "onboarding": write for a developer who just joined and is learning this codebase. Do everything the learn tag asks, and also say where the change sits in the codebase: the module or layer, the flow it is part of from its entry point to here, the conventions it follows, and the files to read next.',
  all: 'Tag "all": explain the change line by line: a `lines` comment for nearly every line you change and a `removed` comment for every line or block you delete; every technical term, abbreviation and formula in `terms`; every argument of each call you add or change in `parameters`, with its meaning, the value used, its default and why it has this value; every field of each symbol; the alternatives you considered.',
}

// What a part of the note asks for: the description of its field, for the parts the chosen tags name
const PART_RULES: Record<Part, string> = {
  symbols: 'Whenever the change adds a class, function, method, endpoint, module or type, add it to `symbols`: why it exists, why it has this shape (for example a class rather than a function), and what calls it.',
  uses: 'Whenever the change brings in something defined elsewhere (an import, a call to a function or class from another file, a library), add it to `uses`: its `name` as it appears in the code, `from` where (a file path in the project, or the package), and `why` this change uses it here. For a library, also say why this library or class rather than another.',
  lines: '`lines` are comments on single lines: `anchor` is text copied exactly from one line of the code you are about to write, long enough to find that line, and `says` explains that line.',
  removed: '`removed` comments on lines you delete: `anchor` is copied from a line of the code as it is now, and `says` gives the reason that line goes: what made it unnecessary, wrong or replaceable, who still used it, and the evidence you have. The reader sees that the line is deleted, so never write only that it is deleted or that nothing replaces it: not "The function is deleted, nothing replaces it" but "It formatted dates for the PDF export, which went last month; a search finds no other caller".',
  parameters: '`parameters` explains arguments and settings: what each controls, the value the code uses, its default, and why this value.',
  terms: '`terms` explains technical terms: the term as developers say it, and what it means.',
  alternatives: '`alternatives` lists the options you rejected, each with the reason.',
  impact: '`impact` names other parts of the system the change affects, depends on or makes harder to change.',
  risks: '`risks` says what the user should check by hand after this change.',
}

const RECAP_RULES: Record<RecapPart, string> = {
  reading_order: 'the order to read the changed files in and why (`reading_order`)',
  groups: 'the files grouped by role (`groups`)',
  check_by_hand: 'what the user should check by hand (`check_by_hand`)',
  outcomes: 'what you learned after a note\'s change, such as a test result, a measurement or a surprise, with the number inloop gave the note ("note 3 saved") (`outcomes`)',
  setup: 'how to install, run, test and debug the project (`setup`)',
  conventions: 'the conventions the code follows (`conventions`)',
  questions: 'questions to check understanding, with answers (`questions`)',
  first_tasks: 'small first tasks (`first_tasks`)',
}

// The written form for readers who take in short, ordered text more easily. It changes how the
// notes are written, never what they hold: that is the tags' job.
function adhdRules(parts: Part[]): string {
  return [
    'How to write for this user: they read text written this way more easily. Follow it in every text field of the notes and the recap.',
    '- `tldr` first: the one thing to remember, in one short sentence.',
    '- One idea per sentence, sentences under 20 words. In `what` and `why`, prefer short lines that start with "- " to paragraphs.',
    '- Put the one or two words a skimming reader must not miss in **bold**.',
    '- Keep the same order every time: what it does, why, what to watch out for.',
    parts.includes('terms')
      ? '- Keep technical words as developers say them, in every field. Explain each term the first time it appears, in `terms`: what it means, with a small example from this code. A formula: each symbol one by one, then what it says.'
      : '- Keep technical words as developers say them, in every field, and explain one in a few words the first time it appears.',
    ...(parts.includes('parameters') ? ['- For each parameter you mention: what it controls, the value used and why, its default, and when you would change it.'] : []),
    '- Give a concrete example before an abstract rule.',
    '- No filler, no repetition, no em-dashes.',
  ].join('\n')
}

// how the tools describe a field the tags leave out
const OFF = 'Only when an inloop skill asks.'

// The server's instructions, in Claude's system prompt for the whole session. They never change:
// what changes with the settings is in the tools' descriptions below.
export function serverInstructions(): string {
  return [
    '# inloop',
    '',
    'The user follows your work through inloop: a short note before each change to files, which they read later on a review page.',
    '',
    '- While inloop is on, its tools `' + NOTE_NAME + '` and `' + RECAP_NAME + '` are in your tool list. When they are not, inloop is off: write no notes.',
    '- Before each logical change to files, call the note tool once. A logical change is one idea, such as a new function and the call that uses it, and it may cover several files. List every file it will touch in `files`.',
    '- The note tool\'s description says which language to write in, what the user\'s tags ask the notes to hold, and how to write for this user. Follow it in every note and in the recap.',
    '- `tldr` is the one thing to remember about the change, in one short sentence that says what changes and why (for example: "the cart total is computed on the server now: the total sent by the browser could be edited before checkout"). `what` says what the change does, for a reader who did not write the code, and names everything it removes. `why` gives the reason for this approach in your own words: when the user asked for the change, say so, and still give the technical reason it is right, or your doubt. Set `basis` to "verified" when a test, a measurement or documentation you read supports the reason, and to "judgment" when it is your own choice.',
    '- When you finish a task that changed files, call the recap tool once.',
    '- Prefer the Edit and Write tools for changing files. When you must change files with a shell command, call the note tool before that command too.',
    '- Never put secrets, tokens or passwords in a note or a recap.',
    '- When the user refuses a note or a recap, or the call fails, carry on with the work without it.',
  ].join('\n')
}

// How to write the notes: the language, the tags and, when it is on, the ADHD-friendly form
function guide(lang: Language, tags: Tag[], adhd: boolean): string {
  const name = languageName(lang)
  const parts = partsOf(tags).note
  const termsHint = parts.includes('terms') ? 'explain the term in `terms` instead.' : 'explain the term in a few words instead.'
  const said = [
    'Language: write every text field in ' + name + ', even when the conversation is in another language. Keep code identifiers, file paths, commands and quoted code exactly as they are. ' +
      'Write like a developer who speaks ' + lang.english + ' explaining code to a colleague: ' + lang.english + ' sentences, with every technical word in the form developers use, which is usually English. This holds in every field and for every kind of technical word: what things are (seed, split, pipeline, cache, endpoint), what code does (shuffle, fit, deploy, merge, retry) and how it behaves (reproducible, deterministic, idempotent). Never replace a technical word with an everyday ' + lang.english + ' paraphrase or a word-for-word translation, not even to make a sentence easier; ' + termsHint + (example(lang.code) ? ' ' + example(lang.code) : ''),
    'Tags: the user chose ' + tags.join(', ') + ' for these notes. ' + tags.map((t) => TAG_RULES[t]).join(' ') + ' Fill the fields described in full. Leave the ones marked "' + OFF + '" empty unless an inloop skill (/inloop:annotate, /inloop:onboard) asks for them: that keeps notes short.',
  ]
  return (adhd ? [...said, adhdRules(parts)] : said).join('\n\n')
}

const text = (description: string) => ({ type: 'string', description })
const list = (description: string, items: Record<string, unknown>) => ({ type: 'array', description, items })

// Every field the note tool can have; a session offers the core fields and the parts its tags name
const NOTE_FULL = {
  name: NOTE_TOOL,
  description: 'inloop: record a short, structured explanation of the change you are about to make to files, before you make it. The user reads these notes to understand your work. One call per logical change.',
  inputSchema: {
    type: 'object',
    properties: {
      title: text('The change in a few words, like a commit subject.'),
      tldr: text('The one thing to remember about this change, in one short sentence: what changes and why.'),
      files: list('Every file this change will create, edit or delete, as paths relative to the project.', { type: 'string' }),
      what: text('What the change does, for a reader who did not write the code.'),
      why: text('Why this approach: the reason the change is made this way.'),
      basis: { type: 'string', enum: ['verified', 'judgment'], description: '"verified" when a test, a measurement or documentation you read supports the reason; "judgment" when it is your own choice.' },
      uses: list('Things this change uses that are defined somewhere else: in another file of the project or in a library.', {
        type: 'object',
        properties: {
          name: text('The name as it appears in the code: a function, class, module or package.'),
          from: text('Where it comes from: a file path relative to the project, or the package name.'),
          why: text('Why this change uses it here; for a library, why this library or class rather than another.'),
          doc_url: text('Its official documentation page. Leave it out unless you know the page.'),
        },
        required: ['name', 'from', 'why'],
      }),
      symbols: list('Every class, function, method, endpoint, module or type this change adds.', {
        type: 'object',
        properties: {
          name: text('The name as it appears in the code.'),
          kind: { type: 'string', enum: ['class', 'function', 'method', 'endpoint', 'module', 'type', 'other'] },
          file: text('The file it is in, relative to the project.'),
          why_exists: text('Why it is needed.'),
          why_this_shape: text('Why it has this form, for example a class rather than a function.'),
          called_by: text('What uses it.'),
        },
        required: ['name', 'kind', 'why_exists'],
      }),
      parameters: list('Arguments and settings worth explaining.', {
        type: 'object',
        properties: {
          name: text('The parameter as it appears in the code.'),
          meaning: text('What it controls.'),
          value: text('The value the code uses, when it sets one.'),
          default: text('Its default value, when it has one.'),
          why_this_value: text('Why the code uses this value.'),
          doc_url: text('The official documentation page for it. Leave it out unless you know the page.'),
        },
        required: ['name', 'meaning'],
      }),
      lines: list('Comments on single lines of the code this change writes.', {
        type: 'object',
        properties: {
          anchor: text('Text copied exactly from one line of the new code, long enough to find that line.'),
          says: text('What that line does and why.'),
        },
        required: ['anchor', 'says'],
      }),
      removed: list('Comments on lines of the current code that this change deletes.', {
        type: 'object',
        properties: {
          anchor: text('Text copied exactly from one line that is being deleted, as it is in the code now, long enough to find that line.'),
          says: text('The reason this line goes: what made it unnecessary, wrong or replaceable, who still used it, and the evidence. Not merely that it is deleted.'),
        },
        required: ['anchor', 'says'],
      }),
      terms: list('Technical terms the reader may not know, kept as developers say them, each with what it means.', {
        type: 'object',
        properties: {
          term: text('The term as developers say it, usually in English: random seed, pipeline, overfitting.'),
          means: text('What it means, in plain words, with a small example from this code when it helps.'),
        },
        required: ['term', 'means'],
      }),
      impact: list('Other parts of the system this change affects, depends on or makes harder to change.', { type: 'string' }),
      alternatives: list('Options you rejected, each with the reason.', { type: 'string' }),
      risks: list('What the user should check by hand after this change.', { type: 'string' }),
      source: { type: 'string', enum: ['live', 'reconstructed'], description: '"reconstructed" when the note explains code that already exists (as /inloop:annotate asks) rather than a change you are about to make. Leave it out otherwise.' },
      commit: text('Only for a reconstructed note that explains one commit: that commit\'s hash.'),
    },
    required: ['title', 'files', 'what', 'why'],
  },
}

const RECAP_FULL = {
  name: RECAP_TOOL,
  description: 'inloop: when you finish a task that changed files, summarize it for the reader once: an overview, the order to read the changed files in, the files grouped by role, and what to check by hand.',
  inputSchema: {
    type: 'object',
    properties: {
      overview: text('What the task changed and why, in a few sentences.'),
      reading_order: list('The changed files in the order a reader should read them.', {
        type: 'object',
        properties: { file: text('A path relative to the project.'), why: text('Why to read it at this point.') },
        required: ['file', 'why'],
      }),
      groups: list('The changed files grouped by role, such as data, logic, interface, tests.', {
        type: 'object',
        properties: { role: text('The role of the files in this group.'), files: list('Paths relative to the project.', { type: 'string' }) },
        required: ['role', 'files'],
      }),
      check_by_hand: list('What the user should check by hand.', { type: 'string' }),
      outcomes: list('What you learned after a note\'s change: a test result, a measurement, a surprise.', {
        type: 'object',
        properties: { note: { type: 'integer', description: 'The number inloop gave the note when it saved it.' }, says: text('What happened, with the numbers.') },
        required: ['note', 'says'],
      }),
      setup: list('How to install, run, test and debug the project, each a step with its command.', { type: 'string' }),
      conventions: list('The rules the code follows, such as naming, structure, error handling, tests, commits.', { type: 'string' }),
      questions: list('Questions a newcomer answers to check they understood the codebase, each with its answer.', {
        type: 'object',
        properties: { q: text('The question.'), a: text('The answer, pointing to the files.') },
        required: ['q', 'a'],
      }),
      first_tasks: list('Small, safe changes a newcomer can make first, each touching a main part of the code.', { type: 'string' }),
    },
    required: ['overview'],
  },
}

// A schema without its descriptions
function bare(v: any): any {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'description').map(([k, x]) =>
    [k, k === 'properties' ? Object.fromEntries(Object.entries(x as object).map(([name, f]) => [name, bare(f)])) : bare(x)]))
}

// A tool's definition for the session's tags: the fields the tags name keep their full description;
// the others keep one short line and their item fields without descriptions. Claude leaves them
// out and the definition sent with every request stays small, while /inloop:annotate and
// /inloop:onboard fill them with the keys inloop reads (an item with other keys is dropped).
function trim<T extends { inputSchema: { properties: Record<string, any> } }>(spec: T, keep: string[]): T {
  const short = (v: any) => {
    const compact = { type: 'array', description: OFF, items: bare(v.items ?? { type: 'string' }) }
    return JSON.stringify(compact).length < JSON.stringify(v).length ? compact : v
  }
  const properties = Object.fromEntries(Object.entries(spec.inputSchema.properties).map(([k, v]) => [k, keep.includes(k) ? v : short(v)]))
  return { ...spec, inputSchema: { ...spec.inputSchema, properties } }
}

const NOTE_CORE = ['title', 'tldr', 'files', 'what', 'why', 'basis', 'source', 'commit']

// A part's field, described by its rule
function ruled(spec: typeof NOTE_FULL, parts: Part[]): typeof NOTE_FULL {
  const properties: Record<string, any> = { ...spec.inputSchema.properties }
  for (const p of parts) properties[p] = { ...properties[p], description: PART_RULES[p] }
  return { ...spec, inputSchema: { ...spec.inputSchema, properties: properties as typeof spec.inputSchema.properties } }
}

// The note tool for the session's settings: its description says how to write, and the fields the
// tags name carry their rules
export function noteSpec(settings: Pick<Settings, 'language' | 'tags' | 'adhd'>) {
  const tags = settings.tags.value
  const parts = partsOf(tags).note
  const spec = trim(ruled(NOTE_FULL, parts), [...NOTE_CORE, ...parts])
  return { ...spec, description: NOTE_FULL.description + '\n\n' + guide(settings.language, tags, settings.adhd.value), _meta: { 'anthropic/alwaysLoad': true } }
}

// The recap tool for the session's settings: the parts its tags ask for, in the notes' language
export function recapSpec(settings: Pick<Settings, 'language' | 'tags' | 'adhd'>) {
  const parts = partsOf(settings.tags.value).recap
  const spec = trim(RECAP_FULL, ['overview', ...parts])
  const asks = 'inloop: when you finish a task that changed files, summarize it for the reader once: an overview' + parts.map((r: RecapPart) => ', ' + RECAP_RULES[r]).join('') + '. ' +
    'Write it in ' + languageName(settings.language) + ', like the notes, and the way the note tool\'s description asks.'
  return { ...spec, description: asks, _meta: { 'anthropic/alwaysLoad': true } }
}

// The definitions with every field described in full
export const NOTE_SPEC = NOTE_FULL
export const RECAP_SPEC = RECAP_FULL
