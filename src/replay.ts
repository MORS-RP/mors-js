import {
  diag,
  own,
  map,
  type State,
  type Diagnostic,
  type Obj,
  type Op,
  type HistoryMessage,
  type StartCommit,
} from './common.js'
import { apply, same, conform, group, target, variable, type Rules } from './operations.js'
export function current(m: Obj): Obj {
  return m.swipes ? m.swipes[m.active ?? 0] : m
}
export function active(history: HistoryMessage[]): Obj[] {
  return history.map((m: Obj, i) => {
    const path = '/history/' + i,
      swipe = current(m)
    if (!swipe) throw Error('Missing active swipe at ' + path)
    return !m.swipes
      ? { ...m, path }
      : {
          ...m,
          commit: undefined,
          manual: undefined,
          raw: undefined,
          activated: undefined,
          ...swipe,
          path: path + '/swipes/' + (m.active ?? 0),
        }
  })
}
function migrate(r: Rules, op: Op, ds: Diagnostic[], snapshot?: Obj) {
  let { ns, name, suffix, path } = target(op.var)
  const owner = r.owners.get(ns)
  for (const m of owner?.migrations ?? []) {
    if (m.var !== name) continue
    const data: Obj = { namespace: ns, kind: m.op, var: path }
    if (m.op === 'rename') {
      if (snapshot && Object.hasOwn(snapshot, m.to)) continue
      name = m.to
      data.to = path = variable(ns, name)
      op = { ...op, var: path + suffix }
    } else if (m.op === 'map') {
      if (!['set', 'push', 'remove', 'replace'].includes(op.op)) continue
      const change = (x: any) => (typeof x === 'string' && Object.hasOwn(m.values, x) ? m.values[x] : x)
      const value = Array.isArray(op.value) ? op.value.map(change) : change(op.value),
        withValue = change(op.with)
      if (same(op.value, value) && same(op.with, withValue)) continue
      op = { ...op, value, ...('with' in op && { with: withValue }) }
    }
    ds.push(diag('state.migrate', ns, undefined, data))
    if (m.op === 'drop') return
  }
  return op
}
export function initial(
  r: Rules,
  snapshot?: Partial<State>,
  normalise = false,
  ds: Diagnostic[] = [],
): State {
  const src = r.level === 'S0' ? undefined : snapshot
  const state: State = { chat: map(), picks: structuredClone(src?.picks ?? {}) }
  const locks = new Set(src?.locked)
  for (const [ns, d] of r.owners) {
    const values = structuredClone(group(src as State, ns))
    if (normalise)
      for (const name of Object.keys(values)) {
        const path = variable(ns, name)
        const op = migrate(r, { op: 'set', var: path, value: values[name] }, ds, values)
        delete values[name]
        if (op)
          Object.defineProperty(values, target(op.var).name, {
            value: op.value,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        if (locks.delete(path) && op) locks.add(op.var)
      }
    const out = map()
    for (const [name, v] of d.vars) {
      const x = own(values, name)
      out[name] = structuredClone(x === undefined ? v.initial : x)
      if (normalise && x !== undefined) {
        let kind = 'normalise'
        try {
          out[name] = conform(v, x)
        } catch {
          out[name] = structuredClone(v.initial)
          kind = 'default'
        }
        if (kind === 'default' || !same(x, out[name]))
          ds.push(diag('state.migrate', ns, undefined, { namespace: ns, kind, var: variable(ns, name) }))
      }
    }
    if (ns === 'chat') state.chat = out
    else (state.namespaces ??= map())[ns] = out
  }
  const kept = [...locks].filter((p) => {
    const { ns, name } = target(p)
    return r.owners.get(ns)?.vars.has(name)
  })
  if (kept.length) state.locked = kept.sort()
  return state
}
export function writer(r: Rules, binding?: string) {
  return binding == null
    ? 'preset'
    : (r.documents.find((d) => d.binding === binding && !d.refused)?.writer ?? 'lore')
}
type Mode = 'full' | 'manual' | 'template' | 'snapshot' | 'automatic'
export function replay(
  r: Rules,
  initial: State,
  m: Obj,
  ds: Diagnostic[],
  mode: Mode = 'full',
  base: State = initial,
) {
  if (r.level === 'S0') return initial
  let s = initial
  const autoBase = m.kind === 'greeting' ? undefined : base
  function batch(ops: Op[], path: string, who: string, offset = 0, picks?: Obj) {
    const next = structuredClone(s)
    for (const [i, raw] of ops.entries()) {
      try {
        const op = migrate(r, raw, ds)
        if (op) apply(r, next, op, who, ['user', 'card'].includes(who) ? undefined : autoBase)
      } catch {
        ds.push(diag('state.replay', m.id, m.path + path + '/' + (i + offset)))
        return
      }
    }
    if (picks) next.picks = { ...next.picks, ...picks }
    s = next
  }
  const c = m.commit
  if (mode !== 'manual' && c) {
    if (mode !== 'snapshot') {
      c.seeds?.forEach((o: Op, i: number) =>
        batch([o], m.path === '/start' ? '/seeds' : '/commit/seeds', 'card', i),
      )
      c.lore?.forEach((part: Obj, i: number) =>
        batch(part.ops, '/commit/lore/' + i + '/ops', writer(r, part.ref.binding)),
      )
    }
    c.template?.forEach((o: Op, i: number) => batch([o], '/commit/template', 'preset', i))
    if (c.picks) s = { ...s, picks: { ...s.picks, ...c.picks } }
    if (mode === 'full' || mode === 'automatic') {
      c.captures?.forEach((part: Obj, i: number) =>
        batch(part.ops, '/commit/captures/' + i + '/ops', writer(r, part.binding)),
      )
      c.fallbacks?.forEach((o: Op, i: number) => batch([o], '/commit/fallbacks', 'fallback', i))
      c.agents?.forEach((part: Obj, i: number) =>
        batch(part.ops, '/commit/agents/' + i + '/ops', 'agent:' + part.agent),
      )
    }
  }
  if (mode !== 'template' && mode !== 'automatic')
    m.manual?.forEach((b: Obj, i: number) => batch(b.ops, '/manual/' + i + '/ops', 'user', 0, b.picks))
  return s
}
export function derive(
  r: Rules,
  start: StartCommit = {},
  path: Obj[] = [],
  ds: Diagnostic[] = [],
  snapshot?: Partial<State>,
  openingOnly = false,
) {
  let state = initial(r, start.base ?? snapshot, !!start.base, ds)
  const first = { path: '/start', commit: { seeds: start.seeds }, manual: start.manual }
  state = replay(r, state, first, ds, 'automatic')
  const before = state,
    after = new Map<Obj, State>()
  let i = 0
  while (path[i]?.kind === 'greeting') {
    const m = path[i++]
    state = replay(r, state, m, ds, 'automatic')
    after.set(m, state)
  }
  if (!openingOnly) {
    state = replay(r, state, first, ds, 'manual')
    for (const [j, m] of path.entries()) {
      state = replay(r, state, m, ds, j < i ? 'manual' : 'full')
      after.set(m, state)
    }
  }
  return { state, after, before }
}
