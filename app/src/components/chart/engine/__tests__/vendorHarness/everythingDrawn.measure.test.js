// app/src/components/chart/engine/__tests__/vendorHarness/everythingDrawn.measure.test.js
//
// WHAT EACH COMMITTED SCRIPT DRAWS, AND WHAT IT DOES NOT: the before/after of a change to the Pine lanes. Every script of
// corpus/committed goes through the member door with production's switches and is then run on a long daily chart that
// starts at the listing, so the history rule plays no part. One row per script: what the door answered, every note it
// put on the document, every column (a digest and the count of drawn bars), every drawing kept, and the time.
//
// OPT-IN, never run by CI, and it asserts no count. One part of the corpus per process, so parts run side by side:
//   cd app && for i in 0 1 2 3; do EVERYTHING_DRAWN_PART=$i/4 EVERYTHING_DRAWN_OUT=/some/dir npx vitest run \
//     src/components/chart/engine/__tests__/vendorHarness/everythingDrawn.measure.test.js & done; wait
//   node src/components/chart/engine/__tests__/vendorHarness/everythingDrawn.summary.mjs /some/dir [/another/dir]
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import * as registry from '../../nativeRegistry'
import { enterMemberDoor, HARNESS_DEF_ID, isoDateIn } from './ourSide'
import { hostObjectRun, hostObjectReaderOpts } from '../../runHalfObjectRail'
import { runtimeColumnsFor, withMemberDoorClock, resetRuntimeSessions } from '../../runtime/runtimeColumns'
import { runtimeObjectsOf, runHalfOf } from '../../runtime/runtimeObjects'

const OUT = process.env.EVERYTHING_DRAWN_OUT
const [PART, PARTS] = (process.env.EVERYTHING_DRAWN_PART || '0/1').split('/').map(Number)
const ONLY = process.env.EVERYTHING_DRAWN_ONLY
const REPO = path.resolve(process.cwd(), '..')
const CORPUS = path.join(REPO, 'corpus', 'committed')
const CHART = path.join(REPO, 'tests', 'fixtures', 'vendor', 'harness', 'vw-forin-call-slice-arg-spy-1d-2026-12-18.json')
const PRODUCTION = { VITE_PINE_OBJECTS_ONLY_PANE_ENABLED: '1', VITE_PINE_RUNTIME_PANE_ENABLED: '1', VITE_PINE_MEMBER_PANE_ENABLED: '1',
  VITE_PINE_STRATEGY_BROKER_ENABLED: '1' }
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16)
const text = (v) => JSON.stringify(v, (k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : (typeof x === 'symbol' ? String(x) : x)))

function columnsOf(cols) {
  const out = {}
  for (const k of Object.keys(cols || {})) {
    const c = cols[k]
    if (!c || typeof c.length !== 'number' || typeof c === 'string') continue
    let drawn = 0
    for (let i = 0; i < c.length; i += 1) if (c[i] !== null && c[i] !== undefined && !(typeof c[i] === 'number' && Number.isNaN(c[i]))) drawn += 1
    out[k] = { drawn, sha: sha(text(Array.from(c))) }
  }
  return out
}

const drawingsOf = (live) => {
  const n = {}
  for (const o of live || []) if (o) n[o.family] = (n[o.family] || 0) + 1
  return { n, sha: sha(text((live || []).map((o) => o && { ...o, id: undefined }))) }
}

