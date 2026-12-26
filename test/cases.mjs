import { compareCommit, checkHistory } from './state.mjs'
import { checkTrace, checked } from './check-trace.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import assert from 'node:assert/strict'
import { init, compile, Scope, splitmix64 } from '@mors-rp/logic'
import { activate, loadLorebooks, choose, addressed } from '../dist/lore.js'
await init()
const root = 'vendor/mors/tests/'
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const show = (x) => JSON.stringify(x)?.slice(0, 650)
const json = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)))
function equal(field, got, want) {
  if (!same(json(got), want)) throw Error(field + ' expected ' + show(want) + ' got ' + show(got))
}
function record(w, g, mode) {
  if (!g) return false
  return Object.entries(w).every(([k, v]) => {
    if (['reading', 'requires'].includes(k)) return true
    if (k === 'pos') return record(v, g.pos)
    if (k === 'count' && mode === 'read') return v === (g.count ?? 1)
    if (k === 'data') {
      const keys =
        mode === 'logic'
          ? ['limit']
          : ({
              'preset.invalid': ['check'],
              'capture.error': ['capture', 'match', 'op', 'reason', 'binding'],
              'logic.limit': ['limit'],
              'option.invalid_selection': ['reason'],
              'lore.unbound_anchor': ['slot', 'fallback'],
            }[w.code] ?? Object.keys(v))
      return keys.every((x) => !(x in v) || same(v[x], g.data?.[x]))
    }
    if (mode === 'logic' && ['message', 'level'].includes(k)) return true
    if (v === null && g[k] === undefined && !['value', 'reason', 'result', 'fallback'].includes(k))
      return true
    if (k === 'roll' && v)
      return !!g.roll && same(v.needed, g.roll.needed) && Math.abs(v.value - g.roll.value) < 5e-11
    if (['matched_keys', 'woken_by'].includes(k) && Array.isArray(v))
      return same([...new Set(v)].sort(), [...new Set(g[k] ?? [])].sort()) && Array.isArray(g[k])
    return same(v, json(g[k]))
  })
}
function diagnostics(got, want, mode) {
  const taken = new Map()
  function assign(w, visited) {
    for (let i = 0; i < got.length; i++)
      if (!visited.has(i) && record(w, got[i], mode)) {
        visited.add(i)
        if (!taken.has(i) || assign(taken.get(i), visited)) {
          taken.set(i, w)
          return true
        }
      }
  }
  const schema = (d) => d.code === 'preset.invalid' && d.data?.check === 'schema'
  if (
    !want.every((w) => assign(w, new Set())) ||
    got.some((d, i) => !taken.has(i) && !(schema(d) && want.some(schema)))
  )
    throw Error('diagnostics expected ' + show(want) + ' got ' + show(got))
}
function tracePart(g, w, k = 'turn') {
  if (k === 'diagnostics') return diagnostics(g, w)
  if (['snapshot', 'staged', 'state_after', 'options', 'value', 'result'].includes(k))
    return equal(k, g, w)
  if (k === 'commit' && w?.template) return compare({ commit: g }, { commit: w })
  if (Array.isArray(w)) {
    equal(k + ' length', g?.length, w.length)
    return w.forEach((v, i) => tracePart(g[i], v, String(i)))
  }
  if (w && typeof w === 'object')
    return Object.entries(w).forEach(([name, v]) => {
      if (name !== 'reading') tracePart(g?.[name], v, name)
    })
  if (
    w === null &&
    g === undefined &&
    !['reason', 'target', 'R', 'commit', 'stored', 'display'].includes(k)
  )
    return
  equal(k, g, w)
}
function compare(g, w, mode) {
  for (const [k, v] of Object.entries(w)) {
    if (k === 'turn') tracePart(g.turn, v)
    else if (k === 'diagnostics') diagnostics(g[k], v, mode)
    else if (
      ['draws', 'writes', 'picks', 'reads', 'removed', 'captures'].includes(k) &&
      Array.isArray(v)
    ) {
      if (
        g[k]?.length !== v.length ||
        v.some((r, i) => !record(r, g[k][i], k === 'reads' ? 'read' : undefined))
      )
        equal(k, g[k], v)
    } else if (k === 'staged' && mode === 'lore') {
      for (const [name, value] of Object.entries(v))
        equal(name, g[k][name] ?? (name === 'locked' ? [] : {}), value)
    } else if (['blocks', 'decisions'].includes(k)) {
      const index = {},
        key = k === 'blocks' ? 'id' : 'entry'
      for (const r of v) {
        let matches = g[k].filter((x) => x[key] === r[key])
        if (k === 'blocks') {
          const i = index[r.id] ?? 0
          index[r.id] = i + 1
          matches = matches.slice(i, i + 1)
        }
        if (!matches.length || matches.some((x) => !record(r, x)))
          throw Error(k + ' expected ' + show(r) + ' got ' + show(matches))
      }
    } else if (k === 'no_decision') assert(!g.decisions.some((d) => v.includes(d.entry)))
    else if (k === 'by_slot' || k === 'texts')
      for (const [s, t] of Object.entries(v)) equal(s, g[k][s] ?? (k === 'texts' ? '' : []), t)
    else if (k === 'rolls')
      for (const r of v) {
        const u = g.rolls.find((z) => same(z.address, r.address))?.u
        if (r.u === null ? u !== undefined : !(Math.abs(Math.trunc(u * 1e10) / 1e10 - r.u) < 5e-11))
          throw Error('roll ' + show(r) + ' got ' + u)
      }
    else if (k === 'commit' && v) compareCommit(g.commit, v)
    else equal(k, g[k], v)
  }
}
async function suite(name, rows, fn) {
  const expected = { 'Lore 0.1': 83, 'Lore 0.2': 16, 'Lore vectors': 16, 'Logic WASM': 775, Preset: 135 }
  let passed = 0,
    skipped = 0,
    invalid = 0
  for (const r of rows)
    try {
      if (!r.expect || (r.policy && r.policy !== 'portable')) {
        skipped++
        continue
      }
      await fn(r)
      passed++
    } catch (e) {
      if (e.caseError) invalid++
      console.log(e.caseError ? 'CASE ERROR' : 'FAIL', r.id, e.message.slice(0, 1400))
      process.exitCode = 1
    }
  assert.equal(rows.length - skipped, expected[name], name + ' case count')
  console.log(
    name,
    passed + '/' + (rows.length - skipped - invalid),
    'skipped',
    skipped,
    'invalid',
    invalid,
  )
}
function check(condition, message) {
  if (!condition) throw Object.assign(Error(message), { caseError: true })
}
function checkSeed(seed) {
  check(
    typeof seed === 'string' &&
      /^(?:[0-9]+|0x[0-9a-fA-F]{1,16})$/.test(seed) &&
      BigInt(seed) < 2n ** 64n,
    'expected a uint64 seed string',
  )
}
const table = read(root + 'logic/logic-cases.json')
function expand(v) {
  if (v && typeof v === 'object') {
    if (Object.keys(v).length === 1 && '$range' in v)
      return Array.from({ length: v.$range }, (_, i) => i)
    if (Object.keys(v).length === 1 && '$repeat' in v) return v.$repeat[0].repeat(v.$repeat[1])
    if (Array.isArray(v)) return v.map(expand)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x)]))
  }
  return v
}
const ids = new Set()
await suite('Logic WASM', table.rows, (r) => {
  check(!ids.has(r.id) && typeof r.id === 'string', 'unique id required')
  ids.add(r.id)
  const seed = r.seed ?? table.defaults.seed
  checkSeed(seed)
  for (const k of ['draws_before', 'loops_before'])
    if (r.inputs?.[k] != null) check(Number.isSafeInteger(r.inputs[k]) && r.inputs[k] >= 0, k)
  check(
    r.kind === 'rng' ? Number.isSafeInteger(r.k) && r.k >= 0 : typeof r.template === 'string',
    'row source',
  )
  if (r.kind === 'rng') return compare(splitmix64(seed, r.k), r.expect)
  const {
    draws_before: draws,
    loops_before: loops,
    chatTypes,
    turnTypes,
    picks,
    choices,
    ...roots
  } = expand(r.inputs ?? {})
  const p = compile(r.template, { kind: r.kind === 'expr' ? 'condition' : 'template', ...r.check })
  const s = new Scope({
    roots: { ...table.defaults.roots, ...roots },
    seed,
    draws,
    loops,
    picks,
    choices,
    chatTypes,
    turnTypes,
  })
  try {
    const result = s.run(p),
      state = s.state
    check(!result.missingChoices.length, 'missing choices')
    compare(
      {
        ...result,
        draws: typeof r.expect.draws === 'number' ? result.draws.length : result.draws,
        output_length: Buffer.byteLength(result.output),
        run_draws: state.draws,
        turn_after: state.roots.turn,
        chat_after: state.roots.chat,
        picks_after: state.picks,
      },
      { diagnostics: [], ...r.expect },
      'logic',
    )
  } finally {
    p.free()
    s.free()
  }
})
await suite('Lore vectors', read(root + 'lore/roll-vectors.json').rows, (r) => {
  const v = addressed(r.seed, r.address)
  compare(
    {
      ...v,
      winner:
        r.members &&
        choose(
          r.members,
          (x) => x.weight,
          () => v.u,
        ).ref,
    },
    r.expect,
  )
})
function files(dir) {
  return readdirSync(root + dir, { recursive: true })
    .filter((p) => p.endsWith('.json'))
    .map((p) => {
      const path = join(root, dir, p)
      return { ...read(path), dir: dirname(path) }
    })
}
const ref = (dir, f) => f.inline ?? read(join(dir, f.path))
const bridge = loadPreset({
  format: 'mors.preset',
  version: '0.1',
  name: 'Lore trace check',
  id: 'bridge',
  blocks: [
    { id: 'before', source: { from: 'lore', anchor: 'before_character' } },
    { id: 'after', source: { from: 'lore', anchor: 'after_character' } },
    { id: 'note', source: { from: 'author_note' } },
    { id: 'personality', source: { from: 'card.personality' } },
    { id: 'scene', source: { from: 'card.scenario' } },
    { id: 'history', source: { from: 'history' } },
  ],
}).preset
for (const [suiteName, rows] of [
  ['Lore 0.1', [...files('lore/cases'), ...files('lore/native')]],
  ['Lore 0.2', files('lore/cases-0.2')],
])
  await suite(suiteName, rows, async (r) => {
    // Keyword fixtures without randomness may omit the seed. The bridge
    // still needs one to record its synthetic generation reproducibly.
    const seed = r.seed ?? '0'
    checkSeed(seed)
    const books = loadLorebooks(
      r.books
        .filter((b) => !r.lore?.exclude?.includes(b.binding))
        .map((b) => ({ ...b, json: ref(r.dir, b.book) })),
    )
    const fixed = r.cost?.kind === 'fixed'
    if (fixed)
      check(
        books.entries.every(
          (e) => r.lore?.exclude?.includes(e.book.binding) || !e.id || e.ref in r.cost.costs,
        ),
        'missing cost',
      )
    const result = await activate(books, {
      ...r,
      preset: r.preset && ref(r.dir, r.preset),
      stateLevel: r.engine?.window
        ? { level: r.engine.level, window: r.engine.window }
        : r.engine?.level,
      seed,
      countTokens: fixed ? (text, key) => r.cost.costs[key] : undefined,
    })
    check(r.seed !== undefined || !result.rolls.length, 'missing seed for a random draw')
    const diagnostics = [...books.diagnostics, ...result.diagnostics].map((d) => ({
      ...d,
      ref: d.ref ?? d.id,
      ...d.data,
    }))
    compare({ ...result, diagnostics }, r.expect, 'lore')
    // A second pass through an actual Preset exercises the trace links across
    // modules. The case itself compares only the standalone activation above.
    const input = {
      preset: bridge,
      books,
      history: (r.chat ?? []).map((m) => ({ ...m, content: m.text })),
      authorNote: r.author_note === false ? null : '',
      seed,
      card: { name: r.names?.char },
      persona: { name: r.names?.user },
      loreSettings: {
        profile: r.profile,
        lore: r.lore,
        evidence: r.evidence,
        greeting: r.greeting,
        context: r.context,
        budget: r.budget,
      },
      trace: { mode: 'replayed' },
    }
    checkTrace((await assemble(input)).trace, input)
  })
