import { init } from '@mors-rp/logic'

import { stateStep } from '../dist/index.js'
import Ajv from 'ajv/dist/2020.js'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import assert from 'node:assert/strict'
await init()
const dir = 'vendor/mors/tests/state/cases'
const read = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))
const ref = (f) => f.inline ?? read(f.path)
const json = (v) => JSON.parse(JSON.stringify(v))
function equal(g, w, path) {
  if (g === undefined || !same(json(g), w))
    throw Error(path + ' expected ' + JSON.stringify(w) + ' got ' + JSON.stringify(g))
}
export function compareCommit(g, w, key = 'commit') {
  if (w == null || !g) return equal(g, w, key)
  const parts = { template: [], picks: {}, captures: [], agents: [], fallbacks: [], lore: [], seeds: [] }
  for (const [k, empty] of Object.entries(parts)) equal(g[k] ?? empty, w[k] ?? empty, key + '.' + k)
  compare(g.capture_errors ?? [], w.capture_errors ?? [], key + '.capture_errors')
}
function compare(g, w, path = '', key = '') {
  if (key === 'commit') return compareCommit(g === undefined ? {} : g, w, path)
  if (key === 'manual')
    return equal(
      (g ?? []).map((x) => ({ picks: {}, ...x })),
      w.map((x) => ({ picks: {}, ...x })),
      path,
    )
  if (key === 'seeds') return equal(g ?? [], w, path)
  if (w === null && g === undefined) return
  if (Array.isArray(w)) {
    equal(g?.length, w.length, path + '.length')
    return w.forEach((v, i) => compare(g[i], v, path + '.' + i))
  }
  if (w && typeof w === 'object') {
    for (const [k, v] of Object.entries(w)) {
      if (k === 'reading') continue
      if (['state', 'head', 'base'].includes(key))
        equal(g?.[k] ?? (k === 'locked' ? [] : k === 'namespaces' ? {} : undefined), v, path + '.' + k)
      else
        compare(g?.[k] ?? (k === 'active' ? 0 : k === 'greeting' ? false : g?.[k]), v, path + '.' + k, k)
    }
    return
  }
  equal(g, w, path)
}
function diagnostics(g, w) {
  const assignments = new Map()
  function assign(v, seen) {
    for (const [i, d] of g.entries()) {
      if (seen.has(i)) continue
      try {
        compare(d, v)
      } catch {
        continue
      }
      seen.add(i)
      if (!assignments.has(i) || assign(assignments.get(i), seen)) {
        assignments.set(i, v)
        return true
      }
    }
  }
  if (g.length !== w.length || !w.every((x) => assign(x, new Set()))) equal(g, w, 'diagnostics')
}
const docs = (r) => ({
  ...r,
  ...(r.preset && { preset: ref(r.preset) }),
  ...(r.books && { books: r.books.map((b) => ({ ...b, json: ref(b.book) })) }),
  ...(r.document && { document: ref(r.document) }),
})
const schema = JSON.parse(readFileSync('vendor/mors/schemas/state/0.1/schema.json'))
const ajv = new Ajv({ strict: false, validateFormats: false, ownProperties: true }).addSchema(schema)
const valid = (kind, value) => {
  const fn = ajv.getSchema(schema.$id + '#/$defs/' + kind)
  assert(fn(value), kind + ' ' + JSON.stringify(fn.errors))
}
export function checkHistory(chat) {
  const ids = new Set()
  if (chat.start) valid('StartCommit', chat.start)
  for (const m of chat.history ?? []) {
    assert(m.id && !ids.has(m.id), 'missing or repeated message id')
    ids.add(m.id)
    if (m.swipes) assert(m.swipes[m.active ?? 0], 'invalid active swipe')
    for (const swipe of m.swipes ?? [m]) {
      if (swipe.commit != null) valid('Commit', swipe.commit)
      for (const c of swipe.manual ?? []) valid('ManualCommit', c)
    }
  }
}
const rows = readdirSync(dir).filter((x) => x.endsWith('.case.json'))
let passed = 0
for (const f of rows)
  try {
    const { engine, step, expect, format, version, id, description, readings, ...src } = read(f)
    assert.equal(format, 'mors.state.case')
    assert(expect)
    const input = {
      ...docs(src),
      stateLevel: engine.window ? { level: engine.level, window: engine.window } : engine.level,
    }
    checkHistory(input)
    const result = await stateStep(input, docs(step))
    checkHistory(result.chat)
    const path = result.chat.history.map((m) => {
      const swipe = m.swipes?.[m.active ?? 0] ?? m
      return {
        id: m.id,
        active: m.active ?? 0,
        commit: swipe.commit,
        manual: swipe.manual,
        stored: swipe.content,
      }
    })
    const got = { ...result, path, start: result.chat.start }
    for (const [k, w] of Object.entries(expect)) {
      if (k === 'diagnostics') diagnostics(result.diagnostics, w)
      else if (k === 'commit') compareCommit(result.commit, w)
      else compare(got[k], w, k, k)
    }
    passed++
  } catch (e) {
    console.error(f, e.message.slice(0, 1200))
    process.exitCode = 1
  }
console.log('State', passed + '/' + rows.length)
assert.equal(rows.length, 81)
