// A FETCH THAT GIVES UP ONLY WHEN NOTHING ARRIVES (2026-12-10).
//
// A read of the history lake (historyLake/source.js) that never settled was joined by every later ask for the same piece,
// or the same symbol's index, for the life of the page. Nothing ended one.
//
// ⛔ THE CLOCK IS ON SILENCE, NEVER ON THE WHOLE DOWNLOAD. A member on a slow line gets every answer that is still
// coming, however long it takes: each piece of the body starts the clock again. It fires only when not one byte has
// come for STALL_MS.
//
// 60 s: in the slowest stretch on record (2026-12-10 19:24-19:44Z, over 4,000 reads, half of them a second or more for a
// body that normally takes 2 ms) the longest that still ended in an answer took 31 s. Twice that. Shorter would give up on
// reads that do arrive; longer only leaves a dead one to be joined.
//
// ⛔ Not for the page's first chunk (prefetchBars.js): its size is held by a byte budget (tools/notebook_perf_budgets.py).
export const STALL_MS = 60_000

/**
 * `fetch(url, init)`, given up once nothing has come for `idleMs`: no headers, or no more of the body. It then rejects
 * with a 'StalledError' (`stalled: true`), never an AbortError, which means the caller left (`init.signal`, as ever).
 * The answer is a Response whose body is watched as it is read; one with no readable body (a 204, a test double) is
 * handed back as it is, and is watched no further.
 */
export async function stalledFetch(url, init, { idleMs = STALL_MS, doFetch = fetch } = {}) {
  const outer = init?.signal
  const ctl = new AbortController()
  let timer, res
  const end = () => { clearTimeout(timer); outer?.removeEventListener('abort', leave) }
  const beat = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { end(); ctl.abort(Object.assign(new Error('no answer'), { name: 'StalledError', stalled: true })) }, idleMs)
  }
  function leave() { end(); ctl.abort(outer.reason) }
  beat()
  if (outer?.aborted) leave()
  else outer?.addEventListener('abort', leave)
  try { res = await doFetch(url, { ...init, signal: ctl.signal }) } catch (e) { end(); throw e }
  if (!res.body?.pipeThrough) { end(); return res }
  beat()
  return new Response(res.body.pipeThrough(new TransformStream({ transform(c, k) { beat(); k.enqueue(c) }, flush: end })), res)
}
