import { equals, number, type Scope } from '@mors-rp/logic'
import {
  diag,
  object,
  own,
  type State,
  type Diagnostic,
  type Obj,
  type Op,
  type HistoryMessage,
} from './common.js'
import { fits, evaluate, recordReads, type Preset } from './preset.js'
import { substitute, type Hit } from './substitution.js'
import { regex } from './regex.js'
import type { HostEvent } from './trace.js'

function fail(reason: string): never {
  throw Error(reason)
}
// Define own data properties even for the JSON key "__proto__".
function put(o: Obj, k: string, v: any) {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
}
function same(a: any, b: any): boolean {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  )
}
function merge(dest: Obj, src: Obj, key?: string) {
  for (const [k, v] of Object.entries(src)) {
    const old = own(dest, k)
    if (object(v)) put(dest, k, merge(object(old) ? old : {}, v, key))
    else if (key && Array.isArray(old) && Array.isArray(v) && old.every(object) && v.every(object)) {
      for (const item of v) {
        const prev =
          Object.hasOwn(item, key) && old.find((x) => Object.hasOwn(x, key) && same(x[key], item[key]))
        if (prev) merge(prev, item, key)
        else old.push(structuredClone(item))
      }
    } else put(dest, k, structuredClone(v))
  }
  return dest
}
function segments(path: string): string[] {
  if (path === '') return []
  if (typeof path !== 'string' || path[0] !== '/' || /~(?![01])/.test(path)) fail('patch')
  return path
    .slice(1)
    .split('/')
    .map((k) => k.replaceAll('~1', '/').replaceAll('~0', '~'))
}
function patch(value: any, ops: any) {
  if (!Array.isArray(ops)) fail('patch')
  const box = { root: structuredClone(value) }
  function location(path: string, add = false) {
    const keys = ['root', ...segments(path)]
    let target: any = box
    for (const [i, key] of keys.entries()) {
      const last = i === keys.length - 1,
        create = last && add
      if (Array.isArray(target)) {
        if (create && key === '-') return { target, key: String(target.length) }
        if (!/^(0|[1-9]\d*)$/.test(key) || +key > target.length) fail('patch')
      } else if (!object(target)) fail('patch')
      if (!create && !Object.hasOwn(target, key)) fail('patch')
      if (last) return { target, key }
      target = (target as Obj)[key]
    }
    return fail('patch')
  }
  function remove(path: string) {
    const { target, key } = location(path)
    if (Array.isArray(target)) target.splice(+key, 1)
    else delete target[key]
  }
  for (const op of ops) {
    if (!object(op)) fail('patch')
    let v = op.value
    if (op.op === 'remove') {
      remove(op.path)
      continue
    }
    if (['move', 'copy'].includes(op.op)) {
      const { target, key } = location(op.from)
      v = (target as Obj)[key]
      if (op.op === 'move') remove(op.from)
    } else if (!['add', 'replace', 'test'].includes(op.op) || !Object.hasOwn(op, 'value')) fail('patch')
    const insert = op.op !== 'replace' && op.op !== 'test'
    const { target, key } = location(op.path, insert)
    if (op.op === 'test') {
      if (!same((target as Obj)[key], v)) fail('patch')
    } else if (insert && Array.isArray(target)) target.splice(+key, 0, structuredClone(v))
    else put(target, key, structuredClone(v))
  }
  if (!Object.hasOwn(box, 'root')) fail('patch')
  return box.root
}
function numeric(v: any) {
  return number(v) ?? fail('not_numeric')
}
function resolved(o: Obj, hit: Hit): Op {
  const { as, ...op } = o
  if ('value' in o) {
    const text = substitute(o.value, hit)
    op.value = text
    if (as === 'json' || o.op === 'merge' || o.op === 'patch') {
      try {
        op.value = JSON.parse(text, (_, v) =>
          typeof v === 'number' && !Number.isFinite(v) ? fail('json') : v,
        )
      } catch {
        fail(o.op === 'patch' ? 'patch' : 'json')
      }
    } else if (as === 'number' || o.op === 'add') op.value = numeric(text)
    else if (as === 'bool') {
      const v = text.trim().toLowerCase()
      if (!/^(true|false|yes|no|on|off|1|0)$/.test(v)) fail('not_bool')
      op.value = /^(true|yes|on|1)$/.test(v)
    }
  }
  return op as Op
}
// Mutates only a private working copy. A caller chooses the transaction boundary.
export function apply(chat: Obj, types: Obj, op: Op) {
  const [root, name, ...path] = op.var.split('.')
  if (
    root !== 'chat' ||
    !Object.hasOwn(types, name) ||
    !path.every((k) => /^[a-zA-Z0-9_]{1,64}$/.test(k))
  )
    fail('path')
  const keys = [name, ...path],
    last = keys.pop()!
  let parent = chat
  for (const k of keys) {
    if (own(parent, k) == null) put(parent, k, {})
    if (!object(parent[k])) fail('path')
    parent = parent[k]
  }
  const old = own(parent, last) ?? null,
    v = op.value
  let next: any
  switch (op.op) {
    case 'set':
      if (v === undefined) fail('path')
      next = structuredClone(v)
      break
    case 'unset':
      next = null
      break
    case 'append':
      if ((old != null && typeof old !== 'string') || typeof v !== 'string') fail('not_text')
      next = (old ?? '') + v
      break
    case 'add':
      next = numeric(old ?? 0) + numeric(v)
      if (!Number.isFinite(next)) fail('not_numeric')
      break
    case 'merge':
      if (!object(old ?? {}) || !object(v ?? {})) fail('not_a_map')
      next = merge(old ?? {}, (v ?? {}) as Obj, op.key)
      break
    case 'patch':
      next = patch(old, v)
      break
    case 'push':
    case 'pop':
    case 'shift':
    case 'remove':
      next = old ?? []
      if (!Array.isArray(next)) fail('not_a_list')
      if (op.op === 'remove') next = next.filter((x: any) => !equals(x, v!))
      else if (op.op === 'push') next.push(structuredClone(v))
      else next[op.op]()
      break
    default:
      fail('path')
  }
  put(parent, last, next)
  return !path.length && !fits(types[name], next)
}
export function manual(
  preset: Preset,
  state: State,
  ops: Op[],
  messageId: string | null = null,
  swipe?: number,
) {
  const after = structuredClone(state)
  for (const op of ops) apply(after.chat, preset.types.chat, op)
  const keys = [...new Set(ops.map((o) => o.var.split('.')[1]))]
  const values = (s: State) => Object.fromEntries(keys.map((k) => [k, s.chat[k] ?? null]))
  const event: HostEvent = {
    kind: 'manual',
    message_id: messageId,
    swipe,
    ops: structuredClone(ops),
    before: values(state),
    after: values(after),
    diagnostics: [],
  }
  return { manual: { ops: structuredClone(ops) }, state: after, event }
}
export function active(history: HistoryMessage[]): Obj[] {
  return history.map((m: Obj, i) => {
    const path = '/history/' + i
    if (!m.swipes) return { ...m, path }
    if (!m.swipes[m.active]) throw Error('Missing active swipe at ' + path)
    return {
      ...m,
      commit: undefined,
      manual: undefined,
      raw: undefined,
      activated: undefined,
      ...m.swipes[m.active],
      path: path + '/swipes/' + m.active,
    }
  })
}
export function replay(
  p: Preset,
  initial: State,
  m: Obj,
  diagnostics: Diagnostic[],
  mode: 'full' | 'template' | 'manual' | 'snapshot' = 'full',
) {
  const s = structuredClone(initial)
  function batch(ops: Op[], path: string, start = 0) {
    const chat = structuredClone(s.chat)
    for (const [i, op] of ops.entries())
      try {
        apply(chat, p.types.chat, op)
      } catch {
        diagnostics.push(diag('state.replay', m.id, m.path + path + '/' + (i + start)))
        return
      }
    s.chat = chat
  }
  if (mode !== 'manual' && m.commit) {
    m.commit.template?.forEach((op: Op, i: number) => batch([op], '/commit/template', i))
    s.picks = { ...s.picks, ...m.commit.picks }
    if (mode === 'full' && m.commit.captures) batch(m.commit.captures, '/commit/captures')
  }
  if (mode !== 'template')
    m.manual?.forEach((b: Obj, i: number) => batch(b.ops, '/manual/' + i + '/ops'))
  return s
}
type Range = [number, number]
export interface CaptureRecord {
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
  p: Preset,
  scope: Scope,
  input: State,
  text: string,
  s0: boolean,
  ms: number,
  diagnostics: Diagnostic[],
) {
  scope.setRoot('chat', input.chat)
  const state = structuredClone(input),
    reads: Obj[] = [],
    records: CaptureRecord[] = [],
    matches: Hit[][] = [],
    ranges: Range[] = []
  let error: Obj | undefined
  for (const c of p.captures) {
    const result = !c.invalid && c.condition ? evaluate(scope, c, diagnostics) : null
    if (result) recordReads(result, { capture: c.id, unit: 'when' }, reads)
    const ran = !c.invalid && (!result || !!result.truthy)
    const { hits, error: reason } = ran
      ? await regex({ text, pattern: c.pattern, flags: 'g' + (c.flags ?? '') }, ms)
      : { hits: [], error: undefined }
    if (reason) error ??= { capture: c.id, reason }
    if (s0 && ran) diagnostics.push(diag('state.unsupported', c.id, c.path))
    const spans = hits.map((h): Range => [h.index, h.index + h.groups[0]!.length])
    if (c.strip !== false) ranges.push(...spans)
    records.push({
      id: c.id,
      ran,
      no_match: !hits.length,
      matches: hits.map((h) => h.groups[0]!),
      ranges: spans,
      ops: [],
    })
    matches.push(hits)
  }
  if (!s0 && !error)
    outer: for (const [i, c] of p.captures.entries())
      for (const [match, hit] of matches[i].entries())
        for (const [op, src] of c.ops.entries()) {
          try {
            const value = resolved(src, hit)
            if (apply(state.chat, p.types.chat, value))
              diagnostics.push(diag('logic.type', c.id, c.path + '/ops/' + op))
            records[i].ops.push(value)
          } catch (e) {
            error = { capture: c.id, match, op, reason: (e as Error).message }
            break outer
          }
        }
  if (error) {
    records.forEach((r) => (r.ops = []))
    const c = p.captures.find((c) => c.id === error!.capture)!
    diagnostics.push(
      diag(
        'capture.error',
        c.id,
        c.path + (error.op === undefined ? '/pattern' : '/ops/' + error.op),
        error,
      ),
    )
  }
  const stripped = error ? [] : union(ranges)
  return {
    records,
    reads,
    stripped,
    text: strip(text, stripped),
    state: error ? input : state,
    ops: error ? null : records.flatMap((r) => r.ops),
    error: error && { ...error, message: 'Capture failed (' + error.reason + ')' },
  }
}