describe.skipIf(!OUT)('what every committed script draws (opt-in)', () => {
  it('measures', () => {
    for (const [k, v] of Object.entries(PRODUCTION)) vi.stubEnv(k, v)
    const bars = JSON.parse(fs.readFileSync(CHART, 'utf8')).bars.rows.map(([t, o, h, l, c, v]) => ({ t: isoDateIn(t, 'America/New_York'), o, h, l, c, v }))
    const window = JSON.parse(`${(fs.readFileSync(path.join(REPO, 'api/services/bars_window.py'), 'utf8').match(/^HISTORY_WINDOW_BARS\s*=\s*([\d_]+)/m) || [])[1] || '5000'}`.replace(/_/g, ''))
    const ctx = { tf: 'D', symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, historyFromListing: true, barIndexFromFirstBar: true }
    const files = fs.readdirSync(CORPUS).filter((f) => f.endsWith('.pine')).sort()
    expect(files.length).toBeGreaterThan(200)
    fs.mkdirSync(OUT, { recursive: true })
    const rows = []
    files.forEach((f, idx) => {
      if (ONLY ? !ONLY.split(',').some((x) => f.includes(x)) : idx % PARTS !== PART) return
      const row = { f }
      rows.push(row)
      const source = fs.readFileSync(path.join(CORPUS, f), 'utf8')
      let t0 = performance.now()
      let door
      try { door = enterMemberDoor(source) } catch (e) { row.threw = String(e.message).slice(0, 300); registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
      row.doorMs = Math.round(performance.now() - t0)
      const b = door.built
      const t = b.translation || {}
      row.attached = !!door.def
      row.lane = door.def ? (b.lane || 'host') : null
      row.refusal = door.def ? null : { guard: b.guard || door.stage, reason: String(b.reason || door.refusal).slice(0, 700) }
      row.declined = b.runtimeDeclined ? { code: b.runtimeDeclined.code, why: String(b.runtimeDeclined.why).slice(0, 500) } : null
      row.notes = (b.notes || []).map((n) => [n && n.name, String((n && n.note) || '').slice(0, 400)])
      row.withheld = b.withheld || []
      row.halfDeclined = b.runHalfDeclined ? { code: b.runHalfDeclined.code, why: String(b.runHalfDeclined.why || '').slice(0, 400) } : null
      row.refusals = (t.refusals || []).map((r) => ({ guard: r.guard, line: r.line, token: String(r.token || '').slice(0, 60), message: String(r.message || '').slice(0, 260) }))
      row.outputs = (t.outputs || []).length
      if (!door.def) { registry.uninstallUserDefinition(HARNESS_DEF_ID); return }
      const def = door.def
      row.docSha = sha(text(def))
      // the bands the script writes and TradingView shows, beside the bands this document holds
      const said = [...((t.presentation || {}).fills || []), ...((t.presentation || {}).levelFills || [])].filter((x) => x && !x.hidden).length
      row.bands = { said: row.lane === 'runtime' ? null : said, drawn: (def.plots || []).filter((p) => p.fill).length,
        // …and the bands drawn in their plot's colour because the script's own could not be read
        tinted: row.lane === 'runtime' ? 0 : ((t.presentation || {}).fills || []).filter((x) => x && !x.hidden && x.colorDynamic && !x.gradient && !x.color && !x.colorUp && !x.colorPalette).length }
      row.plots = (def.plots || []).map((p) => ({ key: p.key, title: p.label || p.title || null, hidden: !!p.hidden }))
      try {
        resetRuntimeSessions()
        registry.registerRuntimeLane(runtimeColumnsFor)
        t0 = performance.now()
        const strategy = !!(def.compute && def.compute.kind === 'runtime' && /^[ \t]*strategy[ \t]*\(/m.test(source))
        const cols = withMemberDoorClock(() => registry.computeFor(def, bars, undefined, strategy ? { ...ctx, historyWindowBars: Math.max(window, bars.length) } : ctx))
        row.ms = Math.round(performance.now() - t0)
        row.cols = columnsOf(cols)
        row.errors = Object.fromEntries(Object.entries(registry.columnErrors(cols) || {}).map(([k, e]) => [k, `${(e && (e.guard || e.status)) || 'error'}: ${String((e && e.message) || '').slice(0, 200)}`]))
        const p = runtimeObjectsOf(cols)
        if (p) row.objects = { status: p.status, guard: p.guard || null, held: Object.keys(p.withheld || {}), ...drawingsOf(p.live) }
        const half = runHalfOf(cols)
        if (half) row.half = { state: half.state, code: half.code || null }
        if (def.objects) {
          const h = hostObjectRun(def, bars, hostObjectReaderOpts(ctx, undefined))
          const run = h && h.run
          if (run) row.host = { unknown: (run.stats && run.stats.withheldUnknown) || 0, by: run.withheldBy || {}, ...drawingsOf(run.live) }
        }
      } catch (e) { row.runThrew = `${(e && e.guard) || 'error'}: ${String((e && e.message) || e).slice(0, 300)}` } finally {
        registry.registerRuntimeLane(null)
        registry.uninstallUserDefinition(HARNESS_DEF_ID)
      }
    })
    fs.writeFileSync(path.join(OUT, `rows-${ONLY ? 'only' : PART}.json`), JSON.stringify(rows))
    expect(rows.length).toBeGreaterThan(0)
  }, 3600000)
})
