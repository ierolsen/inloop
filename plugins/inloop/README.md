# inloop

Stay in the loop with the code your agent writes. Before each change, Claude explains it in a
short, structured note: the point in one line, what the change does, why, why each new class or
function exists, and the parameters that matter. Each note sits in the transcript right before its
change, and afterwards you read them on a review page that browses the code like a repository,
with every explanation next to the line it explains, in the language you choose.

The full guide, a screenshot and what inloop costs are in the repository:
https://github.com/ierolsen/inloop

## Install

In Claude Code:

```
/plugin install inloop --marketplace ierolsen/inloop
```

inloop needs **Node.js 22.18 or later** on your `PATH` (`node --version`): Claude Code starts
inloop's server with `node`. It is built and tested with Claude Code 2.1.339, in the terminal on
macOS.

The first time Claude writes a note, Claude Code asks whether inloop's note tool may run, as it
does for any MCP tool. To stop the question, allow inloop's two tools in your settings
(`~/.claude/settings.json` for every project, or `.claude/settings.json` for one):

```json
{
  "permissions": {
    "allow": ["mcp__plugin_inloop_inloop__note", "mcp__plugin_inloop_inloop__recap"]
  }
}
```

Both tools only save what Claude passes them to inloop's log; they change no file of yours.

## Examples

1. **Follow a change while Claude makes it.** Ask Claude, for example: "Add an
   `income_per_room` feature to `housing/features.py`, with a test." Before each edit, Claude calls
   inloop's note tool with what the change does, why, and why the new function exists. Claude Code
   shows the call as a collapsed row, "Called plugin:inloop:inloop"; ctrl+o opens it. When the turn
   ends, one line counts the notes and edits. `/inloop:review` then opens the work in your browser,
   each explanation beside the line it explains.
2. **Review a pull request.** `/inloop:review pr 12` fetches pull request 12 and opens it commit by
   commit. `/inloop:share pr 12` shows the comment it would post; `/inloop:share pr 12 --yes` asks
   you to confirm, then posts it through your own `gh` login.
3. **Learn a codebase you just joined.** `/inloop:onboard` has Claude read the project without
   changing it and write a tour: the main flows, the files to read in order, setup, conventions,
   questions to check your understanding and first tasks. `/inloop:explain` opens it.
4. **Understand code you did not watch being written.** `/inloop:annotate housing/model.py`
   explains an existing file; `/inloop:explain housing/model.py` shows the explanations beside
   the code.

## Commands

| Command | What it does |
|---|---|
| `/inloop:status` | What inloop does now, each setting with the command that changes it |
| `/inloop:review [range]` | The work of this session, or of any commits, in your browser |
| `/inloop:explain [path]` | The code as it stands, with every explanation inloop has |
| `/inloop:share` | Asks where a review goes: e-mail, Slack or Teams, a pull request, or a file |
| `/inloop:tags <tag,...>` | What the notes hold: `summary`, `review` (the default), `learn`, `decisions`, `architecture`, `onboarding`, `all` |
| `/inloop:lang <language>` | The language of the notes and pages |
| `/inloop:adhd on` | Notes in an ADHD-friendly form |
| `/inloop:on`, `/inloop:off` | Ask Claude for notes in this session, or stop |
| `/inloop:help` | Every command |
| `/inloop:annotate <target>` | Claude explains code that already exists |
| `/inloop:onboard [folder]` | Claude walks someone new through the codebase |

The commands from `/inloop:status` to `/inloop:help` run on your computer without a model turn,
so they cost no tokens. `/inloop:annotate` and `/inloop:onboard` are skills: Claude does the work.

## How it is built

inloop is a plugin of three standard parts, with no mod:

- **An MCP server** (`server/`, started by `.mcp.json` as `node server/start.mjs`). It offers
  Claude two tools, `note` and `recap`, and keeps the record.
- **Hooks** (`hooks/hooks.json`), each of type `mcp_tool`: they call inloop's own server, so inloop
  sees each edit, commit and turn.
- **Commands and skills** (`commands/`, `skills/`).

The server reads the plugin's settings (language, tags, ADHD form), which Claude Code asks for at
install and shows in `/config`, from its arguments in `.mcp.json`. It has two more tools, `hook` and `command`, that only the plugin's hooks call; they
are not in Claude's tool list.

## What inloop does on your computer

### What it reads

- What each hook passes it: the session id, the prompt's id, the tool's name, the call's id, the
  subagent's id, and for an edit the path of the file. A hook never passes the text of your
  prompt or of the conversation, and inloop never reads the transcript.
