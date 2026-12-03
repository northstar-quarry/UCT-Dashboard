// M1 ON-2 — AUDIT-2 ordering condition (b): ON-2 may land BEFORE ON-1 (copyLook `to:'all'` counted as declared targets,
// shipping inside copylook-all). Until ON-1 lands, nothing on master may write "all charts" through a declared-targets
// path that the `on` step-target checks do not know about. This rail pins master as it is:
//   • NO registered capability (the WHOLE catalog, dark ones included) defines `targetsAll`;
//   • chartSetup.copyLook accepts NO `to` argument: an op carrying `to:'all'` is refused by the plan's shape gate, so it
//     never becomes an all-charts write (nothing is planned, every other chart is untouched).
// ⛔ ON-1 REPLACES this rail with targetsAllRegistry.test.js (delete this file in ON-1's PR, in the same commit).
import { describe, it, expect, beforeAll } from 'vitest'
import { registerCatalog, ALL_KINDS } from '../qa/capabilityRegression/testing/registry'
import { allCapabilityNames, getCapability, buildContext, normalizeArgs, shapeError } from '../capabilities'
import { planOps, collectTargets, prepareOps } from '../executor'
import { makeBoard } from '../__fixtures__/board'

const CTX = { surface: 'charts' }
beforeAll(async () => { await registerCatalog(ALL_KINDS) })

const board = () => makeBoard([
  { id: 'L', type: 'chart', x: 0, y: 0, w: 8, h: 20, color: 'N', opts: { settings: { background: '#000000', chartType: 'candles' } } },
  { id: 'M', type: 'chart', x: 8, y: 0, w: 8, h: 20, color: 'N', opts: { settings: { background: '#445566', chartType: 'line' } } },
  { id: 'R', type: 'chart', x: 16, y: 0, w: 8, h: 20, color: 'N', opts: { settings: { background: '#112233', chartType: 'bars' } } },
], { 'N:L': 'NVDA', 'N:M': 'TSLA', 'N:R': 'AMD' })

async function plan(host, ops) {
  buildContext(host, CTX)
  const env = await prepareOps(ops)
  return planOps(collectTargets(host, ['chart']), ops, env, CTX)
}

describe('ON-2 before ON-1: no all-charts declared-targets path exists yet', () => {
  it('no registered capability defines targetsAll (the whole catalog)', () => {
    const names = allCapabilityNames()
    expect(names.length).toBeGreaterThan(100)
    expect(names).toContain('chartSetup.copyLook')
    expect(names.filter(n => 'targetsAll' in (getCapability(n) || {}))).toEqual([])
  })

  it('chartSetup.copyLook declares no `to` argument and its schema is closed', () => {
    const cap = getCapability('chartSetup.copyLook')
    expect(Object.keys(cap.args.properties)).toEqual(['from'])
    expect(cap.args.additionalProperties).toBe(false)
    const args = normalizeArgs('chartSetup.copyLook', { from: 'R', to: 'all' }).args
    expect(shapeError('chartSetup.copyLook', args, CTX)).toContain('“to”')             // the gate planOps applies, refused
  })

  it("a copyLook op with to:'all' plans nothing: refused, and no chart (least of all M) is written", async () => {
    const { host, state } = board()
    const look = () => JSON.stringify(state.widgets.map(w => w.opts.settings))
    const was = look()
    const ok = await plan(host, [{ action: 'chartSetup.copyLook', target: 'L', args: { from: 'R' } }])
    expect(ok.ok, JSON.stringify(ok.refusals)).toBe(true)                             // the control: the ordinary op plans
    const p = await plan(host, [{ action: 'chartSetup.copyLook', target: 'L', args: { from: 'R', to: 'all' } }])
    expect(p.ok).toBe(false)
    expect(p.refusals.map(r => r.reason).join(' ')).toContain('“to”')                // refused for its `to`, not ignored
    expect(p.lines || []).toEqual([])
    const all = await plan(host, [{ action: 'chartSetup.copyLook', target: 'all', args: { from: 'R' } }])
    expect(all.ok).toBe(false)                                                        // 'all' is not a target either
    expect(all.lines || []).toEqual([])
    expect(look()).toBe(was)                                                          // no chart was written
  })
})
