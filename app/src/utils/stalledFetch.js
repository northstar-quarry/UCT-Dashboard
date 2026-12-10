// A FETCH THAT GIVES UP ONLY WHEN NOTHING ARRIVES (2026-12-10).
//
// A request that never settles held whatever waited on it for the life of the page: the background bars lane has two
// slots (prefetchBars `_MAX_CONCURRENT`), so two hung reads stopped every background warm until a reload, and nothing
// said so. Neither the lane nor the lake's pieces had a timeout.
//
// ⛔ THE CLOCK IS ON SILENCE, NEVER ON THE WHOLE DOWNLOAD. A member on a slow line gets every answer that is still
// coming, however long it takes: each piece of the body starts the clock again. It fires only when not one byte has
// come for STALL_MS.
//
// 60 s: in the slowest stretch on record (2026-12-10 19:24-19:44Z, over 4,000 reads, half of them a second or more for a
// body that normally takes 2 ms) the longest that still ended in an answer took 31 s. Twice that. Shorter would give up on
// reads that do arrive; longer only leaves a dead one holding its slot.
export const STALL_MS = 60_000

/** What a read given up for silence rejects with: never an AbortError, which means its caller left. */
export class StalledError extends Error {
  constructor(url, ms = STALL_MS) {
    super(`no answer for ${Math.round(ms / 1000)} s: ${String(url).split('?')[0]}`)
    this.name = 'StalledError'
    this.stalled = true
  }
}

/**
 * `fetch(url, init)`, given up (StalledError) once nothing has come for `idleMs`: no headers, or no more of the body.
 * `init.signal` cancels it as ever. The answer is a Response whose body is watched as it is read; one with no readable
 * body (a 204, a test double) is handed back as it is, and is watched no further.
 */
export async function stalledFetch(url, init = undefined, { idleMs = STALL_MS, doFetch = fetch } = {}) {
  const outer = init?.signal ?? null
  const ctl = new AbortController()
  let timer = null
  let stalled = false
  const onAbort = () => ctl.abort(outer.reason)
  const end = () => { clearTimeout(timer); timer = null; outer?.removeEventListener?.('abort', onAbort) }
  const beat = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { stalled = true; end(); ctl.abort() }, idleMs)
  }
  const told = (e) => (stalled ? new StalledError(url, idleMs) : e)
  if (outer?.aborted) onAbort()
  else outer?.addEventListener?.('abort', onAbort, { once: true })
  beat()
  let res
  try { res = await doFetch(url, { ...(init || {}), signal: ctl.signal }) } catch (e) { end(); throw told(e) }
  const reader = res?.body && typeof res.body.getReader === 'function' && !res.bodyUsed ? res.body.getReader() : null
  if (!reader) { end(); return res }
  beat()
  const body = new ReadableStream({
    async pull(c) {
      try {
        const { done, value } = await reader.read()
        if (done) { end(); c.close(); return }
        beat()
        c.enqueue(value)
      } catch (e) { end(); c.error(told(e)) }
    },
    cancel(reason) { end(); return reader.cancel(reason) },
  }, { highWaterMark: 0 })
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
}
