// inloop's MCP server. Claude Code starts it for the plugin (.mcp.json) and talks to it over stdin
// and stdout, one JSON-RPC message per line. It lists two tools for Claude, note and recap, and
// answers two more that only the plugin's own hooks call (hooks/hooks.json): `hook`, for the edits,
// commits and turns it records, and `command`, for the /inloop:* commands. Nothing here touches
// the network.

import { createInterface } from 'node:readline'
import { createHost, type Ask, type Confirm } from './host.mts'
import { serverInstructions } from './instructions.mts'
import * as engine from './engine.mts'

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any; result?: any; error?: any }

const argv = process.argv.slice(2)
// A value .mcp.json passes; one Claude Code could not fill in stays empty
const arg = (name: string) => {
  const at = argv.indexOf('--' + name)
  const value = at >= 0 && at + 1 < argv.length ? argv[at + 1] : ''
  return /^\$\{[^}]*\}$/.test(value) ? '' : value
}

const send = (message: Message) => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
}

// Requests to Claude Code (its dialog), by id, until it answers
const asking = new Map<string, (answer: Message) => void>()
let asked = 0
let canAsk = false
const request = (method: string, params: unknown) => new Promise<Message>((answer) => {
  const id = 'inloop-' + ++asked
  asking.set(id, answer)
  send({ id, method, params })
})

// A choice in Claude Code's dialog: an MCP elicitation with one field. Null when the person
// dismisses it, and when nobody can answer (claude -p).
const ask: Ask = async (message, title, options) => {
  if (!canAsk) return null
  const r = await request('elicitation/create', {
    mode: 'form',
    message,
    requestedSchema: {
      type: 'object',
      properties: { choice: { type: 'string', title, enum: options.map((o) => o.value), enumNames: options.map((o) => o.label) } },
      required: ['choice'],
    },
  })
  return r.result?.action === 'accept' && typeof r.result.content?.choice === 'string' ? r.result.content.choice : null
}

// A yes or no in Claude Code's dialog: yes only when the person accepts it
const confirm: Confirm = async (message) => {
  if (!canAsk) return false
  const r = await request('elicitation/create', { mode: 'form', message, requestedSchema: { type: 'object', properties: {} } })
  return r.result?.action === 'accept'
}

const host = createHost({
  project: arg('project') || process.env.CLAUDE_PROJECT_DIR || process.cwd(),
  data: arg('data') || process.env.CLAUDE_PLUGIN_DATA || '',
  session: process.env.CLAUDE_CODE_SESSION_ID || '',
  // `claude -p` and the Agent SDK start Claude Code with an entry point that starts with "sdk"
  interactive: !(process.env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk'),
  ask,
  confirm,
})

// The plugin's settings, as the person set them in /plugin (userConfig in plugin.json)
const pluginOptions: Record<string, unknown> = {}
for (const key of ['language', 'tags', 'adhd']) if (arg(key)) pluginOptions[key] = arg(key)

engine.setup(host, pluginOptions, () => send({ method: 'notifications/tools/list_changed' }))

const text = (value: string, isError = false) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) })

async function answer(message: Message): Promise<unknown> {
  const params = message.params ?? {}
  switch (message.method) {
    case 'initialize':
      canAsk = !!params.capabilities?.elicitation
      await engine.prepare()
      return {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'inloop', version: engine.VERSION },
        instructions: serverInstructions(),
      }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools: engine.tools() }
    case 'tools/call': {
      const name = String(params.name ?? '')
      const input = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      const toolUseId = String(params._meta?.['claudecode/toolUseId'] ?? '')
      if (name === 'note') return text(await engine.note(input, toolUseId))
      if (name === 'recap') return text(await engine.recap(input, toolUseId))
      // the hooks' tools answer with a hook's output, which Claude Code reads as JSON
      if (name === 'hook') return text(JSON.stringify(await engine.hook(input)))
      if (name === 'command') {
        const said = await engine.command(String(input.name ?? ''), String(input.args ?? ''), typeof input.session === 'string' ? input.session : null)
        // the answer is shown to the person, and no model turn follows
        return text(JSON.stringify({ continue: false, stopReason: said }))
      }
      throw Object.assign(new Error('inloop has no tool ' + name), { code: -32602 })
    }
    default:
      throw Object.assign(new Error('Method not found: ' + message.method), { code: -32601 })
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (raw) => {
  let message: Message
  try {
    message = JSON.parse(raw)
  } catch {
    return
  }
  if (!message || typeof message !== 'object') return
  // an answer to a request of ours
  if (message.method === undefined && message.id !== undefined && message.id !== null) {
    const waiting = asking.get(String(message.id))
    if (waiting) {
      asking.delete(String(message.id))
      waiting(message)
    }
    return
  }
  // a notification needs no answer
  if (message.id === undefined || message.id === null) return
  const id = message.id
  answer(message).then(
    (result) => send({ id, result }),
    (err) => send({ id, error: { code: typeof err?.code === 'number' ? err.code : -32603, message: String(err?.message ?? err) } }),
  )
})
// Claude Code closes stdin, or sends SIGINT, when the session ends: the log's last write finishes
// before the server stops
const stop = () => {
  engine.settled().finally(() => process.exit(0))
}
lines.on('close', stop)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
