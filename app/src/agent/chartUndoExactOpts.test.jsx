// T-001 — an Agent Undo / take-back restores a chart's stored opts EXACTLY: a key the chart did not store before (tf,
// settings, watermarkPos) is put back ABSENT — never as the value it showed ('D', null) — and a stored one comes back as it
// was, the default included. Found by #4713's isolating pin (b): a take-back (runCompound fallBack, routing v2) wrote an
// explicit tf: 'D' into a chart widget's opts where it had none.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { routingV2Active } from './nlm1/flag'
import { chartKind } from './capabilities/chart'
import { buildChartSource, boardSig } from './host'
import { makeBoard } from './__fixtures__/board'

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
// what the layout autosave sends and a reload reads back (useChartLayouts: JSON.stringify body; the server json.dumps / loads it)
const saved = (m) => JSON.stringify(m.board.state.widgets)
const reloaded = (m) => JSON.parse(saved(m))
const chart = (id, x, opts) => ({ id, x, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts })

describe('T-001: Undo / take-back restores a chart\'s stored opts exactly (through the panel)', () => {
  let p
  beforeEach(async () => { p = setupPanel(); await routingV2() })
  afterEach(() => { vi.restoreAllMocks(); cleanup(); try { localStorage.removeItem('uct.agent.routingV2') } catch { /* */ } })

  it('a take-back (compound declined mid-run) leaves an unset timeframe unset: saved bytes, reload and board signature as before', async () => {
    const m = p.mount([chart('w0', 0, { settings: bareSettings() }), chart('w1', 12, { settings: bareSettings() })], { 'N:w0': 'SPY', 'N:w1': 'NVDA' })
    const bytes = saved(m), sig = boardSig(m.board.state.widgets)
    expect(reloaded(m)).toEqual(m.board.state.widgets)                      // the round trip BEFORE the change
    await m.say('Change SPY to the 1-hour timeframe and then change it to QQQZ')
    expect(p.transcript()).toMatch(/Undid: Chart \(SPY\): Switched timeframe to 1 hour/)   // the take-back did run
    expect(saved(m)).toBe(bytes)
    expect('tf' in reloaded(m)[0].opts).toBe(false)                         // the round trip AFTER the Undo: still absent
    expect(boardSig(m.board.state.widgets)).toBe(sig)
  }, 60000)

  it('a plain Undo of a timeframe change leaves an unset timeframe unset', async () => {
    const m = p.mount([chart('w0', 0, { settings: bareSettings() })], { 'N:w0': 'SPY' })
    const bytes = saved(m)
    await m.say('Change SPY to the 1-hour timeframe')
    expect(m.board.state.widgets[0].opts.tf).toBe('60')
    await m.say('undo')
    expect(p.transcript()).toMatch(/Undid: Switched timeframe to 1 hour/)
    expect(saved(m)).toBe(bytes)
    expect('tf' in reloaded(m)[0].opts).toBe(false)
  }, 60000)

  it('a STORED timeframe comes back stored, an explicit \'D\' included (only an absent one stays absent)', async () => {
    for (const tf of ['D', 'W']) {
      const m = p.mount([chart('w0', 0, { tf, settings: bareSettings() })], { 'N:w0': 'SPY' })
      const bytes = saved(m)
      await m.say('Change SPY to the 1-hour timeframe')
      expect(m.board.state.widgets[0].opts.tf).toBe('60')
      await m.say('undo')
      expect(saved(m)).toBe(bytes)
      expect(reloaded(m)[0].opts.tf).toBe(tf)
      cleanup(); p = setupPanel()
    }
  }, 60000)
})

