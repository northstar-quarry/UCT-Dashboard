/**
 * ⛔ DEV-ONLY: Breadth "demo data" mode.
 *
 * Loaded from main.jsx ONLY when `import.meta.env.DEV && import.meta.env.VITE_BREADTH_DEMO === '1'`
 * (a dynamic import inside that guard, so a production build never contains this module).
 * Off for one tab with `?demo=0` (remembered for the tab's session); `?demo=1` turns it back on.
 *
 * What it does while on:
 *   1. wraps `window.fetch`: every Breadth-section endpoint (Monitor, Today, Charts, Positioning,
 *      Analogues — see handlers.js) answers synthetic JSON; everything else goes to the network.
 *   2. keeps the Monitor's localStorage row caches (`uct.breadth.dates.v1*`, `uct.breadth.recent.v1*`)
 *      in a separate demo namespace, so demo rows never paint the real Monitor and real rows never
 *      paint the demo one.
 *   3. shows a fixed "Demo data" chip, so nobody mistakes these numbers for real ones.
 */
import { handleDemoRequest, setReplay, replayInfo, setBreadthSymbols, breadthSymbolOf } from './handlers'

const OFF_FLAG = 'uct.dev.breadthDemo.off'      // sessionStorage: this tab asked for real data
const REPLAY_FLAG = 'uct.dev.breadthDemo.replay' // sessionStorage: this tab replays a captured day
const REPLAY_URL = '/__replay__/today.json'      // a capture of production (git-excluded; see handlers.js REPLAY)
const DEMO_LS_PREFIX = 'uct.dev.breadthDemo.ls.'
const NAMESPACED = /^uct\.breadth\.(dates|recent)\.v1(\.|$)/

/** Is demo mode wanted for this page load? `?demo=0` / `?demo=1` override for the tab. */
export function demoWanted(loc = window.location, session = safeSession()) {
  let q = null
  try { q = new URLSearchParams(loc.search).get('demo') } catch { /* no search */ }
  try {
    if (q === '0') session?.setItem(OFF_FLAG, '1')
    else if (q === '1') session?.removeItem(OFF_FLAG)
    return session?.getItem(OFF_FLAG) !== '1'
  } catch {
    return q !== '0'
  }
}

/** `?replay=today` replays the captured day for this tab; `?replay=0` goes back to synthetic data. */
export function replayWanted(loc = window.location, session = safeSession()) {
  let q = null
  try { q = new URLSearchParams(loc.search).get('replay') } catch { /* no search */ }
  try {
    if (q === '0') session?.removeItem(REPLAY_FLAG)
    else if (q) session?.setItem(REPLAY_FLAG, '1')
    return session?.getItem(REPLAY_FLAG) === '1'
  } catch {
    return !!q && q !== '0'
  }
}

function safeSession() {
  try { return window.sessionStorage } catch { return null }
}

/** Bars are faked for the Positioning tab's price context and for a BREADTH symbol on /charts (2026-12-04: its
 *  synthetic intraday + A/D candles), never for a stock's chart. */
