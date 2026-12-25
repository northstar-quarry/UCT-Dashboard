// A READ'S OWN TIMEOUT WAITS THROUGH A DEPLOY GAP (2026-12-23, Lane CT).
//
// Measured 2026-12-23 (Lane M4): a market-hours web deploy is a ~20 s gap. The front door (api/front_app.py, web-front)
// HOLDS a read through it for up to FRONT_HOLD_SECONDS (75 s), and when it gives up it answers a retryable 502 with
// `X-Front-Gap: 1` + `Retry-After`. Two held reads ended after ~10.6 s instead: the page's OWN 10 s timer aborted
// them (the door notices a member who left at its next try, ~0.5 s later), so the member got an error for a read the
// door would have answered a few seconds later.
//
// The rule here, for a caller that bounds a read with its own timer:
//   * no gap in progress: the timer fires at `timeoutMs`, as before (a dead endpoint still fails fast);
//   * a gap IS in progress when the timer fires: the read keeps waiting, up to `ceilingMs` (GAP_READ_CEILING_MS) from
//     its start, so a held read gets its late answer. "In progress" means: a front-door gap answer (`X-Front-Gap`) was
//     seen in the last GAP_SEEN_WINDOW_MS (lib/deployRetryFetch.js writes every one it sees to
//     window[FRONT_GAP_AT_KEY]), or one quick /api/health ask, sent GAP_PROBE_LEAD_MS before the deadline (exempt from
//     the door's hold, so it answers at once), came back as the door's gap answer;
//   * a WRITE is never extended (`idempotent: false`): only a read can wait without anything happening twice;
//   * offline: no probe, the timer fires (the member's own network is down, not a deploy).
// It never retries anything itself: the ride-through (lib/deployRetryFetch.js) owns retries, and honours Retry-After.
// ⛔ BYTES: import this from ONE chunk's code only (today strategyWindow.js). A second importer in another chunk makes it a
// shared chunk of its own, and every chunk that opens either one then names that file in its preload list: measured
// +158 B on Notebook first open with two importers plus deployRetryFetch. ⛔ A DYNAMIC `import()` of it from another chunk
// splits it out the same way: measured +117 B on Notebook first open (#6248, SecurityHeadline's snapshot read, closed
// unmerged 2026-12-23). A second caller needs a chunk plan (vite.config) or the logic moved, never a second import. And it imports NOTHING from the entry chunk
// (lib/serverGap.js is there): such an import makes the entry export the name, +9 B measured.

export const GAP_READ_CEILING_MS = 40_000
export const GAP_SEEN_WINDOW_MS = 20_000
export const GAP_PROBE_TIMEOUT_MS = 2_000

/** The window property lib/deployRetryFetch.js writes on every gap answer it sees (it cannot import this module without
 *  adding first-open bytes; deployRetryFetch.test.js pins the two names together). */
export const FRONT_GAP_AT_KEY = '__uctFrontGapAt'
const lastGapAt = () => {
  const t = typeof globalThis !== 'undefined' ? Number(globalThis[FRONT_GAP_AT_KEY]) : NaN
  return Number.isFinite(t) ? t : -Infinity
}

/** The front door's own "web is away" answer: a 502 carrying `X-Front-Gap` (never stamped by the app). */
export function isFrontGapResponse(resp) {
  const h = resp && resp.headers
  return !!(resp && resp.status === 502 && h && typeof h.get === 'function' && h.get('x-front-gap'))
}

/** Remember that the front door just said web is away (lib/deployRetryFetch.js calls this for every gap answer). */
export function noteFrontGap(t = Date.now()) { try { globalThis[FRONT_GAP_AT_KEY] = t } catch { /* ignore */ } }

/** Is a deploy gap known to be in progress right now, without asking the network? */
export function gapKnown(t = Date.now()) {
  return t - lastGapAt() < GAP_SEEN_WINDOW_MS
}

const offlineNow = () => typeof navigator !== 'undefined' && navigator.onLine === false

/** One quick /api/health ask: true only when the FRONT DOOR answers for web (its gap 502, or a gateway error the app
 *  did not stamp). It opts out of the ride-through (`deployRetry: false`), which would otherwise hold it for 45 s. */
export async function probeFrontGap({ fetchImpl = (...a) => fetch(...a), timeoutMs = GAP_PROBE_TIMEOUT_MS,
  isOffline = offlineNow } = {}) {
  if (isOffline()) return false
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null
  try {
    let giveUp
    const late = new Promise((resolve) => { giveUp = setTimeout(() => resolve(null), timeoutMs) })
    const r = await Promise.race([
      fetchImpl('/api/health', { cache: 'no-store', deployRetry: false, ...(ctl ? { signal: ctl.signal } : {}) }), late])
    clearTimeout(giveUp)
    const h = r && r.headers && typeof r.headers.get === 'function' ? r.headers : null
    const gap = isFrontGapResponse(r) || (!!r && (r.status === 502 || r.status === 504) && !(h && h.get('x-uct-app')))
    if (gap) noteFrontGap()
    return gap
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Like `setTimeout(onTimeout, timeoutMs)` for a read's give-up timer, but a read still out when a deploy gap is in
 * progress waits up to `ceilingMs` from now instead. Returns `cancel()` (call it when the answer arrives).
 *
 * ⛔ A NORMAL FAILURE IS NOT SLOWED. The health probe starts GAP_PROBE_LEAD_MS BEFORE the deadline (only for a read
 * still out then, and only when no gap is already known), so the decision AT the deadline is synchronous: with no gap
 * the timer fires exactly at `timeoutMs`, as it always did, whatever the probe is still doing.
 */
export const GAP_PROBE_LEAD_MS = 2_000
export function armGapReadTimeout(onTimeout, timeoutMs, {
  ceilingMs = GAP_READ_CEILING_MS, idempotent = true, known = gapKnown, probe = () => probeFrontGap(),
  isOffline = offlineNow, now = () => Date.now(), leadMs = GAP_PROBE_LEAD_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t),
} = {}) {
  const t0 = now()
  const mayWait = idempotent && ceilingMs > timeoutMs
  let done = false
  let probedGap = false
  let probeTimer = null
  let timer = null
  const fire = () => {
    if (done) return
    done = true
    timer = null
    onTimeout()
  }
  if (mayWait) {
    const lead = Math.max(0, Math.min(leadMs, Math.floor(timeoutMs / 2)))
    probeTimer = setTimer(() => {
      probeTimer = null
      if (done || isOffline() || known(now())) return
      Promise.resolve().then(probe).then((g) => { if (g) probedGap = true }, () => {})
    }, timeoutMs - lead)
  }
  timer = setTimer(() => {
    timer = null
    if (done) return
    let gap = false
    if (mayWait && !isOffline()) {
      try { gap = probedGap || !!known(now()) } catch { gap = false }
    }
    const left = t0 + ceilingMs - now()
    if (!gap || left <= 0) { fire(); return }
    timer = setTimer(fire, left)
  }, timeoutMs)
  return function cancel() {
    done = true
    if (timer != null) clearTimer(timer)
    if (probeTimer != null) clearTimer(probeTimer)
    timer = null
    probeTimer = null
  }
}

/** Tests only. */
export function __resetGapReadTimeoutForTests() { try { delete globalThis[FRONT_GAP_AT_KEY] } catch { /* ignore */ } }
