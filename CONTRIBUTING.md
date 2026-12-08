# Contributing

Thank you for helping. A few things make a change easy to take in.

- **Open an issue first** for anything larger than a fix, so we can agree on the shape before you
  spend time on it.
- **Run the checks.** A change is ready when these pass:

  ```bash
  node --test 'tests/*.test.mts'
  claude plugin validate --strict plugins/inloop
  claude plugin validate --strict --profile directory plugins/inloop
  claude plugin validate --strict .
  ```

  The tests need Node.js 22.18 or later.

- **Follow the server's rules** in [CLAUDE.md](CLAUDE.md): every file and program access lives in
  `server/host.mts`, every other module is plain code that takes values and returns values, and a
  hook never blocks or changes a tool call.
- **Keep inloop private.** No network requests and no model calls of its own; the pull request
  commands use the person's own `gh` and `git`, and post only with `--yes` after a preview and the
  person's yes. See [docs/privacy.md](docs/privacy.md).
- **Write in English**, without em-dashes. Commit messages follow Conventional Commits:
  `feat(scope): ...`, `fix(scope): ...`, `docs: ...`, with the reason first in the body.
- **Adding a language** is one file; see [docs/i18n.md](docs/i18n.md).
