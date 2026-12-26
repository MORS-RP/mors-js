import { conditions } from './conditions.js'
import { stageLore } from './state.js'
import type { Rules } from './operations.js'
import { portable, splitmix64 } from '@mors-rp/logic'
import { folding, loreSchema, lore2Schema } from './validators.js'
import {
  map,
  list,
  object,
  parse,
  inspect,
  cyclic,
  unique,
  diag,
  names,
  cmp,
  bindingKinds,
  defaultRanks,
  count,
  type Obj,
  type Names,
  type Counter,
  type Diagnostic,
} from './common.js'
import { regex } from './regex.js'
export interface Binding {
  binding: string
  kind: 'chat' | 'persona' | 'character' | 'global'
  rank?: number
  json: unknown
}
export type Book = Required<Omit<Binding, 'json'>> & { json: Obj; implicitRank?: true }
export type Ref = { binding: string; entry: string }
export type LoreBudget = { tokens?: number; max_entries?: number; context_fraction?: number }
export interface LoreInput {
  seed: string
  preset?: Obj
  state?: Partial<import('./common.js').State>
  stateLevel?: import('./common.js').StateLevel
  global?: Obj
  lore?: {
    exclude?: string[]
    budget?: Pick<LoreBudget, 'max_entries' | 'tokens'>
    entries?: Record<string, { enabled: boolean }>
  }
  profile?: 'extended' | 'keyword'
  names?: Names
  chat?: { name: string; role: string; text: string; activated?: string[]; hidden?: boolean }[]
  sources?: Record<string, string>
  manual?: string[]
  evidence?: (Ref & { score?: number })[]
  greeting?: number
  message_count?: number
  placed?: { slots?: string[]; outlets?: string[] }
  author_note?: boolean
  budget?: LoreBudget
  context?: { tokens: number }
  countTokens?: Counter
  timeoutMs?: number
}
export interface Entry {
  index: number
  id: string
  ref: string
  book: Book
  data: Obj
  a: Obj
  namespace: string
  order: number
  errors: Set<string>
  warnings: Set<string>
  patterns: string[]
}
type Group = { name: string; members: Entry[]; select?: string }
export interface Books {
  books: Book[]
  entries: Entry[]
  groups: Group[]
  diagnostics: Diagnostic[]
  ok: boolean
}
export const refOf = (ref: string): Ref => ({
  binding: ref.slice(0, ref.indexOf('/')),
  entry: ref.slice(ref.indexOf('/') + 1),
})
const nfc = (s: string) => s.normalize('NFC')
const strings = (a: any) =>
  list(a)
    .filter((k): k is string => typeof k === 'string')
    .map(nfc)
const order = (x: Entry, y: Entry) =>
  x.book.rank - y.book.rank || cmp(x.book.binding, y.book.binding) || cmp(x.id, y.id)
