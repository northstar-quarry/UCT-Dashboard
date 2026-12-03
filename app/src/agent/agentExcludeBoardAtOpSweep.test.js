// AUDIT-2 review (#3706, mutant Y6 — ruled by evidence): the board-at-each-op read uses the EXECUTOR's planning
// (executor.planOps: kind.stateOf + its read-only env) and not a raw `cap.apply(listEntry, args)`. A raw apply that THROWS is
// caught by the fail-closed rule (agentExcludeBoardAtOpFailClosed.test.js); a raw apply that returned a WELL-FORMED BUT STALE
// state for an attribute an exclusion can describe (symbol, timeframe, chart type, log scale) would slip through unseen. This sweep
// walks EVERY registered chart capability from the registry, tries its argument candidates, and for every plan the executor accepts
// compares those attributes: raw apply must equal the executor's state, or throw. Today no family is stale (copyLook — env.peer —
// throws). A new family whose raw apply is stale fails here — then the executor read is what protects it, and it gets its own pin.
import { it, expect } from 'vitest'
import { registerBuiltins } from './builtins'
import { allCapabilityNames, getCapability } from './capabilities'
import { planOps, collectTargets } from './executor'
import { makeBoard } from './__fixtures__/board'
import { bareSettings } from './testing/panelHarness'
registerBuiltins()
const STR = ['AAPL', 'W', '60', 'bars', 'line', 'log', 'linear', 'Dark', '1Y', 'up', 'down', 'next', 'red', '#ff0000', 'on', 'off', '2025-01-02', 'w1']
const cands = (sch, key) => {
  if (!sch) return [null]
  if (sch.enum) return sch.enum
  const t = Array.isArray(sch.type) ? sch.type.find(x => x !== 'null') : sch.type
  if (t === 'string') return key === 'from' ? ['w1'] : STR
  if (t === 'number' || t === 'integer') return [sch.minimum ?? 1, 2, 10, 50]
  if (t === 'boolean') return [true, false]
  if (t === 'array') return [[]]
  return [null]
}
it('every chart family: raw apply equals the executor state on symbol / timeframe / chart type / log — or throws', () => {
  const ws = [['NVDA', bareSettings(), 'D'], ['SPY', { ...bareSettings(), chartType: 'bars', logScale: true }, 'W']].map(([, settings, tf], i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf, settings } }))
  const host = makeBoard(ws, { 'N:w0': 'NVDA', 'N:w1': 'SPY' }).host
  const c1 = host.charts.list()[0]
  const attrs = (s) => JSON.stringify({ symbol: s?.symbol, tf: s?.tf, type: s?.cs?.chartType ?? 'candles', log: !!s?.cs?.logScale })
  const base = attrs(c1)
  const out = []
  for (const name of allCapabilityNames().sort()) {
    const cap = getCapability(name)
    if (!cap || cap.query || cap.target !== 'chart' || typeof cap.apply !== 'function') continue
    const props = Object.entries(cap.args?.properties || {})
    // one varying key at a time over its candidates, the others at their first candidate
    const firsts = Object.fromEntries(props.map(([k, v]) => [k, cands(v, k)[0]]))
    const tries = [firsts, ...props.flatMap(([k, v]) => cands(v, k).slice(1).map(x => ({ ...firsts, [k]: x })))]
    let accepted = 0, changed = 0, differ = [], rawThrows = 0
    for (const args of tries) {
      let exec
      try { const r = planOps(collectTargets(host, ['chart']), [{ action: name, target: c1.ref, args }]); if (!r.ok) continue; exec = attrs(r.plans.find(p => p.ref === c1.ref)?.after) } catch { continue }
      accepted++
      if (exec !== base) changed++
      let raw
      try { const n = cap.apply(c1, args); raw = n && typeof n === 'object' ? attrs(n) : 'UNUSABLE' } catch { raw = 'THROW'; rawThrows++ }
      if (raw !== exec && raw !== 'THROW') differ.push(`${JSON.stringify(args)} exec=${exec} raw=${raw}`)
    }
    out.push(`${name.padEnd(34)} accepted=${accepted} changesAttr=${changed} rawThrows=${rawThrows} rawStale=${differ.length}${differ.length ? '  <<< ' + differ.slice(0, 2).join(' ; ') : ''}`)
  }
  const stale = out.filter(l => / rawStale=[1-9]/.test(l))
  expect(stale, `base ${base}\n${out.join('\n')}`).toEqual([])
  // the sweep reaches the families that change those attributes (a dead sweep would pass vacuously)
  for (const f of ['chart.setSymbol', 'chart.setTimeframe', 'chart.setType', 'chart.setScale', 'chart.addCustomTimeframe', 'chartSetup.copyLook']) expect(out.find(l => l.startsWith(`${f} `)), f).toMatch(/changesAttr=[1-9]/)
  expect(out.find(l => l.startsWith('chartSetup.copyLook ')), 'copyLook: raw apply throws (env.peer)').toMatch(/rawThrows=[1-9]/)
})
