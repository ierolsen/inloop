# inloop design

## Decisions

### An MCP server and hooks, not a mod

Versions 0.1.x were a Claude Code mod: TypeScript that Claude Code ran in its own process, which
could register tools and commands, add a section to the system prompt, wrap each tool call and
draw cards in the transcript. Anthropic's plugin directory takes no mods (it refused 0.1.1 for
`hooks/register.ts`), so 0.2.0 is built from the parts it takes:

- **An MCP server** (`server/`), which Claude Code starts from `.mcp.json` with `node` and talks
  to over stdin and stdout. It lists two tools for Claude, `note` and `recap`, keeps the session's
  record, and builds the pages. `alwaysLoad` keeps both tools loaded instead of behind tool search.
- **Hooks of type `mcp_tool`** (`hooks/hooks.json`): Claude Code calls a tool of inloop's server
  with fields it fills in (`${session_id}`, `${tool_use_id}`, `${tool_input.file_path}` and the
  like) and reads the tool's text as the hook's output. The server answers two tools no one lists,
  `hook` and `command`, for them. A hook can call a tool its server does not list.
- **Commands** (`commands/*.md`, one per command) and **skills** (`skills/`). A
  `UserPromptExpansion` hook answers each command (below), so a command's Markdown body is only
  what Claude reads if the server did not answer.

The server needs Node.js 22.18 or later, which runs the `.mts` files as they are (type
stripping), so there is no build step. `server/start.mjs` checks `process.features.typescript`
first: on an older Node.js it answers as a server with no tools whose instructions and commands
say what to install, so the hooks never report a server that is not connected. Without Node.js
at all, Claude Code cannot start it, and each hook says so.

`server/host.mts` is the only file that reads or writes files or runs programs. It writes only
under `<project>/.inloop/` and the plugin's data folder (`${CLAUDE_PLUGIN_DATA}`), following
links to check where a path really leads, and names each program at its call: `git`, `gh`,
`open`, `xdg-open`, `explorer.exe`, `defaults`. Every other module takes values and returns
values, and the tests run them over a fake host (`tests/world.mts`).

### Notes come from a tool, not from Claude's prose

Claude calls `mcp__plugin_inloop_inloop__note` with structured fields, so inloop never has to parse
free text. The server saves the note and answers that it did. Field keys stay English; Claude
writes the values in the user's language. As an MCP tool, the note asks for permission the first
time, like any other (`readOnlyHint` does not change that); the README says how to allow both
tools once. inloop does not allow its own tools from a hook: that is the person's choice.

### Instructions in three places

- **The server's instructions**, which Claude Code puts in the system prompt among every server's:
  fixed text (about 1,750 characters, under the 4,096 Claude Code keeps) that says when to call the
  two tools and how to fill `tldr`, `what`, `why` and `basis`. Being fixed, it never breaks the
  prompt cache.
- **The note tool's description**, which holds what the settings change: the language, the tags
  and their rules, and the ADHD form. A change of setting sends `notifications/tools/list_changed`,
  and Claude Code reads the tools again in the running session (checked below). Claude Code cuts a
  tool's description at 4,096 characters, so a test holds every combination of language, tags and
  form under it (the longest, Turkish with five tags and the ADHD form, is about 4,040). The
  fields' own descriptions are not cut, so each part a tag names carries its rule there.
- **One line beside each prompt** while inloop is on (`additionalContext` from the
  `UserPromptSubmit` hook): call the note tool before each change. In a session with many other
  MCP servers, Claude often skipped the note when the request did not mention one: two of two
  interactive runs with Haiku 5.5 edited without a note, and with the line the next run wrote it.
  The line costs about 35 tokens per prompt.

### Edits are captured around the tool call

Three hooks on Edit, Write, MultiEdit and NotebookEdit, matched by the call's `tool_use_id`:
`PreToolUse` reads the file before the call, `PostToolUse` reads it after and records the diff,
and `PostToolUseFailure` records a failed edit. A call the person refuses never reaches
`PostToolUse`, so it leaves no record. The diff is attached to:
1. the open note of the same agent that lists the file;
2. else that agent's latest note in the turn;
3. else nothing, and the edit is listed as unexplained.