bridge.free()
import { assemble, commit, loadPreset, refusalTrace } from '../dist/index.js'
await suite('Preset', files('preset/cases'), async (r) => {
  for (const k of Object.keys(r.expect))
    if (k !== 'turn')
      check(
        !(k in (r.expect.turn?.assembly ?? {})) && !(k in (r.expect.turn?.commit ?? {})),
        'duplicate expectation ' + k,
      )
  checkSeed(r.seed)
  if (r.gen?.type === 'continue' && r.reply?.id != null)
    check(r.reply.id === (r.gen.target ?? r.history?.at(-1)?.id), 'continue reply id')
  check(!r.budget?.tokenizer || r.budget.tokenizer === 'codepoints/4', 'unsupported tokenizer')
  check(['S0', 'S1', 'S2'].includes(r.engine?.state_level), 'missing state level')
  check(!r.clock || /(Z|[+-]\d\d:\d\d)$/i.test(r.clock.instant), 'clock offset')
  check((r.card?.examples ?? []).every(Array.isArray), 'examples must be dialogues')
  checkHistory(r)
  check(!r.history?.some((m) => !m.id), 'message id')
  check(r.gen?.type !== 'continue' || !r.reply?.includes_prefill, 'continue prefill')
  const { preset, diagnostics: load } = loadPreset(ref(r.dir, r.preset))
  if (!preset) {
    checkTrace(await refusalTrace(ref(r.dir, r.preset), load, 'replayed', r.seed), {})
    return compare({ diagnostics: load }, r.expect)
  }
  try {
    const input = {
      preset,
      history: r.history,
      card: r.card,
      persona: r.persona,
      group: r.group,
      model: r.model,
      gen: r.gen,
      clock: r.clock,
      seed: r.seed,
      state: r.state,
      start: r.start,
      stateBooks: r.books?.map((b) => ({ ...b, json: ref(r.dir, b.book) })),
      global: r.global,
      lore: r.lore,
      selections: r.options,
      authorNote: r.author_note,
      channels: r.channels,
      memory: r.memory,
      budget: { limitTokens: r.budget?.limit_tokens },
      stateLevel: r.engine.state_window
        ? { level: r.engine.state_level, window: r.engine.state_window }
        : r.engine.state_level,
      allowOverrides: r.engine.allow_overrides,
      timeoutMs: r.engine.transform_timeout_ms,
      trace: { mode: r.reply ? 'replayed' : 'preview', includeText: true },
    }
    const turn = await assemble(input)
    checkTrace(turn.trace, input)
    const result = r.reply
      ? await commit(turn, { ...r.reply, includesPrefill: r.reply.includes_prefill })
      : undefined
    if (result) checkTrace(result.trace, input)
    compare(
      {
        ...turn.assembly,
        turn: (result?.trace ?? turn.trace).turns[0],
        messages: turn.messages,
        ...result,
        state_after: result?.stateAfter,
        diagnostics: [...load, ...turn.diagnostics, ...(result?.diagnostics ?? [])],
      },
      r.expect,
    )
  } finally {
    preset.free()
  }
})
console.log('Trace schema and producer invariants', checked)