const weight = (e: Entry) => (typeof e.a.group?.weight === 'number' ? e.a.group.weight : 100)
export function loadLorebooks(bindings: Binding[]): Books {
  const books: Book[] = [],
    entries: Entry[] = [],
    diagnostics: Diagnostic[] = [],
    seen = new Set<string>(),
    groups = new Map<string, Group>()
  for (const b of bindings) {
    if (typeof b.binding !== 'string' || !b.binding || b.binding.includes('/') || seen.has(b.binding))
      throw Error('Expected unique binding ids without /')
    if (!bindingKinds.includes(b.kind) || (b.rank != null && !Number.isSafeInteger(b.rank)))
      throw Error('Expected a binding kind and optional integer rank')
    seen.add(b.binding)
    const json = parse(b.json),
      binding = b.binding
    const indices = new Set<number>(),
      reserved = new Set<number>()
    inspect(json, true, (p, _v, r) => {
      if (r) reserved.add(Number(/^\/entries\/(\d+)\//.exec(p)?.[1] ?? -1))
    })
    let invalid = false
    const schema = json?.version === '0.2' ? lore2Schema : loreSchema
    if (!schema(json))
      for (const e of (schema as any).errors) {
        const m = /^\/entries\/(\d+)(?:\/|$)/.exec(e.instancePath)
        if (m) indices.add(+m[1])
        else invalid = true
      }
    if (invalid || reserved.has(-1)) {
      for (const check of [...(invalid ? ['schema'] : []), ...(reserved.size ? ['reserved_name'] : [])])
        diagnostics.push({ ...diag('lore.invalid', undefined, undefined, { check }), ref: binding })
      continue
    }
    const book: Book = {
      binding,
      kind: b.kind,
      rank: b.rank ?? 0,
      ...(b.rank == null && { implicitRank: true }),
      json,
    }
    books.push(book)
    const ids = new Map<string, number>(),
      parents = new Map<string, string[]>()
    for (const e of json.entries)
      if (typeof e?.id === 'string' && e.id) {
        ids.set(e.id, (ids.get(e.id) ?? 0) + 1)
        parents.set(e.id, e.parent ? [e.parent] : [])
      }
    const cycle = cyclic(parents)
    for (const [index, value] of json.entries.entries()) {
      const data = object(value) ? value : {},
        id = typeof data.id === 'string' ? data.id : '',
        a = data.activation ?? {}
      const errors = new Set<string>(),
        warnings = new Set<string>(),
        patterns: string[] = []
      if (indices.has(index)) errors.add('schema')
      if (reserved.has(index)) errors.add('reserved_name')
      if ((ids.get(id) ?? 0) > 1) errors.add('duplicate_id')
      if (a.window?.min_messages > a.window?.max_messages) errors.add('window_range')
      if (typeof data.parent === 'string' && !ids.has(data.parent)) warnings.add('unknown_parent')
      if (cycle.has(id)) warnings.add('parent_cycle')
      for (const t of list(a.triggers))
        if (t?.type === 'regex' && typeof t.pattern === 'string') {
          const flags = t.flags === undefined ? '' : t.flags,
            valid = typeof flags === 'string' && /^[imsu]*$/.test(flags)
          if (!portable(t.pattern) || (valid && new Set(flags).size !== flags.length)) {
            errors.add('regex_pattern')
            patterns.push(t.pattern)
          } else if (valid)
            try {
              if (new RegExp(t.pattern, flags.replace('u', '') + 'u').test(''))
                warnings.add('empty_match')
            } catch {
              errors.add('regex_pattern')
              patterns.push(t.pattern)
            }
        }
      const namespace = json.book.namespace ? 'n' + nfc(json.book.namespace) : 'b' + binding
      const entry = {
        index,
        id,
        ref: id ? binding + '/' + id : binding,
        book,
        data,
        a,
        namespace,
        order: data.order ?? 100,
        errors,
        warnings,
        patterns: unique(patterns),
      }
      entries.push(entry)
      for (const name of unique(strings(a.group?.names))) {
        const key = JSON.stringify([namespace, name])
        if (!groups.has(key)) groups.set(key, { name, members: [] })
        groups.get(key)!.members.push(entry)
      }
    }
  }
  const ranks = defaultRanks(books)
  for (const [i, book] of books.entries()) if (book.implicitRank) book.rank = ranks[i]
  if (books.some((b) => b.json.version === '0.2')) {
    const checks = conditions(
      { books, entries, groups: [], ok: true, diagnostics },
      { seed: '0' },
      diagnostics,
      undefined,
      true,
    )
    for (const entry of entries) if (checks.forEntry(entry).invalid) entry.errors.add('condition')
  }
  const sorted = [...groups.values()].sort((x, y) => cmp(x.name, y.name))
  for (const g of sorted) {
    const first = g.members.sort(order).find((e) => !e.errors.size)
    if (!first) continue
    g.select = first.a.group.select ?? 'weight'
    for (const e of g.members)
      if ((e.a.group.select ?? 'weight') !== g.select) e.warnings.add('group_select')
  }
  for (const g of sorted)
    if (
      g.select === 'weight' &&
      !g.members[0].book.json.book.namespace &&
      g.members.every((e) => !weight(e))
    )
      for (const e of g.members) e.errors.add('zero_weights')
  for (const e of entries)
    for (const checks of [e.errors, e.warnings])
      for (const check of checks) {
        if (check === 'condition') continue
        const data = { check, ...(!e.id && { index: e.index }) }
        diagnostics.push({
          ...diag(checks === e.errors ? 'lore.invalid' : 'lore.lint', undefined, undefined, data),
          ref: e.ref,
        })
      }
  return {
    books,
    entries,
    groups: sorted,
    diagnostics,
    ok: !diagnostics.some((d) => d.level === 'error'),
  }
}
export function addressed(seed: string, address: string[]) {
  let h = 0xcbf29ce484222325n
  for (const x of new TextEncoder().encode(address.join('\0')))
    h = BigInt.asUintN(64, (h ^ BigInt(x)) * 0x100000001b3n)
  return { h: '0x' + h.toString(16).padStart(16, '0'), ...splitmix64(BigInt(seed) ^ h, 0) }
}
export function choose<T>(members: T[], get: (m: T) => number, roll: () => number) {
  const total = members.reduce((s, m) => s + get(m), 0)
  if (!total || members.length < 2) return members[0]
  const cutoff = roll() * total
  let sum = 0
  return members.find((m) => (sum += get(m)) > cutoff) ?? members.at(-1)!
}
const fold = (s: string) =>
  [...nfc(s)]
    .map((c) => folding.get(c) ?? c)
    .join('')
    .normalize('NFC')
const joined = (c: string) =>
  /[\p{L}\p{M}\p{N}\p{Pc}]/u.test(c) &&
  !/[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u.test(
    c,
  )
function matches(buffer: string, key: any, whole: boolean, found?: (from: number, to: number) => void) {
  let matched = false
  const normalize = key.case_sensitive ? nfc : fold,
    s = normalize(buffer),
    k = normalize(key.text ?? key)
  if (!found && !(key.whole_words ?? whole)) return s.includes(k)
  for (let i = s.indexOf(k); i >= 0 && i <= s.length; i = s.indexOf(k, i + 1)) {
    if (
      !(key.whole_words ?? whole) ||
      (!joined(s.slice(0, i).match(/.$/u)?.[0] ?? '') &&
        (key.prefix || !joined(s.slice(i + k.length).match(/^./u)?.[0] ?? '')))
    ) {
      if (!found) return true
      matched = true
      found(i, i + k.length)
    }
    if (i === s.length) break
  }
  return matched
}
export const slots =
  'before_character after_character before_examples after_examples before_scenario after_scenario author_note_top author_note_bottom prompt_top prompt_bottom before_chat personality_append scenario_append'.split(
    ' ',
  )
export interface Placed {
  binding: string
  id: string
  content: string
  joiner: string
  order: number
  depth?: number
  role?: string
  slot: string
}
export function place(
  slot: string,
  input: Pick<LoreInput, 'placed' | 'author_note' | 'profile'>,
  diagnostics: Diagnostic[],
) {
  const keyword = input.profile === 'keyword'
  const has = (s: string) => !input.placed?.slots || input.placed.slots.includes(s)
  const note = slot.startsWith('author_note_')
  if (note && input.author_note === false) return null
  if (slot.startsWith('at_depth:') || (!keyword && (note || slot.endsWith('_append')))) return slot
  const named = slot.startsWith('named:')
  if (
    named
      ? !input.placed?.outlets || input.placed.outlets.includes(slot.slice(6))
      : has(slot) && (!keyword || slots.indexOf(slot) < 2)
  )
    return slot
  const fallback = named ? null : (slots.slice(0, 2).reverse().find(has) ?? null)
  if (!diagnostics.some((d) => d.code === 'lore.unbound_anchor' && d.data?.slot === slot))
    diagnostics.push(diag('lore.unbound_anchor', undefined, undefined, { slot, fallback }))
  return fallback
}
export function join(entries: Placed[] = []) {
  return entries
    .filter((e) => e.content)
    .map((e, i) => (i ? e.joiner : '') + e.content)
    .join('')
}
interface Candidate extends Entry {
  decision: Obj
  scan: Obj
  content: string
  parts: string[]
  sticky: boolean
  cooldown: number
  eligible: boolean
  selected: boolean
  score: number
  pass: number
  excluded?: Obj
}
export function included(loaded: Books, lore?: LoreInput['lore']) {
  const excluded = new Set(lore?.exclude)
  if (!excluded.size || !loaded.books.some((b) => excluded.has(b.binding))) return loaded
  return loadLorebooks(
    loaded.books
      .filter((b) => !excluded.has(b.binding))
      .map((b) => (b.implicitRank ? { ...b, rank: undefined } : b)),
  )
}
export async function activate(loaded: Books, input: LoreInput, provided?: Rules) {
  loaded = included(loaded, input.lore)
  if (input.lore?.budget) {
    const budget = { ...input.budget, ...input.lore.budget }
    if (input.lore.budget.tokens != null) delete budget.context_fraction
    input = { ...input, budget }
  }
  const diagnostics: Diagnostic[] = [],
    rolls: { address: string[]; u: number }[] = [],
    keyword = input.profile === 'keyword'
  const chat = (input.chat ?? []).filter((m) => !m.hidden),
    history = (input.chat ?? []).flatMap((m) => (m.activated ? [m.activated] : []))
  const roll = (address: string[]) => {
    const { u } = addressed(input.seed, address)
    rolls.push({ address, u })
    return u
  }
  function stop(e: Candidate, stage: string, reason: string, extra: Obj = {}) {
    e.eligible = false
    e.selected = false
    if (stage === 'eligibility') e.decision = { entry: e.ref }
    Object.assign(e.decision, { result: 'stopped', stage, reason }, extra)
  }
  const conditionsOf = conditions(loaded, input, diagnostics, provided)
  const all = loaded.entries
    .filter((e) => e.id)
    .map((e): Candidate => {
      const { a, ref, book, data } = e,
        scan = {
          depth: 2,
          include_names: true,
          sources: ['chat'],
          whole_words: true,
          max_recursion: 3,
          ...book.json.scan,
          ...(!e.errors.size && a.scan),
        }
      const parts: string[] = []
      if (scan.sources.includes('chat') && scan.depth)
        for (const m of chat.slice(scan.depth === 'all' ? 0 : -scan.depth))
          parts.push(
            (scan.include_names && ['user', 'assistant'].includes(m.role) ? m.name + ': ' : '') + m.text,
          )
      for (const k of ['character', 'persona', 'scenario'])
        if (scan.sources.includes(k)) parts.push(input.sources?.[k] ?? '')
      const duration = a.timing?.sticky ?? 0
      let fire = -Infinity
      history.forEach((set, i) => {
        if (i - fire > duration && set.includes(ref)) fire = i
      })
      const age = history.length - fire,
        sticky = age <= duration,
        cooldown = duration + (a.timing?.cooldown ?? 0) - age
      const c: Candidate = {
        ...e,
        decision: { entry: ref },
        scan,
        parts,
        content: typeof data.content === 'string' ? names(data.content, input.names) : '',
        eligible: true,
        selected: false,
        score: 0,
        pass: 0,
        sticky,
        cooldown,
      }
      const gates = conditionsOf.forEntry(e)
      const unsupported = new Set<string>()
      if (gates.unsupported) unsupported.add('when')
      if (keyword) {
        if (a.probability < 1) unsupported.add('probability')
        if (a.group) unsupported.add('group')
        if (duration || a.timing?.cooldown || a.timing?.max_activations != null)
          unsupported.add('timing')
        for (const t of list(a.triggers)) if (['tag', 'regex'].includes(t?.type)) unsupported.add(t.type)
        if (['named', 'at_depth'].includes(data.placement?.slot)) unsupported.add('slot')
      }
      if (e.errors.size || gates.invalid)
        stop(c, 'eligibility', 'invalid', e.patterns.length ? { regex_errors: e.patterns } : {})
      else if ((input.lore?.entries?.[ref]?.enabled ?? data.enabled) === false)
        stop(c, 'eligibility', 'disabled')
      else if (unsupported.size) {
        stop(c, 'eligibility', 'unsupported_condition')
        for (const feature of unsupported)
          diagnostics.push({ ...diag('lore.unsupported', undefined, undefined, { feature }), ref })
      } else if (book.json.version === '0.2' && gates.count >= a.timing?.max_activations)
        stop(c, 'eligibility', 'max_activations')
      else if (!gates.passes()) stop(c, 'eligibility', 'state_condition')
      else if (a.mode === 'manual' && !sticky && !input.manual?.includes(ref))
        stop(c, 'eligibility', 'manual_not_requested')
      if (sticky && c.eligible) c.decision.timers = { sticky_left: duration - age }
      return c
    })
  const sorted = [...all].sort(order),
    selected: Candidate[] = [],
    byEntry = new Map(all.map((c) => [c.data, c]))
  let passes = 0,
    previous: Candidate[] = []
  for (let p = 0; ; p++) {
    const pending = sorted.filter((c) => c.eligible && (!p || c.a.mode === 'triggered'))
    const allowed = (c: Candidate) => c.scan.max_recursion === 'unlimited' || c.scan.max_recursion >= p
    const running =
      !p ||
      pending.some(
        (c) =>
          allowed(c) &&
          list(c.a.triggers).some(
            (t) => t.type === 'tag' || c.a.recursion?.triggerable_by_lore !== false,
          ),
      )
    if (running) passes++
    const buffer = selected.filter((c) => c.a.recursion?.can_trigger !== false)
    const next = new Set<Candidate>()
    for (const c of pending) {
      const { a, scan, decision: d, ref } = c
      let via = c.sticky
        ? 'sticky'
        : a.mode === 'manual'
          ? 'manual'
          : a.mode === 'always'
            ? 'constant'
            : !p &&
                a.retrieval &&
                input.evidence?.some((x) => x.binding === c.book.binding && x.entry === c.id)
              ? 'semantic'
              : ''
      const origins = new Set<Candidate>(),
        keys = new Set<string>(),
        primary = new Set<string>()
      let rx = 0,
        tags = 0
      // Map a match on the combined buffer back to the contributing entries.
      // Folding may change a string's length, so compute offsets in the same form.
      function provenance(normalize: (s: string) => string) {
        if (!p) return
        let at = c.parts.reduce((n, part) => n + normalize(part).length + 1, 0)
        const spans = buffer.map((entry) => {
          const start = at,
            end = start + normalize(entry.content).length
          at = end + 1
          return { entry, start, end }
        })
        let cursor = 0
        return (from: number, to: number) => {
          while (cursor < spans.length && spans[cursor].end < from) cursor++
          for (let i = cursor; i < spans.length && spans[i].start <= to; i++) {
            const span = spans[i]
            if (
              (span.start < to && span.end > from) ||
              from === to ||
              from === span.end ||
              to === span.start
            )
              origins.add(span.entry)
          }
        }
      }
      const text = nfc(
        [...c.parts, ...(p && buffer.length ? [buffer.map((x) => x.content).join('\n')] : [])].join(
          '\n',
        ),
      )
      if (!via && a.mode === 'triggered') {
        for (const [i, t] of list(a.triggers).entries()) {
          if (t.type === 'tag') {
            const emitters = previous.filter(
              (x) => x.namespace === c.namespace && strings(x.a.emits).includes(nfc(t.tag)),
            )
            if (emitters.length) {
              tags++
              emitters.forEach((e) => origins.add(e))
            }
          } else if (t.type === 'keyword') {
            for (const k of t.keys)
              if (matches(text, k, scan.whole_words, provenance(k.case_sensitive ? nfc : fold))) {
                keys.add(k.text ?? k)
                primary.add(k.text ?? k)
              }
          } else if (t.type === 'regex') {
            const result = await regex(
              { text, pattern: t.pattern, flags: (t.flags ?? '').replace('u', '') + 'u', test: true },
              input.timeoutMs,
            )
            if (result.error)
              diagnostics.push({
                ...diag('lore.regex_timeout', undefined, undefined, { trigger: i }),
                ref,
              })
            if (result.span) {
              rx++
              keys.add(t.pattern)
              provenance(nfc)?.(...result.span)
            }
          }
        }
        if (tags) via = 'tag'
        else if (keys.size) {
          if (p && a.recursion?.triggerable_by_lore === false) {
            if (running) c.excluded ??= { pass: p, matched_keys: [...keys] }
            continue
          }
          via = p ? 'recursion' : primary.size ? 'key' : 'regex'
        }
      }
      if (!via) continue
      c.eligible = false
      c.pass = p
      d.pass = p
      d.matched_keys = tags ? [] : [...keys]
      if (!allowed(c)) {
        stop(c, 'match', 'recursion_limit')
        continue
      }
      if (p && origins.size) d.woken_by = [...origins].map((x) => x.ref)
      c.score = primary.size + rx + tags
      if (!['sticky', 'manual'].includes(via)) {
        if (a.secondary && ['key', 'regex', 'recursion'].includes(via)) {
          const tests = a.secondary.keys.map((k: any) => matches(text, k, scan.whole_words)),
            logic = a.secondary.logic
          if (
            (logic.endsWith('all') ? tests.every(Boolean) : tests.some(Boolean)) ===
            logic.startsWith('not')
          ) {
            stop(c, 'match', 'secondary_logic')
            continue
          }
          if (!p) via = 'secondary'
        }
        const n = input.message_count ?? chat.length
        if (n < a.window?.min_messages || n > a.window?.max_messages) {
          stop(c, 'eligibility', 'window')
          continue
        }
        if (a.greetings?.length && !a.greetings.includes(input.greeting)) {
          stop(c, 'eligibility', 'greeting')
          continue
        }
        if (c.cooldown >= 0) {
          stop(c, 'eligibility', 'cooldown', { timers: { cooldown_left: c.cooldown } })
          continue
        }
        d.via = via
        if (a.probability < 1) {
          const u = a.probability === 0 ? 0 : roll(['prob', c.book.binding, c.id, String(p)])
          if (a.probability) d.roll = { needed: a.probability, value: Math.trunc(u * 1e10) / 1e10 }
          if (u >= a.probability) {
            stop(c, 'selection', 'chance')
            continue
          }
        }
      }
      d.via = via
      c.selected = true
      next.add(c)
    }
    const resolved = new Set<Candidate>()
    for (const g of loaded.groups) {
      const members = g.members
        .map((e) => byEntry.get(e.data))
        .filter((c): c is Candidate => !!c && c.selected)
      const candidates = members.filter(
        (c) => next.has(c) && !resolved.has(c) && !c.sticky && c.a.mode !== 'manual',
      )
      if (!candidates.length) continue
      let winner = members.find((c) => c.sticky) ?? members.find((c) => c.pass < p)
      if (!winner) {
        if (g.select === 'order') winner = candidates.reduce((x, y) => (y.order > x.order ? y : x))
        else {
          const max = Math.max(...candidates.map((c) => c.score))
          const pool = g.select === 'score' ? candidates.filter((c) => c.score === max) : candidates
          const ns = pool[0].namespace
          winner = choose(pool, weight, () =>
            roll([ns[0] === 'n' ? 'group' : 'lgroup', ns.slice(1), g.name, String(p)]),
          )
        }
      }
      for (const c of candidates) {
        resolved.add(c)
        if (c !== winner) {
          next.delete(c)
          stop(c, 'selection', 'group_lost', { group: { name: g.name, winner: winner.ref } })
        }
      }
    }
    previous = [...next]
    selected.push(...previous)
    if (!running || !previous.length || keyword) break
  }
  for (const c of all)
    if (c.eligible)
      stop(
        c,
        'match',
        c.excluded ? 'exclude_recursion' : 'no_key_match',
        c.excluded ?? { pass: 0, matched_keys: [] },
      )
  const budgetOrder = selected.sort(
    (x, y) =>
      Number(!!y.a.budget_exempt) - Number(!!x.a.budget_exempt) ||
      Number(y.a.mode === 'always') - Number(x.a.mode === 'always') ||
      (y.data.priority ?? 0) - (x.data.priority ?? 0) ||
      x.order - y.order ||
      order(x, y),
  )
  for (const c of selected) c.decision.cost = { units: (input.countTokens ?? count)(c.content, c.ref) }
  function walk(entries: Candidate[], b: LoreBudget = {}) {
    if (b.context_fraction != null && !input.context)
      throw Error('A context_fraction budget requires a context size')
    const limit =
      b.context_fraction != null
        ? Math.floor(b.context_fraction * input.context!.tokens)
        : (b.tokens ?? null)
    let used = 0,
      n = 0
    for (const c of entries) {
      const left = (limit ?? Infinity) - used,
        cost = c.decision.cost
      if (!c.a.budget_exempt && (limit === 0 || cost.units > left || n >= (b.max_entries ?? Infinity))) {
        if (limit != null) cost.left = left
        stop(c, 'admission', 'budget_cut')
        continue
      }
      used += cost.units
      if (!c.a.budget_exempt) n++
    }
    return { used, limit }
  }
  for (const b of loaded.books)
    walk(
      budgetOrder.filter((c) => c.book === b),
      b.json.scan?.budget,
    )
  const budget = walk(
    budgetOrder.filter((c) => c.selected),
    input.budget ?? {},
  )
  const placed = map<Placed[]>(),
    by_slot = map<string[]>(),
    texts = map<string>(),
    activated: string[] = []
  const admitted = selected.filter((c) => c.selected).sort((a, b) => a.order - b.order || order(a, b))
  const buckets = map<Candidate[]>(),
    remapped = new Set<Placed>()
  for (const c of admitted) {
    activated.push(c.ref)
    const { slot = 'after_character', depth, role = 'system', name } = c.data.placement ?? {}
    const key =
      slot === 'named'
        ? 'named:' + name
        : slot === 'at_depth'
          ? ['at_depth', depth, role].join(':')
          : slot
    ;(buckets[key] ??= []).push(c)
  }
  for (const key of Object.keys(buckets).sort((a, b) => slots.indexOf(a) - slots.indexOf(b))) {
    const dest = place(key, input, diagnostics)
    for (const c of buckets[key]) {
      const { slot = 'after_character', depth, role = 'system', name } = c.data.placement ?? {}
      const requested = {
        anchor: slot,
        ...(slot === 'at_depth' && { depth, role }),
        ...(slot === 'named' && { outlet: name }),
      }
      const status = !dest ? 'unbound' : !c.content ? 'empty' : dest === key ? 'bound' : 'remapped'
      c.decision.placement = { requested, status }
      if (!dest) {
        stop(c, 'placement', slot === 'named' ? 'unbound_outlet' : 'unbound_slot')
        continue
      }
      c.decision.result = c.content ? 'delivered' : 'fired_empty'
      const out = (placed[dest] ??= [])
      const item = {
        binding: c.book.binding,
        id: c.id,
        content: c.content,
        joiner: c.book.json.joiner ?? '\n',
        order: c.order,
        slot: dest,
        depth,
        role,
      }
      if (dest !== key) remapped.add(item)
      out.push(item)
    }
  }
  for (const [k, v] of Object.entries(placed)) {
    v.sort((a, b) => Number(remapped.has(a)) - Number(remapped.has(b)))
    by_slot[k] = v.filter((e) => e.content).map((e) => e.binding + '/' + e.id)
    texts[k] = join(v)
  }
  for (const item of conditionsOf.rules.effects)
    if (conditionsOf.unavailable.has(item.doc.binding) && !item.invalid && activated.includes(item.ref))
      diagnostics.push({
        ...diag('lore.unsupported', undefined, undefined, { feature: 'effects' }),
        ref: item.ref,
      })
  const effects =
    conditionsOf.enabled && !provided
      ? stageLore(conditionsOf.rules, conditionsOf.state, activated, diagnostics)
      : undefined
  return {
    lore_part: effects?.lore ?? [],
    staged: effects?.state,
    placed,
    by_slot,
    texts,
    decisions: all.map((e) => e.decision),
    activated,
    passes,
    budget,
    budget_used: budget.used,
    diagnostics,
    rolls,
  }
}