The agent comes from `${agent_id}`, which is empty for the main conversation; the note's agent
comes from a `PreToolUse` hook on the note tool, by the call's id, since an MCP tool call carries
no agent. No hook allows, blocks or changes a call, and a hook that fails is logged and skipped. A
missing file reads as empty, and a file over the size cap is logged without a diff.

### Changes outside the edit tools

At session start inloop records `HEAD` and the files already changed. On `/inloop:review` and at
the end of each turn, every file that changed since then without a logged edit is listed with its
diff. Most of these come from shell commands. Outside a git repository the page says the check
is off.

### One log file per session

Notes and edits are kept per session in `.inloop/log/<session>.jsonl`, so parallel sessions in
one project never write the same file. Each record is appended as one line, one write at a time,
and the log rolls over to a new part before 3.5 MB, so no file grows past what a page reads at
once. A session the server sees again (a resumed session, or a server started again) continues its
log, after a line cut short if the last write was. Every line carries `"v": 1`. A new session id
in a hook (after `/clear`) starts a new log; a tool call belongs to the session of the last hook.

Nothing is written until the session records something: a note, an edit, a recap, or files
changed outside the edit tools. Until then the session's first records stay in memory, so a
session that only answers questions leaves no `.inloop/` folder, which matters because a plugin
installed for the user runs in every folder Claude Code opens. The first write into `.inloop/`
(a log, a project setting or a review page) puts `.inloop/.gitignore` in place first.

### Language

The language is taken from the first of these that is set:
1. `.inloop/config.json` (`/inloop:lang ... --project`).
2. The user's choice across projects (`/inloop:lang ...`, kept in `settings.json` in the plugin's
   data folder).
3. The plugin's `language` setting (`userConfig`, passed to the server as an argument).
4. English.

Names and codes are both accepted. Page labels exist for `en`, `tr`, `de` and `nl`. Other languages
get English labels, while Claude still writes the notes in them.

### Commits

Claude commits through the shell, so after every Bash or PowerShell call (and at the end of each
turn, for commits made by hand) inloop reads `HEAD`. When it has moved, each new commit gets a
`commit` record: its hash, parents, subject, files, and the edits and notes that went into it. An
edit goes with the first commit that contains its file; a note without edits, such as the one
Claude writes before a shell command, with the first commit that contains a file it names. The
command itself is never touched: the hook runs after it, with nothing but the session's id. A
commit that holds none of Claude's work never creates a log.

### The review

`/inloop:review` writes `.inloop/review/review.html` and opens it in an interactive session
(`open` on macOS, `xdg-open` on Linux, `explorer.exe` on Windows); otherwise, and whenever that
fails, it prints the path. `/inloop:explain [path]` writes the same page as
`.inloop/review/explain[-path].html`, covering every commit inloop recorded and the files as they
stand, and opens it on the file or folder named.

- **What it covers.** By default the session's work: its commits (from where `HEAD` stood when it
  began) and then what is not committed yet. `/inloop:review <range>` takes any git range or commit
  (`main..`, `HEAD~5..`, `a1b2c3d`); `/inloop:review all` every commit inloop recorded. The newest
  30 commits are shown and older ones counted.
- **Code comes from git.** Each commit's files come from `git show -W`, which shows whole functions
  around a change; a file past 400 lines is fetched again with eight lines of context, and past 800
  it is cut. What is not committed comes from `git diff -W HEAD` and from reading new files. Every
  patch goes through redaction, and files that usually hold secrets show their name only. Outside
  git the page falls back to the diffs inloop captured itself.
- **Notes find their commit** by the commit records; a commit that was amended or rebased since is
  found again by its subject; a reconstructed note names its commit itself.
- **Explanations sit beside the code.** Each note's class and function cards go to the line that
  defines them, `uses` to the first line naming what is brought in (the import, else the call),
  parameters to the first line using them, and `lines` comments to the line whose text they quote
  (compared without whitespace). Every mark is placed once per commit and numbered; what finds no
  line is listed under its note. A name the review defines links to its definition from other
  lines.
- **Deleted lines are explained too.** A note's `removed` comments quote lines the change deletes
  and say why they go and what takes their place. They are placed only on a deleted line of the
  diff (the same text may still stand elsewhere), marked as a deleted line, and struck through in
  Markdown. A deleted line never stands in the code, so the Code view does not list them with the
  explanations whose lines moved; it says how many there are and links to the file's Changes.
  Before this field, a test run that removed a feature, a parameter and a file deleted 19 lines in
  four commits and explained none of them beside the code: the notes only named them in `what`.
