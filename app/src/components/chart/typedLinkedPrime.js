// ⭐ (review of #4296) THE LINKED CHARTS' TYPED PRIME LEAVES THE KEYSTROKE. Told on every text change, the host's group prime
// (ChartWidget: primeTypedIntent -> handoffGroups.primeGroup) ran inside the keystroke: every linked chart's member prime
// did the hydrate's memory half and a synchronous device-cache look (persist refreshDevice: DEV.peek, _deviceHit), and
// each landing added a task while the member was still typing. Now the keystroke only ENQUEUES: the prime runs once the
// text has held still TYPED_LINKED_QUIET_MS, as a background-priority task (scheduler.postTask 'background', else a
// timeout), for the newest text only (the next keystroke cancels it). It still starts well before a typical Enter (~250 ms
// after the last key), and before the settled-text intent (SymbolSearch TYPED_INTENT_SETTLE_MS) that also primes.

/** How long the typed text must hold still before the linked charts' prime is scheduled. */
export const TYPED_LINKED_QUIET_MS = 90

/**
 * `fn(arg)` once the asks stop for `quietMs`, in a background-priority task; each `ask` replaces the one waiting
 * (latest-only), and `cancel` drops it. `ask` itself only sets a timer: nothing else runs in the caller's task.
 */
export function quietBackgroundTask(fn, { quietMs = TYPED_LINKED_QUIET_MS } = {}) {
  let gen = 0
  let timer = null
  let ctl = null
  const cancel = () => {
    gen += 1
    if (timer != null) { clearTimeout(timer); timer = null }
    if (ctl) { try { ctl.abort() } catch { /* gone */ } ctl = null }
  }
  const ask = (arg) => {
    cancel()
    const mine = gen
    timer = setTimeout(() => {
      timer = null
      if (mine !== gen) return
      const run = () => {
        if (mine !== gen) return
        ctl = null
        try { fn(arg) } catch { /* a warm never breaks search */ }
      }
      const sch = typeof globalThis !== 'undefined' ? globalThis.scheduler : undefined
      if (sch && typeof sch.postTask === 'function') {
        try {
          ctl = typeof AbortController === 'function' ? new AbortController() : null
          Promise.resolve(sch.postTask(run, { priority: 'background', ...(ctl ? { signal: ctl.signal } : {}) })).catch(() => {})
          return
        } catch { ctl = null /* fall through to a timeout */ }
      }
      timer = setTimeout(() => { timer = null; run() }, 0)
    }, quietMs)
  }
  return { ask, cancel }
}