function barsInScope(url) {
  if (!/\/api\/bars\//.test(url)) return true
  const m = String(url).match(/\/api\/bars\/([^/?#]+)/)
  if (m && breadthSymbolOf(decodeURIComponent(m[1]))) return true
  try {
    const here = window.location
    return here.pathname.startsWith('/breadth') && new URLSearchParams(here.search).get('tab') === 'cot'
  } catch { return false }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-UCT-Demo': '1' },
  })
}

function namespaceStorage() {
  const proto = window.Storage?.prototype
  if (!proto || proto.__uctBreadthDemo) return
  const map = (key) => (typeof key === 'string' && NAMESPACED.test(key) ? DEMO_LS_PREFIX + key : key)
  const { getItem, setItem, removeItem } = proto
  proto.getItem = function demoGetItem(key) { return getItem.call(this, map(key)) }
  proto.setItem = function demoSetItem(key, value) { return setItem.call(this, map(key), value) }
  proto.removeItem = function demoRemoveItem(key) { return removeItem.call(this, map(key)) }
  Object.defineProperty(proto, '__uctBreadthDemo', { value: true })
}

function showBadge(text = 'Demo data', label = 'Demo data: Breadth numbers on this page are synthetic') {
  const old = document.getElementById('uct-breadth-demo-badge')
  if (old) { old.textContent = text; old.setAttribute('aria-label', label); return }
  const el = document.createElement('div')
  el.id = 'uct-breadth-demo-badge'
  el.setAttribute('role', 'status')
  el.setAttribute('aria-label', label)
  el.textContent = text
  Object.assign(el.style, {
    position: 'fixed', left: '12px', bottom: '12px', zIndex: '2147483000',
    background: '#1a1b1f', color: '#a9a59b', border: '1px solid rgba(169, 165, 155, 0.22)',
    borderRadius: '999px', padding: '4px 10px', font: '500 11px/1.3 system-ui, sans-serif',
    letterSpacing: '0.01em', pointerEvents: 'none', boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
  })
  const mount = () => document.body.appendChild(el)
  if (document.body) mount()
  else document.addEventListener('DOMContentLoaded', mount, { once: true })
}

/** Install once. Returns true when demo mode is on. */
export function installBreadthDemo() {
  if (typeof window === 'undefined' || window.__uctBreadthDemo) return !!window?.__uctBreadthDemo
  if (!demoWanted()) {
    console.info('[breadth demo] off for this tab (?demo=0). Add ?demo=1 to turn it back on.')
    return false
  }
  const realFetch = window.fetch.bind(window)
  // (owner 2026-12-03) a captured real day, frozen at its capture time, instead of synthetic data
  const replay = replayWanted()
    ? realFetch(REPLAY_URL).then(r => (r.ok ? r.json() : null)).then(d => {
      setReplay(d)
      const info = replayInfo()
      if (info) {
        const t = info.et.slice(11)
        const [h, m] = t.split(':').map(Number)
        showBadge(`Replay · real data${info.degraded ? ' (flagged degraded in production)' : ''} · ${info.date} ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'} ET`,
          'Replay: Breadth shows a capture of real data, frozen at the capture time')
        console.info('[breadth demo] REPLAY of', info.date, info.et, '— add ?replay=0 to go back to demo data.')
      } else console.warn('[breadth demo] no replay capture at', REPLAY_URL, '— showing demo data')
    }).catch(() => console.warn('[breadth demo] replay capture could not be read — showing demo data'))
    : Promise.resolve()
  // which /api/bars symbols are breadth (the real registry; its numbers are never read)
  const symbols = realFetch('/api/breadth-symbols').then(r => (r.ok ? r.json() : null)).then(setBreadthSymbols).catch(() => {})
  window.fetch = function breadthDemoFetch(input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
    const method = init?.method || (typeof input === 'object' && input?.method) || 'GET'
    if (url && /\/api\/bars\//.test(url)) {
      // a bars read waits for the registry (once), so a breadth symbol is never answered by the real network first
      return symbols.then(() => (barsInScope(url) ? replay.then(() => answerFor(url, method, input, init)) : realFetch(input, init)))
    }
    if (url && barsInScope(url) && /\/api\/(breadth-monitor|positioning|cot|bars)/.test(url)) return replay.then(() => answerFor(url, method, input, init))
    return realFetch(input, init)
  }
  function answerFor(url, method, input, init) {
    {
      let answer = null
      try {
        answer = handleDemoRequest(url, { method })
      } catch (err) {
        console.error('[breadth demo] generator failed for', url, err)
        return Promise.resolve(jsonResponse(500, { detail: 'demo generator failed' }))
      }
      if (answer?.forward) {
        // a demo answer the REAL server computes from demo inputs (the brief): POST them to the dev-only route
        const f = answer.forward
        return realFetch(f.url, { method: f.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f.body), signal: init?.signal })
      }
      if (answer) {
        if (init?.signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
        // A short, jittered delay so loading states still flash the way they do for real.
        const delay = 40 + Math.random() * 80
        return new Promise((resolve) => setTimeout(() => resolve(jsonResponse(answer.status, answer.body)), delay))
      }
    }
    return realFetch(input, init)
  }
  namespaceStorage()
  showBadge()
  window.__uctBreadthDemo = true
  console.info('[breadth demo] ON — Breadth endpoints answer synthetic data. Add ?demo=0 to see real data.')
  return true
}

export default installBreadthDemo