- **A file explorer.** People browse code on GitHub, so the page is laid out the same way: the
  files the review covers in a tree (a folder holding one folder on one line, status letters,
  note counts), "Go to file" on `t`, and one view at a time. Folder views list each entry with its
  last change and when. Each file has three views: Code (the file as it stands at the end of the
  review, from `git show <end>:<path>` for a range and the working folder otherwise), Changes (its
  diff in each commit) and Why (`git blame --porcelain`: each block of lines with the commit that
  last changed it and that commit's note). The tree covers the review's files, not the whole
  repository, so the page stays small; the code of up to 40 files is shown, the files asked for
  first, then the explained ones.
- **An explanation sits only where it still holds.** In the Code view a note is placed on the
  lines its own commit wrote, then on older lines, never on lines a later commit rewrote; the
  ones left without a line are listed under the code with a link to their commit.
- **Views without a script.** Every view is drawn in advance and shown by the address's `#anchor`
  (CSS `:target` and `:has()`), so the page works as a mail attachment or with scripts off. The
  view the page opens on is written into its CSS. A small script adds the search, the keys, the
  tag switch and the theme switch.
- **The tag switch** opens with the tags the notes on the page were written with pressed; turning
  a tag off hides the parts no pressed tag names (`data-hide` on the page). It cannot add what
  Claude did not write.
- **The page** is one file with no network: inline CSS, a small built-in highlighter, a theme switch
  (auto, light, dark), "Save as PDF" for the open view and "Everything as PDF" for every commit
  (or every file, for `/inloop:explain`). `--theme light|dark` writes it with a fixed theme, to
  share. A page over 3.8 MB leaves out what it shows twice first (the diffs under Changes, then
  the code beside the Why view), then the code of its longest files, then its oldest commits.
- Narrow screens stack the explanations above their code and turn the tree into a drawer; only
  code scrolls sideways at 390 px. The gutter columns keep one width in every row, so an indent
  is never a gutter wider than the row above.

### Sharing

People share a review in three ways, and each has a command that uses what they already have; a
hosted service would mean storing other people's code, and sending mail through an API key would
mean shipping a key in a plugin.

- **A file** (`/inloop:share [range]`): the page with a fixed light theme and the same review as
  Markdown, in `.inloop/share/`, shown in the file manager (`open -R`, `xdg-open`, `explorer
  /select,`). It is a single offline file, so it travels as a mail attachment and prints to PDF.
- **A pull request comment** (`/inloop:share pr [n]`): the notes of the pull request's commits as
  Markdown (`review/markdown.mts`), under 60,000 characters (GitHub takes 65,536): line by line
  goes first, then terms, then "what", then the oldest commits, and the text says what was left
  out. Note text keeps its Markdown, but HTML in it shows as text and `@name` gets an invisible
  joiner so nobody is notified. The tags leave out what the page would hide.
  - A plain run writes the comment to `.inloop/share/pr-<n>.md`, with the pull request's head in
    `pr-<n>.json`, and only reads from GitHub. `--yes` posts that file's text only when the head
    is unchanged and the person accepts it in Claude Code's dialog (an MCP elicitation with no
    fields, naming the pull request, the file and whether it adds or replaces a comment). A
    command no longer tells inloop who typed it, so the dialog is the check: Claude cannot answer
    it, and under `claude -p` nobody can, so nothing is posted.
  - The comment starts with `<!-- inloop -->`. inloop's earlier comment is the one by the same
    login that starts with it (`gh api ... --jq`), and is replaced (PATCH) rather than joined by
    another; `gh pr comment --edit-last` would edit whatever the person wrote last.
  - The repository comes from the pull request's URL, never from `{owner}/{repo}`, which a fork
    with an upstream remote can resolve differently. The body goes as a JSON file (`--input`), so
    gh never reads it as a number or a boolean.
- **A link** (December): a secret gist, previewed first in the same way.

