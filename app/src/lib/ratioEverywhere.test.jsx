// A ratio at every door: its text never reaches a server door that takes a ticker, and every list takes it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { expandRatioTickers } from './ratioSymbol'
import { typedRatio, unfinishedRatio, buildingRatio } from '../components/chart/ratioSearch'
import { unknownSymbols, _resetKnownTickers } from '../agent/agentClient'
import { tickerMetaKey } from '../hooks/tickerMetaKey'
import { pairPriceDigits } from './cryptoPairs'
import TickerCombobox from '../components/watchlist/TickerCombobox'

const rowsFor = (q) => ['SPY', 'SPYG', 'QQQ', 'XLK'].filter((t) => t.startsWith(q)).map((ticker) => ({ ticker, name: ticker }))
const stubSearch = () => {
  const asked = []
  vi.stubGlobal('fetch', vi.fn(async (u) => {
    const q = new URL(u, 'http://x').searchParams.get('q')
    asked.push(q)
    return { ok: true, status: 200, json: async () => ({ results: rowsFor(q) }) }
  }))
  return asked
}
afterEach(() => { vi.unstubAllGlobals(); _resetKnownTickers() })

describe('a ratio never goes out as a ticker', () => {
  it('legs stand in for it, each once', () => {
    expect(expandRatioTickers(['QQQ/SPY', 'SPY', 'AAPL'])).toEqual(['QQQ', 'SPY', 'AAPL'])
  })
  it('no company lookup is made for one', () => {
    expect(tickerMetaKey('QQQ/SPY')).toBe(null)
    expect(tickerMetaKey('QQQ')).toBeTruthy()
  })
  it('the UCT Agent looks up its symbols, and refuses it when one is unknown', async () => {
    const asked = stubSearch()
    expect([...await unknownSymbols(['QQQ/SPY'])]).toEqual([])
    expect([...await unknownSymbols(['QQQ/ZZZZQ', 'SPY'])]).toEqual(['QQQ/ZZZZQ'])
    expect(asked.some((q) => q.includes('/'))).toBe(false)
  })
})

describe('typing one', () => {
  it('half a formula is not a symbol yet', () => {
    expect(unfinishedRatio('QQQ/')).toBe(true)
    expect(unfinishedRatio('(XLK+XLC')).toBe(true)
    expect(unfinishedRatio('QQQ/SPY')).toBe(false)
    expect(typedRatio('QQQ/')).toBe(null)
  })
  it('a plain ticker builds nothing', () => {
    for (const t of ['QQQ', 'BRK.B', 'ANS-20', 'ANS-2008', 'BSC-OLD', 'BAC-PL', 'T-WS', '']) expect(buildingRatio(t)).toBe(null)
  })
  it('its price keeps enough decimals', () => {
    expect(pairPriceDigits('QQQ/SPY', 1.2149)).toBeGreaterThanOrEqual(4)
  })
})

describe('the watchlist add box', () => {
  const type = (v) => { const i = screen.getByRole('combobox'); fireEvent.focus(i); fireEvent.change(i, { target: { value: v } }); return i }
  it('lists whole formulas from the last symbol and adds the one picked', async () => {
    const asked = stubSearch()
    const onPick = vi.fn()
    render(<TickerCombobox onPick={onPick} />)
    const input = type('qqq/sp')
    await waitFor(() => expect(screen.getByText('QQQ/SPY')).toBeTruthy())
    expect(asked).toEqual(['SP'])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('QQQ/SPY')
  })
  it('Enter before the search answers takes what was typed, never an older answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u) => {
      const q = new URL(u, 'http://x').searchParams.get('q')
      return q === 'K' ? { ok: true, json: async () => ({ results: [{ ticker: 'KKD', name: 'K D' }] }) } : new Promise(() => {})
    }))
    const onPick = vi.fn()
    render(<TickerCombobox onPick={onPick} />)
    type('k')
    await waitFor(() => expect(screen.getByText('KKD')).toBeTruthy())
    for (const t of ['nvda', 'qqq/spy']) { fireEvent.keyDown(type(t), { key: 'Enter' }); type('k') }
    expect(onPick.mock.calls.map((c) => c[0])).toEqual(['NVDA', 'QQQ/SPY'])
  })
  it('a row opening under a resting mouse is not picked; a moved mouse picks', async () => {
    stubSearch()
    const onPick = vi.fn()
    render(<TickerCombobox onPick={onPick} />)
    const input = type('SP')
    await waitFor(() => expect(screen.getByRole('option', { name: /SPYG/ })).toBeTruthy())
    const row = screen.getByRole('option', { name: /SPYG/ })
    fireEvent.mouseEnter(row); fireEvent.mouseMove(row, { clientX: 5, clientY: 5 }); fireEvent.mouseMove(row, { clientX: 5, clientY: 5 })
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.mouseMove(row, { clientX: 6, clientY: 5 })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith('SPYG')
  })
  it('does not add half a formula', async () => {
    stubSearch()
    const onPick = vi.fn()
    render(<TickerCombobox onPick={onPick} />)
    type('(xlk+qqq')
    await act(async () => { await new Promise((r) => setTimeout(r, 250)) })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
  })
})
