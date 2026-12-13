// ⭐ (2026-12-12, plan item 4 UI) Screener columns at the member's settings and yes/no condition columns: the
// request carries them, the picker lists and removes them, and a condition cell reads as Yes / No / its refusal.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import IndicatorColumnsPicker from '../shell/IndicatorColumnsPicker'
import { indicatorColumnsFetcher, indicatorColumnsKey } from '../../../hooks/useIndicatorColumns'
import { toScanColumns } from '../../watchlist/indicatorColumns'
import { columnsRequestExtra, withColumnSettings, withConditionColumn, cleanSpecs } from './columnSpecs'

vi.mock('../../../hooks/useIndicatorColumns', async (orig) => {
  const real = await orig()
  return { ...real, useIndicatorColumnCatalog: () => [
    { key: 'ind:u_aaaaaaaaaaaa.rsi', label: 'My RSI', group: 'indicators', defId: 'u_aaaaaaaaaaaa' },
  ] }
})

const res = (status, json) => ({ ok: status < 300, status, json: async () => json })
afterEach(() => vi.unstubAllGlobals())

const KEY = 'ind:u_aaaaaaaaaaaa.rsi'
const COND = { def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: { kind: 'level', condition: 'above', threshold: 70 }, params: { length: 9 }, label: 'My RSI: RSI is above 70' }

describe('screener columns at my settings', () => {
  it('sends the settings for the kept column and the condition columns, and names a failure under each key', async () => {
    let specs = withColumnSettings(cleanSpecs(null), KEY, { length: 9 })
    specs = withConditionColumn(specs, COND)
    const ck = specs.conditions[0].key
    const fetch = vi.fn(async () => res(200, { columns: {} }))
    vi.stubGlobal('fetch', fetch)
    await indicatorColumnsFetcher(indicatorColumnsKey([KEY], ['BBB', 'AAA'], columnsRequestExtra(specs, [KEY])))
    const body = JSON.parse(fetch.mock.calls[0][1].body)
    expect(body).toEqual({ keys: [KEY], syms: ['AAA', 'BBB'], settings: { [KEY]: { length: 9 } },
      conditions: [{ key: ck, def_id: 'u_aaaaaaaaaaaa', output: 'rsi', test: COND.test, params: { length: 9 } }] })
    vi.stubGlobal('fetch', vi.fn(async () => res(500, {})))
    const failed = await indicatorColumnsFetcher(indicatorColumnsKey([], ['AAA'], columnsRequestExtra(specs, [])))
    expect(Object.keys(failed.columns)).toEqual([ck])
    expect(failed.columns[ck].refused.why).toMatch(/500/)
  })

  it('a condition cell is Yes / No on the newest closed bar, or its refusal by name', () => {
    const server = { 'cond:x': { label: 'My RSI: RSI above 70', cells: {
      AAA: { state: 'signal', fired: true, t: '2026-12-11', value: 72 },
      BBB: { state: 'signal', fired: false, t: '2026-12-11' },
      CCC: { state: 'refused', reason: 'not-discrete', word: 'Refused', why: 'not a whole-number state on CCC' },
    } } }
    const cols = toScanColumns(server, ['cond:x'], ['AAA', 'BBB', 'CCC'])
    expect(['AAA', 'BBB', 'CCC'].map((s) => cols['cond:x'].cells[s].t)).toEqual(['Yes', 'No', 'Refused'])
    expect(cols['cond:x'].cells.CCC.title).toMatch(/whole-number/)
  })

  it('the picker counts condition columns against the cap, marks my settings, and removes a condition', () => {
    const onRemoveCondition = vi.fn()
    const onResetSettings = vi.fn()
    const specs = withConditionColumn(cleanSpecs(null), COND)
    render(<IndicatorColumnsPicker value={[KEY]} onChange={() => {}} conditions={specs.conditions}
      settingsKeys={[KEY]} onRemoveCondition={onRemoveCondition} onResetSettings={onResetSettings} />)
    const btn = screen.getByTestId('indicator-columns-button')
    expect(btn.textContent).toBe('Indicator columns (2)')
    fireEvent.click(btn)
    expect(document.querySelector(`[data-at-my-settings="${KEY}"]`).textContent).toMatch(/At your settings/)
    fireEvent.click(screen.getByRole('button', { name: 'use defaults' }))
    expect(onResetSettings).toHaveBeenCalledWith(KEY)
    expect(screen.getByTestId('indicator-condition-columns').textContent).toMatch(/RSI is above 70/)
    fireEvent.click(screen.getByRole('button', { name: 'Remove the column My RSI: RSI is above 70' }))
    expect(onRemoveCondition).toHaveBeenCalledWith(specs.conditions[0].key)
  })
})
