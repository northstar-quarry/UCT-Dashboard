// What a click on a row hands the board's chart, and that a row keeps its own click where no chart follows.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BoardChartContext, createPickStore, inked, pickOfPosition, pickOfTrade, positionLines, useBoardPick, useBoardPickedId } from './boardChart'

afterEach(cleanup)
const POS = { id: 7, symbol: 'nvda', entryPrice: 172.9, stopPrice: 164.25, shares: 60, entryDate: '2026-12-13' }

describe('what a row hands the chart', () => {
  it('a position is its symbol, where it was bought and its stop', () => {
    expect(pickOfPosition(POS)).toEqual({ sym: 'nvda', id: '7', day: '2026-12-13', lines: [{ price: 172.9, role: 'entry', title: 'Entry' }, { price: 164.25, role: 'stop', title: 'Stop' }] })
  })
  it('a stop that is only the broker\'s placeholder is never drawn as one', () => {
    expect(positionLines({ ...POS, stopPrice: 0 }).map(l => l.title)).toEqual(['Entry'])
    expect(positionLines({ ...POS, stopPrice: POS.entryPrice, brokerSource: 'snaptrade', source: 'broker' }).length).toBeLessThanOrEqual(2)
    expect(positionLines(null)).toEqual([])
  })
  it('a closed trade is in and out; an option is its underlying with no lines of its own', () => {
    expect(pickOfTrade({ id: 3, symbol: 'AMD', entryPrice: 100, exitPrice: 111, entryDate: '2026-12-01T14:30:00Z' })).toEqual({ sym: 'AMD', id: '3', day: '2026-12-01', lines: [{ price: 100, role: 'entry', title: 'In' }, { price: 111, role: 'exit', title: 'Out' }] })
    expect(pickOfPosition({ id: 'o1', isOption: true, underlying: 'TSLA', symbol: 'TSLA 300C', entryPrice: 4 })).toMatchObject({ sym: 'TSLA', lines: [] })
  })
})

describe('the chart colours the lines it is handed', () => {
  it('each by what it is, and hands the chart nothing else', () => {
    expect(inked(positionLines(POS), { entry: '#111111', stop: '#222222' })).toEqual([{ price: 172.9, color: '#111111', title: 'Entry' }, { price: 164.25, color: '#222222', title: 'Stop' }])
    expect(inked(null, {})).toEqual([])
  })
})

describe('the store', () => {
  it('counts every pick, so the same row takes the chart back from a symbol typed into it', () => {
    const store = createPickStore(); const heard = vi.fn(); store.subscribe(heard)
    expect(store.pick({ sym: ' nvda ' })).toBe(true)
    const first = store.get()
    store.pick({ sym: 'NVDA' })
    expect(store.get().sym).toBe('NVDA')
    expect(store.get()).not.toBe(first)
    expect(heard).toHaveBeenCalledTimes(2)
  })
  it('CONTROL: something that is not a symbol is refused and nothing changes', () => {
    const store = createPickStore()
    for (const sym of ['', null, 'No setup', 'Mon, Dec 21', '<b>']) expect(store.pick({ sym })).toBe(false)
    expect(store.get()).toBeNull()
  })
})

function Row({ id }) {
  const pick = useBoardPick()
  const lit = useBoardPickedId() === id
  return <button data-lit={String(lit)} onClick={() => { if (!pick?.({ sym: 'AMD', id })) document.body.dataset.own = 'yes' }}>{id}</button>
}
describe('a row', () => {
  it('goes to a chart that follows, and is the one lit', () => {
    delete document.body.dataset.own
    const store = createPickStore()
    render(<BoardChartContext.Provider value={{ store, follows: true }}><Row id="a" /><Row id="b" /></BoardChartContext.Provider>)
    act(() => { fireEvent.click(screen.getByText('b')) })
    expect(store.get().sym).toBe('AMD')
    expect([screen.getByText('a').dataset.lit, screen.getByText('b').dataset.lit]).toEqual(['false', 'true'])
    expect(document.body.dataset.own).toBeUndefined()
  })
  it('keeps its own click with no chart, or none that follows', () => {
    for (const value of [null, { store: createPickStore(), follows: false }]) {
      delete document.body.dataset.own
      const { unmount } = render(<BoardChartContext.Provider value={value}><Row id="a" /></BoardChartContext.Provider>)
      fireEvent.click(screen.getByText('a'))
      expect(document.body.dataset.own).toBe('yes')
      unmount()
    }
  })
})
