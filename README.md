# inloop

Stay in the loop with the code your agent writes.

inloop is a Claude Code plugin. Before each change, Claude explains it in a short, structured
note: the point in one line, what the change does, why, why each new class or function exists,
what it brings in from other files or libraries, and the parameters that matter. Each note sits
in the transcript right before its change, and afterwards you read them in your browser, browsing
the code like a repository with every explanation next to the line it explains. In your language, holding only
what you need it for, and in an ADHD-friendly form if you want.

![The review: a file's code with its explanations beside it, the project's files on the side](docs/review.png)

## What you get

- **Notes while Claude works.** Before each change, Claude calls inloop's note tool. Claude Code
  shows the call as a collapsed row, "Called plugin:inloop:inloop", right above the edit it
  explains, and ctrl+o opens it. When a turn ends, one line counts its notes and edits, and the
  edits that had none.
- **A review you browse like a repository.** `/inloop:review` opens a page in your browser: the
  files of this session's work in a tree, as on GitHub. Each file has three tabs: **Code**, the
  file as it stands with numbered explanations beside the lines they are about; **Changes**, its
  diff in each commit; and **Why**, every block of lines with the commit that last changed it and
  the note that explains that commit. Each commit has its own page too, with its reason first.
- **Line by line.** Comments on the lines a reader would stop at, the class and function cards at
  the line that defines them, and what was imported from elsewhere at the import, with links
  between files. Deleted lines get a comment too: the reason each one goes, not just that it does.
- **What happened after.** A note is written before its change, so what Claude learns afterwards
  (a test result, a measurement) comes back as the note's outcome. A file's Changes tab shows,
  above each diff, the point of the change, its reason and its outcome.
- **Any commits, any time.** `/inloop:review main..` for a branch, `/inloop:review HEAD~10..` for
  the last ten commits, `/inloop:review a1b2c3d` for one.
- **The code as it stands.** `/inloop:explain src/app.py` opens the same page on one file or
  folder, with every explanation inloop has for it.
- **Pull requests.** `/inloop:review pr 12` fetches a pull request and opens it the same way.
  `/inloop:share pr` writes a comment for your pull request, commit by commit, and shows it to you
  first; `/inloop:share pr --yes` asks you to confirm, then posts it, or updates inloop's earlier
  comment instead of adding another.
- **Share it.** `/inloop:share` asks where the review goes: a new e-mail with the page attached,
  the page selected in your file manager to paste or drag into Slack, Teams or a chat, a comment
  on the pull request, or the files in `.inloop/share/`. The page opens in any browser, offline,
  and prints to PDF. inloop never sends it: you add who it goes to and send it, or paste it
  yourself.
- **Code you did not watch being written.** `/inloop:annotate` asks Claude to explain existing
  code, a folder, or a range of commits after the fact, in the same format, marked as explained
  afterwards.
- **Onboarding onto a codebase.** New on a team? `/inloop:onboard` has Claude read the project and
  walk you through it, without changing it: what it does, its parts, each main flow from its entry
  point to its end, then a guide with the files to read in order, how to run and test it, its
  conventions, questions to check yourself, and first tasks. `/inloop:tags onboarding --project`
  keeps explaining every later change for a newcomer.
- **Tags decide what the notes hold, and what they cost.** `summary` (the point, what and why)
  costs least; `review` (default: what a reviewer needs) adds why new code exists, why lines were
  deleted, risks and rejected options; `learn` explains line by line with the terms and
  parameters; `decisions` the trade-offs; `architecture` the system-level consequences;
  `onboarding` is `learn` plus where the code sits; `all` is everything. Tags combine
  (`/inloop:tags review,learn`), and Claude is asked for only the fields they name. On the page, a
  dialog turns tags off to hide parts.
- **Technical words stay technical.** A note in Turkish says "satırları shuffle edip split eder"
  and "random_state ile reproducible", as Turkish developers do, never a word-for-word translation,
  and explains the terms in a glossary. A note that slips is sent back once to be reworded.
- **In your language.** Notes are written in the language you choose, whatever language you chat
  in. inloop's own labels are in English, Turkish, German and Dutch.
- **ADHD-friendly, on request.** `/inloop:adhd on`: the point first, short lines, bold key words,
  and every term, symbol and parameter explained with an example from the code.

## Install

You need **Node.js 22.18 or later** on your `PATH` (`node --version`): Claude Code starts inloop's
server with `node`. inloop is built and tested with Claude Code 2.1.339.

In Claude Code:

```
/plugin install inloop --marketplace ierolsen/inloop
```

Or from a shell:

```bash
claude plugin marketplace add ierolsen/inloop
claude plugin install inloop@inloop
```

To try it in one session without installing, clone this repository and run
`claude --plugin-dir path/to/inloop/plugins/inloop`.

