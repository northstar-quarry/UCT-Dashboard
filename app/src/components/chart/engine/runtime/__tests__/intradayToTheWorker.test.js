// app/src/components/chart/engine/runtime/__tests__/intradayToTheWorker.test.js
//
// ⭐⭐ ENGINE 155 — A SCRIPT THAT READS INSIDE THE DAY, ALL THE WAY: the member door says which intraday bars its document needs, the chart
// fetches those, and the run in the worker is handed them and answers what the same run on the page answers.
// ⚰️ Each half was built and green alone while no chart could draw such a script: a run document named no bars, nothing was fetched, the
// message to the worker carried none, and the worker's own front end held the gate shut.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { latchRuntimePanePermission } from '../../../../../lib/runtimePanePermission'
import { lowerTfWindowsNeeded } from '../../lowerTf.js'
import { computeRuntimeColumns, onRuntimeColumnsLanded, resetRuntimeLedgers, resetRuntimeSessions, runtimeColumnsFor, setRuntimeRunner } from '../runtimeColumns.js'
import { resetRuntimeAsync, workerRunner } from '../runtimeAsync.js'

const GATES = ['VITE_PINE_RUNTIME_PANE_ENABLED', 'VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_LOWER_TF_ENABLED']
const DAYS = ['2024-07-08', '2024-07-09', '2024-07-10', '2024-07-11', '2024-07-12']
const at = (day, hm) => Date.parse(`${day}T${hm}:00-04:00`) / 1000
const daily = DAYS.map((t, i) => ({ t, o: 10 + i, h: 12 + i, l: 9 + i, c: 11 + i, v: 1000 }))
const quarter = DAYS.flatMap((d, i) => Array.from({ length: 26 }, (_, k) => ({ t: at(d, '09:30') + k * 900, o: 10 + i, h: 11 + i + k, l: 9 + i, c: 10 + i + k / 100, v: 10 + k })))
const SRC = `//@version=6
indicator("inside the day")
tf = input.timeframe("60", "Bars")
v = request.security_lower_tf(syminfo.tickerid, tf, volume)
h = request.security_lower_tf(syminfo.tickerid, "15", high)
var float all = 0.0
all += v.sum()
plot(all, "all")
plot(h.max(), "top")
plot(v.size(), "n")
`
const ctxOf = (more = {}) => ({ tf: 'D', symbol: { ticker: 'RDDT', exchange: 'NYSE' }, newestBarIsForming: false, historyFromListing: true, ...more })
let def

beforeEach(() => {
  for (const g of GATES) vi.stubEnv(g, '1')
  latchRuntimePanePermission({ pine_runtime_pane_enabled: true })
  resetRuntimeSessions(); resetRuntimeLedgers(); resetRuntimeAsync()
  const pane = memberPaneDefinition({ source: SRC, id: 'u_ins', name: 'inside' })
  expect(pane.definition, JSON.stringify(pane.refusal || pane)).toBeTruthy()
  def = pane.definition
})
afterEach(() => { setRuntimeRunner(null); resetRuntimeAsync(); vi.unstubAllEnvs() })

describe('a script that reads inside the day', () => {
  it('names the bars it needs, and the chart fetches them, the member\'s own choice among them', () => {
    expect(def.meta.lowerTf).toEqual(['15', '60'])
    const need = (inputs) => lowerTfWindowsNeeded([{ defId: def.id, inputs }], () => def, 'D', 5).map((w) => w.tf)
    expect(need({})).toEqual(['15'])
    expect(need({ tf: '5' })).toEqual(['5', '15'])
  })

  it('is run in the worker on those bars, and answers what the page answers', async () => {
    const ctx = ctxOf({ lowerTf: new Map([['15', { status: 'ready', bars: quarter }]]) })
    const page = computeRuntimeColumns(def, daily, ctx)
    const keys = Object.keys(page)
    expect(Array.from(page[keys[0]])).toEqual([585, 1170, 1755, 2340, 2925])   // 26 bars a day, 10 to 35 shares
    expect(Array.from(page[keys[1]])).toEqual([36, 37, 38, 39, 40])
    expect(Array.from(page[keys[2]])).toEqual([7, 7, 7, 7, 7])
    resetRuntimeSessions()

    await import('../runtimeWorker.js')
    const handle = self.onmessage
    let landed = null
    const factory = () => ({
      postMessage(msg) {
        const reply = vi.spyOn(self, 'postMessage').mockImplementation((data) => { landed = data })
        try { handle({ data: structuredClone(msg) }) } finally { reply.mockRestore() }
        Promise.resolve().then(() => this.onmessage && this.onmessage({ data: landed }))
      },
      terminate() {},
    })
    const done = new Promise((resolve) => { onRuntimeColumnsLanded(resolve) })
    setRuntimeRunner(workerRunner(factory))
    expect(runtimeColumnsFor(def, daily, {}, ctx)).toEqual({})   // in the worker: nothing yet
    await Promise.race([done, new Promise((r) => { setTimeout(r, 3000) })])
    expect(landed && landed.error, JSON.stringify(landed && landed.error)).toBeFalsy()
    for (const k of keys) expect(Array.from(landed.columns[k]), k).toEqual(Array.from(page[k]))
  })

  it('waits while they load, and says so by name when there are none', () => {
    const loading = () => computeRuntimeColumns(def, daily, ctxOf({ lowerTf: new Map([['15', { status: 'loading', bars: [] }]]) }))
    let e = null
    try { loading() } catch (x) { e = x }
    expect(e && e.pending).toBe(true)
    resetRuntimeSessions()
    expect(() => computeRuntimeColumns(def, daily, ctxOf())).toThrow(/bars are not in hand/)
  })
})
