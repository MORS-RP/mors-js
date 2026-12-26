import Ajv from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { isDeepStrictEqual as same } from 'node:util'
import { active, replay, derive } from '../dist/replay.js'
import { apply, target as destination, group } from '../dist/operations.js'
import { included } from '../dist/lore.js'
import { bind } from '../dist/binding.js'
import { stageLore } from '../dist/state.js'

const schema = JSON.parse(
  readFileSync(new URL('../vendor/mors/schemas/trace/0.3/schema.json', import.meta.url)),
)
const validate = new Ajv({
  strict: false,
  validateFormats: false,
  allErrors: true,
  ownProperties: true,
}).compile(schema)
const ref = (r) => r.binding + '/' + r.entry
const length = (v) => v?.$redacted?.length ?? v?.length ?? 0
const check = (condition, rule) => assert.ok(condition, rule)
const eq = (a, b, rule) => assert.deepEqual(a, b, rule)
export let checked = 0
// Section 7 checks for the one-turn producer, with the actual input files.
// Check structure independently of the schema. Replay resolved operations only.
export function checkTrace(trace, input) {
  if (!validate(trace)) throw Error('Trace schema ' + JSON.stringify(validate.errors.slice(0, 4)))
  const { run, producer, turns } = trace,
    { preset: p } = input
  if (!input.preset) {
    eq(producer.records, [], 'records')
    eq(turns, [], 'records')
    check(run.inputs.preset && !run.preset, 'records')
    checked++
    return
  }
  const claims = new Set(producer.records)
  for (const k of claims) check(!k.includes('.') || claims.has(k.split('.')[0]), 'records')
  check(claims.has('assembly') && !claims.has('prompt') && run.preset && run.start_state, 'records')
  for (const k of ['state_level', 'allow_overrides', 'context_limit'])
    check(k in run.settings, 'records')
  if (run.mode === 'replayed' && claims.has('lore'))
    check('window' in run.settings && 'budget' in run.settings, 'records')
  check(
    turns.length === 1 &&
      (!trace.events ||
        (trace.events.every((e, i) => e.seq === i) && turns[0].seq === trace.events.length)),
    'seq',
  )
  const t = turns[0],
    a = t.assembly,
    s = t.commit
  for (const k of ['seed', 'target', 'gen', 'clock', 'model', 'selections']) check(k in t, 'records')
  for (const k of ['lore', 'assembly', 'commit'])
    eq(claims.has(k), !!(k === 'lore' ? t.entries : t[k]), 'records')
  check(t.generation !== 'preview' && (run.mode !== 'preview' || !s), 'records')
  for (const seed of [run.seed, t.seed])
    check(BigInt(seed).toString() === seed && BigInt(seed) < 2n ** 64n, 'turn_inputs')
  if (!['continue', 'swipe', 'regenerate'].includes(t.generation)) eq(t.target, null, 'turn_inputs')
  else if (t.requested_target != null) eq(t.target, t.requested_target, 'turn_inputs')
  if (t.message_id != null) eq(t.message_id, t.reply?.message_id, 'turn_inputs')
  if (input.books) input = { ...input, books: included(input.books, input.loreSettings?.lore) }
  const rules = bind(
    {
      preset: p.json,
      books: input.stateBooks ?? input.books?.books.filter((b) => b.json.version === '0.2'),
      agents: input.agents,
      stateLevel: input.stateLevel,
    },
    [],
    p,
  )
  const history = active(input.history ?? []),
    target = history.find((m) => m.id === t.target)
  const continuing = t.generation === 'continue' && target
  const visible = new Set(),
    origins = new Set()
  eq(
    a.blocks.map((b) => b.id),
    p.json.blocks.map((b) => b.id),
    'block_order',
  )
  const removed = a.removed.filter((m) => m.kind === 'history')
  check(removed.length <= 1, 'removal_mismatch')
  for (const [i, b] of a.blocks.entries()) {
    if (!b.ran) check(!b.messages && !b.phase && !b.placement, 'origin_mismatch')
    else {
      check(
        b.messages.every((n, j) => a.messages[n] && (!j || n > b.messages[j - 1])),
        'origin_mismatch',
      )
      eq(
        b.units,
        b.messages.reduce((n, j) => n + a.messages[j].units, 0),
        'records',
      )
    }
  }
  for (const [i, m] of a.messages.entries()) {
    eq(m.index, i, 'message_index')
    const o = m.origin,
      owners = a.blocks.filter((b) => b.messages?.includes(i))
    check(!o.native, 'origin_mismatch')
    if (o.history) {
      visible.add(o.history)
      check(!removed.some((r) => [r.from, r.to].includes(o.history)), 'removal_mismatch')
      check(
        owners.length === 1 && p.blocks[a.blocks.indexOf(owners[0])].source.from === 'history',
        'origin_mismatch',
      )
    } else if (o.block || o.examples) {
      eq(
        owners.map((b) => b.id),
        [o.block ?? o.examples],
        'origin_mismatch',
      )
      if (o.examples)
        check(
          !a.removed.some((r) => r.kind === 'examples' && r.index === o.dialogue),
          'removal_mismatch',
        )
    } else eq(owners, [], 'origin_mismatch')
    if (o.continue) visible.add(o.continue)
    if (o.lore) for (const r of [o.lore].flat()) origins.add(ref(r))
  }
  if (continuing) eq(a.messages.at(-1)?.origin.continue, t.target, 'continue_mismatch')
  else check(!a.messages.some((m) => m.origin.continue), 'continue_mismatch')
  eq(
    a.budget.used,
    a.messages.reduce((n, m) => n + m.units, 0),
    'records',
  )
  if (claims.has('lore')) {
    if (input.loreSettings?.budget == null) eq(run.settings.budget, {}, 'lore_settings')
    check(Object.hasOwn(t.budget, 'limit'), 'lore_budget')
    for (const { at } of t.deliveries)
      eq(
        'role' in at,
        ['at_depth', 'author_note_top', 'author_note_bottom'].includes(at.anchor),
        'delivery_role',
      )
    for (const { placement, reason, stopped_at } of t.entries) {
      if (placement)
        eq('role' in placement.requested, placement.requested.anchor === 'at_depth', 'requested_role')
      if (['max_activations', 'state_condition'].includes(reason)) eq(stopped_at, 'eligibility', 'stage')
    }
    eq(
      t.entries.map((d) => ref(d.ref)),
      input.books.entries.filter((e) => e.id).map((e) => e.ref),
      'accounting',
    )
    const refs = new Set(t.entries.map((d) => ref(d.ref)))
    const delivered = new Set(t.entries.filter((d) => d.result === 'delivered').map((d) => ref(d.ref)))
    for (const d of t.entries) {
      for (const r of [...(d.woken_by ?? []), d.group?.winner].filter(Boolean))
        check(refs.has(ref(r)), 'ref_unresolved')
      if (d.result === 'delivered') {
        for (const i of d.placement.deliveries ?? [d.placement.delivery])
          check(
            t.deliveries[i]?.entries.some((r) => ref(r) === ref(d.ref)),
            'delivery_mismatch',
          )
      }
    }
    for (const [i, d] of t.deliveries.entries())
      for (const r of d.entries) {
        const decision = t.entries.find((e) => ref(e.ref) === ref(r))
        check(
          decision &&
            delivered.has(ref(r)) &&
            (decision.placement.deliveries ?? [decision.placement.delivery]).includes(i),
          'delivery_mismatch',
        )
      }
    eq(origins, delivered, 'lore_origin')
    for (const r of a.transforms) if (r.on.lore) check(refs.has(ref(r.on.lore)), 'ref_unresolved')
  }
  const roots = new Set(
    'opt turn chat state global char user card persona gen model history time group source'.split(' '),
  )
  const stages = [a, s, ...(trace.events ?? [])].filter(Boolean)
  for (const stage of stages)
    for (const r of stage.reads ?? []) {
      if (!r.path) continue
      const root = /^[a-z]+/.exec(r.path)?.[0]
      check(roots.has(root), 'read_root')
      if (r.block) {
        if (r.unit === 'when') check(!['turn', 'source'].includes(root), 'read_root')
        if (root === 'source')
          check(
            p.blocks.some((b) => b.id === r.block && b.source && b.template),
            'read_root',
          )
      } else if (r.unit === 'when')
        check(
          (r.binding ? ['chat', 'state', 'global', 'history'] : ['opt', 'chat', 'state']).includes(root),
          'read_root',
        )
      else check(['opt', 'state', 'chat', 'global', 'char', 'user'].includes(root), 'read_root')
      if (stage === a && r.on?.message) check(visible.has(r.on.message), 'removal_mismatch')
      if (!run.includes_text) eq(r.keys?.length ?? 0, r.path.split('[?]').length - 1, 'redaction')
    }
  const pickDraws = []
  for (const [i, d] of a.draws.entries()) {
    eq(i, d.index, 'draw_index')
    if (d.fn === 'pick' && !a.blocks.some((b) => b.id === d.block && b.reason === 'limit'))
      pickDraws.push({ block: d.block, pos: d.pos, value: d.result })
  }
  if (run.settings.state_level !== 'S0')
    eq(
      pickDraws,
      a.picks.map(({ key, ...rest }) => rest),
      'pick_mismatch',
    )
  const picks = Object.fromEntries(a.picks.map((r) => [r.key, r.value]))
  eq(picks, a.staged.picks, 'staged_mismatch')
  const template = a.writes
    .filter((w) => w.staged)
    .map((w) => ({ op: 'set', var: w.target, value: w.value }))
  if (run.includes_text) {
    const prefix = target ? history.slice(0, history.indexOf(target)) : history
    const base = derive(rules, input.start, prefix, [], input.state).state
    const before = continuing ? replay(rules, base, target, [], 'snapshot') : base
    eq(structuredClone(before), a.snapshot, 'state_drift')
    const admitted =
      t.entries?.filter((e) => ['delivered', 'dropped'].includes(e.result)).map((e) => ref(e.ref)) ??
      [
        ...Object.values(input.lore?.anchors ?? {}).flat(),
        ...Object.values(input.lore?.named ?? {}).flat(),
        ...(input.lore?.at_depth ?? []),
      ].map((e) => e.binding + '/' + e.id)
    const effects = stageLore(rules, base, admitted, [])
    const working = structuredClone(
      continuing ? replay(rules, effects.state, target, [], 'snapshot', base) : effects.state,
    )
    working.locked = base.locked
    const changed = { chat: {}, namespaces: {} }
    for (const op of template) {
      apply(rules, working, op, 'preset', base)
      const { ns, name } = destination(op.var)
      if (!rules.owners.has(ns)) continue
      const result = ns === 'chat' ? changed.chat : (changed.namespaces[ns] ??= {})
      result[name] = group(working, ns)[name]
    }
    eq(structuredClone(changed.chat), a.staged.chat, 'staged_mismatch')
    eq(structuredClone(changed.namespaces), a.staged.namespaces ?? {}, 'staged_mismatch')
    if (s?.commit) {
      eq(s.commit.lore ?? [], effects.lore, 'lore_mismatch')
      const after = replay(
        rules,
        base,
        { commit: s.commit, manual: continuing ? target.manual : [] },
        [],
      )
      eq(structuredClone(after), s.state_after, 'state_drift')
    }
  }
  const order = (r) =>
    p.transforms.findIndex((x) => x.id === r.transform) +
    (r.effect === 'display' ? p.transforms.length : 0)
  const actions = (trace.events ?? []).filter((e) => e.transforms).map((e) => ['event', e])
  for (const [kind, stage] of [['assembly', a], ['commit', s], ...actions])
    if (stage) {
      if (kind !== 'event')
        check(
          claims.has(kind + '.transforms') && claims.has(kind + '.reads') === !!stage.reads,
          'records',
        )
      const allowed =
        kind === 'assembly' ? ['prompt'] : kind === 'event' ? ['stored'] : ['stored', 'display']
      function rank(r) {
        if (kind === 'assembly') return r.on.lore ? -1 : history.findIndex((m) => m.id === r.on.message)
        return 2 * allowed.indexOf(r.effect) + Number(r.input === 'reasoning')
      }
      for (const [i, r] of stage.transforms.entries()) {
        const prev = stage.transforms[i - 1]
        if (!prev) continue
        check(rank(prev) <= rank(r), 'transform_mismatch')
        if (same(prev.on, r.on) && rank(prev) === rank(r))
          check(order(prev) < order(r), 'transform_mismatch')
      }
      const match = (r, z) => r.effect === z.effect && r.transform === z.transform
      for (const list of [stage.unmatched, stage.when_false])
        for (const [i, r] of list.entries()) {
          check(
            allowed.includes(r.effect) && (!i || order(list[i - 1]) < order(r)),
            'transform_mismatch',
          )
          if (r.on)
            eq(r.on.length, new Set(r.on.map((x) => JSON.stringify(x))).size, 'transform_mismatch')
          check(
            !stage.transforms.some((x) => match(x, r) && (!r.on || r.on.some((y) => same(y, x.on)))),
            'transform_mismatch',
          )
        }
      for (const r of stage.transforms) {
        check(allowed.includes(r.effect) && !!r.on.lore === (r.input === 'lore'), 'transform_mismatch')
        if (stage === a && r.on.message && r.reason !== 'timeout')
          check(visible.has(r.on.message), 'removal_mismatch')
      }
      for (const r of stage.when_false)
        for (const on of r.on)
          if (stage === a && on.message) check(visible.has(on.message), 'removal_mismatch')
    }
  if (s) {
    eq(t.reply === null, s.status === 'discarded', 'commit_status')
    if (['quiet', 'impersonate'].includes(t.generation)) eq(s.reason, t.generation, 'commit_status')
    if (continuing && t.reply) eq(t.reply.message_id, t.target, 'continue_mismatch')
    eq(
      s.captures.map((x) => [x.binding, x.id]),
      s.commit ? rules.captures.map((x) => [x.doc.binding, x.id]) : [],
      'capture_mismatch',
    )
    const ranges = [],
      protectedRanges = []
    const errors = s.commit?.capture_errors ?? []
    for (const e of errors) {
      const r = s.captures.find((x) => x.id === e.capture && x.binding === e.binding)
      check(r?.ran && !r.ops.length, 'capture_mismatch')
      if (e.match != null) check(e.match < r.matches.length, 'capture_mismatch')
      else check(!r.matches.length, 'capture_mismatch')
      protectedRanges.push(...r.ranges)
    }
    eq(errors.length, s.diagnostics.filter((d) => d.code === 'capture.error').length, 'capture_mismatch')
    for (const [i, r] of s.captures.entries()) {
      eq(r.no_match, !r.matches.length, 'capture_mismatch')
      eq(r.matches.length, r.ranges.length, 'capture_mismatch')
      check((r.ran || r.no_match) && (!r.no_match || !r.ops.length), 'capture_mismatch')
      const last = a.messages.at(-1),
        max = length(s.R) + (last?.role === 'assistant' ? length(last.content) : 0)
      let prev = 0
      for (const [x, y] of r.ranges) {
        check(x >= prev && y >= x && (continuing || y <= max), 'capture_mismatch')
        prev = y
        if (
          rules.captures[i].strip !== false &&
          y > x &&
          !protectedRanges.some(([a, b]) => Math.max(x, a) < Math.min(y, b))
        )
          ranges.push([x, y])
      }
    }
    const union = []
    for (const [x, y] of ranges.sort((a, b) => a[0] - b[0])) {
      const last = union.at(-1)
      if (last && last[1] >= x) last[1] = Math.max(y, last[1])
      else union.push([x, y])
    }
    eq(union, s.stripped, 'stripped_mismatch')
    if (s.commit) {
      const old = continuing && run.settings.state_level !== 'S0' && target.commit
      if (!old || run.includes_text) {
        eq(s.commit.template, [...(old?.template ?? []), ...template], 'commit_mismatch')
        eq(s.commit.picks, { ...old?.picks, ...picks }, 'commit_mismatch')
      }
      if (s.commit.captures)
        eq(
          s.commit.captures,
          s.captures
            .filter((r) => r.ops.length)
            .map((r) => ({ capture: r.id, ...(r.binding && { binding: r.binding }), ops: r.ops })),
          'commit_mismatch',
        )
    }
  }
  const protectedText = (v) => {
    if (v == null) return
    check(v.$redacted && typeof v.$redacted.length === 'number', 'redaction')
    eq(!!v.$redacted.digest, run.redaction.method === 'hmac-sha256', 'redaction')
  }
  if (!run.includes_text) {
    protectedText(t.gen.speaker)
    a.messages.forEach((m) => protectedText(m.content))
    if (s) {
      for (const m of [s, s.reasoning].filter(Boolean))
        for (const k of ['R', 'display', 'stored']) protectedText(m[k])
      for (const r of s.captures) r.matches.forEach(protectedText)
    }
    function value(v, o) {
      if (Array.isArray(v)) v.forEach((x) => value(x, o))
      else if (v != null && !['boolean', 'number'].includes(typeof v) && !o?.values.includes(v))
        protectedText(v)
    }
    for (const state of [run.start_state, a.snapshot, a.staged, s?.state_after].filter(Boolean))
      for (const v of [...Object.values(state.chat), ...Object.values(state.picks)]) value(v)
    for (const obj of [a.options, t.selections])
      for (const [k, v] of Object.entries(obj)) value(v, p.choices[k])
    for (const x of [
      ...a.writes,
      ...a.picks,
      ...(s?.commit?.template ?? []),
      ...(s?.commit?.captures ?? []).flatMap((x) => x.ops),
      ...(s?.commit?.lore ?? []).flatMap((x) => x.ops),
      ...(s?.commit?.fallbacks ?? []),
      ...(s?.commit?.agents ?? []).flatMap((x) => x.ops),
    ])
      value(x.value)
    a.draws.forEach((d) => value(d.result))
    for (const stage of stages)
      for (const r of stage.reads ?? []) {
        r.keys?.forEach(protectedText)
        if (!/^(gen\.(type|group)$|(model|time)(\.|$))/.test(r.path))
          value(r.value, p.choices[/^opt\.([a-z0-9_]+)/.exec(r.path)?.[1]])
      }
  }
  if (!run.includes_keys) {
    run.books.forEach((b) => protectedText(b.name))
    for (const e of t.entries ?? []) {
      e.matched_keys?.forEach(protectedText)
      e.regex_errors?.forEach(protectedText)
      protectedText(e.group?.name)
    }
  }
  check(!run.replayable && run.redaction.key_id !== '1a7d6d4517c9b9fa', 'test_key')
  checked++
}
