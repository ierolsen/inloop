# Security

inloop runs on your computer as Claude Code's plugin: a small MCP server that Claude Code starts
with Node.js. It writes only to `.inloop/` in your project and to the plugin's data folder, makes
no network requests of its own, and posts only when you type `/inloop:share pr --yes` and accept
it in Claude Code's dialog (a comment on your pull request, through your own `gh` login). [docs/privacy.md](docs/privacy.md)
says what it records, what it runs and what it redacts.

## Reporting a vulnerability

Please report a security issue privately: on GitHub, open the repository's Security tab and
choose "Report a vulnerability". Please do not open a public issue for it. Reports are answered
as soon as possible, and a fix comes as a new version, noted in the changelog.

Only the latest version gets security fixes.
