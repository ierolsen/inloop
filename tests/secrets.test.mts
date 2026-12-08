// Secrets through the engine: what Claude writes is redacted before inloop records it, and files
// that usually hold secrets are recorded by name only (world.mts holds the project in memory).
import { test } from 'node:test'
import { expect } from './expect.mts'
import { started, ROOT, LOG } from './world.mts'

const edits = (w: { records: () => any[] }) => w.records().filter((r) => r.kind === 'edit')

test('secrets never reach the log: tokens are redacted and a .env file is logged by path only', async () => {
  const w = await started()
  const key = 'sk-ant-' + 'k'.repeat(32)
  await w.prompt('t1')
  await w.note({ title: 'Config', files: ['config.py', '.env'], what: 'Reads ' + key, why: 'The client needs a key.' })
  await w.write(ROOT + '/config.py', 'API_KEY = "' + key + '"\nTIMEOUT = 30\n')
  await w.write(ROOT + '/.env', 'TOKEN=' + key + '\n')
  expect(w.files.get(LOG)).not.toContain(key)
  const [config, env] = edits(w)
  expect(config.diff).toContain('+API_KEY = "[redacted]"')
  expect(config.diff).toContain('+TIMEOUT = 30')
  expect(config.redactions).toBe(1)
  expect(env).toMatchObject({ path: '.env', skipped: 'sensitive', diff: null, status: 'ok' })
  expect(w.records().find((r) => r.kind === 'note').note.what).toBe('Reads [redacted]')
  // the files themselves are written as Claude asked
  expect(w.files.get(ROOT + '/.env')).toBe('TOKEN=' + key + '\n')
})

test('a recap is redacted like a note', async () => {
  const w = await started()
  const key = 'ghp_' + 'a'.repeat(36)
  await w.prompt('t1')
  await w.recap({ overview: 'Wired the token ' + key + ' into the client.', reading_order: [] })
  expect(w.files.get(LOG)).not.toContain(key)
  expect(w.records().find((r) => r.kind === 'recap').recap.overview).toBe('Wired the token [redacted] into the client.')
})
