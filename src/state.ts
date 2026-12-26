import { compile, Scope } from '@mors-rp/logic'
import {
  diag,
  cmp,
  type State,
  type Diagnostic,
  type Obj,
  type Op,
  type Commit,
  type LorePart,
  type AgentPart,
} from './common.js'
import { recordReads, type Preset } from './preset.js'
import { bind, host, check, roots } from './binding.js'
import { allowed, apply, resolve, variable, target, group, type Rules } from './operations.js'
import { regex } from './regex.js'
import type { HostEvent } from './trace.js'

export function manualBatch(r: Rules, state: State, ops: Op[], ds: Diagnostic[]) {
  if (r.level === 'S0') {
    ds.push(diag('state.unsupported'))
    return
  }
  const after = structuredClone(state)
  for (const [op, o] of ops.entries())
    try {
      if (!r.owners.has(target(o.var).ns)) throw Error('undeclared')
      apply(r, after, o, 'user')
    } catch (e) {
      ds.push(diag('state.manual_refused', undefined, undefined, { op, reason: (e as Error).message }))
      return
    }
  return after
}
export function manual(
  preset: Preset,
  state: State,
  ops: Op[],
  messageId: string | null = null,
  swipe?: number,
) {
  const ds: Diagnostic[] = [],
    r = bind({ preset: preset.json }, ds, preset)
  const after = manualBatch(r, state, ops, ds)
  if (!after) throw Error(ds.at(-1)?.data?.reason ?? 'refused')
  const event = manualEvent(state, after, ops, ds, messageId, swipe)
  return { manual: { ops: structuredClone(ops) }, state: after, event }
}
export function manualEvent(
  state: State,
  after: State,
  ops: Op[],
  ds: Diagnostic[],
  messageId: string | null,
  swipe?: number,
): HostEvent {
  const keys = ops.filter((o) => !['lock', 'unlock'].includes(o.op)).map((o) => target(o.var))
  const values = (s: State) =>
    Object.fromEntries(keys.map(({ ns, name, path }) => [path, group(s, ns)[name] ?? null]))
  return {
    kind: 'manual',
    message_id: messageId,
    swipe,
    ops: structuredClone(ops),
    before: values(state),
    after: values(after),
    diagnostics: ds,
  }
}
export function stageLore(r: Rules, base: State, admitted: string[], ds: Diagnostic[]) {
  const refs = new Set(admitted),
    lore: LorePart[] = []
  let state = base
  for (const d of r.documents) {
    if (d.refused) continue
    for (const e of r.effects
      .filter((e) => e.doc === d && refs.has(e.ref) && !e.invalid)
      .sort((a, b) => cmp(a.entry, b.entry))) {
      if (r.level === 'S0') {
        ds.push(diag('state.unsupported', e.ref))
        continue
      }
      const s = structuredClone(state)
      let op = 0
      try {
        for (const o of e.effects) {
          apply(r, s, o, d.writer, base, ds, e.ref)
          op++
        }
        state = s
        lore.push({ ref: { binding: d.binding, entry: e.entry }, ops: structuredClone(e.effects) })
      } catch (err) {
        ds.push(
          diag('state.effect_error', e.ref, e.path + '/effects/' + op, {
            op,
            reason: (err as Error).message,
          }),
        )
      }
    }
  }
  return { state, lore }
}
export function finishParts(
  r: Rules,
  state: State,
  base: State | undefined,
  c: Commit,
  ds: Diagnostic[],
  prior?: Commit,
  agents: AgentPart[] = [],
) {
  const fallbacks: Op[] = prior?.fallbacks ?? []
  if (!prior)
    for (const [ns, d] of r.owners)
      for (const [name, v] of d.vars) {
        if (
          'fallback' in v &&
          !r.documents.some((a) => a.kind === 'agent' && !a.refused && allowed(r, a.writer, ns, name))
        )
          fallbacks.push({ op: 'set', var: variable(ns, name), value: v.fallback })
      }
  if (r.level === 'S0') {
    if (fallbacks.length) ds.push(diag('state.unsupported'))
    return state
  }
  if (fallbacks.length) c.fallbacks = fallbacks
  for (const o of fallbacks)
    try {
      apply(r, state, o, 'fallback', base, prior ? undefined : ds)
    } catch {
      ds.push(diag('state.replay'))
    }
  const parts = [...(prior?.agents ?? [])]
  for (const part of agents) {
    if (prior && r.writers.get('agent:' + part.agent)?.enabled === false) continue
    const i = parts.findIndex((p) => p.agent === part.agent && p.phase === part.phase)
    parts[i < 0 ? parts.length : i] = part
  }
  const kept = []
  for (const part of parts) {
    const s = structuredClone(state)
    try {
      for (const o of part.ops)
        apply(r, s, o, 'agent:' + part.agent, base, agents.includes(part) ? ds : undefined, part.agent)
      state = s
      kept.push(part)
    } catch {
      if (!agents.includes(part)) kept.push(part)
    }
  }
  if (kept.length) c.agents = kept
  return state
}

