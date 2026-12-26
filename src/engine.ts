import { Scope, type Json, type Evaluation } from '@mors-rp/logic'
import {
  count,
  map,
  diag,
  own,
  names,
  cmp,
  type State,
  type Message,
  type HistoryMessage,
  type Obj,
  type Counter,
  type Diagnostic,
  type Commit,
  type Op,
  type Role,
} from './common.js'
import { evaluate, recordReads, resolve, type Preset } from './preset.js'
import { active, replay, derive } from './replay.js'
import { bind, host, roots as stateRoots } from './binding.js'
import { counts } from './history.js'
import { apply, target as opTarget } from './operations.js'
import { capture, stageLore, finishParts, type CaptureRecord } from './state.js'
import { Pipeline } from './transforms.js'
import { displayFragment } from './display.js'
import {
  activate,
  included,
  join,
  place,
  slots,
  type Books,
  type LoreInput,
  type Placed,
} from './lore.js'
import { adapt, layout, type Adapter, type Unit, type Insertion } from './layout.js'
import { produce, type TraceOptions, type HostEvent } from './trace.js'

export interface Input {
  preset: Preset
  books?: Books
  versions?: Record<string, string>
  stateBooks?: import('./lore.js').Binding[]
  start?: import('./common.js').StartCommit
  agents?: import('./history.js').StateChat['agents']
  selections?: Record<string, Json>
  global?: State['chat']
  state?: Partial<State>
  history?: HistoryMessage[]
  card?: {
    name?: string
    description?: string
    personality?: string
    scenario?: string
    tags?: string[]
    examples?: Message[][]
    depth_prompt?: { prompt: string; depth: number; order?: number; role?: Role }
    system_prompt?: string
    post_history_instructions?: string
  }
  persona?: { name?: string; description?: string; pronouns?: Record<string, string> | null }
  group?: { members: string[]; active: string[] } | null
  gen?: {
    type?: 'normal' | 'quiet' | 'impersonate' | 'swipe' | 'regenerate' | 'continue'
    group?: boolean
    speaker?: string
    target?: string | null
  }
  model?: {
    id?: string | null
    context?: number | null
    prefill?: boolean
    system_role?: boolean
    reasoning?: boolean
  }
  stateLevel?: import('./common.js').StateLevel
  allowOverrides?: boolean
  timeoutMs?: number
  seed?: string | bigint | (() => string | bigint)
  clock?: { instant: string; zone: string } | null | (() => { instant: string; zone: string })
  budget?: { limitTokens?: number | null; countTokens?: Counter; tokenizer?: string }
  loreSettings?: Pick<
    LoreInput,
    'manual' | 'evidence' | 'greeting' | 'budget' | 'context' | 'profile' | 'lore'
  >
  lore?: {
    anchors?: Record<string, Obj[]>
    named?: Record<string, Obj[]>
    at_depth?: Obj[]
    joiner?: string
  }
  channels?: Record<string, string>
  authorNote?: string | null
  memory?: string
  trace?: boolean | TraceOptions
}
export interface Reply {
  agents?: import('./common.js').AgentPart[]
  text: string
  id?: string
  includesPrefill?: boolean
  status?: 'completed' | 'stopped' | 'failed'
  keep?: boolean
  reasoning?: string | null
}
export interface BlockRecord {
  id: string
  ran: boolean
  reason: string | null
  phase?: string
  messages?: number[]
  units?: number
  placement?: { position: 'sequence' } | { position: 'depth'; depth: number; order: number }
}
export interface Assembly {
  messages: (Message & { index: number; origin: Obj; units: number })[]
  blocks: BlockRecord[]
  budget: { used: number; limit: number | null; overflowed: boolean }
  removed: Obj[]
  writes: (Evaluation['writes'][number] & { block: string })[]
  draws: (Evaluation['draws'][number] & { block: string })[]
  picks: (Evaluation['picks'][number] & { block: string; pos: Evaluation['draws'][number]['pos'] })[]
  reads: Obj[]
  options: Record<string, Json>
  staged: State
  snapshot: State
  diagnostics: Diagnostic[]
  transforms: Obj[]
  unmatched: Obj[]
  when_false: Obj[]
}
export interface Turn {
  messages: Message[]
  prefill: string
  prefillMessages: Message[]
  diagnostics: Diagnostic[]
  seed: string
  snapshot: State
  staged: State
  activated: string[]
  assembly: Assembly
  trace?: Obj
  toChatMessages(options: Adapter): { messages: Message[]; system?: string }
}
export interface Done {
  stored: string | null
  display: string | null
  commit: Commit | null
  diagnostics: Diagnostic[]
  trace?: Obj
  stateAfter: State
  raw: string
  activated?: string[]
  captures: CaptureRecord[]
  reasoning: { R: string; stored: string | null; display: string | null } | null
}
function time(clock: Obj | null) {
  if (!clock) return { date: null, time: null, weekday: null, zone: null }
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(clock.instant)) throw Error('Clock instant needs an offset')
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: clock.zone,
    hourCycle: 'h23',
    weekday: 'long',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
  const d = Object.fromEntries(f.formatToParts(new Date(clock.instant)).map((p) => [p.type, p.value]))
  return {
    date: [d.year, d.month, d.day].join('-'),
    time: d.hour + ':' + d.minute,
    weekday: d.weekday,
    zone: clock.zone,
  }
}
function start(input: Input, diagnostics: Diagnostic[]) {
  const p = input.preset,
    level = input.stateLevel ?? 'S2',
    s0 = level === 'S0'
  const seed = String(
    typeof input.seed === 'function'
      ? input.seed()
      : (input.seed ?? crypto.getRandomValues(new BigUint64Array(1))[0]),
  )
  const clock = typeof input.clock === 'function' ? input.clock() : (input.clock ?? null)
  const people = { char: input.card?.name ?? '', user: input.persona?.name ?? '' }
  const gen = {
    type: input.gen?.type ?? 'normal',
    speaker: input.gen?.speaker ?? people.char,
    group: input.gen?.group ?? false,
  }
  const model = {
    id: null,
    context: null,
    prefill: false,
    system_role: true,
    reasoning: false,
    ...input.model,
  }
  const field = (text?: string) => names(text?.trim() ?? '', people)
  const card = {
    name: people.char,
    description: field(input.card?.description),
    personality: field(input.card?.personality),
    scenario: field(input.card?.scenario),
    tags: input.card?.tags ?? [],
    system_prompt: input.allowOverrides === false ? '' : field(input.card?.system_prompt),
    post_history: input.allowOverrides === false ? '' : field(input.card?.post_history_instructions),
  }
  const persona = {
    name: people.user,
    description: field(input.persona?.description),
    pronouns: input.persona?.pronouns ?? null,
  }
  const path = active(input.history ?? [])
  const replacing = ['swipe', 'regenerate', 'continue'].includes(gen.type)
  const index = !replacing
    ? -1
    : input.gen?.target != null
      ? path.findIndex((m) => m.id === input.gen?.target)
      : path.at(-1)?.role === 'assistant'
        ? path.length - 1
        : -1
  const target = path[index],
    partial = gen.type === 'continue' ? target : undefined
  if (replacing && input.gen?.target != null && target?.role !== 'assistant')
    throw Error('Generation target must identify an assistant message')
  const prior = index < 0 ? path : path.slice(0, index),
    visible = prior.filter((m) => !m.hidden)
  const history: Obj = { count: visible.length }
  for (const role of ['user', 'assistant']) {
    const rows = visible.filter((m) => m.role === role)
    history[role + '_count'] = rows.length
    history['last_' + role] = rows.at(-1)?.content ?? null
  }
  const bindDiagnostics: Diagnostic[] = []
  const boundBooks = input.books && included(input.books, input.loreSettings?.lore)
  const rules = bind(
    {
      preset: p.json,
      books: input.stateBooks ?? boundBooks?.books.filter((b) => b.json.version === '0.2'),
      agents: input.agents,
      stateLevel: level,
    },
    bindDiagnostics,
    p,
    boundBooks ? new Set() : undefined,
  )
  for (const [namespace, d] of rules.owners) {
    const from = own(input.versions ?? {}, namespace)
    if (from !== undefined && from !== d.version)
      bindDiagnostics.push(
        diag('state.migrate', namespace, undefined, { namespace, kind: 'version', from, to: d.version }),
      )
  }
  diagnostics.push(...bindDiagnostics)
  const {
    state: baseline,
    after,
    before: start,
  } = derive(rules, input.start, prior, diagnostics, input.state)
  const snapshot = partial && !s0 ? replay(rules, baseline, partial, diagnostics, 'snapshot') : baseline
  const block: Obj = {}
  const roots = {
    ...people,
    gen,
    model,
    history,
    card,
    persona,
    group: input.group ?? { active: [], members: [] },
    time: time(clock),
    turn: p.defaults.turn,
    ...stateRoots(p.declarations, snapshot),
    global: input.global ?? {},
  }
  const config = {
    seed,
    roots,
    picks: s0 ? null : snapshot.picks,
    choices: p.choices,
    chatTypes: p.types.chat,
    turnTypes: p.types.turn,
    ignoreChat: s0,
    ...host(rules, p.declarations, baseline, diagnostics, block),
  }
  const scope = new Scope(config)
  const options = resolve(p, scope, input.selections ?? {}, diagnostics)
  return {
    rules,
    bindDiagnostics,
    block,
    boundBooks,
    p,
    seed,
    clock,
    people,
    gen,
    model,
    card,
    persona,
    scope,
    config,
    level,
    s0,
    options,
    prior,
    visible,
    after,
    baseline,
    snapshot,
    start,
    partial,
    target,
    ms: input.timeoutMs ?? 100,
  }
}
type Context = ReturnType<typeof start>
const speaker = (m: Obj, c: Context) =>
  m.name ?? (m.role === 'assistant' ? c.people.char : c.people.user)
