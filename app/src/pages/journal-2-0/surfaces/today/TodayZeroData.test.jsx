/**
 * Today for a member with no trades: three ways to bring them in, each with its button, and the short form of the same that can
 * be closed.
 */
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { setFeatureFlag } from '../../featureFlags'
import TodayZeroData, { TodayZeroCompact } from './TodayZeroData'

const draw = (el) => render(<MemoryRouter>{el}</MemoryRouter>)
const CONNECTIONS = '/settings?section=connections'

describe('TodayZeroData', () => {
  it('is three ways, one row each, in plain words', () => {
    draw(<TodayZeroData onImport={vi.fn()} onLogTrade={vi.fn()} />)
    const card = screen.getByRole('region', { name: 'Get started' })
    expect(card).toBe(screen.getByTestId('today-zero-data'))
    expect(within(card).getByRole('heading').textContent).toBe('Bring your trades in')
    expect(within(card).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Connect your brokerEvery trade, position and balance comes in by itself.Connect broker',
      'Import a fileA CSV from TradeZella, Tradervue, TraderSync or any broker.Import CSV',
      'Log a trade yourselfOne is enough to start.Log a trade',
    ])
    expect(card.textContent).not.toMatch(/edge|minutes|—/)
  })

  it('each button does what its row says', () => {
    const onImport = vi.fn(), onLogTrade = vi.fn()
    draw(<TodayZeroData onImport={onImport} onLogTrade={onLogTrade} />)
    expect(screen.getByRole('link', { name: 'Connect broker' })).toHaveAttribute('href', CONNECTIONS)
    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }))
    expect([onImport.mock.calls.length, onLogTrade.mock.calls.length]).toEqual([1, 0])
    fireEvent.click(screen.getByRole('button', { name: 'Log a trade' }))
    expect([onImport.mock.calls.length, onLogTrade.mock.calls.length]).toEqual([1, 1])
  })

  it('is the same whether the first insight is switched on or off', () => {
    const words = [true, false].map((on) => {
      setFeatureFlag('firstInsight', on)
      const { container, unmount } = draw(<TodayZeroData onImport={vi.fn()} onLogTrade={vi.fn()} />)
      const html = container.innerHTML
      unmount()
      return html
    })
    localStorage.clear()
    expect(words[0]).toBe(words[1])
  })
})

describe('TodayZeroCompact', () => {
  it('has the same three ways and can be closed', () => {
    const onImport = vi.fn(), onLogTrade = vi.fn(), onDismiss = vi.fn()
    draw(<TodayZeroCompact onImport={onImport} onLogTrade={onLogTrade} onDismiss={onDismiss} />)
    const card = screen.getByRole('region', { name: 'Get started' })
    expect(within(card).getByRole('heading').textContent).toBe('Bring your trades in')
    expect(within(card).getByRole('link', { name: 'Connect broker' })).toHaveAttribute('href', CONNECTIONS)
    fireEvent.click(within(card).getByRole('button', { name: 'Import CSV' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Log a trade' }))
    expect(onDismiss).not.toHaveBeenCalled()
    fireEvent.click(within(card).getByRole('button', { name: 'Close getting started' }))
    expect([onImport, onLogTrade, onDismiss].map((f) => f.mock.calls.length)).toEqual([1, 1, 1])
  })
  it('says that "Log a trade" opens a menu only where it does', () => {
    const said = (props) => { const { unmount } = draw(<TodayZeroCompact {...props} />); const v = screen.getByRole('button', { name: 'Log a trade' }).getAttribute('aria-haspopup'); unmount(); return v }
    expect([said({}), said({ logMenu: true })]).toEqual([null, 'menu'])
  })
})
