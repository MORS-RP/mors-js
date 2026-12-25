import type { Job, Result } from './regex-worker.js'
// A deadline must interrupt a synchronous RegExp even if it never returns.
// One worker, serial queue. Startup and queue time do not spend a rule's budget.
let worker: any,
  queue: Promise<unknown> = Promise.resolve()
async function run(job: Job, ms: number): Promise<Result> {
  const url = new URL('./regex-worker.js', import.meta.url)
  const node = typeof Worker === 'undefined'
  const fresh = !worker
  if (fresh)
    worker = node
      ? new (await import('node:worker_threads')).Worker(url, { execArgv: [] })
      : new Worker(url, { type: 'module' })
  const w = worker
  w.ref?.()
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>,
      start = 0
    function finish(r: Result) {
      clearTimeout(timer)
      if (node) {
        w.off('message', receive)
        w.off('error', fail)
      } else {
        w.onmessage = w.onerror = null
      }
      if (r.error) {
        w.terminate()
        worker = undefined
      } else w.unref?.()
      resolve(r)
    }
    function fail() {
      finish({ hits: [], error: 'regex_error' })
    }
    function timeout() {
      finish({ hits: [], error: 'timeout' })
    }
    function send() {
      clearTimeout(timer)
      start = performance.now()
      timer = setTimeout(timeout, ms)
      w.postMessage(job)
    }
    function receive(r: Result | 'ready') {
      if (r === 'ready') send()
      else if (performance.now() - start > ms) timeout()
      else finish(r)
    }
    if (node) {
      w.on('message', receive)
      w.on('error', fail)
    } else {
      w.onmessage = (e: MessageEvent) => receive(e.data)
      w.onerror = fail
    }
    if (fresh) timer = setTimeout(fail, 10000)
    else send()
  })
}
export function regex(job: Job, ms = 100): Promise<Result> {
  const next = queue.then(() => run(job, ms)).catch((): Result => ({ hits: [], error: 'regex_error' }))
  queue = next
  return next
}