describe('T-001: chartKind undoPatch / landed', () => {
  const ALL = ['tf', 'settings', 'watermarkPos']
  const item = (patch, before) => ({ patch, before: { symbol: 'SPY', tf: 'D', stored: null, watermarkPos: null, ...before } })
  it('puts back absent only the keys the host reports absent, while they show what an absent key shows', () => {
    expect(chartKind.undoPatch(item({ tf: '60' }, { absent: ALL }))).toEqual({ tf: 'D', unset: ['tf'] })
    // mutant guard: the default re-added as an explicit value is NOT exact
    expect(chartKind.undoPatch(item({ tf: '60' }, { absent: ALL }))).not.toEqual({ tf: 'D' })
    expect(chartKind.undoPatch(item({ tf: '60' }, { absent: ['settings', 'watermarkPos'] }))).toEqual({ tf: 'D' })     // a stored 'D'
    expect(chartKind.undoPatch(item({ tf: '60' }, { tf: 'W', absent: ['settings'] }))).toEqual({ tf: 'W' })
    // a pressed timeframe still on its way (shows 'W', nothing stored yet): never unset under it
    expect(chartKind.undoPatch(item({ tf: '60' }, { tf: 'W', absent: ALL }))).toEqual({ tf: 'W' })
    expect(chartKind.undoPatch(item({ settings: { a: 1 } }, { absent: ALL }))).toEqual({ settings: null, unset: ['settings'] })
    expect(chartKind.undoPatch(item({ settings: { a: 1 } }, { absent: ['tf'] }))).toEqual({ settings: null })               // a stored null
    expect(chartKind.undoPatch(item({ watermarkPos: { x: 0.2, y: 0.3 } }, { absent: ALL }))).toEqual({ watermarkPos: null, unset: ['watermarkPos'] })
    expect(chartKind.undoPatch(item({ watermarkPos: { x: 0.2, y: 0.3 } }, { absent: [] }))).toEqual({ watermarkPos: null })   // a stored null
    expect(chartKind.undoPatch(item({ tf: '60', settings: { a: 1 } }, { absent: ALL }))).toEqual({ settings: null, tf: 'D', unset: ['settings', 'tf'] })
    // a change that did not touch them says nothing about them
    expect(chartKind.undoPatch(item({ symbol: 'QQQ' }, { absent: ALL }))).toEqual({ symbol: 'SPY' })
  })
  it('a host that does not report `absent` gets exactly the patch master wrote (byte-identical)', () => {
    const before = { tf: 'D', stored: null, watermarkPos: null }
    expect(chartKind.undoPatch(item({ tf: '60', settings: { a: 1 }, watermarkPos: { x: 0.2, y: 0.3 } }, before)))
      .toEqual({ settings: null, tf: 'D', watermarkPos: null })
    expect(chartKind.landed({ tf: 'D', stored: null, watermarkPos: null }, { settings: null, tf: 'D', watermarkPos: null })).toBe(true)
  })
  it('an unsetting Undo has landed only once the stored opts lack those keys again', () => {
    expect(chartKind.landed({ tf: 'D', absent: ['tf'] }, { tf: 'D', unset: ['tf'] })).toBe(true)
    expect(chartKind.landed({ tf: 'D', absent: [] }, { tf: 'D', unset: ['tf'] })).toBe(false)
    expect(chartKind.landed({ tf: 'D', absent: [] }, { tf: 'D' })).toBe(true)
  })
  it('a field-scoped settings Undo over newer edits writes a blob, so it never removes the key', () => {
    const it0 = { patch: { settings: { a: 1, b: 2 } }, before: { symbol: 'SPY', tf: 'D', stored: null, absent: ['settings', 'tf', 'watermarkPos'] } }
    const p = chartKind.undoPatchNow(it0, { stored: { a: 1, b: 2, c: 3 } })
    expect(p.unset).toBeUndefined()
    expect(p.settings).toEqual(expect.objectContaining({ c: 3 }))
  })
})

describe('T-001: through the kind\'s own commit on the board fixture (settings / watermark)', () => {
  it('a settings and a watermark Undo put the keys back absent; the saved bytes are as before', async () => {
    const b = makeBoard([{ id: 'w0', type: 'chart', x: 0, y: 0, w: 12, h: 20, opts: {} }])
    const bytes = JSON.stringify(b.state.widgets)
    const before = chartKind.read(b.host, 'w0')
    expect(before.absent).toEqual(['tf', 'settings', 'watermarkPos'])
    const fwd = { settings: { logScale: true }, watermarkPos: { x: 0.2, y: 0.3, anchor: null } }
    expect(await chartKind.commit(b.host, 'w0', fwd)).toBe(true)
    expect(b.state.widgets[0].opts).toEqual(fwd)
    const back = chartKind.undoPatch({ patch: fwd, before })
    expect(back.unset).toEqual(['settings', 'watermarkPos'])
    expect(await chartKind.commit(b.host, 'w0', back)).toBe(true)
    expect(chartKind.landed(chartKind.read(b.host, 'w0'), back)).toBe(true)
    expect(JSON.stringify(b.state.widgets)).toBe(bytes)
  })
})

describe('T-001: buildChartSource carries `absent`', () => {
  const source = (read) => {
    const api = { agent: { read, commit: () => true } }
    return buildChartSource({ chartApiById: { current: new Map([['w0', api]]) }, getWidgets: () => [{ id: 'w0', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A' }] })
  }
  const r = { chartId: 'w0', groupKey: 'A', symbol: 'SPY', tf: 'D', cs: {}, stored: null }
  it('reports it when the adapter does, and nothing when it does not', () => {
    expect(source(() => ({ ...r, absent: ['tf'] })).list()[0]).toHaveProperty('absent', ['tf'])
    expect(source(() => ({ ...r, absent: [] })).list()[0]).toHaveProperty('absent', [])
    expect(source(() => ({ ...r })).list()[0]).not.toHaveProperty('absent')
  })
})
