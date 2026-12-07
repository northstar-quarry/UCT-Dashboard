// C6 (charts gap list 11-30): ONE info-row stat's look, as the stat's own click menu sets it (pane/HeaderStatMenu.jsx →
// ChartPane renameStat / colorStat / styleStat): label color, value color (a signed stat: up / down), a shaded box and its
// color, size, thickness. Executed by chart.setHeaderStatLook through the REAL panel; each chart's stored header is read back
// after the turn, and the OTHER chart's header is byte-identical (wrong-chart control). Fixture tickers; no market data.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { _resetAgentConfig, loadAgentConfig } from './agentClient'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { getCapability } from './capabilities'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { statColorOf, shownStatOf } from './capabilities/chart'
import { groupOfAction } from './routing'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
// ⛔ chart.setHeaderStatLook exists only behind UCT_AGENT_ROUTING_59_ENABLED (routing59.js, default OFF): every case here runs with
// the server's config saying `routing_59: true` (agentRouting59.test.jsx pins the flag-off side)
const ROUTING_59_CONFIG = { routing_59: true }
const configResponse = () => new Response(JSON.stringify(ROUTING_59_CONFIG), { status: 200, headers: { 'content-type': 'application/json' } })
beforeAll(async () => {
  _resetAgentConfig()
  const saved = globalThis.fetch
  globalThis.fetch = vi.fn(async () => configResponse())
  await loadAgentConfig()
  registerServerGatedBuiltins()
  globalThis.fetch = saved
})

let p
beforeEach(() => {
  p = setupPanel()
  const harness = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init) => (String(url) === '/api/agent/config' ? configResponse() : harness(url, init)))
})
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const withRow = (fields, extra = {}) => { const s = bareSettings(); return { ...s, header: { ...(s.header || {}), fields, ...extra } } }
const cell = (id, x, header) => ({ id, type: 'chart', x, y: 0, w: 12, h: 20, color: 'N', opts: { settings: header } })
const BOARD = (lh = {}, rh = {}) => [[cell('cl', 0, withRow(['mcap', 'rvol', 'chg'], lh)), cell('cr', 12, withRow(['mcap', 'rvol', 'chg'], rh))], { 'N:cl': 'NVDA', 'N:cr': 'AMD' }]
const headerOf = (b, id) => {
  const w = b.state.widgets.find(x => x.id === id)
  const raw = w?.opts?.settings
  return mergeChartSettings(raw ? (typeof raw === 'string' ? raw : JSON.stringify(raw)) : null).header || {}
}
const refOf = (body, sym) => body.context.charts.find(c => c.symbol === sym).ref
const NONE = { labelColor: null, valueColor: null, valueUpColor: null, valueDownColor: null, box: null, boxColor: null, size: null, weight: null, reset: null }
const styleOn = (sym, args) => (body) => p.env('apply', [{ action: 'chart.setHeaderStatLook', target: refOf(body, sym), args: { ...NONE, ...args } }])

describe('chart.setHeaderStatLook through the real panel: the stat menu\'s own writes, on the named chart only', () => {
  it('bold + size L on Market Cap: header.statStyle.mcap written; the AMD chart untouched; Undo restores it', async () => {
    const { say, board: b } = p.mount(...BOARD())
    const other = JSON.stringify(headerOf(b, 'cr'))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'Market Cap', weight: 'bold', size: 'l' }))
    const out = await say('make the market cap on the NVDA chart bold and a size bigger')
    expect(headerOf(b, 'cl').statStyle?.mcap, out).toEqual({ weight: 'bold', size: 'l' })
    expect(out).toMatch(/Changed Market Cap's look in the info row: size L, bold/)
    expect(JSON.stringify(headerOf(b, 'cr'))).toBe(other)
    await say('undo that')
    expect(headerOf(b, 'cl').statStyle?.mcap).toBeUndefined()
  }, 40000)

  it('a box color is a box: boxColor orange → box on, the menu\'s own color; a label color by name', async () => {
    const { say, board: b } = p.mount(...BOARD())
    p.st.envelopes.push(styleOn('NVDA', { stat: 'rvol', boxColor: 'orange', labelColor: '#facc15' }))
    const out = await say('put RVOL in an orange box with a yellow label on the NVDA chart')
    expect(headerOf(b, 'cl').statStyle?.rvol, out).toEqual({ box: true, boxColor: '#f59e0b', labelColor: '#facc15' })
    expect(out).toMatch(/Changed RVOL's look in the info row: label yellow, orange box/)
  }, 40000)

  it('value color: an unsigned stat takes header.colors[colorKey] (Market Cap → marketCap), as the menu writes it', async () => {
    const { say, board: b } = p.mount(...BOARD())
    p.st.envelopes.push(styleOn('NVDA', { stat: 'mcap', valueColor: 'teal' }))
    await say('market cap value in teal on the NVDA chart')
    expect(headerOf(b, 'cl').colors?.marketCap).toBe('#26a69a')
  }, 40000)

  it('a signed stat takes up / down colors (chg:pos / chg:neg)', async () => {
    const { say, board: b } = p.mount(...BOARD())
    p.st.envelopes.push(styleOn('NVDA', { stat: '% Change', valueUpColor: 'blue', valueDownColor: 'pink' }))
    await say('% change: blue when up, pink when down on the NVDA chart')
    expect(headerOf(b, 'cl').colors).toMatchObject({ 'chg:pos': '#2962ff', 'chg:neg': '#ec4899' })
  }, 40000)

  it('a renamed stat is found by the name the row shows', async () => {
    const { say, board: b } = p.mount(...BOARD({ statLabels: { mcap: 'MCap' } }))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'MCap', box: true }))
    const out = await say('box the MCap stat on the NVDA chart')
    expect(headerOf(b, 'cl').statStyle?.mcap, out).toEqual({ box: true })
    expect(out).toMatch(/Changed MCap's look/)
  }, 40000)

  it('reset: the look and the value colors go back to default; other stats keep theirs', async () => {
    const { say, board: b } = p.mount(...BOARD({ statStyle: { mcap: { weight: 'bold', box: true }, rvol: { size: 'xl' } }, colors: { marketCap: '#ffffff', rvol: '#000000' } }))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'Market Cap', reset: true }))
    const out = await say('reset the market cap look on the NVDA chart')
    const h = headerOf(b, 'cl')
    expect(h.statStyle?.mcap, out).toBeUndefined()
    expect(h.colors?.marketCap).toBeUndefined()
    expect(h.statStyle?.rvol).toEqual({ size: 'xl' })
    expect(h.colors?.rvol).toBe('#000000')
  }, 40000)
})

