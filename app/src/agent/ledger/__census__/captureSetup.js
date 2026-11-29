// ── M1 PR1 · S1 OFF-IDENTITY CAPTURE (UCT_TEST_CAPTURE_DIR → vite.config.js setupFiles; at the merge base, add the same line) ──
//
// What every test of the suite SENDS and SHOWS, captured so a run on this branch can be compared with a run at the merge
// base (master) — byte for byte, test by test:
//   wire        every POST to /api/agent/* (records, turns, stream, resume, steps, data, …): method, url, body — with the three
//               wall-clock timings (latency_ms, visible_ms, verified_ms) removed, the only bytes two runs may differ in
//   transcript  the Agent transcript text on screen when the test ends (the clock beside each line normalised)
//   config      GET /api/agent/config is a request the browser makes; its BODY is the server's (pytest pins it)
// The file is master-compatible (it imports nothing of the ledger) so AUDIT re-runs it at the merge base (S1).
import { afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const dir = globalThis.process?.env?.UCT_TEST_CAPTURE_DIR
const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
let wire = []
const perTest = {}
const seenNames = new Map()

function bodyOf(init) {
  try { return init?.body ? JSON.parse(init.body) : null } catch { return String(init?.body ?? '') }
}
function wrap(fn) {
  if (typeof fn !== 'function' || fn.__m1capture) return fn
  const w = function captured(url, init = {}) {
    try {
      const u = String(url?.url || url)
      const m = String(init?.method || 'GET').toUpperCase()
      if (m === 'POST' && u.startsWith('/api/agent/')) wire.push([m, u, bodyOf(init)])
    } catch { /* capture never breaks a test */ }
    return fn.apply(this, arguments)
  }
  w.__m1capture = true
  Object.assign(w, fn)            // vi.fn's mock API (fetch.mock.calls) stays reachable
  return w
}
if (dir) {
  let cur = wrap(globalThis.fetch)
  Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => cur, set: (f) => { cur = wrap(f) } })
}
afterEach((ctx) => {
  if (!dir) return
  let transcript = null
  try { transcript = document.querySelector('[data-testid="agent-transcript"]')?.textContent ?? null } catch { transcript = null }
  if (transcript) transcript = transcript.replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>')
  const base = `${ctx?.task?.suite?.name || ''} > ${ctx?.task?.name || ''}`
  const n = (seenNames.get(base) || 0) + 1
  seenNames.set(base, n)
  const name = n > 1 ? `${base} #${n}` : base
  const json = JSON.stringify({ wire, transcript }, (k, v) => (TIMINGS.has(k) ? undefined : v))
  perTest[name] = { h: crypto.createHash('sha256').update(json).digest('hex').slice(0, 20), n: wire.length, raw: globalThis.process?.env?.UCT_TEST_CAPTURE_RAW || json.length < 20000 ? json : null }
  wire = []
})
afterAll(() => {
  if (!dir) return
  try {
    fs.mkdirSync(dir, { recursive: true })
    const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
    const rel = file.split(String.fromCharCode(92)).join('/').replace(/^.*\/app\//, '')
    fs.writeFileSync(path.join(dir, `${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16)}.json`), JSON.stringify({ file: rel, tests: perTest }))
  } catch { /* diagnostics */ }
})
