// ⭐⭐ (2026-12-30) "SHOW IT AS A NUMBER IN THE CHART HEADER". A formula could put a value in the header bar; a program could not, so
// the reply said "the chart header now shows" of a number that stood in the legend. `header: true` on an output travels
// sandbox -> plot -> the save, which asks the one header door for it.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { loadSandbox, runScript } from '../engine/jsLane/jsSandbox.js'
import { warmScriptLane } from '../engine/scriptColumns'
import { definitionFromScript } from './authoring/jsScriptAnswer.js'
import { attachConversation, headerPlots } from './conversationSave'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { infoValuesOf, removeInfoValue } from '../engine/infoValues'
import '../engine/jsLane/install.js'

let Q
const bars = Array.from({ length: 30 }, (_, k) => ({ o: 1, h: 2, l: 1, c: 1 + k / 10, v: 9, t: 1_760_000_000 + k * 86400 }))
const doc = (outputs, id = 'u_header000001') => {
  const source = `indicator({ name: 'RS', pane: 'own', outputs: ${outputs}, compute(bar) { return { rs: bar.close, up: bar.close > 2, ln: bar.close } } })`
  return definitionFromScript({ source, name: 'RS' }, runScript(Q, source, { bars }).meta, { id })
}
const RS = "{ rs: { type: 'value', header: true, label: 'RS vs SPY' }, ln: { type: 'line', label: 'Line' } }"
const BOTH = "{ rs: { type: 'value', header: true, label: 'RS vs SPY' }, ln: { type: 'line', header: true, label: 'Line' } }"
const keys = (cs) => infoValuesOf(cs).map((v) => v.plotKey)

beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => clearUserDefinitions())
afterEach(() => clearUserDefinitions())

describe('a program puts its number in the chart header', () => {
  it('HP1 saved and added to the chart, the output that asks is in the header, and the receipt says so', () => {
    const at = attachConversation({ storedDoc: doc(RS), created: true, requests: null, settings: { indicatorInstances: [] } })
    expect(keys(at.settings)).toEqual(['rs'])
    expect(infoValuesOf(at.settings)[0].instanceId).toBe(at.instanceId)
    expect(at.outcomes.filter((o) => o.kind === 'info_value')).toEqual([expect.objectContaining({ ok: true, plotKey: 'rs' })])
  })

  it('HP2 a header value is in the legend too, so it is seen before the indicator is saved; a mark is not a number', () => {
    const d = doc("{ rs: { type: 'value', header: true }, up: { type: 'marker', header: true }, ln: { type: 'line' } }")
    const rs = d.plots.find((p) => p.key === 'rs')
    expect([rs.readingOnly, rs.header, rs.hidden]).toEqual([true, true, undefined])
    expect(headerPlots(d)).toEqual(['rs'])
  })

  it('HP3 an edit adds only what it put there: a value the member took out of the header stays out', () => {
    const first = attachConversation({ storedDoc: doc(RS), created: true, requests: null, settings: { indicatorInstances: [] } })
    const out = removeInfoValue(first.settings, infoValuesOf(first.settings)[0])
    expect(keys(out)).toEqual([])
    const same = attachConversation({ storedDoc: doc(RS), created: false, requests: null, settings: out, base: doc(RS) })
    expect(keys(same.settings)).toEqual([])
    const more = attachConversation({ storedDoc: doc(BOTH), created: false, requests: null, settings: out, base: doc(RS) })
    expect(keys(more.settings)).toEqual(['ln'])
  })

  it('HP4 CONTROL: a program that names no header value puts nothing there', () => {
    const at = attachConversation({ storedDoc: doc("{ rs: { type: 'value', legend: true }, ln: { type: 'line', header: 'yes' } }"), created: true, requests: null, settings: { indicatorInstances: [] } })
    expect(keys(at.settings)).toEqual([])
    expect(at.outcomes.some((o) => o.kind === 'info_value')).toBe(false)
  })
})
