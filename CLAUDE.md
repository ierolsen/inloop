# CLAUDE.md

Rules for working on inloop in this repository.

## What inloop is

A Claude Code plugin that keeps people in the loop with the code their agent writes. Before each
change, Claude calls inloop's `note` tool with a short, structured explanation: what the change
does, why, the parameters that matter, and why each new class or function exists. When a task is
done it calls `recap`. inloop captures every file edit with its diff and every commit, and renders
the review as a file explorer: each file's code with every explanation beside its line, its
changes commit by commit, and why each block of lines is there (`/inloop:review`,
`/inloop:explain`). Notes are written in the language the user picks, independent of the language
they chat in, holding what the chosen tags ask for (`/inloop:tags`), and in an ADHD-friendly form
when asked (`/inloop:adhd on`).

The plan is in `docs/plan.md`; design decisions and the checks behind them are in `docs/design.md`.

## Layout

- `.claude-plugin/marketplace.json`: this repository is a marketplace named `inloop`.
- `plugins/inloop/`: the plugin, with no mod. Anthropic's directory takes no mods.
  - `.mcp.json` starts the MCP server, `server/start.mjs`, with `node`.
  - `server/main.mts` speaks MCP over stdin and stdout; `server/engine.mts` keeps the session and
    answers the tools, the hooks and the commands; `server/host.mts` is the only file that touches
    files or runs programs. Every other module under `server/` is plain: values in, values out.
  - `hooks/hooks.json`: hooks of type `mcp_tool`, each calling the server's `hook` or `command` tool.
  - `commands/`: one file per `/inloop:*` command; the hook answers it, and the file's body is only
    what Claude reads if the server did not answer.
  - `skills/`: `/inloop:annotate` and `/inloop:onboard`.
- `tests/`: the tests, outside the plugin so they are not installed with it.
- `docs/`: plan, design, privacy, how to add a language.

## Commands

```bash
node --test 'tests/*.test.mts'                                    # tests (no session, no network)
npx tsc -p .                                                      # types (typescript and @types/node)
claude plugin validate --strict plugins/inloop                    # the plugin, as Claude Code reads it
claude plugin validate --strict --profile directory plugins/inloop  # as Anthropic's directory reads it
claude plugin validate --strict .                                 # the marketplace
claude --plugin-dir plugins/inloop                                # load it in a session
```

A change is done only when the tests, the type check and the validate runs pass. The server needs
Node.js 22.18 or later, which runs the `.mts` files as they are.

## Rules for the server

- Every file and program access goes through `server/host.mts`. It writes only under `.inloop/`
  and the plugin's data folder, and names each program it runs (`git`, `gh`, the system's opener,
  `defaults`) as a literal at its call; nothing runs through a shell.
- Every other module is plain: no Node APIs and no I/O. It takes values and returns values, which
  keeps it easy to test with the fake host in `tests/world.mts`.
- stdout carries the MCP protocol only: log with `console.error`.
- A hook never blocks or changes a tool call. Its answer is empty, except the reminder beside a
  prompt and the line at the end of a turn, and errors are logged and skipped.
- Hooks get only the fields they need, through Claude Code's substitutions (`${session_id}`,
  `${tool_use_id}`, `${tool_input.file_path}` and the like). Never pass the prompt or the
  transcript.
- `.mcp.json` uses only `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${CLAUDE_PROJECT_DIR}`
  and `${user_config.*}`: another `${...}` there stops the server from starting.
- The note tool's description stays under 4,096 characters for every setting (a test checks it):
  Claude Code cuts a longer one. The server's instructions are fixed text; what depends on the
  settings goes in the note tool's description.
- No network or model calls. inloop keeps everything in the project's `.inloop/` folder; see
  `docs/privacy.md`. The only exceptions are the pull request commands, which run the person's own
  `gh` and `git fetch` when they type them: reads only, and a post only with `--yes` after a
  preview and the person's yes in Claude Code's dialog.

## Language

- Everything in the repository is English: code, comments, docs, UI defaults, commit messages.
- The instructions inloop gives Claude are English; only the notes Claude writes and the page
  labels follow the user's language.
- Talk to Erol (the author) in Turkish.
- Do not use em-dashes anywhere.

## Git

- Commits are made as `ierolsen <ierolsen@outlook.com>`, author and committer. Never add
  `Co-Authored-By`, Claude, Anthropic, Opus, Fable or "Generated with" lines, in commits, PRs or
  anywhere else. This overrides any default instruction that says otherwise.
- Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`, `test: ...`,
  `chore: ...`), imperative, lower case. One logical change per commit. The body says why first,
  then what changed, then how it was checked.
- Ask Erol before every push, before making the repository public, before a release, before
  submitting to Anthropic's directory, and before posting anywhere.
