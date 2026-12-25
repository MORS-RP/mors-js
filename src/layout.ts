import { diag, type Diagnostic, type Message, type Obj } from './common.js'
export interface Unit extends Message {
  origin: Obj
  owner?: number
  units: number
}
export type Insertion = { depth: number; order: number; items: Unit[] }
export type Adapter = { api: 'anthropic' | 'openai'; mergeSystem?: boolean }
export function adapt(messages: Message[], { api, mergeSystem }: Adapter, drop: number) {
  const result: Message[] = [],
    system: string[] = []
  for (const m of messages.slice(0, messages.length - drop)) {
    const prev = result.at(-1)
    if (api === 'anthropic' && m.role === 'system') {
      system.push(m.content)
      continue
    }
    if (mergeSystem && m.role === 'system' && prev?.role === 'system') prev.content += '\n' + m.content
    else result.push({ ...m })
  }
  return { messages: result, ...(system.length && { system: system.join('\n') }) }
}
export function layout(
  parts: Unit[][],
  blocks: Obj[],
  insert: Insertion[],
  historyIndex: number,
  partial: Unit | undefined,
  budget: Obj,
  limit: number | null,
  diagnostics: Diagnostic[],
) {
  insert.sort((a, b) => b.depth - a.depth || a.order - b.order)
  if (historyIndex < 0 && insert.length) diagnostics.push(diag('block.depth_without_history'))
  const removed: Obj[] = []
  const history = parts[historyIndex] ?? []
  function arrange() {
    const output: Unit[] = []
    function place() {
      let i = 0
      for (const d of insert) {
        while (i < history.length - d.depth) output.push(history[i++])
        output.push(...d.items)
      }
      output.push(...history.slice(i))
    }
    for (const [i, units] of parts.entries())
      if (i === historyIndex) place()
      else output.push(...units)
    if (historyIndex < 0) {
      let i = output.length
      while (i && output[i - 1].role === 'assistant') i--
      const tail = output.splice(i)
      place()
      output.push(...tail)
    }
    if (partial) output.push(partial)
    return output
  }
  const cost = (a: Unit[]) => a.reduce((s, u) => s + u.units, 0)
  const over = () => limit !== null && used > limit
  let used = cost(arrange())
  for (const kind of budget.trim_order ?? ['history', 'examples']) {
    if (!over()) break
    if (kind === 'history') {
      let count = 0
      while (over() && history.length - count > (budget.history?.keep_min_messages ?? 2)) {
        used -= history[count++].units
      }
      const discarded = history.splice(0, count)
      if (discarded.length) {
        removed.push({
          kind,
          from: discarded[0].origin.history,
          to: discarded.at(-1)!.origin.history,
          count: discarded.length,
          units: cost(discarded),
        })
        if (!history.length) blocks[historyIndex].reason = 'trimmed'
      }
    } else {
      const examples = [...parts, ...insert.map((d) => d.items)].find((a) => a[0]?.origin.examples)
      if (!examples) continue
      const exampleId = examples[0].origin.examples
      while (over() && examples.length) {
        const index = examples.at(-1)!.origin.dialogue
        let units = 0
        while (examples.at(-1)?.origin.dialogue === index) units += examples.pop()!.units
        const owner = blocks.find((b) => b.ran && b.id === exampleId)
        if (!examples.length && owner) owner.reason = 'trimmed'
        removed.push({ kind, index, units })
        used -= units
      }
    }
  }
  if (over()) diagnostics.push(diag('budget.overflow'))
  const units = arrange()
  const messages = units.map(({ owner, ...m }, index) => {
    if (owner !== undefined) {
      blocks[owner].messages.push(index)
      blocks[owner].units += m.units
    }
    return { ...m, index }
  })
  return { messages, removed, budget: { limit, used, overflowed: over() }, last: units.at(-1)?.owner }
}
