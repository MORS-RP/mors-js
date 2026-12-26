import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { checkTrace } from './check-trace.mjs'
import { init, loadPreset } from '../dist/index.js'
const paths = new Map([
  ['engine', '../dist/'],
  ['logic', new URL('.', import.meta.resolve('@mors-rp/logic')).href],
])
const server = createServer(async (req, res) => {
  if (req.url === '/') {
    res.setHeader('content-type', 'text/html')
    return res.end(
      '<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"@mors-rp/logic":"/logic/index.js"}}</script>',
    )
  }
  const m = /^\/(engine|logic)\/((?:pkg\/)?[a-zA-Z0-9_-]+\.(js|wasm))$/.exec(req.url)
  if (m)
    try {
      const contents = await readFile(new URL(paths.get(m[1]) + m[2], import.meta.url))
      res.setHeader('content-type', m[3] === 'js' ? 'text/javascript' : 'application/wasm')
      return res.end(contents)
    } catch {}
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const page = await browser.newPage()
  page.on('pageerror', (err) => console.error(err))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const preset = JSON.parse(await readFile('vendor/mors/tests/preset/presets/lock.json'))
  const result = await page.evaluate(async (json) => {
    const { init, assemble, loadPreset, commit, stateStep } = await import('/engine/index.js')
    await init()
    const { preset } = loadPreset(json)
    const turn = await assemble({
      preset,
      seed: '0xffffffffffffffff',
      trace: { key: crypto.getRandomValues(new Uint8Array(32)) },
    })
    const done = await commit(turn, { text: 'Hello. [LEVEL 5]' })
    const chat = {
      preset: json,
      history: [{ id: 'a', role: 'assistant', content: done.stored, commit: done.commit }],
    }
    const locked = await stateStep(chat, { kind: 'manual', ops: [{ op: 'lock', var: 'chat.level' }] })
    const saved = await stateStep(locked.chat, { kind: 'export' })
    const restored = await stateStep(chat, { kind: 'import', document: saved.export })
    if (
      restored.state.locked?.[0] !== 'chat.level' ||
      restored.state.chat.level !== 5 ||
      restored.event.result !== 'log'
    )
      throw Error('State round trip')
    preset.free()
    return {
      state: done.stateAfter,
      stored: done.stored,
      trace: done.trace,
      assembly: turn.trace,
      diagnostics: done.diagnostics,
    }
  }, preset)
  await init()
  const loaded = loadPreset(preset).preset
  checkTrace(result.assembly, { preset: loaded })
  checkTrace(result.trace, { preset: loaded })
  assert.equal(result.stored, 'Hello.')
  assert.equal(result.state.chat.level, 5)
  assert.deepEqual(result.diagnostics, [])
  assert(!JSON.stringify(result.trace).includes('Hello.'))
  loaded.free()
  console.log('Chromium', browser.version(), 'WASM, module worker, state and HMAC traces passed')
} finally {
  await browser?.close()
  server.close()
}