`/inloop:review pr [n]` fetches `refs/pull/<n>/head` into `refs/inloop/pr-<n>` (from the remote
that is the pull request's repository, else from its address) and reviews the pull request's
commits with the files as they stand at that reference. `gh` and `git` run with
`GIT_TERMINAL_PROMPT=0` and `GH_PROMPT_DISABLED=1`, which `.mcp.json` sets in the server's
environment and the programs inherit, so a missing login fails with a message instead of waiting
for a password.

### What the person sees while Claude works

- A note is the note tool's own call in the transcript, which Claude Code shows as it shows any
  MCP tool's call: a collapsed row, "Called plugin:inloop:inloop", that ctrl+o opens to the note's
  fields and inloop's answer ("note 1 saved", or what to reword). The permission question before
  the first note shows the whole note. The 0.1 cards, which drew the note's `tldr` first and
  stayed open, needed a mod. Claude Code's own row for each edit still sits right under the note,
  and the review page is where the notes are read in full.
- At the end of a turn that changed something, the `Stop` hook returns one line as a
  `systemMessage`, which Claude Code shows as "Stop says: inloop: 1 note, 1 edit. /inloop:review
  shows them."
- A command's answer comes back as `{"continue": false, "stopReason": ...}` from the
  `UserPromptExpansion` hook, which Claude Code shows as "Operation stopped by hook: ..." and which
  starts no model turn. `/inloop:share` asks where the review goes in Claude Code's dialog (an
  MCP elicitation with one choice); a dismissed dialog lists the commands instead.

### ADHD-friendly notes

