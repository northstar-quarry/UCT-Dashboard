// #3984 CENSUS RAIL (AUDIT): step.duplicate (api/services/uct_agent/validate.py) folds an IDENTICAL repeat of a change
// into one, which is right only for SET-STYLE steps. A creator ("add two charts") or a relative step ("zoom in" twice,
// "next" timeframe twice) means every repeat, so such a capability MUST declare `repeatable` (true, or {arg: [values]}):
// a new creator or relative op can't fall into the duplicate rule silently. The declaration is the capability's own,
// never a list in validate.py.
import { describe, it, expect } from 'vitest'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { allCapabilityNames, getCapability } from './capabilities'

registerBuiltins()
registerServerGatedBuiltins()

// enum values that step from the current state
const RELATIVE_WORDS = ['next', 'previous', 'forward', 'back', 'up', 'down', 'in', 'out']
// integer args that are a delta from the current state
const DELTA_ARGS = ['by', 'steps']

const changes = () => allCapabilityNames().map(getCapability).filter(c => c && !c.query)
const relativeOf = (c) => {
  const props = (c.args && c.args.properties) || {}
  const out = {}
  for (const [k, v] of Object.entries(props)) {
    const words = (v.enum || []).filter(x => RELATIVE_WORDS.includes(x))
    if (words.length) out[k] = words
  }
  return out
}
const hasDelta = (c) => DELTA_ARGS.some(k => {
  const t = c.args?.properties?.[k]?.type
  return t === 'integer' || (Array.isArray(t) && t.includes('integer'))
})

describe('repeatable census (#3984)', () => {
  it('every creator (createsResource) declares repeatable: true', () => {
    const missing = changes().filter(c => c.createsResource && c.repeatable !== true).map(c => c.name)
    expect(missing).toEqual([])
  })

  it('every capability with a relative arg value or a delta arg declares repeatable, covering those values', () => {
    const missing = []
    for (const c of changes()) {
      const rel = relativeOf(c)
      if (!Object.keys(rel).length && !hasDelta(c)) continue
      if (c.repeatable === true) continue
      if (!c.repeatable) { missing.push(c.name); continue }
      for (const [k, words] of Object.entries(rel)) {
        if (!words.every(w => (c.repeatable[k] || []).includes(w))) missing.push(`${c.name}.${k}`)
      }
      if (hasDelta(c) && !Object.keys(c.repeatable).length) missing.push(c.name)
    }
    expect(missing).toEqual([])
  })

  it('the OP-LEDGER class B creators repeat', () => {
    for (const n of ['widget.add', 'chart.addTab', 'widget.addTab', 'widget.addCharts', 'indicator.add', 'drawing.addTrendline',
      'drawing.addFib', 'drawing.duplicate', 'board.duplicateChart', 'drawing.createBoard']) {
      expect(getCapability(n)?.repeatable, n).toBe(true)
    }
  })

  it('a set-style capability is not repeatable (an identical repeat stays ONE change)', () => {
    for (const n of ['chart.setType', 'chart.setSymbol', 'chartSetup.setRange']) expect(getCapability(n)?.repeatable, n).toBeFalsy()
    expect(getCapability('chart.setTimeframe').repeatable).toEqual({ timeframe: ['next', 'previous'] })
  })
})
