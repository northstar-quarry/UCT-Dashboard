// ⭐ THE ONE CLIENT KEEPER OF THE STREAM EDGE ENTITLEMENT (2026-11-17 for charts; 2026-12-08 shared with list prices).
//
// stream-edge (api/stream_edge_main.py `edge_access`) admits a member by the signed `uct_chart_edge` cookie alone,
// minted by `/api/auth/me` (api/routers/auth.py `_set_chart_edge_cookie`) with a short life
// (api/chart_edge_token.py DEFAULT_TTL_SECONDS, 900 s; the cookie's max-age is that same TTL, so an expired one is
// not even sent). The app calls /me at boot and on tab focus, not on a timer, so a stream left open in the
// foreground would reconnect with an expired cookie, be refused (401), and be quietly served by web instead
// (edge/bars-edge-router/stream.js FALLBACK): the very load the edge exists to take off the web leader.
//
// Every live stream that the edge serves holds this keeper while it wants a connection:
//   * lib/barsStreamManager.js (`/api/stream/bars`, owner 'bars') while any bucket exists;
//   * lib/quotePush.js (`/api/stream/quotes`, owner 'quotes') while any bucket exists.
// ONE timer for all of them: one tiny GET every EDGE_REFRESH_MS while ANY holder holds (the response body is
// ignored; the Set-Cookie is the point), never one per stream. `remintEdge()` is the on-demand re-mint (a stream
// refused before it opened, a stream reopening after its holder let go), shared by concurrent callers.

/** The re-mint cadence: under the server's 900 s token life with a third of it to spare. THE client number for it. */
export const EDGE_REFRESH_MS = 10 * 60 * 1000
/** An on-demand re-mint never holds a reconnect longer than this (a hung /me must not stall the stream). */
export const EDGE_REMINT_WAIT_MS = 5000

const _holders = new Set()
let _timer = null
let _inflight = null

function _fetchMe() {
  try {
    return Promise.resolve(fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })).catch(() => {})
  } catch { return Promise.resolve() }      // no fetch
}

/** The timer's tick: one /me, fire and forget. */
function _tick() {
  const p = _fetchMe()
  _inflight = p
  p.then(() => { if (_inflight === p) _inflight = null })
}

/** `owner` holds (`on`) or lets go of the keeper. The timer runs while anyone holds it. */
export function holdEdgeFresh(owner, on) {
  if (on) _holders.add(owner)
  else _holders.delete(owner)
  if (_holders.size && !_timer) _timer = setInterval(_tick, EDGE_REFRESH_MS)
  else if (!_holders.size && _timer) { clearInterval(_timer); _timer = null }
}

/** Re-mint now. Resolves (never rejects) once /me has answered, failed, or EDGE_REMINT_WAIT_MS passed; callers that
 *  ask while one is in flight share it. */
export function remintEdge() {
  if (!_inflight) {
    const p = _fetchMe()
    _inflight = p
    p.then(() => { if (_inflight === p) _inflight = null })
  }
  const wait = _inflight
  return new Promise((resolve) => {
    const t = setTimeout(resolve, EDGE_REMINT_WAIT_MS)
    wait.then(() => { clearTimeout(t); resolve() })
  })
}

export function _resetEdgeEntitlementForTests() {
  _holders.clear()
  if (_timer) { clearInterval(_timer); _timer = null }
  _inflight = null
}
