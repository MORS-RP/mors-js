import { Scope, compile } from '@mors-rp/logic'
import { cmp, diag, type Obj, type Diagnostic } from './common.js'
import { accessErrors, bind, check, host, roots } from './binding.js'
import { initial } from './replay.js'
import type { Rules } from './operations.js'
import type { Books, Entry, LoreInput } from './lore.js'

export function conditions(
  loaded: Books,
  input: LoreInput,
  ds: Diagnostic[],
  provided?: Rules,
  loading = false,
) {
  const enabled = !!provided || !!input.stateLevel
  const findings: Diagnostic[] = []
  const rules =
    provided ??
    bind(
      {
        preset: input.preset ?? {},
        books: loaded.books.filter((b) => b.json.version === '0.2'),
        stateLevel: input.stateLevel,
        withoutPreset: !input.preset,
      },
      findings,
    )
  for (const d of findings) {
    const bindingFinding = [
      'state.namespace_conflict',
      'state.level',
      'state.missing_dependency',
      'state.denied',
    ].includes(d.code)
    if (!loading && !bindingFinding && /^\/(book|entries)\//.test(d.path ?? '')) continue
    if (!enabled && bindingFinding) continue
    ds.push({ ...d, ref: d.id })
  }
  const state = initial(rules, input.state),
    chat = input.chat ?? []
  const history = {
    count: input.message_count ?? chat.length,
    user_count: chat.filter((m) => m.role === 'user').length,
    assistant_count: chat.filter((m) => m.role === 'assistant').length,
  }
  const counts = new Map<string, number>()
  for (const m of chat)
    for (const ref of new Set(m.activated ?? [])) counts.set(ref, (counts.get(ref) ?? 0) + 1)
  const items: Obj[] = [],
    unavailable = new Set<string>()
  for (const d of rules.documents.filter((d) => d.kind === 'lore')) {
    const book = loaded.books.find((b) => b.binding === d.binding)!
    const j = book.json,
      namespace = j.book.namespace ? 'n' + j.book.namespace.normalize('NFC') : 'b' + d.binding
    const names = new Set<string>(j.entries.map((e: Obj) => e?.id))
    const frequencies = new Map([...names].map((id) => [id, counts.get(d.binding + '/' + id) ?? 0]))
    if (!enabled || d.refused) {
      unavailable.add(d.binding)
      if (!loading && d.data.captures?.length)
        ds.push({
          ...diag('lore.unsupported', undefined, undefined, { feature: 'captures' }),
          ref: d.binding,
        })
    }
    function add(source: unknown, path: string, ref: string, entry?: Obj, group?: string) {
      if (typeof source !== 'string') return
      const options = { ...check('condition', {}, false, true, true), item: ref }
      const p = compile(source, options)
      const errors = [...p.diagnostics, ...accessErrors(p, d, rules, names)]
      p.free()
      if (loading)
        for (const e of errors) ds.push({ ...diag(e.code, undefined, path, undefined, e.pos), ref })
      items.push({
        source,
        path,
        ref,
        options,
        doc: d,
        entry,
        group,
        namespace,
        frequencies,
        invalid: !!errors.length,
      })
    }
    add(j.book.when, '/book/when', d.binding)
    j.groups?.forEach((g: Obj, i: number) =>
      add(g.when, '/groups/' + i + '/when', d.binding, undefined, g.name.normalize('NFC')),
    )
    j.entries.forEach((e: Obj, i: number) =>
      add(e?.activation?.when, '/entries/' + i + '/activation/when', d.binding + '/' + e?.id, e),
    )
  }
  let work = 0,
    loops = 0
  function evaluate(item: Obj) {
    if (item.result != null) return item.result
    const { source, options, doc, frequencies, ref, path } = item
    const p = compile(source, options)
    const scope = new Scope({
      work,
      loops,
      roots: { ...roots(doc, state), global: input.global ?? {}, history },
      ...host(rules, doc, state, ds, {}, frequencies),
    })
    try {
      const result = scope.run(p, false)
      for (const d of result.diagnostics)
        ds.push({ ...diag(d.code, undefined, path, d.data, d.pos), ref })
      ;({ work, loops } = scope.state)
      return (item.result = !!result.truthy)
    } finally {
      scope.free()
      p.free()
    }
  }
  function forEntry(e: Entry) {
    const groups = new Set(
      (Array.isArray(e.a.group?.names) ? e.a.group.names : [])
        .filter((s: unknown) => typeof s === 'string')
        .map((s: string) => s.normalize('NFC')),
    )
    const list = items.filter((x) =>
      x.entry
        ? x.entry === e.data
        : x.group != null
          ? e.namespace === x.namespace && groups.has(x.group)
          : x.doc.binding === e.book.binding,
    )
    const rank = (x: Obj) => (x.entry ? 2 : x.group != null ? 1 : 0)
    list.sort((a, b) => rank(a) - rank(b) || cmp(a.group ?? '', b.group ?? ''))
    return {
      invalid: list.some((x) => x.invalid),
      unsupported: list.some((x) => unavailable.has(x.doc.binding)),
      passes: () => list.every(evaluate),
      count: counts.get(e.ref) ?? 0,
    }
  }
  return { forEntry, unavailable, rules, state, enabled }
}
