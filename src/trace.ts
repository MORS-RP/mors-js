import { object, own, count, type Obj, type Diagnostic } from './common.js'
import { join, refOf, type Ref, type Placed, type Book } from './lore.js'

export type HostEvent = {
  kind:
    | 'manual'
    | 'edit'
    | 'send'
    | 'reprocess'
    | 'delete'
    | 'import'
    | 'fork'
    | 'greeting'
    | 'rebuild'
    | 'select_swipe'
  message_id?: string | null
  swipe?: number
  diagnostics?: Diagnostic[]
} & Obj
export interface TraceOptions {
  /** Host actions since the preceding generation, in recording order. */
  events?: HostEvent[]
  mode?: 'preview' | 'recorded' | 'replayed'
  /** Explicit opt-in. Even a redacted report still exposes ids, sizes and numbers. */
  includeText?: boolean
  includeKeys?: boolean
  key?: Uint8Array
}
function clean(s: string) {
  return s.replace(/[\uD800-\uDFFF]/gu, '\ufffd')
}
function canonical(v: any): string {
  if (Array.isArray(v)) return '[' + v.map((x) => canonical(x ?? null)).join(',') + ']'
  if (object(v))
    return (
      '{' +
      Object.keys(v)
        .filter((k) => v[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(clean(k)) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    )
  return JSON.stringify(typeof v === 'string' ? clean(v) : v)
}
const bytes = (s: string) => new TextEncoder().encode(s)
const hex = (b: ArrayBuffer) =>
  Array.from(new Uint8Array(b), (v) => v.toString(16).padStart(2, '0')).join('')
export async function digest(v: any) {
  return 'sha256:' + hex(await crypto.subtle.digest('SHA-256', bytes(canonical(v))))
}
function diagnostic({ ref, level, ...rest }: Diagnostic) {
  if (ref && !ref.includes('/')) rest.data = { ...rest.data, binding: ref }
  return { ...rest, severity: level, ...(ref?.includes('/') && { ref: refOf(ref) }) }
}
const key = (r: Ref) => r.binding + '/' + r.entry
function lorePart(c: Obj, assembly: Obj) {
  const { activation, buckets } = c.lore
  const entries: Obj[] = structuredClone(activation.decisions).map(
    ({ entry, stage, group, woken_by, ...d }: Obj) => ({
      ...d,
      ref: refOf(entry),
      stopped_at: stage,
      group: group && { name: group.name, winner: refOf(group.winner) },
      woken_by: woken_by?.map(refOf),
    }),
  )
  const byRef = new Map(entries.map((d) => [key(d.ref), d]))
  const content = new Map<string, Placed>()
  for (const e of Object.values(buckets).flat() as Placed[]) content.set(e.binding + '/' + e.id, e)
  const deliveries: Obj[] = []
  const cost = c.input.budget?.countTokens ?? count
  for (const m of assembly.messages) {
    const origin = m.origin.lore
    if (!origin) continue
    const refs: Ref[] = Array.isArray(origin) ? origin : [origin]
    const groups = new Map<string, Ref[]>()
    for (const r of refs) {
      const slot = content.get(key(r))!.slot
      if (!groups.has(slot)) groups.set(slot, [])
      groups.get(slot)!.push(r)
    }
    for (const [slot, refs] of groups) {
      const items = refs.map((r) => content.get(key(r))!)
      const at: Obj = slot.startsWith('named:')
        ? { anchor: 'named', outlet: slot.slice(6) }
        : slot.startsWith('at_depth:')
          ? { anchor: 'at_depth', depth: items[0].depth, role: m.role }
          : { anchor: slot }
      if (slot.startsWith('author_note_')) {
        at.depth = assembly.blocks.find((b: Obj) => b.messages?.includes(m.index))?.placement.depth ?? 0
        at.role = m.role
      }
      const index = deliveries.length
      deliveries.push({ index, at, entries: refs, message: m.index, units: cost(join(items)) })
      for (const r of refs) {
        const place = byRef.get(key(r))!.placement
        if (place.delivery == null) place.delivery = index
        else place.deliveries = [...(place.deliveries ?? [place.delivery]), index]
      }
    }
  }
  for (const d of entries) {
    if (d.result === 'stopped') continue
    const item = content.get(key(d.ref))!
    if (!item.content) {
      d.result = 'fired_empty'
      d.placement.status = 'empty'
    } else if (d.placement.delivery == null) {
      d.result = 'stopped'
      d.reason = 'dropped'
      d.stopped_at = 'placement'
      d.placement.status = 'dropped'
    }
  }
  return {
    entries,
    passes: activation.passes,
    deliveries,
    budget: { ...activation.budget, overflowed: false },
  }
}
async function redact(run: Obj, t: Obj, options: TraceOptions, choices: Obj, events: Obj[] = []) {
  const secret = options.key
  if (secret && secret.byteLength < 32) throw Error('Trace HMAC needs at least 32 random bytes')
  const hmac = secret
    ? await crypto.subtle.importKey(
        'raw',
        new Uint8Array(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
    : undefined
  const sign = async (s: string) => hex(await crypto.subtle.sign('HMAC', hmac!, bytes(s)))
  run.redaction = hmac
    ? { method: 'hmac-sha256', key_id: (await sign('mors.trace.key_id')).slice(0, 16) }
    : { method: 'length' }
  if (run.redaction.key_id === '1a7d6d4517c9b9fa')
    throw Error('The published Trace test key is not private')
  async function hidden(s: string) {
    return { $redacted: { length: s.length, ...(hmac && { digest: 'hmac-sha256:' + (await sign(s)) }) } }
  }
  async function value(v: any, choice?: Obj): Promise<any> {
    if (
      object(v) &&
      (!run.includes_text || (Object.keys(v).length === 1 && Object.hasOwn(v, '$redacted')))
    )
      return hidden(canonical(v))
    if (Array.isArray(v)) return Promise.all(v.map((x) => value(x, choice)))
    return typeof v === 'string' && !run.includes_text && !choice?.values.includes(v) ? hidden(v) : v
  }
  async function values(map: Obj = {}, options = false) {
    for (const [k, v] of Object.entries(map))
      map[k] = await value(v, options ? own(choices, k) : undefined)
  }
  async function state(s: Obj) {
    await values(s.chat)
    await values(s.picks)
    for (const group of Object.values<Obj>(s.namespaces ?? {})) await values(group)
  }
  async function field(o: Obj, k: string) {
    if (k in o) o[k] = await value(o[k])
  }
  async function redactPath(o: Obj) {
    if (run.includes_text || !o?.var) return
    const keys: string[] = []
    o.var = o.var.replace(/\[("(?:[^"\\]|\\.)*")\]/g, (_: string, k: string) => {
      keys.push(JSON.parse(k))
      return '[?]'
    })
    if (keys.length) o.keys = await Promise.all(keys.map(hidden))
  }
  async function operations(ops: Obj[] = []) {
    for (const op of ops) {
      await field(op, 'value')
      await field(op, 'with')
      await redactPath(op)
    }
  }
  async function captures(items: Obj[]) {
    for (const r of items) {
      await field(r, 'matches')
      await operations(r.ops)
    }
  }
  async function persisted(commit: Obj) {
    if (!commit) return
    await values(commit.picks)
    await operations(commit.template)
    await operations(commit.seeds)
    await operations(commit.fallbacks)
    for (const part of [...(commit.lore ?? []), ...(commit.captures ?? []), ...(commit.agents ?? [])])
      await operations(part.ops)
  }
  for (const e of events) {
    if (e.kind === 'manual') {
      await values(e.before)
      await values(e.after)
      await operations(e.ops)
    }
    if (e.kind === 'reprocess') {
      await field(e, 'text')
      await persisted(e.before)
      await persisted(e.after)
      await captures(e.captures)
    }
    if (e.kind === 'send' || e.kind === 'greeting') {
      if (e.captures) await captures(e.captures)
      await persisted(e.commit)
      if (e.kind === 'greeting') await field(e, 'text')
    }
    if (e.kind === 'delete')
      for (const fold of e.folds ?? []) {
        await operations(fold.commit.ops)
        await values(fold.commit.picks)
      }
    if (e.start_state) await state(e.start_state)
    if (e.kind === 'rebuild') {
      await operations(e.seeds.before)
      await operations(e.seeds.after)
      for (const m of e.messages) {
        await captures(m.captures)
        await persisted(m.before)
        await persisted(m.after)
      }
    }
    if (e.kind === 'send' || e.kind === 'edit' || e.kind === 'greeting')
      for (const k of ['before', 'sent', 'edited', 'stored']) await field(e, k)
  }
  const a = t.assembly,
    stage = t.commit
  for (const item of [run, t, a, stage, ...events])
    for (const d of item?.diagnostics ?? []) await redactPath(d.data)
  await field(t.gen, 'speaker')
  await values(t.selections, true)
  await values(a.options, true)
  await state(run.start_state)
  await state(a.snapshot)
  await state(a.staged)
  for (const m of a.messages) await field(m, 'content')
  for (const w of [...a.writes, ...a.picks]) await field(w, 'value')
  for (const d of a.draws) await field(d, 'result')
  if (stage) {
    for (const part of [stage, stage.reasoning])
      if (part) for (const k of ['R', 'display', 'stored']) await field(part, k)
    await state(stage.state_after)
    await captures(stage.captures)
    await persisted(stage.commit)
  }
  for (const r of [...a.reads, ...(stage?.reads ?? []), ...events.flatMap((e) => e.reads ?? [])]) {
    if (!run.includes_text && r.path) {
      const keys: string[] = []
      r.path = r.path.replace(/\[("(?:[^"\\]|\\.)*")\]/g, (_: string, k: string) => {
        keys.push(JSON.parse(k))
        return '[?]'
      })
      if (keys.length) r.keys = await Promise.all(keys.map(hidden))
      if (/^(gen\.(type|group)$|(model|time)(\.|$))/.test(r.path)) continue
    }
    r.value = await value(r.value, choices[/^opt\.([a-z0-9_]+)/.exec(r.path)?.[1] ?? ''])
  }
  if (!run.includes_keys) {
    for (const book of run.books) book.name = await hidden(book.name)
    for (const e of t.entries ?? []) {
      for (const k of ['matched_keys', 'regex_errors'])
        if (e[k]) e[k] = await Promise.all(e[k].map(hidden))
      if (e.group) e.group.name = await hidden(e.group.name)
    }
  }
}
// Projection of a single generation. Only claim record kinds actually emitted.
// Serialize before redaction so shared JS object references cannot redact a
// second occurrence twice, or mutate the caller's state or message list.
export async function produce(c: Obj, stage?: Obj, id?: string): Promise<Obj> {
  const { input, p, gen, lore, assembly } = c
  const options: TraceOptions = input.trace === true ? {} : input.trace
  const mode = options.mode ?? 'recorded'
  if (mode === 'preview') stage = undefined
  const records = ['assembly', 'assembly.reads', 'assembly.units', 'assembly.transforms']
  if (stage) records.push('commit', 'commit.reads', 'commit.transforms')
  // Trace 0.3 has no enum for these Lore 0.2 eligibility reasons (L2-Q2).
  const extraStops = lore.activation?.decisions
    .filter((d: Obj) => ['max_activations', 'state_condition'].includes(d.reason))
    .map((d: Obj) => ({ ref: refOf(d.entry), reason: d.reason }))
  if (lore.activation && !extraStops.length) records.push('lore')
  const events = options.events?.map((e, seq) => {
    const event: Obj = { ...e, seq, diagnostics: e.diagnostics?.map(diagnostic) }
    if (!stage) for (const k of ['reads', 'transforms', 'unmatched', 'when_false']) delete event[k]
    return event
  })
  if (events) records.push('events')
  const producer = {
    capabilities: [
      'reason.invalid',
      'reason.window',
      'reason.greeting',
      'reason.manual_not_requested',
      'reason.unsupported_condition',
      'via.regex',
      'via.tag',
      'via.semantic',
      'via.manual',
    ],
    name: '@mors-rp/engine',
    version: '0.2.0',
    records,
    policy: 'portable',
    implements: {
      preset: {
        profiles: ['core', 'logic', 'state', 'transforms'],
        state: c.level.level ?? c.level,
        library_only: true,
        transforms: 'native',
      },
      lore: { profile: input.loreSettings?.profile ?? 'extended' },
    },
  }
  const inputs: Obj = {}
  for (const k of [
    'card',
    'persona',
    'chat',
    'lore',
    'global',
    'author_note',
    'memory',
    'channels',
    'group',
  ]) {
    const name = k === 'chat' ? 'history' : k === 'author_note' ? 'authorNote' : k
    inputs[k] = await digest(input[name] ?? null)
  }
  const books = await Promise.all(
    (c.boundBooks?.books ?? input.stateBooks ?? []).map(async (b: Book) => ({
      binding: b.binding,
      scope: b.kind === 'character' ? 'card' : b.kind,
      name: b.json.book.name,
      entries: b.json.entries?.length ?? 0,
      digest: await digest(b.json),
      settings: { rank: b.rank },
    })),
  )
  const settings = {
    state_level: c.level.level ?? c.level,
    state_window: c.level.window,
    allow_overrides: input.allowOverrides ?? true,
    context_limit: assembly.budget.limit,
    transform_timeout_ms: c.ms,
    window: input.loreSettings?.context?.tokens ?? c.model.context ?? null,
    budget: input.loreSettings?.budget ?? {},
    author_note: input.authorNote != null,
  }
  const seed = BigInt(c.seed).toString()
  const run = {
    mode,
    seed,
    books,
    inputs,
    settings,
    owners: [...c.rules.owners]
      .filter(([, d]) => d.vars.size)
      .map(([key, d]) => ({
        key,
        kind: d.kind,
        id: d.id,
        state_version: d.version,
        binding: d.binding,
      })),
    start_state: c.start,
    includes_text: !!options.includeText,
    includes_keys: !!options.includeKeys,
    includes_titles: false,
    replayable: false,
    preset: { id: p.json.id, preset_version: p.json.preset_version, digest: await digest(p.json) },
    cost: {
      method: 'tokenizer',
      tokenizer: input.budget?.tokenizer ?? (input.budget?.countTokens ? 'host' : 'codepoints/4'),
    },
    diagnostics: [...p.diagnostics, ...c.bindDiagnostics, ...(c.boundBooks?.diagnostics ?? [])].map(
      diagnostic,
    ),
  }
  const loreDiagnostics = (d: Diagnostic) =>
    d.code === 'lore.unsupported' || d.code === 'lore.regex_timeout'
  const t = {
    seq: events?.length,
    index: c.prior.length,
    chat_length: c.visible.length,
    generation: gen.type,
    gen: { speaker: gen.speaker, group: gen.group },
    clock: c.clock,
    model: c.model,
    seed,
    requested_target: input.gen?.target ?? null,
    target: c.target?.id ?? null,
    selections: input.selections ?? {},
    diagnostics: assembly.diagnostics.filter(loreDiagnostics).map(diagnostic),
    assembly: {
      ...assembly,
      diagnostics: assembly.diagnostics
        .filter((d: Diagnostic) => !loreDiagnostics(d) && !c.bindDiagnostics.includes(d))
        .map(diagnostic),
    },
    ...(records.includes('lore') && lorePart(c, assembly)),
    ...(stage && {
      reply:
        stage.status === 'discarded'
          ? null
          : {
              message_id: c.partial?.id ?? id ?? 'reply',
              ...(c.partial?.swipes?.length > 1 && { swipe: c.partial.active }),
            },
      commit: { ...stage, diagnostics: stage.diagnostics?.map(diagnostic) },
    }),
  }
  const trace = JSON.parse(
    JSON.stringify(
      {
        format: 'mors.trace',
        version: '0.3',
        producer,
        run,
        events,
        turns: [t],
        ...(extraStops?.length && { extensions: { 'mors-rp.lore02': { stops: extraStops } } }),
      },
      (_, v) => (typeof v === 'string' ? clean(v) : v),
    ),
  )
  await redact(trace.run, trace.turns[0], options, p.choices, trace.events)
  return trace
}

/** Trace the refusal of malformed JSON or a document outside the Preset schema. */
export async function refusalTrace(
  input: unknown,
  diagnostics: Diagnostic[],
  mode: TraceOptions['mode'] = 'recorded',
  seed = '0',
) {
  if (!diagnostics.some((d) => d.code === 'preset.invalid' && d.data?.check === 'schema'))
    throw Error('Expected schema refusal')
  let fingerprint: string
  try {
    fingerprint = await digest(typeof input === 'string' ? JSON.parse(input) : input)
  } catch {
    fingerprint = 'sha256:' + hex(await crypto.subtle.digest('SHA-256', bytes(String(input))))
  }
  return {
    format: 'mors.trace',
    version: '0.3',
    producer: { name: '@mors-rp/engine', version: '0.2.0', records: [] },
    run: {
      mode,
      seed: BigInt(seed).toString(),
      books: [],
      cost: { method: 'tokenizer', tokenizer: 'codepoints/4' },
      inputs: { preset: fingerprint },
      diagnostics: diagnostics.map(diagnostic),
    },
    turns: [],
  }
}