`/inloop:adhd on` (or the plugin's `adhd` setting, or `--project`) adds a writing block to the
note tool's description: the point first in `tldr`, one idea per sentence, short "- " lines, bold for the
words a skimming reader must not miss, the same order every time, every term, symbol, formula and
parameter explained the first time with an example from the code, no em-dashes. It sets the form;
the tags still set what is explained. Terms stay as developers say them: the form asks for a term
to be explained, never translated.

### Tags and terms

A note costs what Claude writes into it, so what it holds is chosen by purpose, not by a reader's
seniority. Each tag names parts of a note (`server/parts.mts`); every note keeps its title, files,
`tldr`, `what` and `why`:

| Tag | Adds | For |
|---|---|---|
| `summary` | nothing more | the point: what happened and why |
| `review` (default) | `lines` a reviewer stops at, `removed`, `symbols`, `alternatives`, `impact`, `risks` | accepting a change |
| `learn` | `lines`, `removed`, `symbols`, `uses`, `parameters`, `terms` | learning the code |
| `decisions` | `alternatives`, `impact`, `risks` | design review |
| `architecture` | `impact`, `risks` | the system view |
| `onboarding` | `learn`'s parts and `impact`, and the guide in the recap | someone new to the codebase |
| `all` | every part | the most detail, the most cost |

Tags combine (`review,learn`), and their names are English in every language, like commands. The
note tool's description holds only the rules of the chosen parts, and the note and recap tools
describe those parts in full. The others keep one line ("Only when an inloop skill asks") and their item fields
without descriptions, so Claude neither writes them nor reads their long descriptions with every
request, while `/inloop:annotate` and `/inloop:onboard` can still fill them. The item fields stay
because `cleanNote` and `cleanRecap` keep only the items with the keys they read: a skill left to
guess could write `{question, answer}` for `{q, a}`, and the guide would lose its questions. A change of tags
changes the tools, which rebuilds the prompt cache once. With the server's instructions and the
tools together, inloop adds about 3,100 tokens per request with `summary`, 3,800 with `review` and
4,600 with `all` (Claude Code's own estimate in `/context`, 2.1.339), read from the cache after the
first request. Version 0.1.1 came to the same 3,800 with `review`, estimated the same way.

The page and its Markdown show the tags the notes were written with and, for parts a skill wrote
beyond them, the tags that name those parts (`tagsShowing`), so nothing the notes hold is left out:
after `/inloop:onboard` in a `review` session, which writes `terms`, they show `review, learn`.

The levels of earlier versions map onto tags: `full` and `deep` to `all`, `guided` and `standard`
to `review,learn`, `essentials` and `brief` to `review`, `design` to `decisions`, `big-picture` to
`architecture`. `design` became `decisions` because "design" reads as UI and UX design.

A first measurement (`bench/`, one run per task) found that the tags cut what Claude writes into
the notes: about 300 tokens per change with `summary`, 400 to 550 with `review`, 600 to 1,300 with
`all`. The total cost of a task varies more from run to run than the notes cost, so the totals
need repeated runs. Those runs used tools without the item fields of the parts left out, about 340
tokens smaller per request with `summary` and 200 with `review`.

A note is written the way a developer who speaks its language explains code to a colleague: that
language's sentences, with every technical word in the form developers use, which is usually
English. The first Turkish demo turned `random_state` into a word-for-word "shuffling seed"; after
a rule about terms, the second still wrote "rastgele ve tekrarlanabilir bölme" ("random and
repeatable division") for `train_test_split`, because Claude read "term" as a name and paraphrased
the verbs and properties around it. So:

- The rule covers every word with a technical meaning, in every field: what things are (seed,
  split), what code does (shuffle, fit) and how it behaves (reproducible, deterministic). The
  field descriptions no longer ask for "plain words", which invited paraphrase; a term's meaning
  goes in `terms`.
- For Turkish, German and Dutch the note tool's description carries examples of the form
  developers use next to the translation they do not (`server/jargon.mts`).
- The same file lists word-for-word translations developers do not use. A note whose prose holds
  one is sent back once: the note tool answers that it is not saved yet and names each word with
  the term to use. The next try for the same files is saved whatever it says (with the words in
  its `problems`), and at most three notes are sent back in one turn, so it never loops. Code
  spans, line quotes and the glossary are not checked, and stems with an everyday meaning too
  (Turkish "karıştır") say which meaning is meant. Claude Code shows the answer under the note
  tool's call.

On the page the tags are chosen in a dialog (`<dialog>`, a sheet from the bottom on a phone):
each tag with one line on what it adds, the tags the notes were written with marked and pressed.
`all` stands alone; any other tag turns it off. Esc, a click outside and the close button shut it
and give focus back to its button.

### Reasons, and what happened after

A comment on a deleted line once read "the function is deleted, nothing replaces it", which the
red line already says. The `removed` field now asks for the cause for that line: what made it
unnecessary, wrong or replaceable, who still used it, and the evidence, with a bad and a good
example in the field's description. The next run's comments named the cause ("n_estimators' counterpart
is max_iter, and early stopping sets it; learning_rate=0.1 is HGB's default").

A note is written before its change, so it cannot hold what the change turned out to do. The
recap's `outcomes` carry that, each by the number inloop gave its note in the session ("note 3
saved"), and the page shows them under the note and, with the note's point and reason, above the
diff in the file's Changes tab.

### Onboarding

`/inloop:onboard [folder]` is a skill, not a command: inloop's commands are answered by a hook
that ends the prompt without a model turn, and a tour needs one. The skill has Claude read in a set order (docs, build
and CI files, structure, entry points, flows, tests, history), change nothing, and write at most
20 reconstructed notes: the project as a whole, each main flow traced from its entry point to its
end, then the modules a newcomer must know. Its recap is a guide: `reading_order` as the learning
path, `setup` with commands found in the repository, `conventions`, `questions` with answers,
`first_tasks`, and in `check_by_hand` what to ask the team. `/inloop:explain` shows the guide on its
overview and every term in a glossary view. `/inloop:tags onboarding --project` sets the project's
tags to `onboarding`, so later changes are explained the same way.

### Explaining code that already exists

`/inloop:annotate <target>` is a skill for code Claude did not just write: older code, a project
someone else built, a commit range, or edits the page lists without a note. Claude reads the code
and writes notes through the same `note` tool with `"source": "reconstructed"`, then a recap, and
changes no file.

- A reconstructed note never pairs with an edit: it explains code, it is not the reason for the
  next change.
- For code Claude did not write, the reason is usually an inference. The skill allows
  `basis: verified` only when a commit message, a comment, a document or a test states the reason,
  and asks Claude to name that source; otherwise the note says the reason is likely.
- The skill runs only when the person calls it (`disable-model-invocation: true`), so a plain
  question about the code does not fill the log.
- It writes in the language the note tool's description names. With inloop off there is no note
  tool, and the skill says to turn inloop on.

## Checks for 0.2 on Claude Code 2.1.337 to 2.1.339 (December 2026)

A throwaway MCP server that logged every message, then inloop itself, with `claude -p
--plugin-dir` and an interactive session driven in a terminal, in a scratch git repository:

| Check | Result |
|---|---|
| An `mcp_tool` hook calling a tool its server does not list | Works; the tool's text is read like a command hook's output |
| Substitutions in a hook's input | `${session_id}`, `${prompt_id}`, `${tool_use_id}`, `${agent_id}` (empty for the main conversation), `${tool_name}`, `${tool_input.file_path}`, `${tool_input.notebook_path}`, `${command_name}` (without the slash, as `inloop:status`), `${command_args}`. A field an event does not have comes as an empty string or as the literal text, so the server treats both as missing |
| Substitutions in `.mcp.json` | `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}` and `${user_config.*}` are filled in; any other `${...}` stopped the server from starting, with every hook then saying it was not connected |
| A tool call's id | In `_meta["claudecode/toolUseId"]` of `tools/call`, the same id the hooks get |
| `notifications/tools/list_changed` | Claude Code reads the tools again, and the next request in the session has the new description |
| Size limits | The server's instructions and a tool's description are cut at about 4,096 characters; a field's description is not |
| `UserPromptExpansion` answered with `continue: false` | Shown as "Operation stopped by hook: <stopReason>"; no model turn, no cost, in `-p` too |
| `elicitation/create` while that hook waits | Claude Code shows "<server> requests your input" with the question; a choice field (`enum` with `enumNames`) gives the value picked; Esc gives `cancel`; under `-p` the answer is `cancel` |
| The note tool's permission | Asked in the default mode, even with `readOnlyHint`; auto mode and `--allowedTools` allow it |
| The `Stop` hook's `systemMessage` | Shown as "Stop says: inloop: 1 note, 1 edit. /inloop:review shows them." |
| The end of a session | Claude Code sends the server SIGINT; the server finishes its last write first |
| A whole run in `-p` (Haiku 5.5) | Note, edit paired with it, commit with its edit and note, recap, the line at the end: all recorded |
| Interactive, default mode (Haiku 5.5) | Without the line beside the prompt, two runs of two edited without a note; with it, the note came first |

## Checks for 0.1 on Claude Code 2.1.310 (29 Oct 2026)

A throwaway mod and `claude -p --plugin-dir` runs in a scratch git repository showed:

| Check | Result |
|---|---|
| `$.tool.register` in `session.start`; Claude calls the tool when the instructions ask | Yes. One note covered two edits in one run |
| A `tool.call` hook that answers the note itself | No permission prompt, even in `-p` |
| `prompt.compose` section | Reaches the main conversation and subagents: a general-purpose subagent called `note` before its own edit |
| Fields of an edit's `tool.call` event | Edit: `file_path`, `old_string`, `new_string`, `replace_all`, `tool`, `tool_use_id`. Write: `file_path`, `content`, `tool`, `tool_use_id`. `agentId` is set for a subagent's call and absent for the main conversation. Paths are absolute |
| Reading the file before a Write that creates it | Empty, as expected |
| `register(on, options)` | `options` holds the `userConfig` values with defaults filled in |
| Type declarations | Written into `.claude-plugin/types/` only in interactive sessions. The reference copy is `mods/types/claude-code.d.ts` in the anthropics/claude-code repository |

`claude -p "/inloop:explain shapes.py"` (the skill's name before it became `/inloop:annotate`) in a scratch repository set to Turkish wrote three Turkish notes
marked `reconstructed`, each reason worded as an inference with the missing evidence named, callers
with line numbers, and a recap; no file changed.

`claude -p` runs inloop's commands (checked with `/inloop open all`, since replaced by `/inloop:review`): the reply comes in the project's language, and as
the session is not interactive no browser is started.

Not covered by `-p`, so tested with `claude plugin test` and by hand: the live card, the pane, the
line under an answer, and the `/inloop` command's output in the terminal. These describe the mod
of 0.1, which 0.2 replaced.

## Limits that shape the code

| Limit | Value |
|---|---|
| A hook's time (`hooks.json`) | 30 s around prompts and edits, 60 s at the end of a turn, 600 s for a command (a pull request can take a while) |
| A tool's description, the server's instructions | About 4,096 characters, cut beyond |
| A program's output | 64 MiB |
| `git` | 15 s a call; 120 s for `git fetch` of a pull request |
| `gh` | 60 s a call |
| A file read for a diff | 1 MB; a larger one is logged without a diff |
| A log part | 3.5 MB, then a new part |
| A page | 3.8 MB, past which it leaves out what it shows twice, then the code of its longest files |
