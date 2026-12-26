import { equals, number } from '@mors-rp/logic'
import { diag, own, object, map, type Obj, type State, type Op, type Diagnostic } from './common.js'
import { substitute, type Hit } from './substitution.js'
function fail(reason: string): never {
  throw Error(reason)
}
// Define own data properties even for the JSON key "__proto__".
function put(o: Obj, k: string, v: any) {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })
}
export function same(a: any, b: any): boolean {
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

export interface Rules {
  owners: Map<string, Obj>
  writers: Map<string, Obj>
  documents: Obj[]
  captures: Obj[]
  effects: Obj[]
  level: import('./common.js').StateLevel
}
export function fits(t: string, v: any): boolean {
  return (
    v == null ||
    !t ||
    t === 'any' ||
    (t === 'map'
      ? object(v)
      : t === 'list'
        ? Array.isArray(v)
        : typeof v ===
          ({ text: 'string', toggle: 'boolean', bool: 'boolean', number: 'number' } as Obj)[t])
  )
}
const fold = (s: string, lower: boolean) => (lower ? s.toLowerCase() : s)
function canonical(t: Obj, k: string) {
  const lower = t.keys === 'lower',
    key = fold(k, lower)
  const alias = Object.keys(t.aliases ?? {}).find((a) => fold(a, lower) === key)
  return alias === undefined ? key : t.aliases[alias]
}
const child = (t: Obj, k: string): Obj => own(t.fields ?? {}, k) ?? t.values ?? {}
function convert(t: Obj, v: any, b: any): any {
  if (v === null) return null
  switch (t.type) {
    case 'number': {
      let n = numeric(v)
      if (t.integer) n = Math.sign(n) * Math.round(Math.abs(n))
      if (t.max_step != null && typeof b === 'number')
        n = Math.max(b - t.max_step, Math.min(b + t.max_step, n))
      return Math.max(t.min ?? -Infinity, Math.min(t.max ?? Infinity, n))
    }
    case 'bool':
      return typeof v === 'boolean' ? v : fail('not_bool')
    case 'text': {
      if (typeof v !== 'string') fail('not_text')
      if (t.enum) {
        const match = (s: string) => fold(s, t.ignore_case) === fold(v, t.ignore_case)
        const x = t.enum.find(match)
        if (x !== undefined) return x
        const a = Object.keys(t.aliases ?? {}).find(match)
        return a === undefined ? fail('not_in_enum') : t.aliases[a]
      }
      return t.max_length == null ? v : [...v].slice(0, t.max_length).join('')
    }
    case 'map': {
      if (!object(v)) fail('not_a_map')
      const out = map()
      for (const [k, x] of Object.entries(v)) {
        const key = canonical(t, k)
        if (Object.hasOwn(out, key)) fail('key_collision')
        if (t.fields && !Object.hasOwn(t.fields, key) && !t.values) fail('unknown_key')
        out[key] = convert(child(t, key), x, object(b) ? own(b, key) : null)
      }
      for (const [k, field] of Object.entries<Obj>(t.fields ?? {}))
        if (!Object.hasOwn(out, k) && field.default != null) out[k] = convert(field, field.default, null)
      return out
    }
    case 'list': {
      if (!Array.isArray(v)) fail('not_a_list')
      const out: any[] = []
      for (const raw of v) {
        const x = convert(t.items ?? {}, raw, null)
        if (t.key && (!object(x) || own(x, t.key) == null)) fail('not_keyed')
        if ((t.unique || t.key) && out.some((y) => (t.key ? equals(y[t.key], x[t.key]) : equals(y, x))))
          continue
        out.push(x)
      }
      return out.length > t.max
        ? t.when_full === 'ignore_new'
          ? out.slice(0, t.max)
          : out.slice(out.length - t.max)
        : out
    }
    default:
      return v
  }
}
export function conform(t: Obj, v: any, b?: any) {
  const value = convert(t, v, b)
  if (new TextEncoder().encode(JSON.stringify(value)).length > 1048576) fail('size')
  return value
}
export function variable(ns: string, name: string) {
  return (ns === 'chat' ? 'chat' : 'state.' + ns) + '.' + name
}
export function target(path: string) {
  const m = /^(chat|state\.([a-z][a-z0-9_]{0,63}))\.([a-z][a-z0-9_]{0,63})((?:\.|\[).*)?$/s.exec(path)
  if (!m) fail('path')
  const [, , ns = 'chat', name, suffix = ''] = m
  return { ns, name, suffix, path: variable(ns, name) }
}
export function group(s: State | undefined, ns: string): Obj {
  return ns === 'chat' ? (s?.chat ?? {}) : (own(s?.namespaces ?? {}, ns) ?? {})
}
export function permits(doc: Obj, ns: string, name?: string | null): boolean {
  if (doc.ns === ns) return true
  return !!doc.uses?.some(
    (d: Obj) => d.namespace === ns && (name == null || !d.variables || d.variables.includes(name)),
  )
}
export function allowed(r: Rules, writer: string, ns: string, name: string) {
  if (['user', 'card', 'fallback'].includes(writer)) return true
  const d = r.writers.get(writer)
  if (d?.ns === ns) return true
  if (writer === 'lore') {
    const books = r.documents.filter((x) => x.writer === 'lore' && !x.refused)
    if (books.length && !books.some((x) => permits(x, ns, name))) return false
  } else if (d && !permits(d, ns, name)) return false
  const w = r.owners.get(ns)?.vars.get(name)?.writers ?? []
  return (
    w.includes(writer) ||
    (w.includes(writer.startsWith('agent:') ? 'agents' : 'lore') && writer !== 'preset')
  )
}
export function pathInfo(r: Rules | undefined, path: string) {
  const a = target(path),
    decl = r?.owners.get(a.ns)?.vars.get(a.name)
  let t = decl ?? {},
    suffix = a.suffix
  const keys: string[] = []
  while (suffix) {
    const m = /^(?:\.([a-zA-Z0-9_]{1,64})|\[("(?:[^"\\]|\\.)*")\])/.exec(suffix)
    if (!m) fail('path')
    const raw = m[1] ?? JSON.parse(m[2])
    if (!raw) fail('path')
    const k = canonical(t, raw)
    keys.push(k)
    suffix = suffix.slice(m[0].length)
    t = child(t, k)
  }
  return { ...a, decl, t, keys }
}
export function resolve(r: Rules, src: Obj, hit: Hit): Op {
  const { as, ...o } = src
  o.var = o.var.replace(/\[("(?:[^"\\]|\\.)*"|[^\[\]]*)\]/g, (s: string, k: string) => {
    if (k.startsWith('"') && k.endsWith('"')) return s
    const v = substitute(k, hit).trim()
    if (!v || [...v].length > 256) fail('path')
    return '[' + JSON.stringify(v) + ']'
  })
  let { t } = pathInfo(r, o.var)
  if (['push', 'remove', 'replace', 'upsert'].includes(o.op)) t = t.items ?? {}
  if (o.op === 'add') t = { type: 'number' }
  if (['append', 'delete'].includes(o.op)) t = {}
  // State §6.3 expands the entire operation before typed conversion. A collision
  // must be detected even when an earlier value would fail conversion.
  function expand(v: any): any {
    if (typeof v === 'string') return substitute(v, hit)
    if (Array.isArray(v)) return v.map(expand)
    if (!object(v)) return v
    const out: Obj = {}
    for (const [k, x] of Object.entries(v)) {
      const key = substitute(k, hit)
      if (Object.hasOwn(out, key)) fail('key_collision')
      put(out, key, expand(x))
    }
    return out
  }
  function convert(v: any, type: Obj, how?: string): any {
    if (Array.isArray(v)) return v.map((x) => convert(x, type.items ?? {}))
    if (object(v)) {
      for (const key of Object.keys(v)) v[key] = convert(v[key], child(type, canonical(type, key)))
      return v
    }
    if (typeof v !== 'string') return v
    const s = v
    switch (how ?? type.type) {
      case 'number':
        return numeric(s)
      case 'bool': {
        const b = s.trim().toLowerCase()
        if (!/^(true|false|yes|no|on|off|1|0)$/.test(b)) fail('not_bool')
        return /^(true|yes|on|1)$/.test(b)
      }
      case 'json':
        try {
          return JSON.parse(s, (_, x) =>
            typeof x === 'number' && !Number.isFinite(x) ? fail('json') : x,
          )
        } catch {
          fail('json')
        }
      default:
        return s
    }
  }
  if ('value' in o) o.value = expand(o.value)
  if ('with' in o) o.with = expand(o.with)
  if ('value' in o) o.value = convert(o.value, t, ['merge', 'patch'].includes(o.op) ? 'json' : as)
  if ('with' in o) o.with = convert(o.with, t, as)
  return o as Op
}
// Only publish the new whole variable once all path, lock and constraint checks succeed.
export function apply(
  r: Rules,
  s: State,
  o: Op,
  writer: string,
  base?: State,
  ds?: Diagnostic[],
  id?: string,
) {
  const { ns, name, path, decl, t, keys } = pathInfo(r, o.var)
  if (o.var.startsWith('state.chat.')) fail('path')
  if (!r.owners.has(ns)) return false
  if (!decl) fail('undeclared')
  if (!allowed(r, writer, ns, name)) fail('denied')
  if (o.op === 'lock' || o.op === 'unlock') {
    if (writer !== 'user') fail('denied')
    if (keys.length) fail('path')
    const locks = new Set(s.locked)
    if (o.op === 'lock') locks.add(path)
    else locks.delete(path)
    s.locked = [...locks].sort()
    return true
  }
  const bucket = group(s, ns),
    box: Obj = { value: structuredClone(own(bucket, name) ?? null) }
  let dest = box,
    k = 'value'
  for (const key of keys) {
    if (own(dest, k) == null) put(dest, k, {})
    if (!object(dest[k])) fail('path')
    dest = dest[k]
    k = key
  }
  if (!['user', 'card'].includes(writer) && s.locked?.includes(path)) {
    ds?.push(
      diag('state.locked', id, undefined, {
        var: path + keys.map((key) => '[' + JSON.stringify(key) + ']').join(''),
        writer,
      }),
    )
    return false
  }
  const old = own(dest, k) ?? null,
    v = o.value
  let next: any
  switch (o.op) {
    case 'set':
      next = v === undefined ? fail('path') : structuredClone(v)
      break
    case 'unset':
      next = null
      break
    case 'append':
      if ((old != null && typeof old !== 'string') || typeof v !== 'string') fail('not_text')
      next = (old ?? '') + v
      break
    case 'add':
      if (typeof v !== 'number') fail('not_numeric')
      if (t.ordered) {
        if (!Number.isInteger(v)) fail('not_numeric')
        const i = old == null ? Math.max(t.enum.indexOf(t.default), 0) : t.enum.indexOf(old)
        if (i < 0) fail('not_in_enum')
        next = t.enum[Math.max(0, Math.min(t.enum.length - 1, i + v))]
      } else {
        if (old != null && typeof old !== 'number') fail('not_numeric')
        next = (old ?? 0) + v
        if (!Number.isFinite(next)) fail('not_numeric')
      }
      break
    case 'merge':
      if (!object(old ?? {}) || !object(v ?? {})) fail('not_a_map')
      next = merge(old ?? {}, (v ?? {}) as Obj, o.key)
      break
    case 'patch':
      next = patch(old, v)
      break
    case 'delete':
      if (old === null) next = null
      else if (object(old)) {
        next = old
        delete next[canonical(t, String(v))]
      } else if (Array.isArray(old) && t.key) next = old.filter((x) => !equals(x[t.key], v!))
      else fail('not_keyed')
      break
    case 'push':
    case 'pop':
    case 'shift':
    case 'replace':
    case 'remove':
    case 'upsert':
      next = old ?? []
      if (!Array.isArray(next)) fail('not_a_list')
      if (o.op === 'remove') next = next.filter((x: any) => !equals(x, v!))
      else if (o.op === 'replace')
        next = next.map((x: any) => (equals(x, v!) ? structuredClone(o.with) : x))
      else if (o.op === 'upsert') {
        if (!t.key || !object(v) || own(v, t.key) == null) fail('not_keyed')
        const i = next.findIndex((x: any) => object(x) && equals(x[t.key], (v as Obj)[t.key]))
        if (i < 0) next.push(structuredClone(v))
        else next[i] = { ...next[i], ...v }
      } else if (o.op === 'push') next.push(structuredClone(v))
      else next[o.op]()
      break
    default:
      fail('path')
  }
  put(dest, k, next)
  put(bucket, name, conform(decl, box.value, own(group(base, ns), name)))
  return true
}