describe('chart.setHeaderStatLook refuses, writing nothing', () => {
  it('NEGATIVE a stat the info row does not show: said, header unchanged', async () => {
    const { say, board: b } = p.mount(...BOARD())
    const before = JSON.stringify(headerOf(b, 'cl'))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'Next Earnings', weight: 'bold' }))
    const out = await say('make next earnings bold on the NVDA chart')
    expect(out).toMatch(/Next Earnings isn't in this chart's info row/)
    expect(JSON.stringify(headerOf(b, 'cl'))).toBe(before)
  }, 40000)
  it('NEGATIVE a single value color on a signed stat is refused (it is colored by sign)', async () => {
    const { say, board: b } = p.mount(...BOARD())
    const before = JSON.stringify(headerOf(b, 'cl'))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'chg', valueColor: 'red' }))
    const out = await say('make the % change red on the NVDA chart')
    expect(out).toMatch(/colored by its sign/)
    expect(JSON.stringify(headerOf(b, 'cl'))).toBe(before)
  }, 40000)
  it('NEGATIVE not a color: refused; nothing written', async () => {
    const { say, board: b } = p.mount(...BOARD())
    const before = JSON.stringify(headerOf(b, 'cl'))
    p.st.envelopes.push(styleOn('NVDA', { stat: 'rvol', labelColor: 'sparkly' }))
    const out = await say('make the rvol label sparkly on the NVDA chart')
    expect(out).toMatch(/isn't a color I can set/)
    expect(JSON.stringify(headerOf(b, 'cl'))).toBe(before)
  }, 40000)
})

describe('chart.setHeaderStatLook: rules and routing', () => {
  it('colors: hex / name / rgba accepted, "default" clears, anything else is not a color', () => {
    expect(statColorOf('orange')).toBe('#f59e0b')
    expect(statColorOf('#ABC')).toBe('#aabbcc')
    expect(statColorOf('rgba(1,2,3,0.5)')).toBe('rgba(1,2,3,0.5)')
    expect(statColorOf('default')).toBeNull()
    expect(statColorOf('sparkly')).toBeUndefined()
  })
  it('a stat is one the row shows, by key, shown name or label', () => {
    const h = { fields: ['mcap', 'rvol'], statLabels: { rvol: 'RV' } }
    expect(shownStatOf(h, 'mcap').meta.key).toBe('mcap')
    expect(shownStatOf(h, 'rv').meta.key).toBe('rvol')
    expect(shownStatOf(h, 'market cap').meta.key).toBe('mcap')
    expect(shownStatOf(h, 'Dollar Volume').why).toMatch(/isn't in this chart's info row/)
  })
  it('its description says when to use it and when chart.setSetting is meant', () => {
    expect(getCapability('chart.setHeaderStatLook').hints).toMatch(/Use when .*styles a stat .*not to add, remove or rename a stat \(that is chart\.setSetting/)
  })
  it('routing: it rides with the chart actions\' group by its domain', () => {
    expect(groupOfAction('chart.setHeaderStatLook')).toBeTruthy()
  })
})
