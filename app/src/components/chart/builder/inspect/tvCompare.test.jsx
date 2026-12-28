// ⭐ H7 — COMPARE WITH TRADINGVIEW YOURSELF: the rule (the cases file both sides read) and the row on Inspect a bar.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react'
import cases from './tvCompareCases.json'
import { compareWithTv, compareWords, readPasted } from './tvCompare'
import InspectBar from './InspectBar'
import { barTimeOf } from './barTime'
import { sourceShas } from './TvCompareRow'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('the one rule: equal to the precision TradingView shows', () => {
  it('answers every case of the file the server reads too', () => {
    expect(cases.cases.length).toBeGreaterThan(15)
    for (const c of cases.cases) {
      const got = compareWithTv(c.uct === null ? null : c.uct, c.tv)
      expect({ uct: c.uct, tv: c.tv, state: got.state }).toEqual({ uct: c.uct, tv: c.tv, state: c.state })
      if (c.decimals !== undefined) expect(got.decimals).toBe(c.decimals)
    }
  })

  it('reads TradingView\'s minus sign and thousands commas, and nothing that is not one number', () => {
    expect(readPasted('−1,234.50')).toEqual({ value: -1234.5, decimals: 2, text: '-1234.50' })
    expect(readPasted('12 %')).toBeNull()
    expect(readPasted('1.2.3')).toBeNull()
  })

  it('says it in plain words, with no em dash', () => {
    const words = [compareWithTv(1.25, '1.3'), compareWithTv(1.25, '1.24'), compareWithTv(1, 'x'), compareWithTv(null, '1')]
      .map(compareWords)
    expect(words[0]).toBe('Agree: UCT reads 1.3 at the 1 decimal TradingView shows.')
    expect(words[1]).toBe('Disagree: UCT reads 1.25 at the 2 decimals TradingView shows, and TradingView shows 1.24.')
    expect(words.join(' ')).not.toMatch(/—/)
  })
})

const SCRIPT = 'r = ta.rsi(close, 14)\nplot(r)'
const BARS = [{ t: '2026-11-19', close: 100 }, { t: '2026-11-20', close: 101 }]
const doors = () => ({
  names: () => [{ name: 'r', line: 1, kind: 'series' }],
  build: (src) => ({ ok: true, definition: { src } }),
  // like the engine's door: the probe copy plots `r` under its own title, and that output carries its values
  compute: async (definition) => {
    const outputs = [{ key: 'plot0', title: null, values: [55, 61.456] }]
    for (const m of definition.src.matchAll(/plot\((\w+), title="([^"]+)"\)/g)) {
      outputs.push({ key: `p${outputs.length}`, title: m[2], values: [55, 61.456] })
    }
    return { lane: 'runtime', outputs, work: 1 }
  },
})

async function mountOpen(extra) {
  const d = doors()
  render(<InspectBar source={SCRIPT} bars={BARS} tf="D" sym="SPY" names={d.names} build={d.build} compute={d.compute} {...extra} />)
  await act(async () => { fireEvent.click(screen.getByTestId('inspect-bar-toggle')) })
  await act(async () => {})
  await act(async () => {})
  return screen.getAllByTestId('inspect-bar-row').find((r) => r.dataset.name === 'r')
}

async function compare(row, text) {
  fireEvent.click(within(row).getByTestId('tv-compare-open'))
  fireEvent.change(within(row).getByTestId('tv-compare-input'), { target: { value: text } })
  await act(async () => { fireEvent.submit(within(row).getByTestId('tv-compare')) })
  await act(async () => {})
}

describe('on Inspect a bar', () => {
  it('an agreement is said and nothing is filed', async () => {
    const fileReport = vi.fn(async () => ({ filed: true }))
    const row = await mountOpen({ fileReport })
    await compare(row, '61.46')
    expect(within(row).getByTestId('tv-compare-answer').dataset.state).toBe('agree')
    expect(fileReport).not.toHaveBeenCalled()
  })

  it('a disagreement is filed as the member\'s own reading, for this script, bar and variable', async () => {
    const fileReport = vi.fn(async () => ({ filed: true }))
    const row = await mountOpen({ fileReport })
    await compare(row, '61.44')
    expect(within(row).getByTestId('tv-compare-answer').dataset.state).toBe('disagree')
    expect(fileReport).toHaveBeenCalledTimes(1)
    expect(fileReport.mock.calls[0][0]).toEqual({
      shas: sourceShas(SCRIPT), lane: 'runtime-on', symbol: 'SPY', tf: 'D', barTime: '2026-11-20', name: 'r',
      uctValue: 61.456, tvValue: '61.44',
    })
    expect(within(row).getByTestId('tv-compare-filed').textContent).toMatch(/never counted as a match/)
  })

  it('a filing the server refuses says its sentence', async () => {
    const fileReport = vi.fn(async () => { throw new Error('You have filed 30 of these today. Try again tomorrow.') })
    const row = await mountOpen({ fileReport })
    await compare(row, '1')
    expect(within(row).getByTestId('tv-compare-failed').textContent).toBe('You have filed 30 of these today. Try again tomorrow.')
  })

  it('a bar\'s time is kept as the server keeps it', () => {
    expect(barTimeOf({ t: '2026-11-20' })).toBe('2026-11-20')
    expect(barTimeOf({ time: 1762732800 })).toBe('1762732800')
    expect(barTimeOf({ t: '2026-11-20T14:30:00Z' })).toBe(String(Date.parse('2026-11-20T14:30:00Z') / 1000))
    expect(barTimeOf(null)).toBeNull()
  })

  it('the script identity is its two source hashes, as the verdict door reads them', () => {
    expect(sourceShas('a\r\nb')).toHaveLength(2)
    expect(sourceShas('a\nb')).toHaveLength(1)
    expect(sourceShas('a\nb')[0]).toMatch(/^[0-9a-f]{64}$/)
  })
})
