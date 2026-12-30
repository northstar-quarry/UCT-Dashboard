// "UCT is updating": the deploy gap, said once, instead of every widget failing on its own (2026-11-12).
//
// Measured 2026-11-12 05:33 UTC: Railway runs ONE web pod on a volume, so every deploy is a gap — the old
// pod stopped, the new one started 12 s later and answered 28 s after that: ~40 s in which every request
// got a 502 from the edge (some hung 15 s first). Each SWR hook then failed and retried on its own, and
// members saw error states scattered over the page.
//
// This module notices the gap (two gateway errors, 502 or 504, within GAP_WINDOW_MS — one stray 502 is not
// a deploy), says so once (ServerUpdatingBanner), checks /api/health every POLL_MS, and the moment the new
// pod answers it asks every SWR key on the page to revalidate, so the screen fills in by itself.
// A 503 is NOT counted: endpoints answer 503 "warming" on purpose, and that is a different message.
//
// ⭐ ONLY A GATEWAY GAP (2026-11-29). The app answers 502 on purpose in many places (an upstream it reports: broker
// sync, note sync, the notebook AI, voice) and stamps EVERY answer X-UCT-App: 1 (api/app_response_stamp.py); the
// front door's own "web unreachable" 502 carries X-Front-Gap: 1 instead (added by #3188, api/front_app.py). So two gateway errors only make a CANDIDATE
// gap: the banner shows once a /api/health probe confirms web is not answering (its answer is not app-stamped). An app
// that is up and failing an upstream never says "updating". A reporter that knows the stamp passes it
// (`report(status, { stamped: true })`) and is not counted at all.
export const GAP_STATUSES = new Set([502, 504])
export const GAP_WINDOW_MS = 15_000
export const POLL_MS = 2_000
export const GIVE_UP_MS = 5 * 60_000

/** The default confirmation: is web really away? Yes unless /api/health came back stamped by the app. A probe that
 *  FAILS while the browser is offline is not a deploy: the member's own network is down, which the offline state
 *  already says, so the banner stays away. */
export function confirmGapByHealth(fetchImpl = (...a) => fetch(...a),
  isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false) {
  return fetchImpl('/api/health', { cache: 'no-store' })
    .then((r) => !(r.headers && r.headers.get && r.headers.get('x-uct-app')), () => !isOffline())
}

/** The HTTP status a failed read carries: its own field, or the number in its message. Most of the Journal's readers throw
 *  `new Error('502')` and no more: during a deploy its cards said "Couldn't load" one by one, nothing said why, and nothing refilled
 *  them when the new pod answered (2026-12-28). */
export const statusOf = (err) => err?.status ?? Number(/\b50[24]\b/.exec(err?.message)?.[0])

export function createServerGap({
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  checkHealth = () => fetch('/api/health', { cache: 'no-store' }).then((r) => r.ok, () => false),
  onBack = () => {},
  confirmGap = null,           // () => Promise<boolean>: null = no confirmation (the candidate is the gap)
} = {}) {
  let hits = []
  let state = 'ok' // 'ok' | 'updating'
  let since = 0
  const listeners = new Set()
  const emit = () => { for (const fn of [...listeners]) fn(state) }

  const poll = () => setTimer(async () => {
    if (state !== 'updating') return
    let ok = false
    try { ok = await checkHealth() } catch { ok = false }
    if (ok) {
      state = 'ok'
      hits = []
      emit()
      try { onBack() } catch { /* a refresh that throws must not keep the banner up */ }
      return
    }
    if (now() - since > GIVE_UP_MS) { state = 'ok'; hits = []; emit(); return }
    poll()
  }, POLL_MS)

  return {
    /** Any failed request may report its status; only gateway errors count. */
    report(status, { stamped = false } = {}) {
      if (!GAP_STATUSES.has(status) || stamped || state !== 'ok') return
      const t = now()
      hits = hits.filter((h) => t - h < GAP_WINDOW_MS)
      hits.push(t)
      if (hits.length < 2) return
      const open = () => { state = 'updating'; since = now(); emit(); poll() }
      if (!confirmGap) { open(); return }
      state = 'checking'                                   // not shown: the banner waits for the confirmation
      Promise.resolve().then(confirmGap).then((isGap) => {
        if (state !== 'checking') return
        if (isGap) { open(); return }
        state = 'ok'
        hits = []
      }, () => { if (state === 'checking') open() })
    },
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}

let _app = null
/** The page's one detector. `onBack` revalidates every SWR key (wired in App.jsx). */
export function appServerGap(onBack) {
  if (!_app) _app = createServerGap({ onBack: () => _onBack(), confirmGap: () => confirmGapByHealth() })
  if (onBack) _onBack = onBack
  return _app
}
let _onBack = () => {}

/** Tests only. */
export function __resetServerGapForTests() { _app = null; _onBack = () => {} }
