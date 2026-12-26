// app/src/components/chart/engine/runtime/__tests__/memberDoorRun.js
//
// A script pasted at the member door and computed as the chart computes it (`memberPaneDefinition` ->
// `installUserDefinitions` -> `computeFor`), over bars this file makes and a supply the test hands it. Shared by the
// engine 130 rails; no expected value is computed here.
import { vi } from 'vitest'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import * as registry from '../../nativeRegistry'
import { runtimeObjectsOf } from '../runtimeObjects'
import { setRuntimeDoorClock } from '../runtimeColumns'
import { __permitRuntimePaneForTests } from '../../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../../runtimeKill'
import '../../runHalfObjectRail' // the chart loads it; without it no run half is drawn
import { otherSymbolRequestsOf } from '../../otherSymbols'

/** Weekday dates from 2023-01-03, `n` of them. */
export const days = (n) => {
  const out = []
  for (let t = Date.UTC(2023, 0, 3); out.length < n; t += 86400000) {
    const d = new Date(t)
    if (d.getUTCDay() > 0 && d.getUTCDay() < 6) out.push(d.toISOString().slice(0, 10))
  }
  return out
}

/** A repeatable price walk: the same `seed` is the same bars. */
export const walk = (seed, n) => {
  let s = seed
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  let c = 50 + rnd() * 150
  return days(n).map((t) => {
    const o = c * (1 + (rnd() - 0.5) * 0.01)
    c = o * (1 + (rnd() - 0.49) * 0.04)
    const r = (x) => Math.round(x * 100) / 100
    return { t, o: r(o), h: r(Math.max(o, c) * 1.005), l: r(Math.min(o, c) * 0.995), c: r(c), v: Math.round(1e6 * (0.5 + rnd())) }
  })
}

export const openDoor = () => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  setRuntimeDoorClock(() => 0)
}
export const closeDoor = () => { setRuntimeDoorClock(null); vi.unstubAllEnvs() }

let seq = 0
/** @param {string} source @param {{bars: object[], supply?: object, forming?: boolean, tf?: string, inputs?: object|function}} o */
export const paste = (source, { bars, supply = {}, forming = false, tf = 'D', inputs, listing = true, lowerTf = null, exchangeOf = () => 'NYSE Arca',
  symbol = { ticker: 'AAPL', exchange: 'NASDAQ', tickerid: 'NASDAQ:AAPL' } } = {}) => {
  const built = memberPaneDefinition({ source, id: `u_e126-${seq += 1}`, name: 'e126' })
  if (!built.ok) return { ok: false, built, reason: built.reason, guard: built.guard, declined: built.runtimeDeclined || null }
  const { installed, errors } = registry.installUserDefinitions([built.definition])
  if (!installed.length) throw new Error(`the install door refused: ${errors.join(' | ')}`)
  const def = installed[0]
  const asked = otherSymbolRequestsOf(def).map((r) => r.ticker)
  // only what the DOCUMENT asks for is fetched, as on a chart
  const secondary = new Map(asked.filter((k) => supply[k]).map((k) => [k, { bars: supply[k], status: 'available', newestBarIsForming: forming }]))
  const cols = registry.computeFor(def, bars, typeof inputs === 'function' ? inputs(def) : inputs, { tf, newestBarIsForming: forming, historyFromListing: listing,
    symbol, secondary, exchangeOf, ...(lowerTf ? { lowerTf } : {}) })
  const keys = Object.keys(cols)
  return { ok: true, built, def, cols, asked, plots: keys.map((k) => Array.from(cols[k])), objects: runtimeObjectsOf(cols),
    errors: registry.columnErrors(cols) || {} }
}
