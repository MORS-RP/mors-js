import type { Json, Diagnostic as LogicDiagnostic } from '@mors-rp/logic'
// Open records are used internally for schema-checked JSON and trace projections.
export type Obj = Record<string, any>
export interface Diagnostic {
  code: string
  level: 'warning' | 'info' | 'error'
  id?: string
  path?: string
  pos?: LogicDiagnostic['pos']
  data?: Obj
  ref?: string
}
export type Role = 'assistant' | 'system' | 'user'
export interface Message {
  role: Role
  content: string
}
export type StateLevel = 'S0' | 'S1' | 'S2' | { level: 'S2'; window: number }
export type State = {
  chat: Record<string, Json>
  picks: Record<string, Json>
  namespaces?: Record<string, Record<string, Json>>
  locked?: string[]
}
export type ManualCommit = { ops: Op[]; picks?: State['picks'] }
export type StartCommit = { base?: State; seeds?: Op[]; manual?: ManualCommit[] }
export type LorePart = { ref: { binding: string; entry: string }; ops: Op[] }
export type CapturePart = { capture: string; binding?: string; ops: Op[] }
export type AgentPart = { agent: string; phase?: string; ops: Op[] }
export type Op = {
  op:
    | 'set'
    | 'unset'
    | 'append'
    | 'add'
    | 'push'
    | 'pop'
    | 'shift'
    | 'remove'
    | 'merge'
    | 'patch'
    | 'replace'
    | 'upsert'
    | 'delete'
    | 'lock'
    | 'unlock'
  var: string
  value?: Json
  with?: Json
  key?: string
}
export type Commit = {
  seeds?: Op[]
  lore?: LorePart[]
  template?: Op[]
  picks?: State['picks']
  captures?: CapturePart[]
  capture_errors?: { capture: string; binding?: string; match?: number; op?: number; reason: string }[]
  fallbacks?: Op[]
  agents?: AgentPart[]
}
export type Swipe = {
  reasoning?: string
  content: string
  raw?: string
  card_greeting?: number
  commit?: Commit | null
  manual?: ManualCommit[]
  activated?: string[]
}
export type HistoryMessage = {
  id: string
  role: Role | 'narrator'
  name?: string
  hidden?: boolean
  kind?: string
  card_greeting?: number
  member?: number
  reasoning?: string
} & (Swipe | { swipes: Swipe[]; active?: number })
export type Counter = (text: string, ref?: string) => number
export const count: Counter = (s) => Math.ceil([...s].length / 4)
export const map = <T = any>(): Record<string, T> => Object.create(null)
export const own = (o: Obj, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined)
export const object = (v: any): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
export const parse = (v: unknown): Obj => {
  try {
    return typeof v === 'string' ? JSON.parse(v) : (structuredClone(v) as Obj)
  } catch {
    return null as any
  }
}
export const pointer = (s: string) => s.replaceAll('~', '~0').replaceAll('/', '~1')
export function position(s: string, offset: number) {
  const lines = s.slice(0, offset).split(/\r\n?|\n/)
  return { offset, line: lines.length, col: lines.at(-1)!.length + 1 }
}
const reserved = new Set(
  'api_key apiKey secret_key access_token password proxy proxy_password reverse_proxy endpoint custom_url api_url base_url'.split(
    ' ',
  ),
)
export function inspect(
  value: any,
  lore: boolean,
  visit: (p: string, v: any, reserved: boolean) => void,
  path = '',
) {
  if (!value || typeof value !== 'object') return
  for (const [k, v] of Object.entries(value)) {
    const p = path + '/' + pointer(k)
    if (
      lore
        ? /^\/(book\/state|entries\/\d+\/(activation\/when|effects)|book\/when|groups\/\d+\/when)$/.test(
            p,
          )
        : /^\/variables\/\d+\/default$/.test(p)
    )
      continue
    visit(p, v, reserved.has(k) && (lore || !/^\/blocks\/\d+\/placement\/cases$/.test(path)))
    inspect(v, lore, visit, p)
  }
}
export function diag(
  code: string,
  id?: string,
  path?: string,
  data?: Obj,
  pos?: Diagnostic['pos'],
): Diagnostic {
  const level = [
    'lore.invalid',
    'preset.invalid',
    'capture.error',
    'logic.parse',
    'logic.limit',
    'state.namespace_conflict',
  ].includes(code)
    ? 'error'
    : ['source.unknown_channel', 'state.locked', 'state.migrate'].includes(code)
      ? 'info'
      : 'warning'
  return {
    code,
    level,
    ...(id != null && { id }),
    ...(path != null && { path }),
    ...(data && { data }),
    ...(pos && { pos }),
  }
}
export type Names = { char: string; user: string }
export const names = (s: string, n?: Names, original?: string) =>
  !n
    ? s
    : s.replace(/\{\{(?:[cC][hH][aA][rR]|[uU][sS][eE][rR]|original)\}\}|<BOT>|<CHAR>|<USER>/g, (m) =>
        m === '{{original}}' ? (original ?? m) : m.toLowerCase().includes('user') ? n.user : n.char,
      )
export const bindingKinds = ['chat', 'persona', 'character', 'global']
// Explicit ranks still occupy a position in the usual binding order (Lore §6.5).
export function defaultRanks(books: Obj[]) {
  const ranks: number[] = []
  let position = 0
  for (const kind of bindingKinds)
    for (const [i, book] of books.entries()) if (book.kind === kind) ranks[i] = position++
  return ranks
}
export const cmp = (a: string, b: string) => {
  const x = [...a],
    y = [...b]
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!
    if (d) return d
  }
  return x.length - y.length
}
export const list = (a: any): any[] => (Array.isArray(a) ? a : [])
export const unique = <T>(a: T[]) => [...new Set(a)]
export function cyclic(graph: Map<string, string[]>) {
  const cycle = new Set<string>(),
    done = new Set<string>(),
    stack: string[] = []
  function walk(id: string) {
    if (done.has(id)) return
    const i = stack.indexOf(id)
    if (i >= 0) {
      stack.slice(i).forEach((k) => cycle.add(k))
      return
    }
    stack.push(id)
    graph.get(id)?.forEach(walk)
    stack.pop()
    done.add(id)
  }
  for (const id of graph.keys()) walk(id)
  return cycle
}