The first time Claude writes a note, Claude Code asks whether inloop's note tool may run, as it
does for any MCP tool. To stop the question, allow inloop's two tools in `~/.claude/settings.json`
(or a project's `.claude/settings.json`):

```json
{
  "permissions": {
    "allow": ["mcp__plugin_inloop_inloop__note", "mcp__plugin_inloop_inloop__recap"]
  }
}
```

## Commands

| Command | What it does |
|---|---|
| `/inloop:review` | The review of this session: its commits, then what is not committed yet |
| `/inloop:review <range>` | Any commits: `main..`, `HEAD~5..`, `a1b2c3d`; `all` for every commit inloop recorded |
| `/inloop:review pr [n]` | A pull request, fetched from GitHub with `gh` (the current branch's without a number) |
| `/inloop:explain [path]` | The code as it stands, opened on a file or folder, with every explanation inloop has |
| `/inloop:share [range]` | Asks where the review goes: e-mail, Slack or Teams, a pull request, or a file |
| `/inloop:share mail [range]` | A new e-mail in your mail app with the page attached (on a Mac) |
| `/inloop:share copy [range]` | The page selected in your file manager, to paste or drag into Slack, Teams or a chat |
| `/inloop:share file [range]` | The page and its Markdown in `.inloop/share/` |
| `/inloop:share pr [n]` | A preview of a comment for the pull request; add `--yes` to post it once you confirm |
| `/inloop:review ... --theme light` | The page with a fixed theme, to share or print (`dark` also works) |
| `/inloop:annotate <target>` | Claude explains existing code: a file, a folder, a function, a commit range |
| `/inloop:onboard [folder]` | Claude walks a newcomer through the codebase, with a guide to it |
| `/inloop:lang <language>` | The language of the notes, for all your projects (`--project` for this one) |
| `/inloop:tags <tag,...>` | What the notes hold: `summary`, `review`, `learn`, `decisions`, `architecture`, `onboarding`, `all` |
| `/inloop:adhd on` | The ADHD-friendly form; `off` to go back |
| `/inloop:on`, `/inloop:off` | Ask Claude for notes in this session, or stop |
| `/inloop:status` | What was recorded, and which settings are in effect |
| `/inloop:help` | Every command |

The language, the tags and the ADHD form are also the plugin's settings, which Claude Code asks
for when you install inloop and shows in `/config`. A project's own choice comes first, then yours
across projects (the commands above), then the plugin setting. Tag names
are English in every language; the level names of earlier versions (`full`, `standard` and the
like) still work as tags.

On the page, `t` jumps to "Go to file", the tag dialog hides parts, the glossary lists every
term the notes explain, and "Everything as PDF" prints every commit (or, for `/inloop:explain`,
every file) in one go.

## How it works

inloop is a plugin of standard parts, with no mod. Its MCP server, a small Node.js program in
`plugins/inloop/server/`, gives Claude two tools, `note` and `recap`, and keeps the record. Its
hooks call that server when you send a prompt, around each edit, after each shell command and when
a turn ends, so it records every edit Claude makes with its diff, sees which commits took which
edits, and finds files changed outside the edit tools. Its commands run in the same server without
a model turn. The review is built from that record and from git.

Everything stays in your project's `.inloop/` folder, which keeps itself out of git. A session
that changes nothing writes nothing. The plugin's own README,
[plugins/inloop/README.md](plugins/inloop/README.md), lists every file inloop writes, every
program it runs, and what each hook does.

## Privacy

inloop's own code makes no network requests and no model calls. The pull request commands run
your own tools: `/inloop:review pr` and `/inloop:share pr` read the pull request with `gh` and
`git fetch`, and only `/inloop:share pr --yes`, after you accept it in a Claude Code dialog, posts
anything, as you, with your own `gh` login. The notes are written by Claude in your session, so
they cost output tokens; `/inloop:tags summary` or `/inloop:off` keep that down, and
[bench/](bench/) measures by how much. Secrets are redacted before anything is written, and files
that usually hold secrets, such as `.env` files and keys, are recorded by name only. The review
page is a single file that loads nothing from the internet; it holds the code of the files it
covers, so share it only with people who may see that code. See [docs/privacy.md](docs/privacy.md).

## Limits

- Claude Code only, with Node.js 22.18 or later. Without Node.js, Claude Code cannot start inloop's
  server, and inloop's hooks say that it is not connected. With an older Node.js, the server says
  what it needs and inloop stays off.
- Notes depend on Claude following inloop's instructions. Edits made without a note are marked as
  such, and files changed by shell commands are caught through git.
- A review shows up to 30 commits and counts the rest. A page shows the code of up to 40 files,
  of up to 2,000 lines each. A page over 3.8 MB leaves out what it shows twice first, then the
  code of its longest files, and says so.

## Development

See [CLAUDE.md](CLAUDE.md) for the rules and [docs/design.md](docs/design.md) for the design and the
checks behind it. Adding a language is one file: [docs/i18n.md](docs/i18n.md).

```bash
node --test 'tests/*.test.mts'                     # tests, with Node.js 22.18 or later
claude plugin validate --strict plugins/inloop     # the plugin, as Claude Code reads it
claude plugin validate --strict .                  # the marketplace
```

## License

MIT