function prefix(m: Obj, style: string | undefined, c: Context) {
  return ['user', 'assistant'].includes(m.role) &&
    (style === 'always' || ((style ?? 'group') === 'group' && c.gen.group))
    ? speaker(m, c) + ': '
    : ''
}
const ref = (e: Placed) => ({ binding: e.binding, entry: e.id })
const sw = (m: Obj) => (m.swipes?.length > 1 ? { swipe: m.active } : {})
async function prepareLore(input: Input, c: Context, pipe: Pipeline, cost: Counter) {
  const placed = { slots: c.p.slots, outlets: c.p.outlets },
    author_note = input.authorNote != null
  const buckets = map<Placed[]>(),
    diagnostics = pipe.diagnostics
  let activation: Awaited<ReturnType<typeof activate>> | undefined
  if (input.books) {
    activation = await activate(
      c.boundBooks!,
      {
        context: c.model.context != null ? { tokens: c.model.context } : undefined,
        ...input.loreSettings,
        state: c.snapshot,
        global: input.global,
        placed,
        author_note,
        seed: c.seed,
        timeoutMs: c.ms,
        countTokens: cost,
        names: c.people,
        chat: c.prior.map((m) => ({
          name: speaker(m, c),
          role: m.role,
          text: m.content,
          activated: m.activated,
          hidden: m.hidden,
        })),
        sources: {
          character: c.card.description + '\n' + c.card.personality,
          scenario: c.card.scenario,
          persona: c.persona.description,
        },
      },
      c.rules,
    )
    diagnostics.push(...activation.diagnostics)
    Object.assign(buckets, activation.placed)
  } else if (input.lore) {
    const { anchors = {}, named = {}, at_depth = [], joiner = '\n' } = input.lore
    const add = (slot: string, entry: Obj, requested = slot) => {
      const list = (buckets[slot] ??= [])
      list.push({
        id: entry.id,
        binding: entry.binding ?? 'input',
        order: entry.order ?? 100,
        joiner,
        slot: requested,
        role: entry.role,
        depth: entry.depth,
        content: names(entry.content, c.people),
      })
    }
    for (const key of [...slots, ...Object.keys(named).map((k) => 'named:' + k)]) {
      const entries = key.startsWith('named:') ? named[key.slice(6)] : anchors[key]
      if (!entries?.length) continue
      const dest = place(key, { placed, author_note }, diagnostics)
      if (dest) for (const e of entries) add(dest, e, key)
    }
    for (const [key, a] of Object.entries(buckets))
      a.sort((x, y) => Number(y.slot === key) - Number(x.slot === key))
    for (const e of at_depth) add('at_depth', e)
  }
  const keys = Object.keys(buckets)
  function rank(k: string) {
    return k.startsWith('at_depth') ? 100 : k.startsWith('named:') ? 10.5 : slots.indexOf(k)
  }
  const ordered = keys.sort((a, b) => rank(a) - rank(b) || (a.startsWith('named:') ? cmp(a, b) : 0))
  const depth: Placed[] = []
  for (const k of ordered)
    for (const e of buckets[k]) {
      e.content = await pipe.run(e.content, 'lore', 'prompt', { lore: ref(e) })
      if (k.startsWith('at_depth') && e.content) depth.push(e)
    }
  const carried = map<Placed[]>(),
    get = (k: string) => buckets[k]?.filter((e) => e.content) ?? []
  for (const field of ['personality', 'scenario'] as const) {
    const key = field + '_append',
      text = join(get(key))
    if (text.trim()) {
      carried['card.' + field] = get(key)
      c.card[field] = (c.card[field].trim() ? c.card[field] + '\n\n' : '') + text
    }
  }
  c.scope.setRoot('card', c.card)
  const note = (k: string) => (c.p.slots.includes(k) || !join(get(k)).trim() ? [] : get(k))
  const top = note('author_note_top'),
    bottom = note('author_note_bottom')
  carried.author_note = [...top, ...bottom]
  const authorNote = [join(top), input.authorNote, join(bottom)].filter((x) => x?.trim()).join('\n')
  return {
    depth,
    activation,
    buckets,
    source(b: Obj) {
      const s = b.source,
        k = s.from
      if (k === 'lore') {
        const entries = get(s.anchor === 'named' ? 'named:' + s.outlet : s.anchor)
        return { text: join(entries), entries }
      }
      if (k === 'channel' && !Object.hasOwn(input.channels ?? {}, s.name))
        diagnostics.push(diag('source.unknown_channel', b.id, b.path + '/source/name'))
      const text =
        k === 'channel'
          ? (own(input.channels ?? {}, s.name) ?? '')
          : k === 'author_note'
            ? authorNote
            : k === 'memory'
              ? (input.memory ?? '')
              : k === 'persona.description'
                ? c.persona.description
                : (c.card as Obj)[k.slice(5)]
      return { text, entries: carried[k] ?? [] }
    },
  }
}
const contexts = new WeakMap<Turn, Obj>()
function setState(scope: Scope, p: Preset, state: State) {
  const view = stateRoots(p.declarations, state)
  scope.setRoot('chat', view.chat)
  scope.setRoot('state', view.state)
}
export async function assemble(input: Input): Promise<Turn> {
  const diagnostics: Diagnostic[] = [],
    c = start(input, diagnostics)
  try {
    const { p, scope, gen, options, snapshot, visible, partial } = c
    const cost = input.budget?.countTokens ?? count,
      limit = input.budget?.limitTokens ?? null
    const pipe = new Pipeline(p, scope, c.people, c.ms, diagnostics)
    const lore = await prepareLore(input, c, pipe, cost)
    const reads: Obj[] = [],
      writes: Assembly['writes'] = [],
      draws: Assembly['draws'] = [],
      picks: Assembly['picks'] = [],
      insert: Insertion[] = [],
      parts: Unit[][] = p.blocks.map(() => [])
    function condition(b: Obj) {
      const result = evaluate(scope, b, diagnostics)
      recordReads(result, { block: b.id, unit: 'when' }, reads)
      return result.truthy
    }
    const blocks: BlockRecord[] = p.blocks.map((b) => {
      const reason = b.invalid
        ? 'invalid'
        : b.on && !b.on.includes(gen.type)
          ? 'generation_type'
          : b.toggle && !options[b.id]
            ? 'toggle_off'
            : b.condition && !condition(b)
              ? 'when_false'
              : null
      return { id: b.id, ran: reason === null, reason }
    })
    const admitted =
      lore.activation?.activated ??
      [
        ...Object.values(input.lore?.anchors ?? {}).flat(),
        ...Object.values(input.lore?.named ?? {}).flat(),
        ...(input.lore?.at_depth ?? []),
      ].map((e) => e.binding + '/' + e.id)
    const effects = stageLore(c.rules, c.baseline, admitted, diagnostics)
    const working = partial
      ? replay(c.rules, effects.state, partial, [], 'snapshot', c.baseline)
      : effects.state
    setState(scope, p, working)
    const historyIndex = p.blocks.findIndex((b) => !b.invalid && b.source?.from === 'history')
    const unit = (role: Role, content: string, origin: Obj, owner?: number): Unit => ({
      role,
      content,
      origin,
      owner,
      units: cost(content),
    })
    const historyBlock = p.blocks[historyIndex]
    async function render(m: Obj, state: State, depth: number, continuing = false) {
      setState(scope, p, state)
      const role = ['user', 'assistant'].includes(m.role) ? m.role : 'system'
      const text = await pipe.run(m.content, role, 'prompt', { message: m.id, ...sw(m) }, depth)
      return unit(
        role,
        prefix(m, historyBlock?.source.names, c) + text,
        continuing ? { continue: m.id } : { history: m.id, ...sw(m) },
        continuing ? undefined : historyIndex,
      )
    }
    const placements: Obj[] = []
    for (const phase of ['early', 'normal', 'late'])
      for (const [i, b] of p.blocks.entries()) {
        const rec = blocks[i]
        if (!rec.ran || (b.evaluate ?? 'normal') !== phase) continue
        const pl = b.placement,
          placement =
            (pl?.by
              ? ((options[pl.by] === null ? undefined : own(pl.cases, options[pl.by])) ?? pl.default)
              : pl) ?? {}
        const role = placement.role ?? b.role ?? 'system'
        rec.placement =
          placement.position === 'depth'
            ? { position: 'depth', depth: placement.depth, order: placement.order ?? 100 }
            : { position: 'sequence' }
        rec.phase = phase
        rec.messages = []
        rec.units = 0
        placements[i] = rec.placement
        if (i === historyIndex) continue
        let source = '',
          entries: Placed[] = [],
          output = '',
          examples: Unit[] = []
        if (b.source?.from === 'examples') {
          for (const [dialogue, list] of (input.card?.examples ?? []).entries()) {
            const origin = { examples: b.id, dialogue }
            if (b.source.separator)
              examples.push(unit('system', b.source.separator, { ...origin, separator: true }, i))
            list.forEach((m, message) =>
              examples.push(
                unit(
                  m.role,
                  prefix(m, b.source.names, c) + names(m.content, c.people),
                  { ...origin, message },
                  i,
                ),
              ),
            )
          }
          source = examples.map((m) => m.content).join('\n')
        } else if (b.source) ({ text: source, entries } = lore.source(b))
        const empty = b.source && !source.trim()
        if (!empty && b.template) {
          if (b.source) scope.setRoot('source', source)
          c.block.id = b.id
          c.block.path = b.path
          const result = evaluate(scope, b, diagnostics, 'content', b.template)
          recordReads(result, { block: b.id, unit: 'content' }, reads)
          if (result.unsupported) diagnostics.push(diag('state.unsupported', b.id))
          for (const d of result.draws) draws.push({ ...d, block: b.id })
          if (result.limit) {
            rec.reason = 'limit'
            continue
          }
          for (const w of result.writes) writes.push({ ...w, block: b.id })
          const pickDraws = result.draws.filter((d) => d.fn === 'pick')
          result.picks.forEach((v, j) => picks.push({ ...v, block: b.id, pos: pickDraws[j].pos }))
          if (!result.reads.some((r) => r.path?.startsWith('source'))) entries = []
          output = result.output.trim()
        } else if (!empty) output = source.trim()
        const override =
          b.override === 'card.system_prompt'
            ? input.card?.system_prompt?.trim()
            : b.override === 'card.post_history'
              ? input.card?.post_history_instructions?.trim()
              : undefined
        if (override && input.allowOverrides !== false) {
          output = names(override, c.people, output).trim()
          if (!override.includes('{{original}}')) entries = []
          rec.reason = 'override_applied'
        } else if (override) rec.reason = 'override_blocked'
        if (empty && !output && !b.keep_empty) {
          rec.reason = 'source_empty'
          continue
        }
        if (!output && !b.keep_empty) {
          rec.reason = 'empty'
          continue
        }
        if (!empty && examples.length && !b.template && rec.reason !== 'override_applied')
          parts[i] = examples
        else
          parts[i] = [
            unit(
              role,
              output,
              { block: b.id, ...(entries.length && output && { lore: entries.map(ref) }) },
              i,
            ),
          ]
      }
    const saved = scope.state,
      staged: State = { chat: {}, picks: Object.fromEntries(picks.map((r) => [r.key, r.value])) }
    for (const w of writes)
      if (w.staged) {
        const { ns, name } = opTarget(w.target)
        if (ns === 'chat') staged.chat[name] = (saved.roots.chat as Obj)[name]
        else if (c.rules.owners.has(ns))
          ((staged.namespaces ??= map())[ns] ??= map())[name] = (saved.roots.state as Obj)[ns][name]
      }
    if (blocks[historyIndex]?.ran)
      for (const [i, m] of visible.entries())
        parts[historyIndex].push(
          await render(m, c.level === 'S1' ? snapshot : c.after.get(m)!, visible.length - 1 - i),
        )
    const tail = partial
      ? await render(partial, c.s0 ? snapshot : replay(c.rules, c.baseline, partial, []), 0, true)
      : undefined
    placements.forEach((pl, i) => {
      if (pl.position === 'depth' && parts[i].length && i !== historyIndex) {
        insert.push({ depth: pl.depth, order: pl.order, items: parts[i] })
        parts[i] = []
      }
    })
    const prompt = input.card?.depth_prompt
    if (prompt) {
      // Preset §6.2 treats whitespace-only depth text as a message. Preserve it
      // while trimming the edges of nonblank prompts before substitution (§6.4).
      const text = names(prompt.prompt.trim() || prompt.prompt, c.people)
      if (text)
        insert.push({
          depth: prompt.depth,
          order: prompt.order ?? 100,
          items: [unit(prompt.role ?? 'system', text, { depth_prompt: true })],
        })
    }
    for (const e of lore.depth)
      insert.push({
        depth: e.depth!,
        order: e.order,
        items: [unit((e.role ?? 'system') as Role, e.content, { lore: ref(e) })],
      })
    const { last, ...rendered } = layout(
      parts,
      blocks,
      insert,
      historyIndex,
      tail,
      p.json.budget ?? {},
      limit,
      diagnostics,
    )
    const messages = rendered.messages.map(({ role, content }) => ({ role, content }))
    let boundary = messages.length
    while (boundary && messages[boundary - 1].role === 'assistant') boundary--
    const prefillMessages = messages.slice(boundary),
      prefill = prefillMessages.map((m) => m.content).join('\n\n')
    if (prefillMessages.length && !c.model.prefill)
      diagnostics.push(diag('assembly.prefill_unsupported'))
    const kept = new Set(rendered.messages.flatMap((m) => m.origin.history ?? m.origin.continue ?? []))
    reads.push(...pipe.reads.filter((r) => !r.on.message || kept.has(r.on.message)))
    const assembly = {
      reads,
      ...rendered,
      blocks,
      writes,
      draws,
      picks,
      staged,
      snapshot,
      options,
      diagnostics,
      ...pipe.summary(['prompt'], kept),
    }
    const turn: Turn = {
      messages,
      assembly,
      snapshot,
      staged,
      prefill,
      prefillMessages,
      diagnostics,
      seed: c.seed,
      activated: lore.activation?.activated ?? [],
      toChatMessages({ api, mergeSystem = p.json.delivery?.merge_system_messages }) {
        return adapt(messages, { api, mergeSystem }, c.model.prefill ? 0 : prefillMessages.length)
      },
    }
    const { draws: consumed, work, loops } = scope.state
    const ctx = {
      ...c,
      scope: undefined,
      config: { ...c.config, roots: { ...c.config.roots, opt: options }, draws: consumed, work, loops },
      input,
      lore,
      effects,
      assembly,
      starts:
        !partial &&
        c.model.prefill &&
        prefillMessages.length > 0 &&
        last !== undefined &&
        p.blocks[last].starts_reply,
    }
    contexts.set(turn, ctx)
    if (input.trace) turn.trace = await produce(ctx)
    return turn
  } finally {
    c.scope.free()
  }
}
export async function commit(turn: Turn, reply: Reply): Promise<Done> {
  const c = contexts.get(turn)
  if (!c) throw Error('Expected the Turn returned by assemble')
  const { p, gen, partial, baseline, s0, ms } = c,
    diagnostics: Diagnostic[] = []
  const scope = new Scope(c.config)
  try {
    const reason = ['quiet', 'impersonate'].includes(gen.type)
      ? gen.type
      : reply.status === 'failed'
        ? 'failed'
        : reply.status === 'stopped' && reply.keep === false
          ? 'stopped'
          : undefined
    const status = reason ? 'discarded' : reply.status === 'stopped' ? 'kept_stopped' : 'committed'
    if (reply.includesPrefill && (gen.type === 'continue' || !reply.text.startsWith(turn.prefill)))
      throw Error('Invalid included prefill')
    const R = reply.includesPrefill ? reply.text.slice(turn.prefill.length) : reply.text
    let raw = (c.starts ? turn.prefillMessages.at(-1)!.content : '') + R
    let reads: Obj[] = [],
      state = baseline,
      commit: Commit | null = null,
      captures: CaptureRecord[] = [],
      stripped: number[][] = [],
      text = raw
    const pipe = new Pipeline(p, scope, c.people, ms, diagnostics)
    if (status === 'committed') {
      if (partial) raw = (partial.raw ?? partial.content) + R
      const old = !s0 && partial?.commit
      const updates: Op[] = c.assembly.writes
        .filter((w: Obj) => w.staged)
        .map((w: Obj) => ({ op: 'set', var: w.target, value: w.value }))
      const template = [...(old?.template ?? []), ...updates],
        picks = { ...old?.picks, ...turn.staged.picks }
      state = structuredClone(c.effects.state)
      if (partial && !s0)
        state = replay(
          c.rules,
          state,
          { ...partial, commit: { template: old?.template, picks: old?.picks } },
          diagnostics,
          'template',
          baseline,
        )
      for (const op of updates) apply(c.rules, state, op, 'preset', baseline)
      state.picks = { ...state.picks, ...picks }
      const result = await capture(
        c.rules,
        state,
        raw,
        'reply',
        baseline,
        ms,
        diagnostics,
        c.config.roots,
      )
      commit = {
        template,
        picks,
        ...result.parts,
        ...(c.effects.lore.length && { lore: c.effects.lore }),
      }
      reads = result.reads
      captures = result.records
      stripped = result.stripped
      text = result.text
      state = finishParts(
        c.rules,
        result.state,
        baseline,
        commit!,
        diagnostics,
        old || undefined,
        reply.agents,
      )
      if (partial && !s0) state = replay(c.rules, state, partial, diagnostics, 'manual')
    } else if (c.target && !s0) state = replay(c.rules, baseline, c.target, [])
    setState(scope, p, state)
    const on = { reply: true },
      reasoning: Done['reasoning'] =
        reply.reasoning == null ? null : { R: reply.reasoning, stored: null, display: null }
    let stored = null,
      display = null
    if (!reason) {
      stored = await pipe.run(text, 'assistant', 'stored', on)
      if (reasoning)
        reasoning.stored = await pipe.run(
          (partial?.reasoning ?? '') + reasoning.R,
          'reasoning',
          'stored',
          on,
        )
      const shown = partial && status === 'kept_stopped' ? partial.content + stored : stored
      display = displayFragment(await pipe.run(shown, 'assistant', 'display', on))
      if (reasoning)
        reasoning.display = displayFragment(
          await pipe.run(reasoning.stored!, 'reasoning', 'display', on),
        )
    }
    const stage = {
      reads: [...reads, ...pipe.reads],
      status,
      reason,
      R,
      commit,
      captures,
      stripped,
      state_after: state,
      stored,
      display,
      reasoning,
      diagnostics,
      ...pipe.summary(['stored', 'display']),
    }
    const trace = c.input.trace ? await produce(c, stage, reply.id) : undefined
    return {
      stored,
      display,
      commit,
      diagnostics,
      trace,
      stateAfter: state,
      raw,
      captures,
      reasoning,
      activated: commit ? turn.activated : undefined,
    }
  } finally {
    scope.free()
  }
}
export async function reprocess(
  input: Input,
  id: string,
): Promise<{
  commit: Commit | null
  diagnostics: Diagnostic[]
  stored: string
  captures: CaptureRecord[]
  event: HostEvent
}> {
  const diagnostics: Diagnostic[] = [],
    path = active(input.history ?? []),
    i = path.findIndex((m) => m.id === id)
  if (i < 0) throw Error('Missing message ' + id)
  const c = start(
    { ...input, history: input.history?.slice(0, i), gen: { type: 'normal' } },
    diagnostics,
  )
  try {
    const m = path[i],
      prior = m.commit ?? {}
    const state = replay(c.rules, c.baseline, m, diagnostics, 'template')
    const source = m.kind === 'greeting' ? 'greeting' : m.role === 'user' ? 'user' : 'reply'
    const result = await capture(
      c.rules,
      state,
      m.content,
      source,
      source === 'greeting' ? undefined : c.baseline,
      c.ms,
      diagnostics,
      { ...c.config.roots, opt: c.options },
    )
    const before = m.commit ? { ...m.commit } : null
    const commit = { ...(source === 'reply' && { template: [], picks: {} }), ...prior }
    delete commit.captures
    delete commit.capture_errors
    Object.assign(commit, result.parts)
    const event: HostEvent = {
      kind: 'reprocess',
      message_id: id,
      ...sw(m),
      text: m.content,
      captures: result.records,
      before,
      after: commit,
      reads: result.reads,
      diagnostics,
    }
    return { commit, diagnostics, stored: m.content, captures: result.records, event }
  } finally {
    c.scope.free()
  }
}
// Displaying a stored message must never apply its stored transforms a second time.
export async function displayMessage(input: Input, id: string) {
  const diagnostics: Diagnostic[] = []
  const c = start({ ...input, gen: { type: 'normal' } }, diagnostics)
  try {
    const index = c.prior.findIndex((m) => m.id === id)
    if (index < 0) throw Error('Display needs the id of a message on the active path')
    const message = c.prior[index]
    const depth = c.prior.slice(index + 1).filter((m) => !m.hidden).length
    if (c.level !== 'S1') setState(c.scope, c.p, c.after.get(message)!)
    const pipeline = new Pipeline(c.p, c.scope, c.people, c.ms, diagnostics)
    const show = async (text: string, role: string) =>
      displayFragment(await pipeline.run(text, role, 'display', { message: id, ...sw(message) }, depth))
    const display = await show(message.content, message.role)
    const reasoning = message.reasoning == null ? null : await show(message.reasoning, 'reasoning')
    return { display, reasoning, diagnostics }
  } finally {
    c.scope.free()
  }
}
export async function processMessage(
  input: Input,
  message: Message & { id?: string },
  edit = false,
  depth?: number,
) {
  const diagnostics: Diagnostic[] = []
  const path = active(input.history ?? []),
    index = path.findIndex((m) => m.id === message.id)
  if (edit && index < 0) throw Error('An edit needs the id of a message on the active path')
  depth ??= edit ? path.slice(index + 1).filter((m) => !m.hidden).length : 0
  const c = start(
    {
      ...input,
      history: edit && input.stateLevel !== 'S1' ? input.history?.slice(0, index + 1) : input.history,
      gen: { type: 'normal' },
    },
    diagnostics,
  )
  try {
    const pipeline = new Pipeline(c.p, c.scope, c.people, c.ms, diagnostics)
    const target = { message: message.id ?? 'user', ...(edit && sw(path[index])) }
    const accepted =
      !edit && message.role === 'user'
        ? await capture(c.rules, c.baseline, message.content, 'user', c.baseline, c.ms, diagnostics, {
            opt: c.options,
            history: counts(c.prior),
            global: input.global ?? {},
          })
        : undefined
    if (accepted) setState(c.scope, c.p, accepted.state)
    const stored = await pipeline.run(
      accepted?.text ?? message.content,
      message.role,
      'stored',
      target,
      depth,
      edit,
    )
    const event: HostEvent = {
      kind: edit ? 'edit' : 'send',
      message_id: target.message,
      ...(edit
        ? { ...sw(path[index]), before: path[index].content, edited: message.content }
        : { sent: message.content }),
      stored,
      diagnostics: [...diagnostics],
      ...(accepted && { captures: accepted.records, commit: accepted.parts }),
      reads: [...(accepted?.reads ?? []), ...pipeline.reads],
      ...pipeline.summary(['stored']),
    }
    const display = displayFragment(
      await pipeline.run(stored, message.role, 'display', { reply: true }, depth),
    )
    return { stored, display, diagnostics, event, commit: accepted?.parts, stateAfter: accepted?.state }
  } finally {
    c.scope.free()
  }
}
