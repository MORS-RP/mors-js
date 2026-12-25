import { compile, Scope, type Program, type Kind } from '@mors-rp/logic'
import { presetSchema } from './validators.js'
import {
  diag,
  object,
  own,
  map,
  parse,
  inspect,
  cyclic,
  pointer,
  position,
  unique,
  type Obj,
  type Diagnostic,
} from './common.js'
import { parts, portablePattern } from './patterns.js'

export interface Preset {
  json: Obj
  diagnostics: Diagnostic[]
  blocks: Obj[]
  options: Obj[]
  transforms: Obj[]
  captures: Obj[]
  choices: Obj
  types: Obj
  defaults: Obj
  slots: string[]
  outlets: string[]
  free(): void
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
function validate(o: Obj, v: any) {
  if (o.type === 'choice') {
    if (o.max === 1 ? v !== null && typeof v !== 'string' : !Array.isArray(v)) return 'type'
    const a = o.max === 1 ? (v === null ? [] : [v]) : v
    if (a.length < o.min || a.length > o.max) return 'count'
    if (unique(a).length !== a.length) return 'duplicate'
    if (a.some((x: any) => !o.values.includes(x))) return 'unknown'
  } else if (!fits(o.type, v) || v == null) return 'type'
  else if (
    (o.type === 'number' && (v < o.minimum || v > o.maximum || (o.integer && !Number.isInteger(v)))) ||
    (o.type === 'text' && [...v].length > o.max_length)
  )
    return 'range'
}
function optionsDefault(o: Obj, invalid: (check: string, path: string) => void) {
  let fallback: any = false
  if (o.type === 'choice') {
    o.min ??= 1
    o.max ??= Math.max(1, o.min)
    o.values = o.choices.map((c: Obj) => c.value)
    o.values.forEach((v: string, i: number) => {
      if (o.values.indexOf(v) !== i) invalid('duplicate_choice', 'choices/' + i + '/value')
    })
    if (o.min > o.max || o.max > o.values.length || o.max < 1) {
      invalid('choice_range', '')
      if (o.min > o.values.length || o.min > o.max) o.invalid = true
    }
    fallback = o.max === 1 ? (o.min ? o.values[0] : null) : o.values.slice(0, o.min)
    if (o.default !== undefined) {
      const a = Array.isArray(o.default) ? o.default : [o.default]
      if (o.max === 1 && a.length > 1) {
        invalid('option_default', 'default')
        return fallback
      }
      o.default = o.max === 1 ? (a[0] ?? null) : a
    }
  } else if (o.type === 'number') {
    if (o.minimum > o.maximum || (o.integer && Math.ceil(o.minimum) > Math.floor(o.maximum))) {
      invalid('number_range', '')
      o.invalid = true
      return null
    }
    fallback = o.minimum ?? 0
  } else if (o.type === 'text') fallback = ''
  const value = o.default ?? fallback
  if (validate(o, value)) {
    invalid('option_default', o.default === undefined ? '' : 'default')
    return fallback
  }
  return value
}
export function loadPreset(input: unknown): {
  ok: boolean
  preset: Preset | null
  diagnostics: Diagnostic[]
} {
  const json = parse(input),
    diagnostics: Diagnostic[] = [],
    programs: Program[] = []
  const invalid = (check: string, path?: string, id?: string) =>
    diagnostics.push(diag('preset.invalid', id, path, { check }))
  const valid = presetSchema(json)
  if (!valid) for (const e of (presetSchema as any).errors) invalid('schema', e.instancePath)
  if (json?.format === 'mors.preset')
    inspect(json, false, (path, v, reserved) => {
      const [, kind, index] = path.split('/'),
        item = json[kind]?.[index]
      const id =
        kind === 'variables'
          ? item?.name
          : ['options', 'blocks', 'captures', 'transforms'].includes(kind)
            ? item?.id
            : undefined
      if (reserved) invalid('reserved_name', path, id)
      if (
        valid &&
        typeof v === 'string' &&
        !/^\/(native|extensions)\//.test(path) &&
        !/(?:\/when|\/find|\/pattern)$/.test(path) &&
        /<%[\s\S]*%>/.test(v)
      )
        diagnostics.push(diag('foreign_template', id, path, undefined, position(v, v.indexOf('<%'))))
    })
  if (!valid) return { ok: false, preset: null, diagnostics }
  const defaults: Obj = { chat: map(), turn: map(), global: map() },
    types: Obj = { chat: map(), turn: map(), global: map() }
  const profiles = new Set(['core']),
    groups = new Map<string, string[]>(),
    ids = new Set<string>(),
    sources = new Set<string>()
  const choices = map(),
    slots: string[] = [],
    outlets: string[] = []
  const items = (kind: string): Obj[] =>
    (json[kind] ?? []).map((x: Obj, i: number) => ({ ...x, path: '/' + kind + '/' + i }))
  for (const g of items('groups')) {
    if (groups.has(g.id)) invalid('duplicate_group', g.path + '/id')
    else groups.set(g.id, g.parent ? [g.parent] : [])
  }
  const loops = cyclic(groups)
  for (const g of items('groups')) {
    if (g.parent && !groups.has(g.parent)) invalid('unknown_group', g.path + '/parent')
    if (loops.has(g.id)) invalid('group_cycle', g.path + '/parent')
  }
  for (const v of items('variables')) {
    if (v.name in types[v.scope]) {
      invalid('duplicate_variable', v.path + '/name', v.name)
      continue
    }
    types[v.scope][v.name] = v.type ?? 'any'
    defaults[v.scope][v.name] = v.default ?? null
    if (v.scope === 'chat') profiles.add('state')
    if (!fits(v.type, v.default)) diagnostics.push(diag('logic.type', v.name, v.path + '/default'))
  }
  const options = items('options'),
    blocks = items('blocks'),
    captures = items('captures'),
    transforms = items('transforms')
  for (const item of [...options, ...blocks, ...captures, ...transforms]) {
    if (ids.has(item.id)) {
      invalid('duplicate_id', item.path + '/id', item.id)
      item.invalid = item.duplicate = true
    }
    ids.add(item.id)
    if (item.group && !groups.has(item.group)) invalid('unknown_group', item.path + '/group', item.id)
  }
  for (const b of blocks)
    if (b.toggle && !b.duplicate) options.push({ id: b.id, path: b.path, ...b.toggle, type: 'toggle' })
  for (const o of options) {
    o.fallback = optionsDefault(o, (check, key) => invalid(check, o.path + (key ? '/' + key : ''), o.id))
    if (o.type === 'choice' && !o.duplicate) choices[o.id] = o
  }
  const linter = new Scope({ chatTypes: types.chat, turnTypes: types.turn })
  function program(item: Obj, key: string, kind: Kind, source = item[key], offset = 0) {
    const p = compile(source, {
      kind,
      item: item.id,
      chatVars: Object.keys(types.chat),
      choiceOptions: Object.keys(choices),
      wrapper: !!item.source,
    })
    programs.push(p)
    if (p.diagnostics.length) item.invalid = true
    if (p.state) profiles.add('state')
    if (p.logic) profiles.add('logic')
    for (const d of [
      ...p.diagnostics,
      ...linter.lints(p),
      ...p.comparisons
        .filter((c) => choices[c.key]?.max > 1)
        .map((c) => ({ code: 'logic.type', pos: c.pos })),
    ])
      diagnostics.push(
        diag(
          d.code,
          item.id,
          item.path + '/' + key,
          undefined,
          position(item[key], offset + d.pos.offset),
        ),
      )
    return p
  }
  const graph = new Map<string, string[]>()
  for (const o of options) {
    if (o.when !== undefined) o.condition = program(o, 'when', 'option_when')
    if (!o.duplicate) graph.set(o.id, o.condition?.options ?? [])
  }
  const cycles = cyclic(graph)
  for (const o of options)
    if (cycles.has(o.id)) {
      invalid('option_cycle', o.path + '/when', o.id)
      o.invalid = true
    }
  for (const b of blocks) {
    if (b.when !== undefined) b.condition = program(b, 'when', 'condition')
    if (b.content !== undefined) b.template = program(b, 'content', 'template')
    if (b.evaluate && b.evaluate !== 'normal') profiles.add('logic')
    const s = b.source
    if (s) {
      const key = JSON.stringify([s.from, s.anchor, s.outlet, s.name])
      if (sources.has(key)) {
        invalid(s.from === 'history' ? 'history_blocks' : 'duplicate_source', b.path + '/source', b.id)
        b.invalid = true
      }
      sources.add(key)
      if (s.from === 'history' && b.override)
        diagnostics.push(diag('block.override_ignored', b.id, b.path + '/override'))
      if (s.from === 'lore' && !b.invalid) {
        if (s.anchor === 'named') outlets.push(s.outlet)
        else slots.push(s.anchor)
      }
    }
    const pl = b.placement
    if (pl?.by) {
      const choice = choices[pl.by]
      if (choice?.max !== 1) {
        invalid('placement_switch', b.path + '/placement/by', b.id)
        b.placement = pl.default
      } else
        for (const k in pl.cases)
          if (!choice.values.includes(k))
            invalid('placement_switch', b.path + '/placement/cases/' + pointer(k), b.id)
    }
  }
  if (!blocks.some((b) => !b.invalid && b.source?.from === 'history'))
    for (const b of blocks) {
      const p = b.placement
      if (p && [p, p.default, ...Object.values(p.cases ?? {})].some((x) => x?.position === 'depth'))
        diagnostics.push(diag('block.depth_without_history', b.id, b.path + '/placement'))
    }
  if (!slots.some((s) => s === 'before_character' || s === 'after_character'))
    diagnostics.push(diag('lore.unbound_anchor', undefined, '/blocks'))
  let native = false
  for (const item of [...captures, ...transforms]) {
    const capture = item.pattern !== undefined,
      key = capture ? 'pattern' : 'find'
    if (item.when !== undefined)
      item.condition = program(item, 'when', capture ? 'capture_when' : 'transform_when')
    let pattern = item.pattern,
      check = true
    if (capture) {
      item.ops.forEach((op: Obj, i: number) => {
        const [, name, part] = op.var.split('.'),
          path = item.path + '/ops/' + i + '/var'
        if (!(name in types.chat)) {
          invalid('capture_var', path, item.id)
          item.invalid = true
        } else if (part && !['any', 'map'].includes(types.chat[name]))
          diagnostics.push(diag('logic.type', item.id, path))
      })
    } else {
      item.replace ??= ''
      const split = (k: string) =>
        parts(item[k], k === 'find', item, diagnostics, (raw, offset) =>
          program(item, k, 'transform', raw, offset),
        )
      const find = split('find')
      item.findParts = find.out
      item.replaceParts = split('replace').out
      pattern = find.pattern
      check = find.valid
    }
    if (!check) continue
    const flags = item.flags ?? (capture ? '' : 'g')
    try {
      new RegExp(pattern, flags)
    } catch {
      invalid('regex_pattern', item.path + '/' + key, item.id)
      item.invalid = true
      continue
    }
    if (!portablePattern(pattern, flags)) {
      if (capture) {
        invalid('capture_not_portable', item.path + '/pattern', item.id)
        item.invalid = true
      } else {
        diagnostics.push(diag('transform.not_portable', item.id, item.path + '/find'))
        if (!item.invalid) native = true
      }
    } else if (item.profile === 'native')
      diagnostics.push({
        ...diag('transform.not_portable', item.id, item.path + '/profile'),
        level: 'info',
      })
  }
  linter.free()
  if (native && json.requires?.transforms === 'portable')
    diagnostics.push(diag('transform.not_portable', undefined, '/requires/transforms'))
  if (captures.length || json.requires?.state > 'S0') profiles.add('state')
  if (profiles.has('state')) profiles.add('logic')
  if (transforms.length) profiles.add('transforms')
  if (json.requires?.profiles && [...profiles].some((x) => !json.requires.profiles.includes(x)))
    diagnostics.push(diag('preset.profiles', undefined, '/requires/profiles'))
  const preset = {
    json,
    defaults,
    types,
    choices,
    slots,
    outlets,
    diagnostics,
    blocks,
    options: options.filter((o) => !o.duplicate),
    transforms,
    captures,
    free() {
      for (const p of programs.splice(0)) p.free()
    },
  }
  return { ok: !diagnostics.some((d) => d.level === 'error'), preset, diagnostics }
}
export function recordReads(
  result: ReturnType<Scope['run']>,
  meta: Obj,
  reads: Obj[],
  text?: string,
  offset = 0,
) {
  for (const { count = 1, pos, ...read } of result.reads) {
    reads.push({
      ...meta,
      ...read,
      pos: text ? position(text, offset + pos.offset) : pos,
      ...(count > 1 && { count }),
    })
  }
}
export function evaluate(
  scope: Scope,
  item: Obj,
  diagnostics: Diagnostic[],
  key = 'when',
  p: Program = item.condition,
  offset = 0,
) {
  const result = scope.run(p, false)
  for (const d of result.diagnostics)
    diagnostics.push(
      diag(d.code, item.id, item.path + '/' + key, d.data, position(item[key], offset + d.pos.offset)),
    )
  return result
}
export function resolve(preset: Preset, scope: Scope, selections: Obj, diagnostics: Diagnostic[]) {
  const values = map(),
    options = new Map(preset.options.map((o) => [o.id, o]))
  function visit(id: string) {
    const o = options.get(id)
    if (!o || id in values) return
    values[id] = o.type === 'toggle' ? false : null
    if (o.invalid) return
    if (o.condition) {
      o.condition.options.forEach(visit)
      scope.setRoot('opt', values)
      if (!evaluate(scope, o, diagnostics).truthy) return
    }
    const value = own(selections, id),
      reason = value === undefined ? null : validate(o, value)
    if (reason) diagnostics.push(diag('option.invalid_selection', o.id, o.path, { reason }))
    const v = reason || value === undefined ? o.fallback : value
    values[id] =
      o.type === 'choice' && o.max > 1 ? unique(o.values.filter((k: string) => v.includes(k))) : v
  }
  options.forEach((o) => visit(o.id))
  scope.setRoot('opt', values)
  return values
}
