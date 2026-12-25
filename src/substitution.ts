export interface Hit {
  index: number
  groups: (string | undefined)[]
  named?: Record<string, string>
}
export function substitute(text: string, m: Hit, whole?: string) {
  return text.replace(/\$(?:\$|\d\d?|<([^>]*)>|&)/g, (part, key) => {
    if (part === '$$') return '$'
    if (part === '$&') return whole ?? part
    if (key !== undefined && !m.named && whole !== undefined) return part
    if (key !== undefined) return m.named && Object.hasOwn(m.named, key) ? (m.named[key] ?? '') : ''
    let n = Number(part.slice(1))
    if (!n) return whole ?? m.groups[0]!
    if (n < m.groups.length) return m.groups[n] ?? ''
    n = Math.floor(n / 10)
    return n > 0 && n < m.groups.length ? (m.groups[n] ?? '') + part.at(-1) : part
  })
}
