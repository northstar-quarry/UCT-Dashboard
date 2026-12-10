// C1-067 (Charts coverage matrix, 12-07): the chart header's three built-in colours, as Chart Settings → Header & legend sets
// them (ChartSettingsModal hdrTitle / hdrDayUp / hdrDayDown → header.colors.title|dayChangeUp|dayChangeDown; ChartPane draws
// them through headerColors, a saved colour always winning). Executed by the EXISTING chart.setSetting (no new action): three
// rows promoted from known to eligible. Through the REAL panel, the stored settings read back after each turn; the other chart's
// settings stay byte-identical. Fixture tickers; no market data.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { getCapability } from './capabilities'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { settingDescriptor, classifySettingPath } from '../components/chart/chartSettingsDescriptors'
import { headerColors } from '../components/chart/pane/headerDefaultColors'
import { screenGridOps, GRID_HEADER_COLOR_REFUSAL } from './gridMode'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const csOf = (b, id) => {
  const raw = b.state.widgets.find(x => x.id === id)?.opts?.settings
  return mergeChartSettings(raw ? (typeof raw === 'string' ? raw : JSON.stringify(raw)) : null)
}
const refOf = (body, sym) => body.context.charts.find(c => c.symbol === sym).ref
const setOn = (sym, setting, value) => (body) => p.env('apply', [{ action: 'chart.setSetting', target: refOf(body, sym), args: { setting, value } }])

describe('header colours through the real panel: chart.setSetting writes the Chart Settings key; the other chart is untouched', () => {
  it.each([
    ['header.colors.title', '#d4a017', 'title', 'make the NVDA chart title gold'],
    ['header.colors.dayChangeUp', '#2962ff', 'dayChangeUp', 'make the up-day change blue on the NVDA chart'],
    ['header.colors.dayChangeDown', '#ec4899', 'dayChangeDown', 'make the down-day change pink on the NVDA chart'],
  ])('%s = %s: stored, drawn by headerColors, the AMD chart byte-identical; Undo restores the default', async (setting, hex, key, said) => {
    const { say, board: b } = p.mount(...TWO('NVDA', 'AMD'))
    const other = JSON.stringify(csOf(b, 'cr'))
    const before = headerColors(csOf(b, 'cl'))[key]
    p.st.envelopes.push(setOn('NVDA', setting, hex))
    const out = await say(said)
    expect(csOf(b, 'cl').header?.colors?.[key], out).toBe(hex)
    expect(headerColors(csOf(b, 'cl'))[key]).toBe(hex)                // what the pane header draws
    expect(JSON.stringify(csOf(b, 'cr'))).toBe(other)
    await say('undo that')
    expect(headerColors(csOf(b, 'cl'))[key]).toBe(before)
  }, 40000)

  it('NEGATIVE not a hex color: refused, nothing written', async () => {
    const { say, board: b } = p.mount(...TWO('NVDA', 'AMD'))
    const before = JSON.stringify(csOf(b, 'cl'))
    p.st.envelopes.push(setOn('NVDA', 'header.colors.title', 'sparkly'))
    const out = await say('make the NVDA chart title sparkly')
    expect(out).toMatch(/hex color/)
    expect(JSON.stringify(csOf(b, 'cl'))).toBe(before)
  }, 40000)
})

describe('rows and rails', () => {
  it('the three rows are eligible chart.setSetting options; the rest of header.colors (a stat\'s value colour) stays known', () => {
    const ids = getCapability('chart.setSetting').args.properties.setting.enum
    for (const id of ['header.colors.title', 'header.colors.dayChangeUp', 'header.colors.dayChangeDown']) {
      expect(ids).toContain(id)
      expect(settingDescriptor(id).agent).toBe('eligible')
      expect(classifySettingPath(id).id).toBe(id)
    }
    expect(classifySettingPath('header.colors.marketCap').agent).toBe('known')
  })
  it('the setSetting hints are unchanged in size class: a colour row adds no hint text (the "hex color" rule covers it)', () => {
    expect(getCapability('chart.setSetting').hints.length).toBeLessThanOrEqual(1000)
    expect(getCapability('chart.setSetting').hints).not.toMatch(/header\.colors/)
  })
  it('Multi Chart: a cell draws no header title / day-change ink, so the write is refused, as the watermark is', () => {
    const host = { charts: { grid: () => ({ groupsMode: () => false, maximized: () => null }), read: () => ({ symbol: 'NVDA' }) } }
    expect(screenGridOps([{ action: 'chart.setSetting', target: 'c', args: { setting: 'header.colors.title', value: '#d4a017' } }], host)).toEqual({ refuse: GRID_HEADER_COLOR_REFUSAL })
  })
})
