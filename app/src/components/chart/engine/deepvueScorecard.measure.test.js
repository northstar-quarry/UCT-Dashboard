// ⭐⭐ (2026-12-21) THE DEEPVUE SCORECARD'S ENGINE HALF: every ported Deepvue program, run the way a member's chart runs it.
// Not a rail: it runs only when `tools/deepvue_scorecard.py` hands it an input file (DV_SCORECARD_IN), which holds the
// ported programs and real bars read from the bar store. The programs are a local corpus and never enter the repository.
// For each program, on a daily and a 5 minute chart:
//   check       the authoring check (`checkJs`): the program is accepted as a script
//   compute     the chart's own compute (`computeFor`, page lane) with real daily frames and other symbols: drawn, or why not
//   acceptance  the chart acceptance check (`chartAcceptance.js`) at three zooms
//   workerCpuMs the background worker's own run (`runScript`) at the full 5 minute depth a chart backfills: this thread's
//               processor time, the median of five runs (`workerMs`, the clock of the middle run, says how busy the PC was)
import { describe, it } from 'vitest'
import fs from 'node:fs'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { checkJs, definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { dailyReadSupplyFor } from './dailyReadSupply.js'
import { frameKey } from './mtfProjection.js'
import { SOURCE_STATUS } from './secondaryBars.js'
import { chartAcceptance, acceptanceViews } from './chartAcceptance.js'
import { runScript } from './jsLane/jsRun.js'
import { loadSandbox } from './jsLane/jsSandbox.js'
import { limitsFor } from './jsLane/scriptLimits.js'
import './jsLane/install.js'

const IN = globalThis.process.env.DV_SCORECARD_IN
const OUT = globalThis.process.env.DV_SCORECARD_OUT

/** The declarations line a port writes (`var __dvH = {...};`): the symbols and timeframes it reads. */
function declOf(src) {
  const m = /var __dvH = (\{.*?\});\n/.exec(src)
  if (!m) return { symbols: [], timeframes: [] }
  try { const o = JSON.parse(m[1].replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":')); return { symbols: o.symbols || [], timeframes: o.timeframes || [] } } catch { return { symbols: [], timeframes: [] } }
}
const errorsOf = (cols) => Object.entries(columnErrors(cols || {})).map(([k, e]) => `${k}: ${e.guard} ${String(e.message || '').slice(0, 160)}`)

describe.skipIf(!IN)('Deepvue scorecard (tools/deepvue_scorecard.py)', () => {
  it('measures every ported program', async () => {
    const D = JSON.parse(fs.readFileSync(IN, 'utf8'))
    await warmScriptLane()
    const Q = await loadSandbox()
    const sym = D.symbol
    const out = {}
    let n = 0
    for (const [name, src] of Object.entries(D.ports)) {
      n += 1
      const row = out[name] = {}
      let def
      try {
        const ok = await checkJs(src, { bars: D.bars.D.slice(-300) })
        if (!ok.ok) { row.check = ok.error; continue }
        def = definitionFromScript({ source: src }, ok.meta, { id: `u_dvsc${n}` })
      } catch (e) { row.check = String((e && e.message) || e).slice(0, 200); continue }
      row.check = 'ok'
      for (const tf of ['D', '5']) {
        const bars = tf === 'D' ? D.bars.D : D.bars['5'].slice(-4000)
        const frames = new Map()
        for (const [s, b] of Object.entries(D.others)) {
          frames.set(frameKey('D', s), { status: SOURCE_STATUS.AVAILABLE, bars: b.D, newestBarIsForming: false })
          frames.set(s, { status: SOURCE_STATUS.AVAILABLE, bars: tf === 'D' ? b.D : b['5'] })
        }
        frames.set(frameKey('D', sym), { status: SOURCE_STATUS.AVAILABLE, bars: D.bars.D, newestBarIsForming: false })
        resetScriptColumns()
        const daily = tf === 'D' ? null : dailyReadSupplyFor(def, frames, sym, tf, {})
        const ctx = { tf, sym, symbol: { ticker: sym, exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => null,
          secondary: frames, ...(daily && daily.frame ? { dailyFrame: daily.frame } : {}) }
        const r = row[tf] = {}
        try {
          const cols = computeFor(def, bars, {}, ctx)
          r.errors = errorsOf(cols)
          r.drawn = Object.keys(cols || {}).length > 0
          if (!r.errors.length) {
            resetScriptColumns()
            const acc = chartAcceptance(def, bars, acceptanceViews(bars), { computeFor, ctx, budgetMs: Infinity })
            r.findings = acc.findings.map((f) => ({ code: f.code, plot: f.plot || null, detail: String(f.detail).slice(0, 200) }))
          }
        } catch (e) { r.errors = [`threw: ${String((e && e.message) || e).slice(0, 200)}`] }
      }
      // the worker's run at the full depth (reads answered with the chart's own bars: the time is the program's, not the data's)
      const full = D.bars['5']
      const held = {}
      const readOf = (key) => held[key] || (held[key] = { v: full.map((b, i) => (/close/.test(key) ? b.c : /index/.test(key) ? Math.floor(i / 78) : b.h)) })
      const { process: proc, performance: clock } = globalThis
      const cpuMs = () => { const u = proc.threadCpuUsage ? proc.threadCpuUsage() : proc.cpuUsage(); return (u.user + u.system) / 1000 }
      const runs = []
      while (runs.length < 5 && !row.workerStop) {
        const t0 = clock.now(), c0 = cpuMs()
        try {
          runScript(Q, src, { bars: full, reads: { ...declOf(src), read: readOf } }, limitsFor(full.length))
        } catch (e) {
          row.workerStop = `${e.code || 'error'}${Number.isInteger(e.reached) ? ` at bar ${e.reached}` : ''}`
        }
        runs.push([Math.round(cpuMs() - c0), Math.round(clock.now() - t0)])
      }
      [row.workerCpuMs, row.workerMs] = runs.sort((a, b) => a[0] - b[0])[Math.floor(runs.length / 2)]
      row.workerBars = full.length
    }
    fs.writeFileSync(OUT, JSON.stringify(out, null, 1))
  }, 7200000)
})
