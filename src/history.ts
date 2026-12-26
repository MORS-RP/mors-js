import { compile, Scope } from '@mors-rp/logic'
import {
  diag,
  object,
  own,
  type Obj,
  type Commit,
  type Diagnostic,
  type Op,
  type StartCommit,
  type HistoryMessage,
  type State,
  type AgentPart,
  type StateLevel,
} from './common.js'
import { bind, host, check, accessErrors, roots } from './binding.js'
import { capture, manualBatch, manualEvent, stageLore, finishParts } from './state.js'
import { apply, group, pathInfo, same, target, variable, type Rules } from './operations.js'
import { current, active, derive, replay } from './replay.js'
import { stateSchema } from './validators.js'
import { digest, type HostEvent } from './trace.js'
import type { Binding } from './lore.js'

export interface StateChat {
  preset: Obj
  books?: Binding[]
  agents?: { key: string; continue?: boolean; declarations?: Obj }[]
  card?: Obj
  cards?: Obj[]
  start?: StartCommit
  history?: HistoryMessage[]
  stateLevel?: StateLevel
  versions?: Record<string, string>
  extensions?: Obj
  timeoutMs?: number
  global?: Obj
  options?: Obj
}
export type StateAction =
  | {
      kind: 'reply'
      type?: 'normal' | 'regenerate' | 'swipe' | 'continue'
      id?: string
      target?: string
      text: string
      status?: 'completed' | 'failed' | 'stopped'
      writes?: { block: string; target: string; value: import('@mors-rp/logic').Json }[]
      lore?: string[]
      picks?: State['picks']
      agents?: AgentPart[]
    }
  | { kind: 'send'; id: string; text: string }
  | {
      kind: 'greeting'
      id?: string
      target?: string
      text: string
      card_greeting: number
      member?: number
    }
  | { kind: 'manual'; ops: Op[] }
  | { kind: 'select_swipe'; target: string; swipe: number }
  | { kind: 'edit'; target: string; text: string }
  | { kind: 'reprocess'; target: string }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'fork'; at: string }
  | { kind: 'rebuild' | 'export' | 'head' }
  | ({ kind: 'bind' } & Partial<Pick<StateChat, 'preset' | 'books' | 'agents' | 'card' | 'cards'>>)
  | { kind: 'import'; document: unknown }
  | { kind: 'read'; template: string }

