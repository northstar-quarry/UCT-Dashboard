import { useEffect, useRef } from 'react'

/**
 * Run `fn` once, when the browser is idle, AFTER `ready` turns true (2026-12-21, phone speed pass).
 *
 * For work that is only a head start (fetching the code of a window the member may open next). A bare
 * `requestIdleCallback` at mount is not enough: a page still waiting on its own data is "idle" to the browser,
 * so the head start fired at once and downloaded and compiled beside the page's first content (speed rule 4:
 * background work never competes with the first paint). `ready` is the page saying its own content is in.
 *
 * `afterMs` (optional): wait that long after `ready` before asking for the idle moment. For a phone, where compiling
 * the head start right as the content appears is itself the delay a member feels (Breadth, 2026-12-22: the scan
 * window's code compiled for 1.7 s straight after the rows drew, on a 4x-slower processor).
 *
 * Cancelled if the page goes away first. Where there is no idle callback (Safari before 2024), a 2.5 s timer.
 */
export default function useIdleWhen(ready, fn, { afterMs = 0 } = {}) {
  const fnRef = useRef(fn)
  useEffect(() => { fnRef.current = fn })
  useEffect(() => {
    if (!ready) return undefined
    const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 2500))
    const cancel = window.cancelIdleCallback || clearTimeout
    let id = null
    const ask = () => { id = idle(() => fnRef.current()) }
    const wait = afterMs > 0 ? setTimeout(ask, afterMs) : (ask(), null)
    return () => { if (wait != null) clearTimeout(wait); if (id != null) cancel(id) }
  }, [ready, afterMs])
}
