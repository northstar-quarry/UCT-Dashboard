// ── M1 PR1 · S1 OFF-IDENTITY CAPTURE (vite.config.js setupFiles: ALWAYS listed, SELF-GATING on UCT_TEST_CAPTURE_DIR) ─────
//
// A NO-OP unless UCT_TEST_CAPTURE_DIR is set: nothing is imported, nothing registers, fetch is untouched (the CI rail reads
// setupFiles as literals, so this file is always listed — agent_ci_evidence.vitest_setup_files).
//
// When set: what every test of the suite SENDS and SHOWS, captured so a run on this branch can be compared with a run at the
// merge base (master) — byte for byte, test by test (ledger/__census__/captureCompare.mjs):
//   wire        every POST to /api/agent/* (records, turns, stream, resume, steps, data, …): method, url, body — with the three
//               wall-clock timings (latency_ms, visible_ms, verified_ms) removed, the only bytes two runs may differ in
//   transcript  the Agent transcript text on screen when the test ends (the clock beside each line normalised)
//   config      GET /api/agent/config is a request the browser makes; its BODY is the server's (pytest pins it)
// The file is master-compatible (it imports nothing of the ledger): AUDIT re-runs it at the merge base (S1) by listing it in
// that checkout's setupFiles.
const dir = globalThis.process?.env?.UCT_TEST_CAPTURE_DIR || ''

if (dir) {
  const { afterEach, afterAll } = await import('vitest')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const crypto = await import('node:crypto')

  const TIMINGS = new Set(['latency_ms', 'visible_ms', 'verified_ms'])
  let wire = []
  const perTest = {}
  const seenNames = new Map()

  const bodyOf = (init) => { try { return init?.body ? JSON.parse(init.body) : null } catch { return String(init?.body ?? '') } }
  const wrap = (fn) => {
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
  let cur = wrap(globalThis.fetch)
  Object.defineProperty(globalThis, 'fetch', { configurable: true, get: () => cur, set: (f) => { cur = wrap(f) } })

  afterEach((ctx) => {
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
    try {
      fs.mkdirSync(dir, { recursive: true })
      const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
      const rel = file.split(String.fromCharCode(92)).join('/').replace(/^.*\/app\//, '')
      fs.writeFileSync(path.join(dir, `${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16)}.json`), JSON.stringify({ file: rel, tests: perTest }))
    } catch { /* diagnostics */ }
  })
}