function seeds(card?: Obj, i?: number): Op[] {
  const data = card?.mors_state ?? card?.extensions?.mors_state ?? card?.data?.extensions?.mors_state
  return ((i == null ? data?.seeds : data?.greetings?.[i]) ?? []).map((s: Obj) => ({
    op: 'set',
    var: s.var,
    value: s.value,
  }))
}
export function cardSeeds(cards: Obj[]) {
  const seen = new Set<string>()
  const key = (o: Op) => {
    const a = pathInfo(undefined, o.var)
    return JSON.stringify([a.ns, a.name, ...a.keys])
  }
  return cards.flatMap((c) => {
    const ops = seeds(c).filter((o) => !seen.has(key(o)))
    ops.forEach((o) => seen.add(key(o)))
    return ops
  })
}
function fold(r: Rules, start: StartCommit, history: HistoryMessage[], ids: string[], event: Obj) {
  const path = active(history),
    remove = new Set(ids),
    kept: HistoryMessage[] = []
  const opening = path.findIndex((m) => m.kind !== 'greeting'),
    end = opening < 0 ? path.length : opening
  for (let i = 0; i < path.length;) {
    if (!remove.has(path[i].id)) {
      kept.push(history[i++])
      continue
    }
    const first = i
    while (i < path.length && remove.has(path[i].id)) i++
    if (i === path.length) {
      event.rolled_back = path.slice(first).map((m) => m.id)
      break
    }
    const greetings = i < end
    const t = derive(r, start, path.slice(0, greetings ? end : i), [], undefined, greetings).state
    const u = derive(
      r,
      start,
      [...active(kept), ...(greetings ? path.slice(i, end) : [])],
      [],
      undefined,
      greetings,
    ).state
    const ops: Op[] = []
    for (const [ns, d] of r.owners)
      for (const name of d.vars.keys()) {
        const value = group(t, ns)[name]
        if (!same(value, group(u, ns)[name]))
          ops.push(
            value == null
              ? { op: 'unset', var: variable(ns, name) }
              : { op: 'set', var: variable(ns, name), value },
          )
      }
    for (const v of [...new Set([...(u.locked ?? []), ...(t.locked ?? [])])].sort()) {
      if (!!t.locked?.includes(v) !== !!u.locked?.includes(v))
        ops.push({ op: t.locked?.includes(v) ? 'lock' : 'unlock', var: v })
    }
    const removed = path.slice(first, i)
    for (const m of removed) {
      const c = m.commit ?? {}
      const parts = [
        { ops: c.seeds },
        ...(c.lore ?? []),
        { ops: c.template },
        ...(c.captures ?? []),
        { ops: c.fallbacks },
        ...(c.agents ?? []),
        ...(greetings ? [] : (m.manual ?? [])),
      ]
      for (const part of parts)
        for (const o of part.ops ?? []) if (!r.owners.has(target(o.var).ns)) ops.push(o)
    }
    const picks = Object.fromEntries(
      Object.entries(t.picks).filter(([k, v]) => !same(v, own(u.picks, k))),
    )
    const batch = { ops, ...(Object.keys(picks).length && { picks }) }
    const previous = kept.at(-1) as Obj | undefined
    event.folds.push({
      deleted: removed.map((m) => m.id),
      message_id: greetings ? null : (previous?.id ?? null),
      ...(greetings ? { first: true } : previous?.swipes && { swipe: previous.active ?? 0 }),
      commit: batch,
    })
    const attachment = kept.length ? current(kept.at(-1)!) : start
    if (greetings) {
      ;(start.manual ??= []).unshift(batch)
      for (const m of removed)
        if (m.manual?.length) {
          event.moved.push({ from: m.id, to: previous?.id ?? null })
          ;(attachment.manual ??= []).push(...m.manual)
        }
    } else (attachment.manual ??= []).push(batch)
  }
  return kept
}
async function sha(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf), (n) => n.toString(16).padStart(2, '0')).join('')
}
function swipes(m: Obj): Obj[] {
  return m.swipes ?? [m]
}
async function snapshot(r: Rules, chat: StateChat, head: State) {
  const history = chat.history ?? [],
    last = history.at(-1) as Obj | undefined
  const position: Obj = { messages: history.length }
  if (last)
    position.last = { id: last.id, swipe: last.active ?? 0, sha256: await sha(current(last).content) }
  const doc: Obj = {
    format: 'mors.state',
    version: '0.1',
    owners: [...r.owners].map(([key, d]) => ({ key, kind: d.kind, id: d.id, state_version: d.version })),
    position,
    head,
    ...(object(r.level) ? r.level : { level: r.level }),
    ...(chat.extensions && { extensions: chat.extensions }),
  }
  if (doc.level === 'S2') {
    const messages = []
    for (const m of history as Obj[]) {
      const entries = []
      for (const s of swipes(m))
        entries.push({ commit: s.commit ?? {}, manual: s.manual ?? [], sha256: await sha(s.content) })
      messages.push({
        id: m.id,
        role: m.role === 'narrator' ? 'system' : m.role,
        greeting: m.kind === 'greeting',
        active: m.active ?? 0,
        swipes: entries,
      })
    }
    doc.log = { start: chat.start ?? {}, messages }
  }
  if (!stateSchema(doc))
    throw Error('Invalid state export ' + JSON.stringify((stateSchema as any).errors?.slice(0, 2)))
  return doc
}
async function restore(chat: StateChat, doc: Obj, ds: Diagnostic[]) {
  const warn = (reason: string) => {
    ds.push(diag('state.import', undefined, undefined, { reason }))
    return 'refused'
  }
  if (!stateSchema(doc)) return warn('format')
  const { owners, position, head, log } = doc,
    history: Obj[] = chat.history ?? []
  const keys = owners.map((o: Obj) => o.key),
    other = Object.keys(head.namespaces ?? {})
  if (
    new Set(keys).size !== keys.length ||
    keys.some((k: string) => k !== 'chat' && !other.includes(k)) ||
    other.some((k) => !keys.includes(k) || k === 'chat') ||
    (!keys.includes('chat') && Object.keys(head.chat).length) ||
    owners.some((o: Obj) => (o.key === 'chat') !== (o.kind === 'preset'))
  )
    return warn('owners')
  let match = true
  if (position.messages !== history.length || (log && log.messages.length !== history.length)) {
    match = false
    warn('count')
  } else {
    const last = history.at(-1)
    if (position.last?.swipe != null && position.last.swipe !== (last?.active ?? 0)) {
      match = false
      warn('swipe')
    }
    let mismatch = false
    for (const [i, m] of history.entries()) {
      const row = log?.messages[i],
        hash = row?.swipes[m.active ?? 0]?.sha256
      const end = m === last && position.last?.sha256
      if (!end && !hash) continue
      const actual = await sha(current(m).content)
      if ((hash && hash !== actual) || (end && end !== actual)) mismatch = true
    }
    if (mismatch) {
      match = false
      warn('hash')
    }
  }
  const use = match && log && !['S0', 'S1'].includes(String(chat.stateLevel))
  if (use) chat.start = log.start ?? {}
  else {
    if (!head.locked?.length) delete head.locked
    if (!Object.keys(head.namespaces ?? {}).length) delete head.namespaces
    chat.start = { base: head }
  }
  for (const [i, m] of history.entries())
    for (const [j, s] of swipes(m).entries()) {
      const record = use ? log.messages[i].swipes[j] : {}
      if (record == null) continue
      s.commit = record.commit ?? {}
      if (record.manual) s.manual = record.manual
      else delete s.manual
    }
  chat.extensions = doc.extensions
  chat.versions = Object.fromEntries(owners.map((o: Obj) => [o.key, o.state_version ?? '']))
  return use ? 'log' : 'head'
}
function versions(chat: StateChat, r: Rules, ds: Diagnostic[]) {
  const table = chat.versions ?? {}
  for (const [namespace, d] of r.owners) {
    const from = own(table, namespace)
    if (from !== undefined && from !== d.version)
      ds.push(
        diag('state.migrate', namespace, undefined, { namespace, kind: 'version', from, to: d.version }),
      )
  }
  chat.versions = { ...table, ...Object.fromEntries([...r.owners].map(([ns, d]) => [ns, d.version])) }
}
function appendSwipe(m: Obj) {
  if (!m.swipes) {
    const first: Obj = {}
    for (const k of ['content', 'raw', 'reasoning', 'card_greeting', 'commit', 'manual', 'activated'])
      if (k in m) {
        first[k] = m[k]
        delete m[k]
      }
    m.swipes = [first]
  }
  m.active = m.swipes.length
  m.swipes.push({})
  return current(m)
}
export function counts(path: Obj[]) {
  return {
    count: path.length,
    user_count: path.filter((m) => m.role === 'user').length,
    assistant_count: path.filter((m) => m.role === 'assistant').length,
  }
}
// One immutable transition. The caller owns the returned chat, including inactive swipes.
export async function stateStep(input: StateChat, action: StateAction) {
  const chat = structuredClone(input),
    step: Obj = structuredClone(action),
    ds: Diagnostic[] = []
  const history = (chat.history ??= []),
    start = (chat.start ??= {}),
    path = active(history)
  let rules = bind(chat, ds),
    output: string | undefined,
    exported: Obj | undefined,
    swipe: Obj | undefined
  versions(chat, rules, ds)
  let event: HostEvent | undefined
  const changes: Obj[] = [],
    actionStart = ds.length
  const address = (m: Obj) => ({ message_id: m.id, ...(m.swipes && { swipe: m.active ?? 0 }) })
  const s0 = rules.level === 'S0',
    ms = chat.timeoutMs ?? 100
  const baseline = (i = path.length) => derive(rules, start, path.slice(0, i)).state
  const index = (id: string) => {
    const i = path.findIndex((m) => m.id === id)
    if (i < 0) throw Error('Missing message ' + id)
    return i
  }
  const card = (m: Obj) => chat.cards?.[m.member ?? 0] ?? chat.card
  const context = (i: number) => ({
    history: counts(path.slice(0, i)),
    global: chat.global ?? {},
    opt: chat.options ?? {},
  })
  async function recapture(i: number, rebuild: boolean) {
    const m = active(history)[i],
      s = current(history[i])
    if (m.kind !== 'greeting' && m.role !== 'assistant' && m.role !== 'user') return s
    const base = derive(rules, start, active(history.slice(0, i))).state
    const source = m.kind === 'greeting' ? 'greeting' : m.role === 'user' ? 'user' : 'reply'
    const c: Commit = { ...m.commit }
    if (rebuild && source === 'greeting') {
      const ops = seeds(card(m), m.card_greeting ?? 0)
      if (ops.length) c.seeds = ops
      else delete c.seeds
    }
    const pre = replay(rules, base, { ...m, commit: c }, [], 'template')
    const result = await capture(
      rules,
      pre,
      rebuild ? (m.raw ?? m.content) : m.content,
      source,
      source === 'greeting' ? undefined : base,
      ms,
      ds,
      context(i),
    )
    delete c.captures
    delete c.capture_errors
    s.commit = { ...(source === 'reply' && { template: [], picks: {} }), ...c, ...result.parts }
    const record = { ...address(m), captures: result.records, before: m.commit ?? null, after: s.commit }
    if (rebuild) changes.push(record)
    else event = { kind: 'reprocess', ...record, text: m.content, reads: result.reads }
    return s
  }
  switch (step.kind) {
    case 'bind': {
      const { kind, ...docs } = step
      if (docs.cards) delete chat.card
      if (docs.card) delete chat.cards
      Object.assign(chat, docs)
      rules = bind(chat, ds, undefined, new Set(Object.keys(docs)))
      versions(chat, rules, ds)
      break
    }
    case 'import': {
      const fingerprint = await digest(step.document)
      const result = await restore(chat, step.document, ds)
      versions(chat, rules, ds)
      event = {
        kind: 'import',
        result,
        ...(object(step.document?.position) && { position: step.document.position }),
        ...(result !== 'refused' && {
          digest: fingerprint,
          start_state: derive(rules, chat.start).before,
        }),
      }
      break
    }
    case 'read': {
      const d = rules.documents[0],
        state = baseline()
      const scope = new Scope({
        roots: { ...roots(d, state), ...context(path.length) },
        ...host(rules, d, state, ds),
      })
      const p = compile(step.template, check('template'))
      try {
        const errors = [...p.diagnostics, ...accessErrors(p, d, rules)]
        for (const e of errors) ds.push(diag(e.code, undefined, undefined, undefined, e.pos))
        if (!errors.length) {
          const result = scope.run(p)
          output = result.output
          for (const e of result.diagnostics) ds.push(diag(e.code, undefined, undefined, e.data, e.pos))
        }
      } finally {
        scope.free()
        p.free()
      }
      break
    }
    case 'rebuild': {
      const before = start.seeds ?? []
      delete start.base
      start.seeds = cardSeeds(chat.cards ?? [chat.card ?? {}])
      for (let i = 0; i < path.length; i++) await recapture(i, true)
      event = {
        kind: 'rebuild',
        seeds: { before, after: start.seeds },
        messages: changes,
        start_state: derive(rules, start).before,
      }
      break
    }
    case 'reprocess':
      swipe = await recapture(index(step.target), false)
      break
    case 'edit':
    case 'select_swipe': {
      const m: Obj = history[index(step.target)]
      if (step.kind === 'select_swipe') {
        if (!swipes(m)[step.swipe]) throw Error('Missing swipe')
        m.active = step.swipe
        event = { kind: step.kind, ...address(m), swipe: step.swipe }
      }
      swipe = current(m)
      if (step.kind === 'edit') {
        event = {
          kind: 'edit',
          ...address(m),
          before: swipe.content,
          edited: step.text,
          stored: step.text,
          reads: [],
          transforms: [],
          unmatched: [],
          when_false: [],
        }
        swipe.content = step.text
        delete swipe.raw
      }
      break
    }
    case 'fork':
      event = { kind: 'fork', message_id: step.at }
      chat.history = history.slice(0, index(step.at) + 1)
      break
    case 'delete': {
      const ids = path.filter((m) => step.ids.includes(m.id)).map((m) => m.id)
      if (!ids.length || ids.length !== step.ids.length)
        throw Error('Expected distinct ids on the current path')
      event = { kind: 'delete', message_id: ids[0], ids, folds: [], moved: [], rolled_back: [] }
      chat.history = fold(rules, start, history, ids, event)
      break
    }
    case 'manual': {
      const before = baseline(),
        after = manualBatch(rules, before, step.ops, ds),
        last = path.at(-1)
      event = manualEvent(
        before,
        after ?? before,
        step.ops,
        ds,
        last?.id ?? null,
        last?.swipes ? (last.active ?? 0) : undefined,
      )
      if (after) {
        const at = history.length ? current(history.at(-1)!) : start
        ;(at.manual ??= []).push({ ops: step.ops })
      }
      break
    }
    case 'reply':
    case 'greeting':
    case 'send': {
      if (step.status === 'failed') break
      const greeting = step.kind === 'greeting',
        user = step.kind === 'send',
        continuing = step.type === 'continue',
        replace = greeting ? !!step.target : !!step.type && step.type !== 'normal'
      const i = replace ? index(step.target ?? path.at(-1)?.id) : path.length
      const m: Obj = replace
        ? history[i]
        : {
            id: step.id,
            role: user ? 'user' : 'assistant',
            ...(greeting && { kind: 'greeting', member: step.member }),
          }
      if ((replace && !greeting && m.role !== 'assistant') || (greeting && m.kind !== 'greeting'))
        throw Error('Wrong generation target')
      if (!replace) {
        if (!step.id || path.some((p) => p.id === step.id)) throw Error('Expected a new message id')
        history.push(m as HistoryMessage)
      }
      swipe = replace && !continuing ? appendSwipe(m) : current(m)
      if (greeting) swipe.card_greeting = step.card_greeting
      const old = continuing ? (swipe.commit ?? {}) : undefined
      const raw = (continuing ? (swipe.raw ?? swipe.content) : '') + step.text
      swipe.raw = raw
      if (step.status === 'stopped') {
        swipe.content = (continuing ? swipe.content : '') + step.text
        if (!continuing) swipe.commit = null
        break
      }
      const base = baseline(i),
        c: Commit = !s0 && (user || greeting) ? {} : { template: [], picks: {}, captures: [] }
      let state = structuredClone(base)
      if (greeting) {
        const ops = seeds(card(m), step.card_greeting)
        if (s0 && ops.length) ds.push(diag('state.unsupported'))
        else if (ops.length) c.seeds = ops
        state = replay(rules, base, { commit: c }, [], 'template')
      } else if (!user) {
        const { lore, state: staged } = stageLore(rules, base, step.lore ?? [], ds)
        if (lore.length) c.lore = lore
        state = structuredClone(staged)
        if (!s0) {
          c.template = [...(old?.template ?? [])]
          c.picks = { ...old?.picks, ...step.picks }
          state = replay(
            rules,
            state,
            { commit: { template: c.template, picks: c.picks } },
            [],
            'template',
            base,
          )
        }
        const unsupported = new Set<string>()
        for (const w of step.writes ?? []) {
          if (s0) {
            unsupported.add(w.block)
            continue
          }
          const op: Op = { op: 'set', var: w.target, value: w.value }
          try {
            apply(rules, state, op, 'preset', base, ds, w.block)
            c.template!.push(op)
          } catch (e) {
            const reason = (e as Error).message
            ds.push(
              reason === 'denied'
                ? diag('state.denied', target(op.var).ns, undefined, { var: op.var, writer: 'preset' })
                : diag(reason === 'size' ? 'logic.limit' : 'logic.type', w.block),
            )
          }
        }
        for (const id of unsupported) ds.push(diag('state.unsupported', id))
      }
      const result = await capture(
        rules,
        state,
        raw,
        user ? 'user' : greeting ? 'greeting' : 'reply',
        greeting ? undefined : base,
        ms,
        ds,
        context(i),
      )
      Object.assign(c, result.parts)
      if (step.kind === 'reply' && step.status !== 'stopped') swipe.activated = step.lore ?? []
      if (!user) finishParts(rules, result.state, greeting ? undefined : base, c, ds, old, step.agents)
      swipe.content = result.text
      swipe.commit = c
      if (user || greeting)
        event = {
          kind: step.kind,
          ...address(m),
          captures: result.records,
          commit: c,
          reads: result.reads,
          stored: result.text,
          ...(user
            ? { sent: raw, transforms: [], unmatched: [], when_false: [] }
            : { card_greeting: step.card_greeting, text: raw }),
        }
      break
    }
  }
  const state = derive(rules, chat.start, active(chat.history), ds).state
  if (step.kind === 'export') exported = await snapshot(rules, chat, state)
  if (event && !['select_swipe', 'fork'].includes(event.kind)) event.diagnostics = ds.slice(actionStart)
  return {
    chat,
    state,
    event,
    diagnostics: ds,
    output,
    export: exported,
    commit: (swipe?.commit ?? null) as Commit | null | undefined,
    stored: swipe?.content as string | undefined,
  }
}
