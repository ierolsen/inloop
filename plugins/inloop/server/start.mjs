// Starts inloop's MCP server (main.mts). Node.js runs its TypeScript as it is, by stripping the
// types, from version 22.18 on. On an older Node.js this file answers instead: inloop records
// nothing, and its commands say which Node.js it needs.

import { createInterface } from 'node:readline'

const NEEDS = 'inloop needs Node.js 22.18 or later to run, and this computer has ' + process.version + '. Install a newer Node.js (https://nodejs.org), then restart Claude Code.'

if (process.features && process.features.typescript) {
  await import('./main.mts')
} else {
  process.stderr.write(NEEDS + '\n')
  const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  createInterface({ input: process.stdin }).on('line', (raw) => {
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    if (!m || m.id === undefined || m.id === null || typeof m.method !== 'string') return
    const p = m.params || {}
    if (m.method === 'initialize') {
      send({ id: m.id, result: { protocolVersion: p.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'inloop', version: '0.2.0' }, instructions: 'inloop is not running: ' + NEEDS } })
    } else if (m.method === 'tools/list') {
      send({ id: m.id, result: { tools: [] } })
    } else if (m.method === 'ping') {
      send({ id: m.id, result: {} })
    } else if (m.method === 'tools/call') {
      // the hooks get an empty answer; a command gets the message
      const said = p.name === 'command' ? JSON.stringify({ continue: false, stopReason: NEEDS }) : '{}'
      send({ id: m.id, result: { content: [{ type: 'text', text: said }] } })
    } else {
      send({ id: m.id, error: { code: -32601, message: 'Method not found: ' + m.method } })
    }
  })
}
