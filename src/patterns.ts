import { tagLength, type Program } from '@mors-rp/logic'
import { diag, position, type Diagnostic, type Obj } from './common.js'

type Part =
  | string
  | { program: Program; offset: number; comment: boolean }
  | { match: true }
  | { name: 'char' | 'user' }
export type Parts = Part[]
// Literal gaps are kept distinct from interpolated data. Only a gap may
// contain substitution syntax. Rust determines the extent of a Logic tag.
function atomAllowed(prefix: string) {
  const stripped = prefix.replace(/\\\\/g, 'X')
  if (/\\(?:c|x[\da-fA-F]?|u[\da-fA-F]{0,3}|[pPu]\{[^}]*|[pP]|k(?:<[^>]*)?)$/.test(stripped))
    return false
  return !/(?:\\|\[[^\]]*|\{[^}]*|\(\?(?:<[^>!=]*)?)$/.test(stripped.replace(/\\./gs, 'X'))
}
export function parts(
  text: string,
  find: boolean,
  item: Obj,
  diagnostics: Diagnostic[],
  compile: (s: string, offset: number) => Program,
) {
  const out: Parts = []
  let prefix = '',
    valid = true
  for (let i = 0; i < text.length;) {
    const next = text.indexOf('{{', i),
      gap = text.slice(i, next < 0 ? text.length : next)
    if (gap) out.push(gap)
    prefix += gap
    if (next < 0) break
    const size = tagLength(text.slice(next)),
      raw = text.slice(next, size ? next + size : undefined)
    const head = raw.slice(2, -2).replace(/^~|~$/g, '').trim()
    if (!find && size && /^\{\{(?:char|user)\}\}$/i.test(raw))
      out.push({ name: head.toLowerCase() as 'char' | 'user' })
    else if (!find && size && head === 'match') out.push({ match: true })
    else {
      const comment = head.startsWith('//')
      if (find && !atomAllowed(prefix)) {
        diagnostics.push(
          diag('logic.parse', item.id, item.path + '/find', undefined, position(text, next)),
        )
        item.invalid = true
        valid = false
      } else {
        const program = compile(raw, next)
        if (!size || !head || (!comment && /^[#/]/.test(head))) valid = false
        out.push({ program, offset: next, comment })
      }
      if (!comment) prefix += 'x'
    }
    if (!size) break
    i = next + size
  }
  return { out, pattern: prefix, valid }
}

// Preset §10.4 uses the broader portable profile. Lookarounds, backreferences
// and counts up to a million are legal here. The JS runtime checks syntax.
export function portablePattern(s: string, flags: string) {
  if (s.length > 1000) return false
  try {
    new RegExp(s, 'u')
  } catch {
    return false
  }
  const atom = (broad = false) => ({ broad, unbounded: false, marks: [false] })
  type Atom = ReturnType<typeof atom>
  const stack: Atom[][] = []
  let group: Atom[] = []
  for (let i = 0; i < s.length;) {
    const c = s[i++]
    let a = atom(c === '.')
    if (c === '(') {
      const opening = /^\?(?::|[!=]|<[!=]|<[^>]+>)/.exec(s.slice(i))
      if (s[i] === '?' && !opening) return false
      stack.push(group)
      group = []
      if (opening) {
        i += opening[0].length
        if (/[!=]$/.test(opening[0])) group.push(atom())
      }
      continue
    }
    if (c === ')') {
      a = {
        broad: group.length === 1 && group[0].broad,
        unbounded: group.some((g) => g.unbounded),
        marks: group.flatMap((g) => g.marks),
      }
      group = stack.pop()!
    }
    if (c === '[' || c === '\\') {
      const token = (
        c === '['
          ? /^\[(?:\\.|[^\\\]])*\]/s
          : /^\\(?:[pPu]\{[^}]*\}|k<[^>]+>|u[\da-fA-F]{4}|x[\da-fA-F]{2}|c.|\d+|.)/s
      ).exec(s.slice(i - 1))?.[0]
      if (!token) return false
      if (!flags.includes('u') && /\\(?:[pP]|u\{)/.test(token.replace(/\\\\/g, ''))) return false
      i += token.length - 1
      const both = /^\[\\([sSwWdDpP])(\{[^}]+\})?\\([sSwWdDpP])(\{[^}]+\})?\]$/.exec(token)
      a.broad =
        token === '[^]' ||
        /^\\[sSwWdD]$/.test(token) ||
        !!(
          both &&
          both[1] !== both[3] &&
          both[1].toLowerCase() === both[3].toLowerCase() &&
          both[2] === both[4]
        )
    }
    const q = /^([*+?]|\{(\d+)(?:,(\d*))?\})\??/.exec(s.slice(i))
    if (q) {
      i += q[0].length
      const max = q[1] === '?' ? 1 : q[2] === undefined || q[3] === '' ? Infinity : Number(q[3] ?? q[2])
      if (Number(q[2]) > 1e6 || Number(q[3]) > 1e6 || (max > 1 && a.unbounded)) return false
      if (max === Infinity) {
        a.unbounded = true
        if (a.broad) a.marks = [true]
      }
      a.broad = false
    }
    group.push(a)
  }
  const marks = group.flatMap((g) => g.marks)
  return marks.filter(Boolean).length <= 2 && !marks.some((x, i) => x && marks[i - 1])
}
