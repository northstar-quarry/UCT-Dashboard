// The Trades page: the open book and the log behind two words, which of them is open in the address, and one "…" for whichever it is.
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import TradesSurface from './TradesSurface'
import useCardMenu from '../lib/cardMenu'

const OF_BOOK = [{ label: 'List', run: vi.fn() }], OF_LOG = [{ label: 'Choose columns', run: vi.fn() }]
vi.mock('../tabs/OpenPositionsTab', () => ({ default: function Open({ onTradeWritten }) { useCardMenu(OF_BOOK); return <button type="button" onClick={onTradeWritten}>open book</button> } }))
vi.mock('../tabs/TradeJournalTab', () => ({ default: function Log() { useCardMenu(OF_LOG); return <p>trade log</p> } }))

const Where = () => <output data-testid="where">{useLocation().search}</output>
const at = () => screen.getByTestId('where').textContent
const page = (route = '/journal/trades') => render(<MemoryRouter initialEntries={[route]}><Where /><TradesSurface /></MemoryRouter>)
const tab = (name) => screen.getByRole('tab', { name })
const shows = (words) => expect(screen.getByText(words)).toBeInTheDocument()

describe('the Trades page', () => {
  it('two words, the open book first, one Tab stop', () => {
    page()
    expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected'), t.tabIndex])).toEqual([['Open book', 'true', 0], ['Trade log', 'false', -1]])
    shows('open book')
    expect(screen.queryByText('trade log')).toBeNull()
  })
  it.each(['?seg=closed', '?seg=all', '?openTrade=o1'])('%s is the log', (search) => {
    page(`/journal/trades${search}`)
    shows('trade log')
    expect(tab('Trade log')).toHaveAttribute('aria-selected', 'true')
  })
  it('which one is open is in the address, and nothing else of the address is touched', async () => {
    const user = userEvent.setup()
    page('/journal/trades?sc_sym=NVDA')
    await user.click(tab('Trade log'))
    expect(at()).toBe('?sc_sym=NVDA&seg=closed')
    await user.click(tab('Open book'))
    expect(at()).toBe('?sc_sym=NVDA')
    shows('open book')
  })
  it('an address that named a trade does not hold the log open', async () => {
    page('/journal/trades?openTrade=gone')
    await userEvent.setup().click(tab('Open book'))
    shows('open book')
    expect(at()).toBe('')
  })
  it('the arrow keys turn it, and the keyboard goes along', async () => {
    page()
    tab('Open book').focus()
    fireEvent.keyDown(tab('Open book'), { key: 'ArrowRight' })
    shows('trade log')
    await waitFor(() => expect(document.activeElement).toBe(tab('Trade log')))
  })
  it('one "…", with what the open one puts in it', async () => {
    const user = userEvent.setup()
    page()
    await user.click(screen.getByRole('button', { name: 'Options for Open book' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['List'])
    await user.keyboard('{Escape}')
    await user.click(tab('Trade log'))
    await user.click(screen.getByRole('button', { name: 'Options for Trade log' }))
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Choose columns'])
  })
  it('a position closed in the book shows in the log at once', () => {
    page()
    fireEvent.click(screen.getByRole('button', { name: 'open book' }))
    shows('trade log')
  })
})
