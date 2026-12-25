import { substitute, type Hit } from './substitution.js'
export interface Job {
  pattern: string
  flags: string
  text: string
  replace?: (string | { literal: string })[]
  trim?: string[]
  test?: boolean
}
export interface Result {
  hits: Hit[]
  text?: string
  matched?: boolean
  span?: [number, number]
  error?: 'timeout' | 'regex_error'
}
function execute(job: Job): Result {
  const regex = new RegExp(job.pattern, job.flags),
    hits: Hit[] = []
  if (job.test) {
    const first = regex.exec(job.text)
    return {
      hits,
      matched: !!first,
      span: first ? [first.index, first.index + first[0].length] : undefined,
    }
  }
  const matches = regex.global ? job.text.matchAll(regex) : [regex.exec(job.text)]
  let output = '',
    cursor = 0
  for (const m of matches) {
    if (!m) break
    const hit = { index: m.index!, groups: Array.from(m), named: m.groups }
    hits.push(hit)
    if (job.replace) {
      let whole = m[0]
      for (const t of job.trim ?? []) if (t) whole = whole.replaceAll(t, '')
      output +=
        job.text.slice(cursor, hit.index) +
        job.replace.map((p) => (typeof p === 'string' ? substitute(p, hit, whole) : p.literal)).join('')
      cursor = hit.index + m[0].length
      if (output.length > 16 * 1024 * 1024) return { hits: [], error: 'timeout' }
    }
  }
  return job.replace ? { hits, text: output + job.text.slice(cursor) } : { hits }
}
const port = typeof self === 'undefined' ? (await import('node:worker_threads')).parentPort : null
const send = (data: unknown) => (port ? port.postMessage(data) : postMessage(data))
function handle(job: Job) {
  try {
    send(execute(job))
  } catch {
    send({ error: 'regex_error', hits: [] })
  }
}
if (port) port.on('message', handle)
else self.onmessage = (e) => handle(e.data)
send('ready')