type Range = [number, number]
export interface CaptureRecord {
  binding?: string
  id: string
  ran: boolean
  no_match: boolean
  matches: string[]
  ranges: Range[]
  ops: Op[]
}
export function union(ranges: Range[]) {
  const out: Range[] = []
  for (const [from, to] of ranges.sort((x, y) => x[0] - y[0])) {
    if (to === from) continue
    const prev = out.at(-1)
    if (prev && from <= prev[1]) prev[1] = Math.max(to, prev[1])
    else out.push([from, to])
  }
  return out
}
function strip(text: string, ranges: Range[]) {
  if (!ranges.length) return text
  let s = '',
    cursor = 0
  const touched = new Set<number>()
  let line = 0
  for (const [start, end] of ranges) {
    const part = text.slice(cursor, start)
    s += part
    cursor = end
    line += (part.match(/\r\n?|\n/g) ?? []).length
    touched.add(line)
  }
  s += text.slice(cursor)
  return s
    .split(/(\r\n?|\n)/)
    .map((v, i) => (touched.has(i / 2) ? v.replace(/[ \t]+$/, '') : v))
    .join('')
    .replace(/(?:\r\n?|\n){3,}/g, (m) =>
      m
        .match(/\r\n?|\n/g)!
        .slice(0, 2)
        .join(''),
    )
    .trim()
}

export async function capture(
  r: Rules,
  input: State,
  text: string,
  source: 'reply' | 'greeting' | 'user',
  base: State | undefined,
  ms: number,
  ds: Diagnostic[],
  context: Obj = {},
) {
  let state = structuredClone(input)
  const reads: Obj[] = [],
    records: CaptureRecord[] = [],
    ranges: Range[] = [],
    protectedRanges: Range[] = []
  const captures: NonNullable<Commit['captures']> = [],
    errors: NonNullable<Commit['capture_errors']> = []
  for (const c of r.captures) {
    const { doc } = c,
      id = doc.binding ?? c.id,
      meta = { capture: c.id, ...(doc.binding && { binding: doc.binding }) }
    let ran = !c.invalid && (c.source ?? 'reply') === source
    if (ran && c.when != null) {
      const history = context.history ?? {}
      const role = source === 'user' ? 'user_count' : 'assistant_count'
      const scope = new Scope({
        roots: {
          ...context,
          history: { ...history, count: (history.count ?? 0) + 1, [role]: (history[role] ?? 0) + 1 },
          ...roots(doc, input),
        },
        ...host(r, doc, input, ds),
      })
      const p =
        c.condition ??
        compile(c.when, { ...check('capture_when', {}, false, !!doc.binding), item: c.id })
      try {
        const result = scope.run(p, false)
        recordReads(result, { ...meta, unit: 'when' }, reads)
        for (const f of result.diagnostics) ds.push(diag(f.code, id, c.path + '/when', f.data, f.pos))
        ran = !!result.truthy
      } finally {
        if (!c.condition) p.free()
        scope.free()
      }
    }
    const { hits, error } = ran
      ? await regex({ text, pattern: c.pattern, flags: 'g' + (c.flags ?? '') }, ms)
      : { hits: [], error: undefined }
    const spans = hits.map((h): Range => [h.index, h.index + h.groups[0]!.length])
    const ops: Op[] = [],
      s = structuredClone(state)
    let failure: Obj | undefined = error ? { reason: error } : undefined
    if (r.level === 'S0') {
      if (hits.length) ds.push(diag('state.unsupported', id))
    } else if (!failure) {
      outer: for (const [match, hit] of hits.entries()) {
        if ((c.matches === 'first' && match > 0) || (c.matches === 'last' && match !== hits.length - 1))
          continue
        for (const [op, src] of c.ops.entries())
          try {
            const o = resolve(r, src, hit)
            apply(r, s, o, doc.writer, base, ds, id)
            ops.push(o)
          } catch (e) {
            failure = { match, op, reason: (e as Error).message }
            break outer
          }
      }
    }
    if (failure) {
      const data = { ...meta, reason: failure.reason, ...failure }
      errors.push(data)
      ds.push(diag('capture.error', id, c.path + (error ? '/pattern' : '/ops/' + failure.op), data))
      ops.length = 0
      protectedRanges.push(...spans)
    } else {
      if (ops.length) {
        state = s
        captures.push({ ...meta, ops })
      }
      if (c.strip !== false) ranges.push(...spans)
    }
    records.push({
      id: c.id,
      ...(doc.binding && { binding: doc.binding }),
      ran,
      no_match: !hits.length,
      matches: hits.map((h) => h.groups[0]!),
      ranges: spans,
      ops,
    })
  }
  const stripped = union(
    ranges.filter(([a, b]) => !protectedRanges.some(([x, y]) => Math.max(a, x) < Math.min(b, y))),
  )
  const parts: Commit = {}
  if (captures.length || source === 'reply') parts.captures = captures
  if (errors.length) parts.capture_errors = errors
  return { records, reads, stripped, text: strip(text, stripped), state, parts }
}
