// T-001 — an Agent Undo / take-back restores a chart's stored opts EXACTLY: a timeframe that was never stored stays unset
// (never pinned to the 'D' it showed), a stored one comes back as it was. Found by #4713's isolating pin (b): a take-back
// (runCompound fallBack, routing v2) wrote an explicit tf: 'D' into a chart widget's opts where it had none.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { routingV2Active } from './nlm1/flag'
import { chartKind } from './capabilities/chart'
import { buildChartSource } from './host'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

async function routingV2() {
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  try { localStorage.setItem('uct.agent.routingV2', '1') } catch { /* */ }
  _resetAgentConfig()
  await loadAgentConfig()
  expect(routingV2Active()).toBe(true)
}
const optsOf = (m) => JSON.parse(JSON.stringify(m.board.state.widgets.map(w => [w.id, w.opts])))
const chart = (id, x, opts) => ({ id, x, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts })

describe('T-001: Undo / take-back restores a chart\'s stored opts exactly (through the panel)', () => {
  let p
  beforeEach(async () => { p = setupPanel(); await routingV2() })
  afterEach(() => { vi.restoreAllMocks(); cleanup(); try { localStorage.removeItem('uct.agent.routingV2') } catch { /* */ } })

  it('a take-back (compound declined mid-run) leaves an unset timeframe unset', async () => {
    const m = p.mount([chart('w0', 0, { settings: bareSettings() }), chart('w1', 12, { settings: bareSettings() })], { 'N:w0': 'SPY', 'N:w1': 'NVDA' })
    const before = optsOf(m)
    await m.say('Change SPY to the 1-hour timeframe and then change it to QQQZ')
    expect(p.transcript()).toMatch(/Undid: Chart \(SPY\): Switched timeframe to 1 hour/)   // the take-back did run
    expect(optsOf(m)).toEqual(before)
    expect('tf' in m.board.state.widgets[0].opts).toBe(false)
  }, 60000)

  it('a plain Undo of a timeframe change leaves an unset timeframe unset', async () => {
    const m = p.mount([chart('w0', 0, { settings: bareSettings() })], { 'N:w0': 'SPY' })
    const before = optsOf(m)
    await m.say('Change SPY to the 1-hour timeframe')
    expect(m.board.state.widgets[0].opts.tf).toBe('60')
    await m.say('undo')
    expect(p.transcript()).toMatch(/Undid: Switched timeframe to 1 hour/)
    expect(optsOf(m)).toEqual(before)
  }, 60000)

  it('a STORED timeframe comes back stored, the default included', async () => {
    for (const tf of ['D', 'W']) {
      const m = p.mount([chart('w0', 0, { tf, settings: bareSettings() })], { 'N:w0': 'SPY' })
      const before = optsOf(m)
      await m.say('Change SPY to the 1-hour timeframe')
      expect(m.board.state.widgets[0].opts.tf).toBe('60')
      await m.say('undo')
      expect(optsOf(m)).toEqual(before)
      cleanup(); p = setupPanel()
    }
  }, 60000)
})

describe('T-001: chartKind undoPatch / landed', () => {
  const item = (before) => ({ patch: { tf: '60' }, before: { symbol: 'SPY', stored: null, ...before } })
  it('unsets only a timeframe the host reports as never stored, shown at the default', () => {
    expect(chartKind.undoPatch(item({ tf: 'D', tfStored: null }))).toEqual({ tf: 'D', tfUnset: true })
    // mutant guard: the default re-added as an explicit value is NOT exact
    expect(chartKind.undoPatch(item({ tf: 'D', tfStored: null }))).not.toEqual({ tf: 'D' })
    expect(chartKind.undoPatch(item({ tf: 'D', tfStored: 'D' }))).toEqual({ tf: 'D' })
    expect(chartKind.undoPatch(item({ tf: 'W', tfStored: 'W' }))).toEqual({ tf: 'W' })
    // a host that does not report the stored value (a Multi Chart cell, any other adapter): as before
    expect(chartKind.undoPatch(item({ tf: 'D' }))).toEqual({ tf: 'D' })
    // a pressed timeframe still on its way (shows 'W', nothing stored yet): never unset under it
    expect(chartKind.undoPatch(item({ tf: 'W', tfStored: null }))).toEqual({ tf: 'W' })
    // a change that did not touch the timeframe says nothing about it
    expect(chartKind.undoPatch({ patch: { symbol: 'QQQ' }, before: { symbol: 'SPY', tf: 'D', tfStored: null } })).toEqual({ symbol: 'SPY' })
  })
  it('an unsetting Undo has landed only once nothing is stored again', () => {
    expect(chartKind.landed({ tf: 'D', tfStored: null }, { tf: 'D', tfUnset: true })).toBe(true)
    expect(chartKind.landed({ tf: 'D', tfStored: 'D' }, { tf: 'D', tfUnset: true })).toBe(false)
    expect(chartKind.landed({ tf: 'D', tfStored: 'D' }, { tf: 'D' })).toBe(true)
  })
})

describe('T-001: buildChartSource carries the stored timeframe', () => {
  const source = (read) => {
    const api = { agent: { read, commit: () => true } }
    return buildChartSource({ chartApiById: { current: new Map([['w0', api]]) }, getWidgets: () => [{ id: 'w0', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A' }] })
  }
  const r = { chartId: 'w0', groupKey: 'A', symbol: 'SPY', tf: 'D', cs: {}, stored: null }
  it('reports tfStored (null = unset) when the adapter does, and nothing when it does not', () => {
    expect(source(() => ({ ...r, tfStored: null })).list()[0]).toHaveProperty('tfStored', null)
    expect(source(() => ({ ...r, tfStored: 'W' })).list()[0]).toHaveProperty('tfStored', 'W')
    expect(source(() => ({ ...r })).list()[0]).not.toHaveProperty('tfStored')
  })
})