- The files Claude edits, just before and just after each edit, to record the diff. Files that
  usually hold secrets (`.env`, keys, `.npmrc`, `.netrc` and the like) are recorded by name only:
  inloop does not read them.
- What `git` says about the project, and for the pull request commands what `gh` says.
- Its own files: the logs and settings below.

### Files it writes

Only in two places:

- In your project, inside `.inloop/`:
  - `.inloop/.gitignore`, holding `*`, which keeps the folder out of git. inloop writes it before
    anything else there.
  - `.inloop/log/<session>.jsonl`: the record of each session.
  - `.inloop/review/*.html`: the review pages.
  - `.inloop/share/`: what you share (a page and its Markdown, a pull request comment).
  - `.inloop/config.json`: the project's own settings, only when you add `--project` to a setting.
- In the plugin's data folder, which Claude Code gives each plugin: `settings.json`, your settings
  for all projects.

The server refuses any other path, and a link inside `.inloop/` that leads elsewhere. inloop never
writes build, start-up, settings or instruction files. A session that only talks writes nothing.

Notes and diffs are copies of your code changes, so if your code holds personal data such as
names or e-mail addresses, the copies do too. They stay on your computer.

### Programs it runs, and why

| Program | When | Why |
|---|---|---|
| `git` (`rev-parse`, `status`, `diff`, `show`, `log`, `rev-list`, `diff-tree`, `ls-files`, `blame`, `cat-file`, `remote`) | While you work, and for the review pages | To see what changed, in which commit, and which commit wrote each line |
| `git fetch <remote> +refs/pull/<n>/head:refs/inloop/pr-<n>` | `/inloop:review pr` | To review a pull request; it writes only that one reference |
| `gh` (`--version`, `pr view`, `api`) | `/inloop:review pr`, `/inloop:share pr` | To read the pull request and inloop's earlier comment on it; with `--yes`, once you confirm, to post or update that comment |
| `open` (Mac), `xdg-open` (Linux), `explorer.exe` (Windows) | `/inloop:review`, `/inloop:explain`, `/inloop:share` | To show a page in your browser, or a file in your file manager. Not under `claude -p`, where nobody would see it |
| `defaults export com.apple.LaunchServices/com.apple.launchservices.secure -` | `/inloop:share mail`, on a Mac | To read which app you chose for `mailto:` links (Apple Mail when none) |
| `open -b <mail app> <page>` | `/inloop:share mail`, on a Mac | To start a new message in your mail app with the page attached |

Each program is named in the server's code (`server/host.mts`) and started directly, never through
a shell: inloop runs no shell, no script interpreter and no downloader. `git` and `gh` run with
their password prompts turned off.

### What leaves your computer

Nothing, unless you ask for it:

- `/inloop:review pr` and `/inloop:share pr` read a pull request from GitHub through your own
  `gh` and `git` (the hosts `github.com` and `api.github.com`).
- `/inloop:share pr --yes` shows you the pull request and the comment's file in a Claude Code
  dialog, and posts the comment only when you accept it, through your own `gh` login. Under
  `claude -p` nobody can accept, so nothing is posted.
- `/inloop:share mail` and `/inloop:share copy` only hand the page to your mail app or show it in
  your file manager; you choose who gets it and send it.

inloop reads no credentials; `gh` and `git` use their own logins. It calls no model and sends
nothing from the conversation anywhere. Secrets are redacted before anything is written.

### Hooks, and what each one does

Every hook calls inloop's server. None allows, blocks or changes a tool call.

| Hook | On | What inloop does |
|---|---|---|
| `UserPromptSubmit` | each prompt | Starts the turn's count. While inloop is on, it adds one line beside the prompt that asks Claude to call the note tool before each change; it does not read or change the prompt |
| `PreToolUse` | `mcp__plugin_inloop_inloop__note`, `mcp__plugin_inloop_inloop__recap` | Notes which agent (the main one or a subagent) writes the note |
| `PreToolUse` | `Edit`, `Write`, `MultiEdit`, `NotebookEdit` | Reads the file as it is before the edit |
| `PostToolUse` | the same edit tools | Records the edit with its diff, beside the note before it |
| `PostToolUseFailure` | the same edit tools | Records that the edit failed |
| `PostToolUse` | `Bash`, `PowerShell` | Reads `HEAD`, to record the commits the command made |
| `Stop` | the end of each turn | Looks for files changed outside the edit tools, and shows one line: the turn's notes and edits |
| `UserPromptExpansion` | `/inloop:status`, `review`, `explain`, `share`, `tags`, `lang`, `adhd`, `on`, `off`, `help` | Runs the command and shows its answer; the command then ends without a model turn |

## License

MIT
